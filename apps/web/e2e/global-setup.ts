import type { FullConfig } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSyntheticMedia } from './media.js';
import { REQUIRED_FONTS, runDir, sharedMediaDir } from './harness.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function requireTool(name: string): string {
  try {
    return execFileSync(name, ['-version'], { encoding: 'utf8' }).split('\n')[0] ?? name;
  } catch {
    throw new Error(`${name} is required for the browser regression suite and was not found`);
  }
}

function requireScreenshotFonts(): void {
  let fonts = '';
  try {
    fonts = execFileSync('fc-list', [':', 'family'], { encoding: 'utf8' });
  } catch {
    throw new Error('fc-list is required to verify the screenshot fonts');
  }
  for (const family of REQUIRED_FONTS) {
    if (!fonts.split('\n').some((line) => line.split(',').includes(family))) {
      throw new Error(
        `Font "${family}" is not installed. Screenshots pin it so they do not depend on system fallbacks (Debian/Ubuntu: fonts-dejavu-core).`,
      );
    }
  }
}

export default function globalSetup(config: FullConfig): void {
  const ffmpeg = requireTool('ffmpeg');
  requireTool('ffprobe');
  const smoke = config.metadata['interactionSmoke'] === true;
  if (!smoke) requireScreenshotFonts();

  // The launcher runs from the server's compiled output, like `pnpm kator`.
  execFileSync('pnpm', ['--filter', '@kator/server...', 'build'], {
    cwd: REPO_ROOT,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  const dir = runDir();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  generateSyntheticMedia(sharedMediaDir());

  fs.writeFileSync(
    path.join(dir, 'environment.json'),
    `${JSON.stringify(
      {
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        ffmpeg,
        fonts: smoke ? null : REQUIRED_FONTS,
      },
      null,
      2,
    )}\n`,
  );
}
