import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import {
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
} from './index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createProject(projectId = 'proj.dot', initialRevision = 'rev-0001') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-srv-bugs-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'Proj.kator');
  const runtimeDir = path.join(root, 'runtime');
  const originalsDir = path.join(root, 'originals');
  fs.mkdirSync(originalsDir, { recursive: true });

  const mediaPath = path.join(originalsDir, 'clip-01.mp4');
  const mediaBuf = Buffer.from('synthetic-media-01');
  fs.writeFileSync(mediaPath, mediaBuf);

  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId,
    name: 'Server Bug Fixes',
    defaultTimebase: { rateNumerator: 24, rateDenominator: 1 },
    activeRevision: initialRevision,
    locks: [],
    assets: [
      {
        assetId: 'asset-01',
        aliasPath: 'assets/originals/clip-01.mp4',
        locator: mediaPath,
        sha256: sha256Hex(mediaBuf),
        duration: createRationalTime('120', 24, 1),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
    ],
  };

  const initialFilmHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="v1">
  <video id="clip-01" src="assets/originals/clip-01.mp4#t=0,5" at="0"></video>
</section>
<section id="t1">
</section>
</body>
</html>
`;

  const manager = ProjectManager.initialize({
    projectDir,
    runtimeDir,
    metadata,
    initialFilmHtml,
  });
  return { root, projectDir, runtimeDir, manager };
}

describe('@kator/server bug regressions', () => {
  it('restores and cleans up shots/ template files across checkpoint restore and rollback recovery', async () => {
    const { projectDir, manager } = createProject('proj-shots');

    await manager.applyHumanEdit({
      projectId: 'proj-shots',
      baseRevision: 'rev-0001',
      requestId: 'req-tpl-1',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'title-01',
          trackId: 't1',
          at: createRationalTime('0', 24, 1),
          duration: createRationalTime('48', 24, 1),
          templateId: 'editorial_title',
          version: 1,
          props: { text: 'Rev 2 Title' },
        },
      ],
    });
    const shotPath = path.join(projectDir, 'shots', 'title-01.html');
    expect(fs.existsSync(shotPath)).toBe(true);

    // Restore back to rev-0001 (which had no shots/title-01.html)
    const restored = await manager.restoreCheckpoint('rev-0001', 'req-restore-1');
    expect(restored.revisionId).toBe('rev-0003');
    expect(fs.existsSync(shotPath)).toBe(false);

    // Simulate a crash after filesystem write before Git commit when creating a template
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-shots',
          baseRevision: 'rev-0003',
          requestId: 'req-tpl-crash',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'title-02',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('48', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Crash Title' },
            },
          ],
        },
        'after_rename_before_git',
      ),
    ).rejects.toThrow();
    const crashedShotPath = path.join(projectDir, 'shots', 'title-02.html');
    expect(fs.existsSync(crashedShotPath)).toBe(true);

    await manager.reconcileRecovery('rollback');
    expect(fs.existsSync(crashedShotPath)).toBe(false);
    manager.close();
  });

  it('keeps global and repository Git hooks out of checkpoints', async () => {
    const { root, projectDir, manager } = createProject('proj-hooks');
    const hooks = path.join(root, 'hooks');
    const failingHook = '#!/bin/sh\nexit 1\n';
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, 'pre-commit'), failingHook, { mode: 0o755 });
    fs.mkdirSync(path.join(projectDir, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, '.git', 'hooks', 'commit-msg'), failingHook, {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(root, '.gitconfig'),
      `[core]\n\thooksPath = ${hooks.replaceAll('\\', '/')}\n`,
    );
    const home = process.env['HOME'];
    process.env['HOME'] = root;
    try {
      const restored = await manager.restoreCheckpoint('rev-0001', 'req-hooks');
      expect(restored.revisionId).toBe('rev-0002');
    } finally {
      if (home === undefined) delete process.env['HOME'];
      else process.env['HOME'] = home;
      manager.close();
    }
  });

  it('escapes projectId dots in route matching and increments non-rev-NNNN revisions cleanly', async () => {
    const { manager } = createProject('proj.dot', 'custom-init');
    const r1 = await manager.applyHumanEdit({
      projectId: 'proj.dot',
      baseRevision: 'custom-init',
      requestId: 'req-c1',
      actor: 'human',
      commands: [
        {
          kind: 'trim',
          clipId: 'clip-01',
          sourceIn: createRationalTime('0', 24, 1),
          sourceOut: createRationalTime('72', 24, 1),
        },
      ],
    });
    expect(r1.revisionId).toBe('custom-init-2');

    const r2 = await manager.applyHumanEdit({
      projectId: 'proj.dot',
      baseRevision: 'custom-init-2',
      requestId: 'req-c2',
      actor: 'human',
      commands: [
        {
          kind: 'trim',
          clipId: 'clip-01',
          sourceIn: createRationalTime('0', 24, 1),
          sourceOut: createRationalTime('48', 24, 1),
        },
      ],
    });
    expect(r2.revisionId).toBe('custom-init-3');

    const sessionManager = new SessionManager(manager, {
      adapters: [],
      policy: { allowLiveExecution: false },
    });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, { projectManager: manager, sessionManager });
    try {
      const headers = { authorization: `Bearer ${config.capabilityToken}` };
      const exactRes = await fetch(`${server.url}/api/projects/proj.dot`, { headers });
      expect(exactRes.status).toBe(200);

      // Previously `.` in `proj.dot` matched `projXdot` via unescaped RegExp.
      const wildcardAttempt = await fetch(`${server.url}/api/projects/projXdot`, { headers });
      expect(wildcardAttempt.status).toBe(404);

      const encodedCheckpointRes = await fetch(
        `${server.url}/api/projects/proj.dot/checkpoints/${encodeURIComponent('custom-init-2')}/restore`,
        {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({ requestId: 'req-rest-enc' }),
        },
      );
      expect(encodedCheckpointRes.status).toBe(200);
    } finally {
      await server.close();
      manager.close();
    }
  });

  it('rolls back disk, shots, and Git HEAD to the baseline revision after an after_git_before_journal_commit crash', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-git');
    const baselineHtml = manager.readState().filmHtml;

    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-git',
          baseRevision: 'rev-0001',
          requestId: 'req-rb-crash',
          actor: 'human',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 24, 1),
              sourceOut: createRationalTime('48', 24, 1),
            },
            {
              kind: 'applyTemplate',
              clipId: 'title-01',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('48', 24, 1),
              templateId: 'editorial_title',
              version: 1,
              props: { text: 'Interrupted Title' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);
    manager.close();

    const commitCountBefore = execFileSync('git', ['rev-list', '--count', 'HEAD'], {
      cwd: projectDir,
      encoding: 'utf8',
    }).trim();
    expect(commitCountBefore).toBe('2');

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      expect(reopened.unreconciledJournals).toHaveLength(1);
      const rec = await reopened.manager.reconcileRecovery('rollback');
      expect(rec).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0001',
        strategy: 'rollback',
      });

      const stateAfter = reopened.manager.readState();
      expect(stateAfter.metadata.activeRevision).toBe('rev-0001');
      expect(stateAfter.filmHtml).toBe(baselineHtml);
      expect(stateAfter.document.tracks.find((t) => t.id === 'v1')?.clips[0]?.sourceOut).toEqual(
        createRationalTime('120', 24, 1),
      );
      expect(fs.existsSync(path.join(projectDir, 'shots', 'title-01.html'))).toBe(false);
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-git')).toHaveLength(0);

      const gitStatus = execFileSync('git', ['status', '--porcelain'], {
        cwd: projectDir,
        encoding: 'utf8',
      }).trim();
      expect(gitStatus).toBe('');

      // Git history is preserved non-destructively with a rollback commit on top.
      const commitCountAfter = execFileSync('git', ['rev-list', '--count', 'HEAD'], {
        cwd: projectDir,
        encoding: 'utf8',
      }).trim();
      expect(Number(commitCountAfter)).toBeGreaterThan(Number(commitCountBefore));

      const nextEdit = await reopened.manager.applyHumanEdit({
        projectId: 'proj-rb-git',
        baseRevision: 'rev-0001',
        requestId: 'req-rb-next',
        actor: 'human',
        commands: [
          {
            kind: 'trim',
            clipId: 'clip-01',
            sourceIn: createRationalTime('0', 24, 1),
            sourceOut: createRationalTime('72', 24, 1),
          },
        ],
      });
      expect(nextEdit.revisionId).toBe('rev-0002');
      expect(nextEdit.checkpoint.parentRevisionId).toBe('rev-0001');
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).not.toBeNull();
    } finally {
      reopened.manager.close();
    }
  });

  it('rolls back cleanly from the baseline checkpoint commit when the backup snapshot is missing', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-nobackup');
    const baselineHtml = manager.readState().filmHtml;

    // Seed an existing tracked shot in rev-0001 so rollback also covers tracked-shot restoration.
    await manager.applyHumanEdit({
      projectId: 'proj-rb-nobackup',
      baseRevision: 'rev-0001',
      requestId: 'req-seed-shot',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'seed-01',
          trackId: 't1',
          at: createRationalTime('0', 24, 1),
          duration: createRationalTime('48', 24, 1),
          templateId: 'editorial_title',
          version: 1,
          props: { text: 'Baseline Title' },
        },
      ],
    });
    const rev2Html = manager.readState().filmHtml;
    expect(rev2Html).not.toBe(baselineHtml);

    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-nobackup',
          baseRevision: 'rev-0002',
          requestId: 'req-rb-nobackup-crash',
          actor: 'human',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 24, 1),
              sourceOut: createRationalTime('48', 24, 1),
            },
            {
              kind: 'applyTemplate',
              clipId: 'extra-02',
              trackId: 't1',
              at: createRationalTime('48', 24, 1),
              duration: createRationalTime('24', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Extra Interrupted' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);

    fs.rmSync(path.join(runtimeDir, 'snapshots'), { recursive: true, force: true });
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      const rec = await reopened.manager.reconcileRecovery('rollback');
      expect(rec).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0002',
        strategy: 'rollback',
      });
      expect(reopened.manager.readState().filmHtml).toBe(rev2Html);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'seed-01.html'))).toBe(true);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'extra-02.html'))).toBe(false);
      expect(reopened.manager.store.getCheckpointByRevision('rev-0003')).toBeNull();
      const gitStatus = execFileSync('git', ['status', '--porcelain'], {
        cwd: projectDir,
        encoding: 'utf8',
      }).trim();
      expect(gitStatus).toBe('');
    } finally {
      reopened.manager.close();
    }
  });

  it('removes untracked shot files on rollback after after_rename_before_git when backup snapshot is missing', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-untracked');
    const baselineHtml = manager.readState().filmHtml;

    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-untracked',
          baseRevision: 'rev-0001',
          requestId: 'req-rb-untracked',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'untracked-01',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('48', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Untracked Interrupted' },
            },
          ],
        },
        'after_rename_before_git',
      ),
    ).rejects.toThrow(/Simulated crash after filesystem rename/);

    expect(fs.existsSync(path.join(projectDir, 'shots', 'untracked-01.html'))).toBe(true);
    fs.rmSync(path.join(runtimeDir, 'snapshots'), { recursive: true, force: true });
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      const rec = await reopened.manager.reconcileRecovery('rollback');
      expect(rec).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0001',
        strategy: 'rollback',
      });
      expect(reopened.manager.readState().filmHtml).toBe(baselineHtml);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'untracked-01.html'))).toBe(false);
      const gitStatus = execFileSync('git', ['status', '--porcelain'], {
        cwd: projectDir,
        encoding: 'utf8',
      }).trim();
      expect(gitStatus).toBe('');
    } finally {
      reopened.manager.close();
    }
  });
});
