import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/**
 * Write a JSON file whole: under another name in the same folder, then renamed over the old one, so a reader never
 * sees half a file and a failed write leaves the old one as it was. It may hold an email, so only its owner and its
 * group can read it.
 */
export async function replace(path: string, value: unknown): Promise<void> {
  const draft = join(dirname(path), `.${basename(path)}.${randomUUID()}`);
  try {
    await writeFile(draft, JSON.stringify(value), { flag: 'wx', flush: true, mode: 0o640 });
    await rename(draft, path);
  } catch (error) {
    await rm(draft, { force: true }).catch(() => undefined);
    throw error;
  }
}
