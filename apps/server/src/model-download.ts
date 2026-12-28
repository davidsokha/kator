import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { CLIP_BROWSER_ID, clipBrowserSources } from './clips/clip-browser.js';
import type { LocalModelArtifact, LocalModelPackage } from '@kator/contracts';

const whisper =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin';

/**
 * One deflated file inside a published zip archive, fetched by its pinned byte range. The artifact's
 * own SHA-256 verifies the result, so a changed archive can never install.
 */
export interface ArchiveMember {
  readonly archive: string;
  readonly archiveBytes: number;
  readonly start: number;
  readonly compressedBytes: number;
}
/**
 * A Kokoro voice as its authors publish it: a PyTorch file whose one tensor is stored as plain
 * little-endian floats. Only those bytes are fetched, so nothing in the file is ever unpickled.
 */
export interface KokoroVoiceTensor {
  readonly voice: string;
  readonly archive: string;
  readonly archiveBytes: number;
}
export type DownloadSource = string | ArchiveMember | KokoroVoiceTensor;

const NVIDIA_HOST = 'developer.download.nvidia.com';
const CHROME_HOST = 'storage.googleapis.com';
function allowedHost(hostname: string, source: string) {
  if (new URL(source).hostname === 'raw.githubusercontent.com')
    return hostname === 'raw.githubusercontent.com';
  // A download may only move between hosts of the service it started at.
  if (new URL(source).hostname === NVIDIA_HOST) return hostname === NVIDIA_HOST;
  if (new URL(source).hostname === CHROME_HOST) return hostname === CHROME_HOST;
  return (
    hostname === 'huggingface.co' ||
    hostname.endsWith('.huggingface.co') ||
    hostname.endsWith('.hf.co')
  );
}

