import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type RuntimeToolName = 'node' | 'git' | 'ffmpeg' | 'ffprobe';

/**
 * FFmpeg formats accepted from a chosen file: ones that hold their own media. FFmpeg picks a format
 * from the content, not the name, so without this a playlist renamed to `.mp4` would open other
 * files. Unlisted formats (`concat`, `hls`, `dash` and others) are refused before they are read.
 */
export const SELF_CONTAINED_FORMATS = [
  'mov',
  'matroska',
  'webm',
  'avi',
  'asf',
  'mpegts',
  'mpeg',
  'flv',
  'mp3',
  'wav',
  'w64',
  'aac',
  'flac',
  'ogg',
  'aiff',
  'caf',
  'amr',
  'image2',
  'jpeg_pipe',
  'png_pipe',
  'webp_pipe',
  'webp_anim',
  'apng',
  'gif',
  'bmp_pipe',
  'tiff_pipe',
].join(',');

export class RuntimeToolError extends Error {
  override readonly name = 'RuntimeToolError';
  readonly tool: RuntimeToolName;

  constructor(tool: RuntimeToolName, message: string) {
    super(message);
    this.tool = tool;
  }
}

export const WINDOWS_PROVIDER_SANDBOX_ENV = 'KATOR_WINDOWS_SANDBOX_BINARY';

const COMPONENT_FOLDER = /^[a-z0-9-]+-[0-9a-f]{64}$/;

/**
 * Resolves a path inside the runtime. The installer keeps third-party tools beside the runtime in
 * `kator-components/<name>-<digest>/` and maps each runtime path to its folder in the manifest
 * (docs/split-update-design.md). A runtime without that map keeps every file under its own root.
 */
export function runtimePath(runtimeRoot: string, ...segments: readonly string[]): string {
  const plain = path.join(runtimeRoot, ...segments);
  let components: unknown;
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(runtimeRoot, 'runtime-manifest.json'), 'utf8'),
    ) as { readonly components?: unknown };
    components = manifest.components;
  } catch {
    return plain;
  }
  if (!components || typeof components !== 'object') return plain;
  const map = components as Readonly<Record<string, unknown>>;
  for (let length = segments.length; length > 0; length -= 1) {
    const prefix = segments.slice(0, length).join('/');
    if (!Object.hasOwn(map, prefix)) continue;
    const folder = map[prefix];
    if (typeof folder !== 'string' || !COMPONENT_FOLDER.test(folder)) {
      throw new Error(`The runtime manifest has an invalid folder for ${prefix}`);
    }
    const root = path.join(path.dirname(path.resolve(runtimeRoot)), 'kator-components', folder);
    return path.join(root, ...segments.slice(length));
  }
  return plain;
}

/**
 * Locates the packaged or locally built `kator-htdemucs-worker` binary.
 * Packaged runtimes stage it in `workers/` alongside `kator-ppocrv6-worker` and the shared
 * ONNX Runtime library; source checkouts fall back to `tools/benchmarks/separation/htdemucs-rs`.
 */
export function resolveSeparationWorkerBinary(
  env: NodeJS.ProcessEnv = process.env,
  runtimeRoot: string = resolveRuntimeRoot(env),
  platform: NodeJS.Platform = process.platform,
): string | null {
  const binaryName = platform === 'win32' ? 'kator-htdemucs-worker.exe' : 'kator-htdemucs-worker';
  const candidates = [
    runtimePath(runtimeRoot, 'workers', binaryName),
    path.join(runtimeRoot, 'workers', 'separation', binaryName),
    path.join(
      runtimeRoot,
      'tools',
      'benchmarks',
      'separation',
      'htdemucs-rs',
      'target',
      'release',
      binaryName,
    ),
  ];
  return candidates.find(isExistingFile) ?? null;
}

/**
 * Locates the shared ONNX Runtime dynamic library staged for OCR in `workers/` so HTDemucs
 * reuses the exact same pinned library without duplicating it or loading an older system DLL.
 */
export function resolvePackagedOnnxRuntime(
  env: NodeJS.ProcessEnv = process.env,
  runtimeRoot: string = resolveRuntimeRoot(env),
  platform: NodeJS.Platform = process.platform,
): string | null {
  const override = env['ORT_DYLIB_PATH']?.trim();
  if (override && isExistingFile(override)) return path.resolve(override);
  const libName =
    platform === 'win32'
      ? 'onnxruntime.dll'
      : platform === 'darwin'
        ? 'libonnxruntime.dylib'
        : 'libonnxruntime.so';
  const candidates = [
    runtimePath(runtimeRoot, 'workers', libName),
    path.join(runtimeRoot, 'build', 'runtime', 'workers', libName),
  ];
  return candidates.find(isExistingFile) ?? null;
}

/**
 * Locates the Windows AppContainer launcher staged beside the runtime or built from the checkout.
 * Local signed-in providers on Windows fail closed without it.
 */
