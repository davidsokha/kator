// Packs the tools of build/desktop into the archives that the full installer carries and that
// releases publish. Archives are kept in build/tool-archives and used again while a tool is the same.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packTools } from './release-files.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = path.join(repoRoot, 'build/desktop');
const packed = await packTools({
  desktopDir,
  outDir: path.join(desktopDir, 'kator-tools'),
  cacheDir: path.join(repoRoot, 'build/tool-archives'),
});
for (const [folder, reused] of Object.entries(packed)) {
  console.log(`  ${reused ? 'reused' : 'packed'}  ${folder}`);
}