async function request(source: string, range: string | null, signal: AbortSignal) {
  let url = new URL(source);
  for (let i = 0; i < 6; i++) {
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !allowedHost(url.hostname, source)
    )
      throw Error();
    const response = await fetch(url, {
      signal,
      redirect: 'manual',
      credentials: 'omit',
      headers: {
        'accept-encoding': 'identity',
        ...(range ? { Range: range } : {}),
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
const cohereNano =
  'https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF/resolve/e6ea048e799a67d0d41085ccb48d72f34a6aaecb/cohere-transcribe-2-nano-q8_0.gguf';
const kokoroModel =
  'https://huggingface.co/cstr/kokoro-82m-GGUF/resolve/ab19534a3b5cc12bc2741478e9790eadb328654a/kokoro-82m-q8_0.gguf';
const kokoroHeart =
  'https://huggingface.co/cstr/kokoro-voices-GGUF/resolve/1c98db113c69e3feef9644cf0aaec5c0bea02a8e/kokoro-voice-af_heart.gguf';
const kokoroVoices =
  'https://huggingface.co/hexgrad/Kokoro-82M/resolve/f3ff3571791e39611d31c381e3a41a3af07b4987/voices/';
/** Size of each published voice file, which a partial download has to state. */
const kokoroVoiceBytes = {
  af_bella: 523_425,
  af_nicole: 523_430,
  af_aoede: 523_425,
  af_kore: 523_420,
  af_sarah: 523_425,
  af_alloy: 523_425,
  af_nova: 523_420,
  af_sky: 523_351,
  af_jessica: 523_435,
  af_river: 523_425,
  am_fenrir: 523_430,
  am_michael: 523_435,
  am_puck: 523_420,
  am_echo: 523_420,
  am_eric: 523_420,
  am_liam: 523_420,
  am_onyx: 523_420,
  am_santa: 523_425,
  am_adam: 523_420,
  bf_emma: 523_420,
  bf_isabella: 523_440,
  bf_alice: 523_425,
  bf_lily: 523_420,
  bm_fable: 523_425,
  bm_george: 523_430,
  bm_lewis: 523_425,
  bm_daniel: 523_430,
};
export type DownloadSources = Partial<
  Record<LocalModelPackage['id'], Record<string, DownloadSource>>
>;
const cudaVoice =
  'https://huggingface.co/kator-app/kator-cuda-voice-worker/resolve/104af44b767150d64b6b723c7b918ad82e8fc42a/';
// NVIDIA's own redistributable archive for CUDA Toolkit 13.2.1. Kator does not host these files.
const cublas = {
  archive:
    'https://developer.download.nvidia.com/compute/cuda/redist/libcublas/windows-x86_64/libcublas-windows-x86_64-13.4.0.1-archive.zip',
  archiveBytes: 388_161_049,
};
const krama =
  'https://huggingface.co/Nukthean/krama-asr-khmer-onnx/resolve/babc41ecce6157039fe5e74bb24fac81bbca19d2/';
const sources: DownloadSources = {
  [CLIP_BROWSER_ID]: clipBrowserSources(),
  'krama-km': {
    ...Object.fromEntries(
      ['encoder.int8.onnx', 'logmel_params.npz', 'config.json', 'vocab.json'].map((file) => [
        'krama/' + file,
        krama + file,
      ]),
    ),
    'vad.onnx':
      'https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad.onnx',
  },
  'whisper-large-v3-turbo': { 'ggml-large-v3-turbo-q5_0.bin': whisper },
  htdemucs: {
    'htdemucs_ft_vocals.onnx':
      'https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/resolve/main/htdemucs_ft_vocals.onnx',
  },
  voxcpm2: {
    'voxcpm2-Q8_0.gguf':
      'https://huggingface.co/kator-app/VoxCPM2-GGUF/resolve/c473db762d5bcc662433b371e5a39dcd3165081e/voxcpm2-Q8_0.gguf',
  },
  'voxpocket-v6.3': {
    'voxpocket-v6.3-Q8_0.gguf':
      'https://huggingface.co/kator-app/VoxPocket-Khmer-GGUF/resolve/946842acf454d8b033f4b6a71e8f64a5c0252bc1/voxpocket-v6.3-Q8_0.gguf',
  },
  'kokoro-82m': {
    'kokoro-82m-q8_0.gguf': kokoroModel,
    'kokoro-voice-af_heart.gguf': kokoroHeart,
  },
  'kokoro-voices-en': Object.fromEntries(
    Object.entries(kokoroVoiceBytes).map(([voice, archiveBytes]) => [
      `kokoro-voice-${voice}.gguf`,
      { voice, archive: `${kokoroVoices}${voice}.pt`, archiveBytes },
    ]),
  ),
  'voxpocket-cuda': {
    ...Object.fromEntries(
      [
        'voxcpm_tts.exe',
        'msvcp140.dll',
        'vcomp140.dll',
        'vcruntime140.dll',
        'vcruntime140_1.dll',
        'NVIDIA-CUDA-LICENSE.txt',
        'VOXPOCKET-LICENSE.Apache-2.0',
        'VOXPOCKET-NOTICE',
        'GGML-LICENSE.txt',
        'NLOHMANN-JSON-LICENSE.MIT.txt',
        'MINIAUDIO-LICENSE.txt',
      ].map((file) => [file, cudaVoice + file]),
    ),
    'cublas64_13.dll': { ...cublas, start: 16_125, compressedBytes: 47_543_861 },
    'cublasLt64_13.dll': { ...cublas, start: 47_560_083, compressedBytes: 340_322_914 },
  },
  // sherpa-onnx's conversions of pyannote segmentation 3.0 (MIT) and 3D-Speaker CAM++ (Apache-2.0).
  'pyannote-campplus': {
    'pyannote-segmentation-3-0/model.int8.onnx':
      'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/9403a6902bb58e3d5ae8c7e77c3422de279db2e0/model.int8.onnx',
    '3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx':
      'https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/7829dca2f727a909e19d85983779c16db91a8f98/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx',
  },
  'cohere-transcribe-2-nano': {
    'cohere-transcribe-2-nano-q8_0.gguf': cohereNano,
  },
  'pp-ocrv6-small': {
    'v6_small_det/inference.onnx':
      'https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx',
    'v6_small_rec/inference.onnx': rec + 'inference.onnx',
    'v6_small_rec/dict.txt': rec + 'inference.yml',
  },
};
export function canDownload(model: LocalModelPackage, from: DownloadSources = sources) {
  const files = from[model.id];
  return (
    model.installable &&
    (model.distribution === 'cleared' ||
      (model.id === 'krama-km' && model.distribution === 'review-required')) &&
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

export interface DownloadOptions {
  /** Aborts the transfer; partial files stay for a later resume. */
  readonly signal?: AbortSignal | undefined;
  /** Bytes of the package present so far, resumed bytes included. */
  readonly onProgress?: ((receivedBytes: number) => void) | undefined;
}

export async function downloadPackage(
  root: string,
  model: LocalModelPackage,
  from: DownloadSources = sources,
  options: DownloadOptions = {},
) {
  const done = new Map<string, number>();
  const report = (relativePath: string, bytes: number) => {
    done.set(relativePath, bytes);
    let sum = 0;
    for (const value of done.values()) sum += value;
    options.onProgress?.(Math.min(sum, model.totalBytes));
  };
  if (!canDownload(model, from)) throw Error();
  const files = from[model.id]!;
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
    options.signal?.throwIfAborted();
    const file = path.join(dir, artifact.relativePath);
    const parent = path.dirname(file);
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(parent)).isDirectory()) throw Error();
    const source = files[artifact.relativePath]!;
    const progress = (fraction: number) =>
      report(artifact.relativePath, Math.round(artifact.bytes * Math.min(1, fraction)));
    if (typeof source !== 'string' && 'voice' in source)
      await fetchKokoroVoice(file, artifact, source, options.signal, progress);
    else if (typeof source !== 'string')
      await fetchMember(file, artifact, source, options.signal, progress);
    else if (source.endsWith('/inference.yml')) {
      const yaml = path.join(dir, config.relativePath);
      await fetchFile(yaml, config, source, undefined, options.signal);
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
    } else await fetchFile(file, artifact, source, undefined, options.signal, progress);
    progress(1);
  }
  return dir;
}
/** Largest temporary file beyond the package itself that a download needs. */
export function downloadOverheadBytes(model: LocalModelPackage, from: DownloadSources = sources) {
  return Math.max(
    0,
    ...Object.values(from[model.id] ?? {}).map((source) =>
      typeof source === 'string'
        ? 0
        : 'voice' in source
          ? KOKORO_TENSOR.bytes
          : source.compressedBytes,
    ),
  );
}

/** Where the 510 × 1 × 256 floats are in every published voice file. */
const KOKORO_TENSOR = { start: 448, bytes: 510 * 256 * 4 };

/** The GGUF v3 header CrispASR's own converter writes for a voice, without its optional stamps. */
export function kokoroVoiceHeader(voice: string): Buffer {
  const u32 = (value: number) => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32LE(value);
    return buffer;
  };
  const u64 = (value: number) => {
    const buffer = Buffer.alloc(8);
    buffer.writeBigUInt64LE(BigInt(value));
    return buffer;
  };
  const text = (value: string) =>
    Buffer.concat([u64(Buffer.byteLength(value)), Buffer.from(value)]);
  const UINT32 = 4;
  const STRING = 8;
  const header = Buffer.concat([
    ...[Buffer.from('GGUF'), u32(3), u64(1), u64(5)],
    ...[text('general.architecture'), u32(STRING), text('kokoro-voice')],
    ...[text('general.name'), u32(STRING), text(`kokoro-voice-${voice}`)],
    ...[text('kokoro_voice.name'), u32(STRING), text(voice)],
    ...[text('kokoro_voice.max_phonemes'), u32(UINT32), u32(510)],
    ...[text('kokoro_voice.style_dim'), u32(UINT32), u32(256)],
    // One tensor of 32-bit floats (type 0) at the start of the data.
    ...[text('voice.pack'), u32(3), u64(256), u64(1), u64(510), u32(0), u64(0)],
  ]);
  return Buffer.concat([header, Buffer.alloc((32 - (header.length % 32)) % 32)]);
}

async function fetchKokoroVoice(
  file: string,
  artifact: LocalModelArtifact,
  source: KokoroVoiceTensor,
  signal?: AbortSignal,
  progress?: (fraction: number) => void,
) {
  const existing = await fs.lstat(file).catch(() => null);
  if (existing?.isFile() && existing.nlink === 1 && existing.size === artifact.bytes) return;
  if (existing) await fs.unlink(file);
  const tensor = file + '.tensor';
  const { start, bytes } = KOKORO_TENSOR;
  const member = { ...source, start, compressedBytes: bytes };
  await fetchFile(tensor, { bytes }, source.archive, member, signal, progress);
  try {
    const voice = Buffer.concat([kokoroVoiceHeader(source.voice), await fs.readFile(tensor)]);
    if (createHash('sha256').update(voice).digest('hex') !== artifact.sha256) throw Error();
    const partial = file + '.partial';
    await fs.rm(partial, { force: true });
    await fs.writeFile(partial, voice, { flag: 'wx', mode: 0o600 });
    await fs.rename(partial, file);
  } finally {
    await fs.rm(tensor, { force: true });
  }
}

async function fetchMember(
  file: string,
  artifact: LocalModelArtifact,
  source: ArchiveMember,
  signal?: AbortSignal,
  progress?: (fraction: number) => void,
) {
  const existing = await fs.lstat(file).catch(() => null);
  if (existing?.isFile() && existing.nlink === 1 && existing.size === artifact.bytes) return;
  if (existing) await fs.unlink(file);
  const packed = file + '.deflate';
  await fetchFile(
    packed,
    { bytes: source.compressedBytes },
    source.archive,
    source,
    signal,
    progress,
  );
  const partial = file + '.partial';
  await fs.rm(partial, { force: true });
  let bytes = 0;
  const handle = await fs.open(partial, 'wx', 0o600);
  try {
    await pipeline(
      createReadStream(packed),
      createInflateRaw(),
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          // Bounded: a wrong stream must not fill the disk.
          callback(bytes > artifact.bytes ? Error() : null, chunk);
        },
      }),
      handle.createWriteStream(),
    );
    if (bytes !== artifact.bytes) throw Error();
    await fs.rename(partial, file);
  } catch (error) {
    await fs.rm(partial, { force: true });
    throw error;
  } finally {
    await handle.close().catch(() => undefined);
    // Finished or unusable either way; only an interrupted transfer is worth resuming.
    await fs.rm(packed, { force: true });
  }
}

