import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PreviewStorageSize } from '@kator/contracts';

/** The person's preview storage choice, kept with Kator's machine-local state. */
const FILE = 'preview-storage.json';

/** Undefined when nothing was chosen or the file cannot be used; the default then applies. */
export function readPreviewStorage(stateDir: string): PreviewStorageSize | undefined {
  try {
    const { size } = JSON.parse(fs.readFileSync(path.join(stateDir, FILE), 'utf8')) as {
      size?: unknown;
    };
    return size === 'standard' || size === 'extended' ? size : undefined;
  } catch {
    return undefined;
  }
}

export function writePreviewStorage(stateDir: string, size: PreviewStorageSize): void {
  fs.mkdirSync(stateDir, { recursive: true });
  const file = path.join(stateDir, FILE);
  const temp = `${file}.${String(process.pid)}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ size })}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
