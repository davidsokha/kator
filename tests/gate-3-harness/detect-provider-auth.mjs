import { spawnSync } from 'node:child_process';
import os from 'node:os';

// Query the CLI's supported status command, without reading its credential store
// or inheriting environment-based credentials, custom endpoints or shell hooks.
const env = { PATH: process.env.PATH, HOME: os.homedir(), LANG: 'C.UTF-8' };
for (const provider of ['codex', 'claude']) {
  const run = (args) =>
    spawnSync(provider, args, {
      cwd: os.tmpdir(),
      env,
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 16384,
    });
  const version = run(['--version']);
  if (version.status !== 0) {
    console.log(
      JSON.stringify({
        provider,
        installed: version.error?.code !== 'ENOENT',
        auth: 'unavailable',
      }),
    );
    continue;
  }
  const status = run(provider === 'codex' ? ['login', 'status'] : ['auth', 'status', '--json']);
  let auth = 'unknown';
  if (provider === 'codex') {
    const result = (status.stdout + status.stderr).trim();
    if (status.status === 0 && /^Logged in using ChatGPT$/m.test(result)) auth = 'subscription';
    else if (status.status === 0 && /^Logged in using an API key/m.test(result)) auth = 'api-key';
    else if (/^Not logged in$/im.test(result)) auth = 'signed-out';
  } else {
    try {
      const { loggedIn, authMethod, apiProvider } = JSON.parse(status.stdout);
      if (loggedIn === false) auth = 'signed-out';
      else if (status.status === 0 && loggedIn === true) {
        auth =
          authMethod === 'claude.ai' && apiProvider === 'firstParty' ? 'subscription' : 'other';
      }
    } catch {
      // A failed or unexpected status probe cannot establish subscription auth.
    }
  }
  console.log(
    JSON.stringify({
      provider,
      installed: true,
      version: version.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null,
      auth,
    }),
  );
}
