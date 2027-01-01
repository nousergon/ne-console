/** S3 for the shell, signed with AWS Signature Version 4 using the host's instance role (IMDSv2). */
import { createHash, createHmac } from 'node:crypto';

export type Listed = { key: string; modified: Date };
export type S3 = {
  list(prefix: string): Promise<Listed[]>;
  put?(key: string, body: string): Promise<void>;
  get(key: string): Promise<string>;
  /** The next path level under `prefix`, such as the day folders of a run log, without listing every file in them. */
  folders?(prefix: string): Promise<string[]>;
};
type Credentials = { id: string; secret: string; token: string; expires: number };

const TIMEOUT_MS = 5_000;
const IMDS = 'http://169.254.169.254';
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const hmac = (key: string | Buffer, text: string): Buffer => createHmac('sha256', key).update(text).digest();
/** RFC 3986 encoding, as Signature Version 4 requires: encodeURIComponent leaves !'()* alone. */
const encode = (text: string): string =>
  encodeURIComponent(text).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);

async function instanceCredentials(): Promise<Credentials> {
  const signal = () => AbortSignal.timeout(TIMEOUT_MS);
  const token = await (
    await fetch(`${IMDS}/latest/api/token`, {
      method: 'PUT',
      headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '21600' },
      signal: signal(),
    })
  ).text();
  const headers = { 'x-aws-ec2-metadata-token': token };
  const path = `${IMDS}/latest/meta-data/iam/security-credentials/`;
  const role = (await (await fetch(path, { headers, signal: signal() })).text()).split('\n')[0];
  const found = (await (await fetch(`${path}${role}`, { headers, signal: signal() })).json()) as Record<string, string>;
  const { AccessKeyId: id, SecretAccessKey: secret, Token: session, Expiration: expiration } = found;
  if (!id || !secret || !session || !expiration) throw new Error('the instance role gave no credentials');
  return { id, secret, token: session, expires: Date.parse(expiration) };
}

/** The headers that sign one request. Exported so a test can check it against AWS's published example. */
export function signedHeaders(
  credentials: Omit<Credentials, 'expires'>,
  region: string,
  host: string,
  path: string,
  query: Record<string, string>,
  at: Date,
  body?: string,
): Record<string, string> {
  const stamp = at.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = stamp.slice(0, 8);
  const payload = sha256(body ?? '');
  const headers: Record<string, string> = { host, 'x-amz-content-sha256': payload, 'x-amz-date': stamp };
  if (credentials.token) headers['x-amz-security-token'] = credentials.token;
  const names = Object.keys(headers).sort();
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((name) => `${encode(name)}=${encode(query[name] ?? '')}`)
    .join('&');
  const request = [
    body === undefined ? 'GET' : 'PUT',
    path.split('/').map(encode).join('/'),
    canonicalQuery,
    ...names.map((name) => `${name}:${headers[name]}`),
    '',
    names.join(';'),
    payload,
  ].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const text = ['AWS4-HMAC-SHA256', stamp, scope, sha256(request)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${credentials.secret}`, day), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(text).digest('hex');
  const { host: _, ...sent } = headers;
  return {
    ...sent,
    authorization: `AWS4-HMAC-SHA256 Credential=${credentials.id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
  };
}

const xmlText = (text: string): string =>
  text.replace(
    /&(lt|gt|quot|apos|amp);/g,
    (_, name: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name] ?? '',
  );

/** One bucket, read with the instance role. Credentials are fetched again five minutes before they expire. */
export function bucket(name: string, region: string, credentials = instanceCredentials): S3 {
  const host = `${name}.s3.${region}.amazonaws.com`;
  let held: Promise<Credentials> | undefined;
  const current = async (): Promise<Credentials> => {
    const found = held ? await held.catch(() => undefined) : undefined;
    if (found && found.expires - Date.now() > 300_000) return found;
    held = credentials();
    return held;
  };
  const request = async (path: string, query: Record<string, string>, body?: string): Promise<string> => {
    const headers = signedHeaders(await current(), region, host, path, query, new Date(), body);
    const search = Object.keys(query)
      .map((name) => `${encode(name)}=${encode(query[name] ?? '')}`)
      .join('&');
    const answer = await fetch(`https://${host}${path.split('/').map(encode).join('/')}${search ? `?${search}` : ''}`, {
      headers,
      ...(body === undefined ? {} : { method: 'PUT', body, redirect: 'error' as const }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!answer.ok) throw new Error(`S3 answered ${answer.status}`);
    return answer.text();
  };
  return {
    async list(prefix) {
      const found: Listed[] = [];
      let token: string | undefined;
      do {
        const query: Record<string, string> = { 'list-type': '2', prefix };
        if (token) query['continuation-token'] = token;
        const page = await request('/', query);
        for (const [, body] of page.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = /<Key>([\s\S]*?)<\/Key>/.exec(body ?? '')?.[1];
          const modified = /<LastModified>([^<]*)<\/LastModified>/.exec(body ?? '')?.[1];
          if (key !== undefined && modified !== undefined)
            found.push({ key: xmlText(key), modified: new Date(modified) });
        }
        token = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(page)?.[1];
      } while (token);
      return found;
    },
    async folders(prefix) {
      const found: string[] = [];
      let token: string | undefined;
      do {
        const query: Record<string, string> = { 'list-type': '2', prefix, delimiter: '/' };
        if (token) query['continuation-token'] = token;
        const page = await request('/', query);
        for (const [, body] of page.matchAll(/<CommonPrefixes>\s*<Prefix>([\s\S]*?)<\/Prefix>/g))
          if (body !== undefined) found.push(xmlText(body));
        token = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(page)?.[1];
      } while (token);
      return found;
    },
    get: (key) => request(`/${key}`, {}),
    async put(key, body) {
      await request(`/${key}`, {}, body);
    },
  };
}
