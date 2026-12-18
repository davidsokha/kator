/**
 * Shared helpers for the native runtimes Kator builds from pinned source on Windows x64
 * (scripts/build-voxpocket-runtime.mjs, scripts/build-whisper-runtime.mjs): Visual Studio
 * discovery, app-local Visual C++ runtime DLLs, checksum-verified CMake/Ninja, and an isolated
 * startup check.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureVerifiedArchive, extractZip, findFile } from './runtime-download.mjs';

export function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    stdio: options.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    ...options,
  });
  if (result.status !== 0) {
    const detail = options.capture ? `\n${result.stdout ?? ''}${result.stderr ?? ''}` : '';
    throw new Error(
      `${command} ${commandArgs.join(' ')} failed (${String(result.status)})${detail}`,
    );
  }
  return result.stdout ?? '';
}

/** Windows' own bsdtar (zip, xz and zstd), never a POSIX tar that reads `E:` as a host name. */
export function systemTar() {
  return path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
}

export function findVcvars() {
  const vswhere = path.join(
    process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe',
  );
  if (fs.existsSync(vswhere)) {
    const installPath = run(
      vswhere,
      [
        '-latest',
        '-products',
        '*',
        '-requires',
        'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property',
        'installationPath',
      ],
      { capture: true },
    ).trim();
    const vcvars = path.join(installPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
    if (installPath && fs.existsSync(vcvars)) return vcvars;
  }
  throw new Error('Visual Studio 2022 with the C++ workload is required (vcvars64.bat not found).');
}

/** App-local Visual C++ runtime DLLs (Microsoft permits redistributing the VC\Redist files). */
export const VC_RUNTIME_DLLS = [
  'msvcp140.dll',
  'vcruntime140.dll',
  'vcruntime140_1.dll',
  'vcomp140.dll',
];

export function findVcRuntime(vcvars) {
  const redistDir = run(
    'cmd.exe',
    // Delayed expansion: %VAR% would expand before vcvars64 has set it.
    ['/d', '/v:on', '/s', '/c', `"call "${vcvars}" >nul && echo !VCToolsRedistDir!"`],
    { capture: true, windowsVerbatimArguments: true },
  )
    .trim()
    .split(/\r?\n/)
    .pop();
  const dlls = {};
  for (const dll of VC_RUNTIME_DLLS) {
    const found = redistDir
      ? findFile(path.join(redistDir, 'x64'), (name) => name.toLowerCase() === dll, 2, 0)
      : null;
    if (!found)
      throw new Error(
        `Visual Studio's redistributable ${dll} was not found under ${String(redistDir)}.`,
      );
    dlls[dll] = found;
  }
  return dlls;
}

export function msvcVersion(vcvars) {
  const match = /Version ([0-9.]+)/.exec(
    spawnSync('cmd.exe', ['/d', '/s', '/c', `"call "${vcvars}" >nul && cl"`], {
      encoding: 'utf8',
      windowsVerbatimArguments: true,
    }).stderr ?? '',
  );
  return match?.[1] ?? 'unknown';
}

/** Checksum-verified CMake and Ninja, extracted once under `toolsDir`. */
export async function prepareBuildTools(buildTools, downloadsDir, toolsDir) {
  const { cmake, ninja } = buildTools;
  const cmakeArchive = await ensureVerifiedArchive(cmake, downloadsDir, 'CMake', false);
  const ninjaArchive = await ensureVerifiedArchive(ninja, downloadsDir, 'Ninja', false);
  const cmakeDir = path.join(toolsDir, `cmake-${cmake.version}`);
  const ninjaDir = path.join(toolsDir, `ninja-${ninja.version}`);
  if (!fs.existsSync(cmakeDir) || !findFile(cmakeDir, (name) => name === 'cmake.exe', 3, 0)) {
    extractZip(cmakeArchive, cmakeDir);
  }
  if (!fs.existsSync(path.join(ninjaDir, 'ninja.exe'))) extractZip(ninjaArchive, ninjaDir);
  const cmakeExe = findFile(cmakeDir, (name) => name === 'cmake.exe', 3, 0);
  if (!cmakeExe) throw new Error('cmake.exe is missing from the verified CMake archive.');
  return { cmakeBin: path.dirname(cmakeExe), ninjaDir };
}

/**
 * Configures and builds one CMake target inside the Visual Studio environment and returns the
 * built executable. `extraPath` is prepended to PATH for build-time tools only.
 */
export function cmakeBuild({
  vcvars,
  cmakeBin,
  ninjaDir,
  sourceDir,
  buildDir,
  cmakeArgs,
  target,
  binaryName,
  jobs,
  scriptPath,
  extraPath = [],
}) {
  const quote = (value) => `"${value}"`;
  const configure = ['cmake', '-S', quote(sourceDir), '-B', quote(buildDir), ...cmakeArgs].join(
    ' ',
  );
  const script = [
    '@echo off',
    `call ${quote(vcvars)} >nul || exit /b 1`,
    `set "PATH=${[...extraPath, cmakeBin, ninjaDir].join(';')};%PATH%"`,
    `${configure} || exit /b 1`,
    `cmake --build ${quote(buildDir)} --target ${target} -j ${String(jobs)} || exit /b 1`,
  ].join('\r\n');
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, `${script}\r\n`);
  run('cmd.exe', ['/d', '/s', '/c', quote(scriptPath)], { windowsVerbatimArguments: true });
  const exe = findFile(buildDir, (name) => name === binaryName, 4, 0);
  if (!exe) throw new Error(`The build in ${buildDir} did not produce ${binaryName}.`);
  return exe;
}

/**
 * Runs `exe args` with a System32-only PATH, so the staged files must be self-sufficient, and
 * requires every `expected` string in its output.
 */
export function isolatedStartupCheck(exe, args, expected) {
  const isolatedPath = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32');
  const result = spawnSync(exe, args, {
    encoding: 'utf8',
    env: { SystemRoot: process.env['SystemRoot'], PATH: isolatedPath },
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (!expected.every((text) => output.includes(text))) {
    throw new Error(
      `${exe} did not start with only its staged files (status ${String(result.status)}): ${output.slice(0, 400)}`,
    );
  }
}

/** Copies the license block of a single-header library verbatim into a notice file. */
export function writeHeaderLicense(headerPath, startMarker, endMarker, destination, label) {
  const header = fs.readFileSync(headerPath, 'utf8');
  const start = header.lastIndexOf(startMarker);
  const end = header.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error(`Could not find the license block in ${headerPath}.`);
  fs.writeFileSync(
    destination,
    `${label}, license block copied verbatim:\n\n${header.slice(start, end).trimEnd()}\n`,
  );
}
