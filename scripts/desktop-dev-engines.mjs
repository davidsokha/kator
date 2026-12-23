import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { findPreparedVoxpocket, findPreparedWhisper, sha256File } from './runtime-cache.mjs';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

const target = 'win32-x64';
const pins = RUNTIME_TARGETS[target];
const engines = [
  ['whisper', pins.whisperRuntime, findPreparedWhisper, 'KATOR_WHISPER_CLI_BINARY', []],
  [
    'voxpocket',
    pins.voxpocketRuntime,
    findPreparedVoxpocket,
    'KATOR_VOXPOCKET_BINARY',
    ['--without-cuda'],
  ],
];

export function publishEngine(destination, prepared) {
  if (fs.existsSync(destination))
    throw new Error(
      'Existing engine folder is incomplete. Run pnpm package:runtime with Kator closed.',
    );
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const staging = fs.mkdtempSync(destination + '-staging-');
  try {
    for (const [file, digest] of Object.entries(prepared.metadata.files)) {
      const output = path.join(staging, file);
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.copyFileSync(path.join(prepared.cacheDir, file), output);
      if (sha256File(output) !== digest) throw new Error('Engine copy failed verification.');
    }
    fs.renameSync(staging, destination);
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw err;
  }
}

export async function prepareDevEngines(root, runtime) {
  for (const [name, pin, find, override, args] of engines) {
    const destination = path.join(runtime, 'workers', name);
    if (process.env[override] || fs.existsSync(path.join(destination, 'cpu', pin.binaryName)))
      continue;
    try {
      const lookup = () => find(path.join(root, 'build', 'runtime-deps', target), { target, pin });
      let prepared = lookup();
      if (!prepared) {
        console.log(
          '[desktop:dev] Downloading pinned tools and building ' + name + ' in the background…',
        );
        const build = spawn(process.execPath, ['scripts/build-' + name + '-runtime.mjs', ...args], {
          cwd: root,
          stdio: 'inherit',
        });
        const [code] = await once(build, 'exit');
        if (code === 0) prepared = lookup();
      }
      if (!prepared) throw new Error('Check Visual Studio C++ tools and run pnpm runtime:' + name);
      publishEngine(destination, prepared);
      console.log('[desktop:dev] ' + name + ' ready. Select Retry in the editor.');
    } catch (error) {
      console.error('[desktop:dev] ' + name + ' unavailable:', error.message);
    }
  }
}
