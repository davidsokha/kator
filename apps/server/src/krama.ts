import type { LocalModelPackage } from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';
import {
  isPackagedRuntime,
  resolvePackagedOnnxRuntime,
  resolveRuntimeRoot,
  runtimePath,
} from './runtime-tools.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KRAMA_ENCODER = 'f55495028b08e5656eb1500e751a6a201b0f81a0f281b942f4bb6f9c1491dcc0';

/** Model files the native worker reads; it verifies their digests itself before loading. */
const NATIVE_FILES = [
  'krama/encoder.int8.onnx',
  'krama/logmel_params.npz',
  'krama/config.json',
  'krama/vocab.json',
  'vad.onnx',
] as const;

function isFile(p: string) {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

/**
 * The native `kator-krama-worker` (packaged in `workers/` or built from
 * tools/benchmarks/khmer-asr/krama-rs) and the pinned ONNX Runtime library it loads.
 */
export function kramaNativeWorker(
  env: NodeJS.ProcessEnv = process.env,
): { readonly bin: string; readonly ortDylib: string } | null {
  const runtimeRoot = resolveRuntimeRoot(env);
  const exe = process.platform === 'win32' ? 'kator-krama-worker.exe' : 'kator-krama-worker';
  const bin = [
    runtimePath(runtimeRoot, 'workers', exe),
    path.join(
      runtimeRoot,
      'tools',
      'benchmarks',
      'khmer-asr',
      'krama-rs',
      'target',
      'release',
      exe,
    ),
  ].find(isFile);
  const ortDylib = resolvePackagedOnnxRuntime(env, runtimeRoot);
  return bin && ortDylib ? { bin, ortDylib } : null;
}

/** Research override: the Python preview, source checkouts only, with KATOR_KRAMA_HOME. */
function pythonPreviewConfigured() {
  return (
    !isPackagedRuntime() &&
    Boolean(process.env['KATOR_KRAMA_HOME']) &&
    path.isAbsolute(process.env['KATOR_KRAMA_PYTHON'] ?? '')
  );
}

export function kramaConfigured() {
  return !!kramaNativeWorker() || pythonPreviewConfigured();
}
export const kramaPackage: LocalModelPackage = {
  id: 'krama-km',
  capability: 'Khmer transcription',
  model: 'Krama INT8',
  runtime: 'ONNX Runtime (CPU)',
  description: 'Recognize Khmer speech with Silero VAD.',
  license: 'Apache-2.0 + MIT',
  licenseNote: 'Redistribution review pending',
  distribution: 'review-required',
  acceptance: 'pending',
  installable: true,
  artifacts: [
    {
      relativePath: 'krama/encoder.int8.onnx',
      sha256: 'f55495028b08e5656eb1500e751a6a201b0f81a0f281b942f4bb6f9c1491dcc0',
      bytes: 350731141,
    },
    {
      relativePath: 'krama/logmel_params.npz',
      sha256: '1451d9bd2fb54b0d9e09e1c28a1b1f1835c36bc057a595c1acb8022066f0fd95',
      bytes: 133384,
    },
    {
      relativePath: 'krama/config.json',
      sha256: 'da757cc6a2a0e682f497d51504833cc03e5ce57934b1f920c6b63e484ccb90cb',
      bytes: 1158,
    },
    {
      relativePath: 'krama/vocab.json',
      sha256: 'daf1d81048ab83c3f7eeb37a8b7015fecd9d1c7f5da908a185f8da80461174ca',
      bytes: 136474,
    },
    {
      relativePath: 'vad.onnx',
      sha256: 'f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31',
      bytes: 2204103,
    },
  ],
  totalBytes: 353206260,
};

/** Krama is offered as a managed download whenever the native worker can run it. */
export function managedKrama() {
  return !!kramaNativeWorker() && !process.env['KATOR_KRAMA_HOME'];
}

export async function resolveKrama(models: LocalModelManager) {
  if (!managedKrama()) return kramaPreview();
  if (!(await models.installedFile('krama-km', 'krama/encoder.int8.onnx'))) return null;
  return kramaPreview(models.directoryFor('krama-km'));
}

export type KramaRunner =
  | {
      readonly kind: 'native';
      readonly root: string;
      readonly encoder: string;
      readonly bin: string;
      readonly ortDylib: string;
    }
  | {
      readonly kind: 'python';
      readonly root: string;
      readonly encoder: string;
      readonly python: string;
      readonly script: string;
    };

/**
 * Resolves how Krama runs for a model root. KATOR_KRAMA_HOME selects the research Python
 * preview (source checkouts only); otherwise the managed install runs on the native worker.
 * Both values are trusted launch configuration, never project data.
 */
export function kramaPreview(managedRoot?: string): KramaRunner | null {
  if (pythonPreviewConfigured()) {
    const root = process.env['KATOR_KRAMA_HOME']!;
    const python = process.env['KATOR_KRAMA_PYTHON']!;
    const script = fileURLToPath(
      new URL('../../../tools/benchmarks/khmer-asr/worker.py', import.meta.url),
    );
    const files = [...NATIVE_FILES, 'krama/decoder.int8.onnx', 'krama/krama_onnx.py'].map((f) =>
      path.join(root, f),
    );
    if (!path.isAbsolute(root) || ![script, python, ...files].every(isFile)) return null;
    return { kind: 'python', root, python, script, encoder: path.join(root, NATIVE_FILES[0]) };
  }
  const native = kramaNativeWorker();
  if (!native || !managedRoot || !path.isAbsolute(managedRoot)) return null;
  if (!NATIVE_FILES.every((f) => isFile(path.join(managedRoot, f)))) return null;
  return {
    kind: 'native',
    root: managedRoot,
    encoder: path.join(managedRoot, NATIVE_FILES[0]),
    ...native,
  };
}
