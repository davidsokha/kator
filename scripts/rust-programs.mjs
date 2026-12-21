import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256File } from './runtime-cache.mjs';

/** Where packaging keeps compiled helper programs, inside `build/runtime-deps/<target>`. */
export const RUST_PROGRAMS_DIR = 'programs';

/**
 * Identifies what a helper program is built from: every file of its crate, including Cargo.lock,
 * the pinned compiler and extra compiler flags. The crates use no files outside their folder.
 */
export function rustProgramInputs(crateDir, pin) {
  const files = fs
    .readdirSync(crateDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(crateDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .filter((file) => !file.startsWith('target/'))
    .sort()
    .map((file) => [file, sha256File(path.join(crateDir, file))]);
  const flags = [process.env.RUSTFLAGS, process.env.CARGO_ENCODED_RUSTFLAGS].map((f) => f ?? '');
  return createHash('sha256')
    .update(JSON.stringify([pin.toolchain, pin.binaryName, flags, files]))
    .digest('hex');
}

/** Returns a kept program with the same inputs and an intact file, or runs `build` and keeps it. */
export function reuseRustProgram({ crateDir, pin, programsDir, build }) {
  const inputs = rustProgramInputs(crateDir, pin);
  const program = path.join(programsDir, pin.binaryName);
  const record = `${program}.json`;
  try {
    const kept = JSON.parse(fs.readFileSync(record, 'utf8'));
    if (kept.inputs === inputs && kept.sha256 === sha256File(program)) {
      return { program, reused: true };
    }
  } catch {
    // Nothing usable was kept.
  }
  const built = build();
  fs.mkdirSync(programsDir, { recursive: true });
  fs.rmSync(record, { force: true });
  fs.copyFileSync(built, program);
  fs.writeFileSync(record, JSON.stringify({ inputs, sha256: sha256File(program) }));
  return { program, reused: false };
}