export function resolveWindowsProviderSandbox(
  env: NodeJS.ProcessEnv = process.env,
  runtimeRoot: string = resolveRuntimeRoot(env),
): string | null {
  const override = env[WINDOWS_PROVIDER_SANDBOX_ENV]?.trim();
  if (override) {
    if (!path.isAbsolute(override) || !isExistingFile(override)) {
      throw new RuntimeToolError(
        'node',
        `${WINDOWS_PROVIDER_SANDBOX_ENV} must name an existing absolute launcher executable`,
      );
    }
    return path.resolve(override);
  }
  const candidates = [
    path.join(runtimeRoot, 'provider-sandbox', 'kator-provider-sandbox.exe'),
    path.join(
      runtimeRoot,
      'tools',
      'windows-provider-sandbox',
      'target',
      'release',
      'kator-provider-sandbox.exe',
    ),
    path.join(
      runtimeRoot,
      'tools',
      'windows-provider-sandbox',
      'target',
      'debug',
      'kator-provider-sandbox.exe',
    ),
  ];
  return candidates.find(isExistingFile) ?? null;
}

const TOOL_ENV_OVERRIDES: Record<RuntimeToolName, string> = {
  node: 'KATOR_NODE_BINARY',
  git: 'KATOR_GIT_BINARY',
  ffmpeg: 'KATOR_FFMPEG_BINARY',
  ffprobe: 'KATOR_FFPROBE_BINARY',
};

function isExistingFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * The root of a staged production runtime or a source checkout. Both layouts keep the same
 * relative paths (`apps/server`, `apps/web`, `node_modules/@kator/*`), so bundled paths resolve
 * without using the caller's working directory.
 */
export function resolveRuntimeRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['KATOR_RUNTIME_ROOT']?.trim();
  if (configured) return path.resolve(configured);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
}

/**
 * A staged runtime contains a manifest at its root. Setting KATOR_PACKAGED_RUNTIME explicitly
 * overrides detection, which keeps tests and the Tauri supervisor from depending on the file.
 */
export function isPackagedRuntime(
  env: NodeJS.ProcessEnv = process.env,
  runtimeRoot: string = resolveRuntimeRoot(env),
): boolean {
  const flag = env['KATOR_PACKAGED_RUNTIME']?.trim();
  if (flag === '1') return true;
  if (flag === '0') return false;
  return fs.existsSync(path.join(runtimeRoot, 'runtime-manifest.json'));
}

/** The version of the app this runtime belongs to, such as `0.1.0-alpha.8`. */
export function appVersion(runtimeRoot: string = resolveRuntimeRoot()): string {
  const sources = [
    ['runtime-manifest.json', 'appVersion'],
    ['apps/desktop/src-tauri/tauri.conf.json', 'version'],
  ] as const;
  for (const [file, field] of sources) {
    try {
      const value = (
        JSON.parse(fs.readFileSync(path.join(runtimeRoot, file), 'utf8')) as Record<string, unknown>
      )[field];
      if (typeof value === 'string') return value;
    } catch {
      // A source checkout has no manifest, and an installed runtime has no desktop sources.
    }
  }
  return 'unknown';
}

/** Candidate locations for a bundled tool, in priority order. */
export function runtimeToolCandidates(
  runtimeRoot: string,
  tool: RuntimeToolName,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const executable = platform === 'win32' ? `${tool}.exe` : tool;
  if (tool === 'git') {
    return [
      runtimePath(runtimeRoot, 'git', 'cmd', executable),
      runtimePath(runtimeRoot, 'git', 'bin', executable),
      path.join(runtimeRoot, 'bin', executable),
    ];
  }
  if (tool === 'ffmpeg' || tool === 'ffprobe') {
    return [
      runtimePath(runtimeRoot, 'ffmpeg', 'bin', executable),
      path.join(runtimeRoot, 'bin', executable),
    ];
  }
  return [runtimePath(runtimeRoot, 'node', executable), path.join(runtimeRoot, 'bin', executable)];
}

/**
 * Resolves an external tool: explicit environment override, then bundled runtime layout, then
 * PATH only in a development checkout. A packaged runtime fails closed instead of silently using
 * a developer machine's Node, Git or FFmpeg installation.
 */
export function resolveRuntimeTool(
  tool: RuntimeToolName,
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly platform?: NodeJS.Platform;
    readonly runtimeRoot?: string;
    /** Test/development escape hatch; never used by the production launcher. */
    readonly allowPathFallback?: boolean;
  } = {},
): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const overrideName = TOOL_ENV_OVERRIDES[tool];
  const override = env[overrideName]?.trim();
  if (override) {
    if (!path.isAbsolute(override) || !isExistingFile(override)) {
      throw new RuntimeToolError(
        tool,
        `${overrideName} must name an existing absolute ${tool} executable`,
      );
    }
    return override;
  }

  const runtimeRoot = options.runtimeRoot ?? resolveRuntimeRoot(env);
  for (const candidate of runtimeToolCandidates(runtimeRoot, tool, platform)) {
    if (isExistingFile(candidate)) return path.resolve(candidate);
  }

  if (isPackagedRuntime(env, runtimeRoot) && options.allowPathFallback !== true) {
    throw new RuntimeToolError(
      tool,
      `The bundled ${tool} executable is missing from this Kator runtime`,
    );
  }
  return tool === 'node' ? process.execPath : tool;
}

/** Fails early when the packaged runtime cannot provide a required tool. */
export function assertRuntimeReady(env: NodeJS.ProcessEnv = process.env): void {
  if (!isPackagedRuntime(env)) return;
  for (const tool of ['git', 'ffmpeg', 'ffprobe'] as const) {
    resolveRuntimeTool(tool, { env });
  }
}
