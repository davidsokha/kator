import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RuntimeToolError,
  assertRuntimeReady,
  isPackagedRuntime,
  resolvePackagedOnnxRuntime,
  resolveRuntimeRoot,
  resolveRuntimeTool,
  resolveSeparationWorkerBinary,
  resolveWindowsProviderSandbox,
  runtimePath,
  runtimeToolCandidates,
  WINDOWS_PROVIDER_SANDBOX_ENV,
} from './runtime-tools.js';

const scratchDirs: string[] = [];

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-runtime-tools-'));
  scratchDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (scratchDirs.length > 0) {
    const dir = scratchDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function touch(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, '');
}

describe('runtime tool resolution', () => {
  it('uses KATOR_RUNTIME_ROOT when configured, otherwise the module workspace root', () => {
    const root = scratch();
    expect(resolveRuntimeRoot({ KATOR_RUNTIME_ROOT: root })).toBe(path.resolve(root));
    expect(resolveRuntimeRoot({})).toBeTruthy();
  });

  it('reserves bundled paths for Git, media tools and Node', () => {
    const root = scratch();
    expect(runtimeToolCandidates(root, 'git', 'win32')).toEqual([
      path.join(root, 'git', 'cmd', 'git.exe'),
      path.join(root, 'git', 'bin', 'git.exe'),
      path.join(root, 'bin', 'git.exe'),
    ]);
    expect(runtimeToolCandidates(root, 'ffmpeg', 'linux')).toEqual([
      path.join(root, 'ffmpeg', 'bin', 'ffmpeg'),
      path.join(root, 'bin', 'ffmpeg'),
    ]);
    expect(runtimeToolCandidates(root, 'node', 'win32')).toEqual([
      path.join(root, 'node', 'node.exe'),
      path.join(root, 'bin', 'node.exe'),
    ]);
  });

  it('uses bundled tools in a staged runtime and fails closed when one is missing', () => {
    const root = scratch();
    const git = path.join(root, 'git', 'cmd', 'git.exe');
    const ffmpeg = path.join(root, 'ffmpeg', 'bin', 'ffmpeg.exe');
    const ffprobe = path.join(root, 'ffmpeg', 'bin', 'ffprobe.exe');
    const node = path.join(root, 'node', 'node.exe');
    touch(git);
    touch(ffmpeg);
    touch(ffprobe);
    touch(node);
    const hostGit = path.join(root, 'git', 'cmd', process.platform === 'win32' ? 'git.exe' : 'git');
    if (hostGit !== git) touch(hostGit);
    const hostFfmpeg = path.join(
      root,
      'ffmpeg',
      'bin',
      process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
    );
    const hostFfprobe = path.join(
      root,
      'ffmpeg',
      'bin',
      process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe',
    );
    if (hostFfmpeg !== ffmpeg) touch(hostFfmpeg);
    if (hostFfprobe !== ffprobe) touch(hostFfprobe);
    const packagedEnv = { KATOR_PACKAGED_RUNTIME: '1', KATOR_RUNTIME_ROOT: root };
    expect(
      resolveRuntimeTool('git', { env: packagedEnv, runtimeRoot: root, platform: 'win32' }),
    ).toBe(path.resolve(git));
    expect(
      resolveRuntimeTool('ffmpeg', { env: packagedEnv, runtimeRoot: root, platform: 'win32' }),
    ).toBe(path.resolve(ffmpeg));
    expect(
      resolveRuntimeTool('node', { env: packagedEnv, runtimeRoot: root, platform: 'win32' }),
    ).toBe(path.resolve(node));
    expect(
      resolveRuntimeTool('ffprobe', { env: packagedEnv, runtimeRoot: root, platform: 'win32' }),
    ).toBe(path.resolve(ffprobe));
    expect(() => assertRuntimeReady(packagedEnv)).not.toThrow();
    fs.rmSync(ffprobe);
    if (hostFfprobe !== ffprobe) fs.rmSync(hostFfprobe);
    expect(() => assertRuntimeReady(packagedEnv)).toThrow(RuntimeToolError);
  });

  it('detects a packaged runtime from its manifest and keeps PATH fallback for development', () => {
    const root = scratch();
    fs.writeFileSync(path.join(root, 'runtime-manifest.json'), '{}\n');
    expect(isPackagedRuntime({}, root)).toBe(true);
    expect(isPackagedRuntime({ KATOR_PACKAGED_RUNTIME: '0' }, root)).toBe(false);
    expect(() => resolveRuntimeTool('git', { env: {}, runtimeRoot: root })).toThrow(
      /bundled git executable is missing/,
    );

    const developmentRoot = scratch();
    expect(resolveRuntimeTool('git', { env: {}, runtimeRoot: developmentRoot })).toBe('git');
    expect(resolveRuntimeTool('node', { env: {}, runtimeRoot: developmentRoot })).toBe(
      process.execPath,
    );
  });

  it('locates the Windows provider sandbox helper in a packaged runtime or checkout', () => {
    const packaged = scratch();
    const staged = path.join(packaged, 'provider-sandbox', 'kator-provider-sandbox.exe');
    touch(staged);
    expect(resolveWindowsProviderSandbox({}, packaged)).toBe(path.resolve(staged));

    const checkout = scratch();
    const built = path.join(
      checkout,
      'tools',
      'windows-provider-sandbox',
      'target',
      'release',
      'kator-provider-sandbox.exe',
    );
    touch(built);
    expect(resolveWindowsProviderSandbox({}, checkout)).toBe(path.resolve(built));

    const override = path.join(checkout, 'custom-helper.exe');
    touch(override);
    expect(
      resolveWindowsProviderSandbox({ [WINDOWS_PROVIDER_SANDBOX_ENV]: override }, packaged),
    ).toBe(path.resolve(override));
    expect(() =>
      resolveWindowsProviderSandbox(
        { [WINDOWS_PROVIDER_SANDBOX_ENV]: path.join(checkout, 'missing.exe') },
        packaged,
      ),
    ).toThrow(RuntimeToolError);
    expect(resolveWindowsProviderSandbox({}, scratch())).toBeNull();
  });

  it('validates explicit absolute tool overrides', () => {
    const root = scratch();
    const override = path.join(root, 'portable-git');
    touch(override);
    expect(
      resolveRuntimeTool('git', {
        env: { KATOR_GIT_BINARY: override },
        runtimeRoot: root,
      }),
    ).toBe(path.resolve(override));
    expect(() =>
      resolveRuntimeTool('git', {
        env: { KATOR_GIT_BINARY: 'relative/git' },
        runtimeRoot: root,
      }),
    ).toThrow(/absolute git executable/);
    expect(() =>
      resolveRuntimeTool('git', {
        env: { KATOR_GIT_BINARY: path.join(root, 'missing-git') },
        runtimeRoot: root,
      }),
    ).toThrow(/existing absolute git executable/);
  });

  it('finds tools in the component folders named by an installed runtime manifest', () => {
    const install = scratch();
    const root = path.join(install, 'runtime');
    const folder = (name: string) => `${name}-${'0f'.repeat(32)}`;
    const component = (name: string, ...file: string[]) =>
      path.join(install, 'kator-components', folder(name), ...file);
    const manifest = path.join(root, 'runtime-manifest.json');
    touch(manifest);
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        components: {
          git: folder('git'),
          workers: folder('workers-onnx'),
          'workers/whisper': folder('workers-whisper'),
        },
      }),
    );
    touch(component('git', 'cmd', 'git.exe'));
    touch(component('workers-onnx', 'kator-htdemucs-worker.exe'));

    expect(resolveRuntimeTool('git', { env: {}, platform: 'win32', runtimeRoot: root })).toBe(
      component('git', 'cmd', 'git.exe'),
    );
    expect(resolveSeparationWorkerBinary({}, root, 'win32')).toBe(
      component('workers-onnx', 'kator-htdemucs-worker.exe'),
    );
    expect(runtimePath(root, 'workers', 'whisper', 'cpu')).toBe(
      component('workers-whisper', 'cpu'),
    );
    expect(runtimePath(root, 'apps', 'server')).toBe(path.join(root, 'apps', 'server'));

    // A missing component must not fall back to a tool on PATH.
    fs.rmSync(component('git'), { recursive: true });
    expect(() =>
      resolveRuntimeTool('git', { env: {}, platform: 'win32', runtimeRoot: root }),
    ).toThrow(/bundled git executable is missing/);

    fs.writeFileSync(manifest, JSON.stringify({ components: { git: '../../evil' } }));
    expect(() => runtimePath(root, 'git', 'cmd')).toThrow(/invalid folder for git/);
  });

  it('resolves packaged HTDemucs worker and shared OCR ONNX Runtime library', () => {
    const packaged = scratch();
    const stagedWorker = path.join(packaged, 'workers', 'kator-htdemucs-worker.exe');
    const sharedOrt = path.join(packaged, 'workers', 'onnxruntime.dll');
    touch(stagedWorker);
    touch(sharedOrt);

    expect(resolveSeparationWorkerBinary({}, packaged, 'win32')).toBe(stagedWorker);
    expect(resolvePackagedOnnxRuntime({}, packaged, 'win32')).toBe(sharedOrt);

    const checkout = scratch();
    const devWorker = path.join(
      checkout,
      'tools',
      'benchmarks',
      'separation',
      'htdemucs-rs',
      'target',
      'release',
      'kator-htdemucs-worker',
    );
    const linuxOrt = path.join(checkout, 'workers', 'libonnxruntime.so');
    touch(devWorker);
    touch(linuxOrt);

    expect(resolveSeparationWorkerBinary({}, checkout, 'linux')).toBe(devWorker);
    expect(resolvePackagedOnnxRuntime({}, checkout, 'linux')).toBe(linuxOrt);
    expect(resolveSeparationWorkerBinary({}, scratch(), 'win32')).toBeNull();
    expect(resolvePackagedOnnxRuntime({}, scratch(), 'win32')).toBeNull();
  });
});
