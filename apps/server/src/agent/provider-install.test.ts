import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installedLocalProviders } from './launcher-providers.js';
import { providerInstallCommand, providerInstallDirectories } from './provider-install.js';
import { detectBubblewrapSupport, prepareProviderSandbox } from './sandbox.js';

describe('provider installers', () => {
  it("uses only the vendors' own HTTPS addresses", () => {
    for (const provider of ['codex', 'claude', 'opencode', 'antigravity'] as const) {
      const posix = providerInstallCommand(provider, 'linux');
      expect(posix).toMatch(
        /^curl -fsSL https:\/\/(chatgpt\.com|claude\.ai|opencode\.ai|antigravity\.google)\/\S+ \| (ba)?sh$/,
      );
      expect(posix).not.toContain('sudo');
    }
    expect(providerInstallCommand('antigravity', 'win32')).toBe(
      'irm https://antigravity.google/cli/install.ps1 | iex',
    );
  });

  it('knows where the Windows installers put each CLI', () => {
    expect(providerInstallDirectories({ USERPROFILE: 'C:\\Users\\a' }, 'win32')).toEqual([
      'C:\\Users\\a\\.local\\bin',
      'C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin',
      'C:\\Users\\a\\AppData\\Local\\agy\\bin',
      'C:\\Users\\a\\AppData\\Roaming\\npm',
    ]);
    expect(providerInstallDirectories({}, 'win32')).toEqual([]);
  });
});

describe.skipIf(process.platform !== 'linux' || !detectBubblewrapSupport())(
  'installed providers on Linux',
  () => {
    let home: string;
    beforeEach(() => {
      home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-install-')));
    });
    afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

    it('finds a CLI in an install folder that is not on PATH', () => {
      const env = { PATH: '/nonexistent', HOME: home };
      expect(installedLocalProviders(env)).toEqual({});
      fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
      fs.writeFileSync(path.join(home, '.local/bin/agy'), '', { mode: 0o755 });
      expect(installedLocalProviders(env)).toEqual({
        antigravity: path.join(home, '.local/bin/agy'),
      });
    });

    it('gives Codex from its own installer the helper programs beside it', () => {
      const release = path.join(home, 'release');
      fs.mkdirSync(path.join(release, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(release, 'codex-package.json'), '{}');
      fs.writeFileSync(
        path.join(release, 'bin/codex'),
        '#!/bin/sh\n"$(dirname "$0")/codex-code-mode-host"\n',
        { mode: 0o755 },
      );
      fs.writeFileSync(path.join(release, 'bin/codex-code-mode-host'), '#!/bin/sh\necho ready\n', {
        mode: 0o755,
      });
      const link = path.join(home, 'codex');
      fs.symlinkSync(path.join(release, 'bin/codex'), link);
      const runtimeDir = path.join(home, 'runtime');
      const projectDir = path.join(home, 'project');
      fs.mkdirSync(runtimeDir);
      fs.mkdirSync(projectDir);
      const sandbox = prepareProviderSandbox({
        runtimeDir,
        projectDir,
        sessionId: 'session-1',
        provider: 'codex',
        projectSummary: {},
        shotsSummary: {},
        passProviderAuthEnv: false,
        osSandboxMode: 'required',
        allowLiveExecution: false,
      });
      try {
        const spec = sandbox.buildLaunchSpec(link, []);
        const output = execFileSync(spec.command, [...spec.args], {
          cwd: spec.cwd,
          env: spec.env,
          encoding: 'utf8',
        });
        expect(output).toBe('ready\n');
      } finally {
        sandbox.cleanup();
      }
    });
  },
);
