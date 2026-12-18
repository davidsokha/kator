import fs from 'node:fs/promises';
import path from 'node:path';
import type { LocalModelArtifact } from '@kator/contracts';

const source =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin';

async function request(offset: number, signal: AbortSignal) {
  let url = new URL(source);
  for (let i = 0; i < 6; i++) {
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !(
        url.hostname === 'huggingface.co' ||
        url.hostname.endsWith('.huggingface.co') ||
        url.hostname.endsWith('.hf.co')
      )
    )
      throw Error();
    const response = await fetch(url, {
      signal,
      redirect: 'manual',
      credentials: 'omit',
      headers: {
        'accept-encoding': 'identity',
        ...(offset ? { Range: 'bytes=' + offset + '-' } : {}),
      },
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location) throw Error();
    url = new URL(location, url);
  }
  throw Error();
}

// The manager serializes by model ID. Only its owned partial file may be resumed.
export async function downloadWhisper(root: string, artifact: LocalModelArtifact) {
  const dir = path.join(root, '.whisper-download-v1');
  const marker = path.join(dir, '.owner');
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  try {
    await fs.mkdir(dir, { mode: 0o700 });
    await fs.writeFile(marker, artifact.sha256, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (
    !(await fs.lstat(dir)).isDirectory() ||
    !(await fs.lstat(marker)).isFile() ||
    (await fs.readFile(marker, 'utf8')) !== artifact.sha256
  )
    throw Error();
  const file = path.join(dir, artifact.relativePath);
  const existing = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing && (!existing.isFile() || existing.nlink !== 1 || existing.size > artifact.bytes))
    throw Error();
  let offset = existing?.size ?? 0;
  if (offset === artifact.bytes) return dir;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30 * 60_000);
  try {
    const response = await request(offset, controller.signal);
    if (
      !response.body ||
      (response.headers.get('content-encoding') &&
        !['identity'].includes(response.headers.get('content-encoding')!))
    )
      throw Error();
    if (response.status === 200) offset = 0;
    else if (
      response.status !== 206 ||
      response.headers.get('content-range') !==
        'bytes ' + offset + '-' + (artifact.bytes - 1) + '/' + artifact.bytes
    )
      throw Error();
    const length = response.headers.get('content-length');
    if (length !== null && Number(length) !== artifact.bytes - offset) throw Error();
    const handle = await fs.open(file, existing ? 'r+' : 'wx', 0o600);
    try {
      const stat = await handle.stat();
      if (
        stat.nlink !== 1 ||
        (existing && (stat.ino !== existing.ino || stat.dev !== existing.dev))
      )
        throw Error();
      if (!offset) await handle.truncate();
      for await (const chunk of response.body) {
        if (offset + chunk.length > artifact.bytes) throw Error();
        let pos = 0;
        while (pos < chunk.length) {
          const { bytesWritten } = await handle.write(chunk, pos, chunk.length - pos, offset);
          if (!bytesWritten) throw Error();
          pos += bytesWritten;
          offset += bytesWritten;
        }
      }
      if (offset !== artifact.bytes) throw Error();
    } finally {
      await handle.close();
    }
    return dir;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
