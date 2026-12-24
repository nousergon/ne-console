/** The menu: Home, one item per product, then the organisation pages. Read from Grafana as the viewer. */

export type Item = { slug: string; title: string; group: 'Products' | 'Organisation' | ''; path: string };
export type Menu = { items: Item[]; problems: string[] };
/** Asks Grafana for one JSON document at a path under its API, as the person viewing the page. */
export type Fetch = (path: string, body?: unknown) => Promise<unknown>;

const slugify = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** Product names come from the registry's component table, through Grafana's own data source. */
async function products(fetch: Fetch): Promise<string[]> {
  const answer = (await fetch('/api/ds/query', {
    queries: [
      {
        refId: 'A',
        datasource: { uid: 'console' },
        rawSql: 'SELECT DISTINCT product FROM console.component ORDER BY 1',
        format: 'table',
      },
    ],
  })) as { results?: { A?: { frames?: { data?: { values?: unknown[][] } }[] } } };
  const values = answer.results?.A?.frames?.[0]?.data?.values?.[0];
  if (!Array.isArray(values)) throw new Error('no product column');
  return values.filter((value): value is string => typeof value === 'string' && value.length > 0);
}

/** Organisation pages are the dashboards tagged "org", then the shell's own Now page. */
async function organisation(fetch: Fetch): Promise<{ title: string; uid: string }[]> {
  const answer = await fetch('/api/search?type=dash-db&tag=org');
  if (!Array.isArray(answer)) throw new Error('search did not answer a list');
  return answer.filter(
    (entry): entry is { title: string; uid: string } =>
      typeof entry?.title === 'string' && typeof entry?.uid === 'string',
  );
}

/** Every part that can't be read is named in problems; the rest of the menu still shows. */
export async function menu(fetch: Fetch): Promise<Menu> {
  const items: Item[] = [{ slug: 'home', title: 'Home', group: '', path: '/d/home' }];
  const problems: string[] = [];
  const [named, pages] = await Promise.allSettled([products(fetch), organisation(fetch)]);
  if (named.status === 'fulfilled') {
    for (const product of named.value) {
      items.push({
        slug: slugify(product),
        title: product,
        group: 'Products',
        path: `/d/product?var-product=${encodeURIComponent(product)}`,
      });
    }
  } else problems.push('The product list could not be read, so products are missing from the menu.');
  if (pages.status === 'fulfilled') {
    for (const page of pages.value) {
      items.push({
        slug: slugify(page.title),
        title: page.title,
        group: 'Organisation',
        path: `/d/${encodeURIComponent(page.uid)}`,
      });
    }
  } else problems.push('The organisation pages could not be read, so they are missing from the menu.');
  // The shell's own pages read their records in S3, not Grafana, so they are listed even when Grafana is not.
  items.push({ slug: 'actions', title: 'Actions', group: 'Organisation', path: '' });
  items.push({ slug: 'now', title: 'Now', group: 'Organisation', path: '' });
  return { items, problems };
}
