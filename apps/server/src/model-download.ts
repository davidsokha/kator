import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { LocalModelArtifact, LocalModelPackage } from '@kator/contracts';

const whisper =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin';

async function request(source: string, offset: number, signal: AbortSignal) {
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

const rec =
  'https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/';
const sense =
  'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/';
const sources: Partial<Record<LocalModelPackage['id'], Record<string, string>>> = {
  'whisper-large-v3-turbo': { 'ggml-large-v3-turbo-q5_0.bin': whisper },
  'voxpocket-v6.3': {
    'voxpocket-v6.3-Q8_0.gguf':
      'https://huggingface.co/kator-app/VoxPocket-Khmer-GGUF/resolve/946842acf454d8b033f4b6a71e8f64a5c0252bc1/voxpocket-v6.3-Q8_0.gguf',
  },
  'sensevoice-small': {
    'model.int8.onnx': sense + 'model.int8.onnx',
    'tokens.txt': sense + 'tokens.txt',
  },
  'pp-ocrv6-small': {
    'v6_small_det/inference.onnx':
      'https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx',
    'v6_small_rec/inference.onnx': rec + 'inference.onnx',
    'v6_small_rec/dict.txt': rec + 'inference.yml',
  },
};
export function canDownload(model: LocalModelPackage) {
  const files = sources[model.id];
  return (
    model.installable &&
    (model.distribution === 'cleared' ||
      (model.id === 'sensevoice-small' && model.distribution === 'review-required')) &&
    !!files &&
    Object.keys(files).length === model.artifacts.length &&
    model.artifacts.every((a) => Object.hasOwn(files, a.relativePath))
  );
}
const config = {
  relativePath: 'inference.yml',
  bytes: 150579,
  sha256: 'ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1',
};

// Only parse the exact digest-pinned Paddle configuration. Reproduce the benchmark's CRLF file.
function dictionary(input: string) {
  const lines = input.split('  character_dict:\n')[1]?.trimEnd().split('\n');
  if (lines?.length !== 18708) throw Error();
  return (
    lines
      .map((line) => {
        if (!line.startsWith('  - ')) throw Error();
        const value = line.slice(4);
        return value.startsWith("'") ? value.slice(1, -1).replaceAll("''", "'") : value;
      })
      .join('\r\n') + '\r\n'
  );
}

export async function downloadPackage(root: string, model: LocalModelPackage) {
  if (!canDownload(model)) throw Error();
  const files = sources[model.id]!;
  const dir = path.join(
    root,
    model.id === 'whisper-large-v3-turbo'
      ? '.whisper-download-v1'
      : '.' + model.id + '-download-v1',
  );
  const marker = path.join(dir, '.owner');
  const owner = model.artifacts.map((a) => a.sha256).join(':');
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  try {
    await fs.mkdir(dir, { mode: 0o700 });
    await fs.writeFile(marker, owner, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (
    !(await fs.lstat(dir)).isDirectory() ||
    !(await fs.lstat(marker)).isFile() ||
    (await fs.readFile(marker, 'utf8')) !== owner
  )
    throw Error();
  for (const artifact of model.artifacts) {
    const file = path.join(dir, artifact.relativePath);
    const parent = path.dirname(file);
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(parent)).isDirectory()) throw Error();
    const source = files[artifact.relativePath]!;
    if (source.endsWith('/inference.yml')) {
      const yaml = path.join(dir, config.relativePath);
      await fetchFile(yaml, config, source);
      const bytes = await fs.readFile(yaml);
      if (createHash('sha256').update(bytes).digest('hex') !== config.sha256) {
        await fs.unlink(yaml);
        throw Error();
      }
      await fs.unlink(yaml);
      const generated = dictionary(bytes.toString('utf8'));
      if (createHash('sha256').update(generated).digest('hex') !== artifact.sha256) throw Error();
      await fs
        .writeFile(file, generated, { flag: 'wx', mode: 0o600 })
        .catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'EEXIST') throw err;
        });
      if (!(await fs.lstat(file)).isFile()) throw Error();
    } else await fetchFile(file, artifact, source);
  }
  return dir;
}
async function fetchFile(file: string, artifact: LocalModelArtifact, source: string) {
  const existing = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing && (!existing.isFile() || existing.nlink !== 1 || existing.size > artifact.bytes))
    throw Error();
  let offset = existing?.size ?? 0;
  if (offset === artifact.bytes) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30 * 60_000);
  try {
    const response = await request(source, offset, controller.signal);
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
    return;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
