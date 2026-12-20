// Prepares the installer layout from build/runtime: the app in build/desktop/runtime and each
// third-party tool in build/desktop/kator-components. Desktop Dev keeps using build/runtime.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitRuntime } from './runtime-components.mjs';
import { resetStagingDirectory } from './runtime-staging.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(process.argv[2] ?? path.join(repoRoot, 'build', 'runtime'));
const outDir = path.resolve(process.argv[3] ?? path.join(repoRoot, 'build', 'desktop'));

resetStagingDirectory(outDir, repoRoot, `${process.platform}-${process.arch}`);
for (const folder of Object.values(splitRuntime(source, outDir))) console.log(`  ${folder}`);
console.log(`Prepared the installer layout at ${outDir}`);