async function fetchFile(
  file: string,
  artifact: Pick<LocalModelArtifact, 'bytes'>,
  source: string,
  member?: ArchiveMember,
  signal?: AbortSignal,
  progress?: (fraction: number) => void,
) {
  const existing = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing && (!existing.isFile() || existing.nlink !== 1 || existing.size > artifact.bytes))
    throw Error();
  let offset = existing?.size ?? 0;
  progress?.(offset / artifact.bytes);
  if (offset === artifact.bytes) return;
  signal?.throwIfAborted();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30 * 60_000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const start = member?.start ?? 0;
    const total = member?.archiveBytes ?? artifact.bytes;
    const last = start + artifact.bytes - 1;
    const response = await request(
      source,
      member ? `bytes=${start + offset}-${last}` : offset ? `bytes=${offset}-` : null,
      controller.signal,
    );
    if (
      !response.body ||
      (response.headers.get('content-encoding') &&
        !['identity'].includes(response.headers.get('content-encoding')!))
    )
      throw Error();
    if (response.status === 200 && !member) offset = 0;
    else if (
      response.status !== 206 ||
      response.headers.get('content-range') !== `bytes ${start + offset}-${last}/${total}`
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
        progress?.(offset / artifact.bytes);
      }
      if (offset !== artifact.bytes) throw Error();
    } finally {
      await handle.close();
    }
    return;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    controller.abort();
  }
}
