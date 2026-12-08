#!/usr/bin/env node
/**
 * Opt-in Gate 2 probe runner. Runs outside the production pnpm workspace so
 * openfilm@0.5.4 is never added to root package.json or pnpm-lock.yaml prematurely.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ALLOW_INSTALL = process.argv.includes('--allow-install');

function main() {
  if (!ALLOW_INSTALL) {
    console.error(
      'Refusing to install openfilm@0.5.4 without explicit --allow-install flag.\n' +
        'This probe installs into a temporary OS directory outside the repository.',
    );
    process.exit(2);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-gate2-probe-'));
  const fixtureDir = path.join(workDir, 'fixtures');
  const probePkgDir = path.join(workDir, 'openfilm-sandbox');
  fs.mkdirSync(probePkgDir, { recursive: true });
  fs.writeFileSync(
    path.join(probePkgDir, 'package.json'),
    JSON.stringify({ name: 'kator-gate2-probe', private: true, type: 'module' }, null, 2),
  );

  try {
    console.log(`Generating synthetic fixtures in ${fixtureDir}...`);
    execFileSync(
      process.execPath,
      [path.join(__dirname, 'generate-fixtures.mjs'), '--quick', '--out-dir', fixtureDir],
      { stdio: 'inherit' },
    );

    console.log(`Installing isolated openfilm@0.5.4 in ${probePkgDir}...`);
    execFileSync('npm', ['install', '--no-save', 'openfilm@0.5.4'], {
      cwd: probePkgDir,
      stdio: 'inherit',
    });

    const checkScript = `
      import { chromium } from 'playwright-core';
      import * as engine from 'openfilm/engine';
      import fs from 'node:fs';
      import path from 'node:path';
      import { createHash } from 'node:crypto';

      const fixtureDir = ${JSON.stringify(fixtureDir)};
      console.log('OpenFilm ENGINE_CHROMIUM:', engine.ENGINE_CHROMIUM);
      const browser = await chromium.launch({ headless: true, args: engine.engineArgs(process.platform) });
      try {
        const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
        await page.goto('file://' + path.join(fixtureDir, 'title.html'));
        const times = [2.5, 0.0, 1.5, 2.5];
        const hashes = [];
        for (const t of times) {
          await page.evaluate((sec) => window.film.frame(sec), t);
          const buf = await page.screenshot();
          hashes.push({ t, sha256: createHash('sha256').update(buf).digest('hex') });
        }
        if (hashes[0].sha256 !== hashes[3].sha256) {
          throw new Error('Non-deterministic frame output for t=2.5');
        }
        console.log('Out-of-order frame determinism check passed:', hashes);
      } finally {
        await browser.close();
      }
    `;

    execFileSync(process.execPath, ['--input-type=module', '-e', checkScript], {
      cwd: probePkgDir,
      stdio: 'inherit',
    });

    execFileSync(
      process.execPath,
      [
        path.join(__dirname, 'verify-media.mjs'),
        '--manifest',
        path.join(fixtureDir, 'manifest.json'),
      ],
      { stdio: 'inherit' },
    );
    console.log('Isolated Gate 2 OpenFilm probe completed.');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main();
