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

  it('isolates the rollback commit from unrelated staged files and preserves unrelated worktree files including under shots/', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-isolated');
    const baselineHtml = manager.readState().filmHtml;

    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-isolated',
          baseRevision: 'rev-0001',
          requestId: 'req-rb-isolated',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'owned-01',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('48', 24, 1),
              templateId: 'editorial_title',
              version: 1,
              props: { text: 'Owned Interrupted' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);
    manager.close();

    // Create unrelated staged and unstaged files, including inside shots/.
    fs.writeFileSync(path.join(projectDir, 'unrelated-staged.txt'), 'staged-keep\n');
    fs.writeFileSync(path.join(projectDir, 'unrelated-worktree.txt'), 'worktree-keep\n');
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'user-shot-note\n');
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-staged.txt'), 'user-shot-staged\n');
    execFileSync('git', ['add', 'unrelated-staged.txt', 'shots/user-staged.txt'], {
      cwd: projectDir,
    });

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      const rec = await reopened.manager.reconcileRecovery('rollback');
      expect(rec).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0001',
        strategy: 'rollback',
      });
      expect(reopened.manager.readState().filmHtml).toBe(baselineHtml);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'owned-01.html'))).toBe(false);

      // Unrelated files stayed untouched in both worktree and Git index.
      expect(fs.readFileSync(path.join(projectDir, 'unrelated-worktree.txt'), 'utf8')).toBe(
        'worktree-keep\n',
      );
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
        'user-shot-note\n',
      );
      const cachedFiles = execFileSync('git', ['diff', '--cached', '--name-only'], {
        cwd: projectDir,
        encoding: 'utf8',
      })
        .trim()
        .split('\n')
        .sort();
      expect(cachedFiles).toEqual(['shots/user-staged.txt', 'unrelated-staged.txt']);

      const committedInRollback = execFileSync(
        'git',
        ['show', '--pretty=format:', '--name-only', 'HEAD'],
        { cwd: projectDir, encoding: 'utf8' },
      )
        .trim()
        .split('\n')
        .filter(Boolean);
      expect(committedInRollback).not.toContain('unrelated-staged.txt');
      expect(committedInRollback).not.toContain('shots/user-staged.txt');
      expect(committedInRollback).not.toContain('shots/user-note.txt');
      expect(committedInRollback).not.toContain('unrelated-worktree.txt');
      expect(committedInRollback).toContain('shots/owned-01.html');
    } finally {
      reopened.manager.close();
    }
  });

  it('fails closed before mutation when baseline checkpoint and usable backup are both missing', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-failclosed');
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-failclosed',
          baseRevision: 'rev-0001',
          requestId: 'req-rb-failclosed',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'advanced-01',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('48', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Advanced HEAD' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);

    const advancedHtml = manager.readState().filmHtml;
    const advancedMeta = fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8');
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: projectDir,
      encoding: 'utf8',
    }).trim();
    const stagingDir = path.join(runtimeDir, 'staging');
    const stagingBefore = fs.readdirSync(stagingDir);

    // Corrupt baseline checkpoint SHA to a nonexistent commit and remove backup snapshot.
    const db = (
      manager.store as unknown as {
        db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
      }
    ).db;
    db.prepare('UPDATE checkpoints SET git_commit_sha = ? WHERE revision_id = ?').run(
      '0'.repeat(40),
      'rev-0001',
    );
    fs.rmSync(path.join(runtimeDir, 'snapshots'), { recursive: true, force: true });
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      // Nothing mutated on disk, Git HEAD, staging, or journal.
      expect(reopened.manager.readState().filmHtml).toBe(advancedHtml);
      expect(fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8')).toBe(advancedMeta);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'advanced-01.html'))).toBe(true);
      expect(
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectDir, encoding: 'utf8' }).trim(),
      ).toBe(headBefore);
      expect(fs.readdirSync(stagingDir)).toEqual(stagingBefore);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-failclosed')).toHaveLength(1);
    } finally {
      reopened.manager.close();
    }
  });

  it('restores all tracked shots from the authoritative checkpoint even when the backup snapshot has partial shots', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-partial-shots');
    await manager.applyHumanEdit({
      projectId: 'proj-rb-partial-shots',
      baseRevision: 'rev-0001',
      requestId: 'req-seed-two-shots',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'keep-01',
          trackId: 't1',
          at: createRationalTime('0', 24, 1),
          duration: createRationalTime('24', 24, 1),
          templateId: 'editorial_title',
          version: 1,
          props: { text: 'Keep One' },
        },
        {
          kind: 'applyTemplate',
          clipId: 'keep-02',
          trackId: 't1',
          at: createRationalTime('24', 24, 1),
          duration: createRationalTime('24', 24, 1),
          templateId: 'callout',
          version: 1,
          props: { text: 'Keep Two' },
        },
      ],
    });
    const keepTwoOriginal = fs.readFileSync(path.join(projectDir, 'shots', 'keep-02.html'), 'utf8');

    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-partial-shots',
          baseRevision: 'rev-0002',
          requestId: 'req-partial-crash',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'extra-03',
              trackId: 't1',
              at: createRationalTime('48', 24, 1),
              duration: createRationalTime('24', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Interrupted Extra' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);

    // Simulate a partial backup snapshot missing keep-02.html.
    const snapshotsDir = path.join(runtimeDir, 'snapshots');
    for (const entry of fs.readdirSync(snapshotsDir)) {
      fs.rmSync(path.join(snapshotsDir, entry, 'shots', 'keep-02.html'), { force: true });
    }
    // Also place an unrelated user file under shots/.
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'keep-me\n');
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      const rec = await reopened.manager.reconcileRecovery('rollback');
      expect(rec.activeRevision).toBe('rev-0002');
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'keep-02.html'), 'utf8')).toBe(
        keepTwoOriginal,
      );
      expect(fs.existsSync(path.join(projectDir, 'shots', 'extra-03.html'))).toBe(false);
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
        'keep-me\n',
      );
    } finally {
      reopened.manager.close();
    }
  });

  it('fails closed when checkpoint is missing and backup snapshot is missing a referenced shot', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-partial-nockp');
    await manager.applyHumanEdit({
      projectId: 'proj-rb-partial-nockp',
      baseRevision: 'rev-0001',
      requestId: 'req-seed-one',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'ref-01',
          trackId: 't1',
          at: createRationalTime('0', 24, 1),
          duration: createRationalTime('24', 24, 1),
          templateId: 'editorial_title',
          version: 1,
          props: { text: 'Referenced' },
        },
      ],
    });
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-partial-nockp',
          baseRevision: 'rev-0002',
          requestId: 'req-partial-nockp-crash',
          actor: 'human',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 24, 1),
              sourceOut: createRationalTime('48', 24, 1),
            },
          ],
        },
        'after_rename_before_git',
      ),
    ).rejects.toThrow(/Simulated crash after filesystem rename/);

    const db = (
      manager.store as unknown as {
        db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
      }
    ).db;
    db.prepare('UPDATE checkpoints SET git_commit_sha = ? WHERE revision_id = ?').run(
      '0'.repeat(40),
      'rev-0002',
    );
    const snapshotsDir = path.join(runtimeDir, 'snapshots');
    for (const entry of fs.readdirSync(snapshotsDir)) {
      fs.rmSync(path.join(snapshotsDir, entry, 'shots', 'ref-01.html'), { force: true });
    }
    const htmlBefore = manager.readState().filmHtml;
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(reopened.manager.readState().filmHtml).toBe(htmlBefore);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'ref-01.html'))).toBe(true);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-partial-nockp')).toHaveLength(
        1,
      );
    } finally {
      reopened.manager.close();
    }
  });

  it('completes a repeated rollback idempotently after a second interruption before journal commit', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-repeat');
    const baselineHtml = manager.readState().filmHtml;

    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-repeat',
          baseRevision: 'rev-0001',
          requestId: 'req-rb-repeat',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'repeat-01',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('48', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Repeat Interrupted' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'survives-repeat\n');

    const journal = manager.store.getOpenRecoveryJournals('proj-rb-repeat')[0]!;
    // Simulate a first rollback that committed the rollback to Git and died before marking the
    // journal rolled_back.
    const rec1 = await manager.reconcileRecovery('rollback');
    expect(rec1.activeRevision).toBe('rev-0001');
    const commitCountAfterFirst = execFileSync('git', ['rev-list', '--count', 'HEAD'], {
      cwd: projectDir,
      encoding: 'utf8',
    }).trim();

    manager.store.upsertRecoveryJournal({
      ...journal,
      state: 'unreconciled',
      updatedAt: new Date().toISOString(),
    });
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      const rec2 = await reopened.manager.reconcileRecovery('rollback');
      expect(rec2).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0001',
        strategy: 'rollback',
      });
      const commitCountAfterSecond = execFileSync('git', ['rev-list', '--count', 'HEAD'], {
        cwd: projectDir,
        encoding: 'utf8',
      }).trim();
      expect(commitCountAfterSecond).toBe(commitCountAfterFirst);
      expect(reopened.manager.readState().filmHtml).toBe(baselineHtml);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'repeat-01.html'))).toBe(false);
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
        'survives-repeat\n',
      );
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-repeat')).toHaveLength(0);
    } finally {
      reopened.manager.close();
    }
  });

  it('fails closed even with a valid backup when baseline checkpoint is missing and HEAD is advanced', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-backup-nockp');
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-backup-nockp',
          baseRevision: 'rev-0001',
          requestId: 'req-backup-nockp',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'adv-01',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('48', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Advanced' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);

    // Keep the backup snapshot intact on disk, but remove the baseline checkpoint row.
    expect(fs.readdirSync(path.join(runtimeDir, 'snapshots')).length).toBeGreaterThan(0);
    const db = (
      manager.store as unknown as {
        db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
      }
    ).db;
    db.prepare('DELETE FROM checkpoints WHERE revision_id = ?').run('rev-0001');

    const advancedHtml = manager.readState().filmHtml;
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: projectDir,
      encoding: 'utf8',
    }).trim();
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(reopened.manager.readState().filmHtml).toBe(advancedHtml);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'adv-01.html'))).toBe(true);
      expect(
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectDir, encoding: 'utf8' }).trim(),
      ).toBe(headBefore);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-backup-nockp')).toHaveLength(
        1,
      );
    } finally {
      reopened.manager.close();
    }
  });

  it('refuses unknown Git divergence and preserves unrelated committed files under shots/', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-diverged');
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-diverged',
          baseRevision: 'rev-0001',
          requestId: 'req-diverged',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'owned-01',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('48', 24, 1),
              templateId: 'editorial_title',
              version: 1,
              props: { text: 'Owned Interrupted' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);
    manager.close();

    // Unrelated later commit adds shots/user.html on top of the interrupted commit.
    fs.writeFileSync(path.join(projectDir, 'shots', 'user.html'), '<p>User committed</p>\n');
    execFileSync('git', ['add', 'shots/user.html'], { cwd: projectDir });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=User',
        '-c',
        'user.email=user@localhost',
        'commit',
        '-m',
        'Add user shot note',
      ],
      { cwd: projectDir },
    );
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: projectDir,
      encoding: 'utf8',
    }).trim();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user.html'), 'utf8')).toBe(
        '<p>User committed</p>\n',
      );
      expect(fs.existsSync(path.join(projectDir, 'shots', 'owned-01.html'))).toBe(true);
      expect(
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectDir, encoding: 'utf8' }).trim(),
      ).toBe(headBefore);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-diverged')).toHaveLength(1);
    } finally {
      reopened.manager.close();
    }
  });

  it('fails closed before mutation when baseline checkpoint projectId does not match the journal', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-bad-pid');
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-bad-pid',
          baseRevision: 'rev-0001',
          requestId: 'req-bad-pid',
          actor: 'human',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 24, 1),
              sourceOut: createRationalTime('48', 24, 1),
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);

    // Replace baseline checkpoint commit with a commit carrying a different projectId.
    const metaPath = path.join(projectDir, 'project.json');
    const origMeta = fs.readFileSync(metaPath, 'utf8');
    const otherMeta = JSON.stringify(
      {
        ...(JSON.parse(origMeta) as Record<string, unknown>),
        projectId: 'other-project',
        activeRevision: 'rev-0001',
      },
      null,
      2,
    );
    const otherSha = execFileSync('git', ['rev-parse', 'HEAD~1'], {
      cwd: projectDir,
      encoding: 'utf8',
    }).trim();
    // Create a detached orphan-like commit with mismatched projectId without moving HEAD.
    const blobSha = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: projectDir,
      input: `${otherMeta}\n`,
      encoding: 'utf8',
    }).trim();
    const treeLines = execFileSync('git', ['ls-tree', otherSha], {
      cwd: projectDir,
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .map((line) =>
        line.endsWith('\tproject.json') ? `100644 blob ${blobSha}\tproject.json` : line,
      )
      .join('\n');
    const badTreeSha = execFileSync('git', ['mktree'], {
      cwd: projectDir,
      input: `${treeLines}\n`,
      encoding: 'utf8',
    }).trim();
    const badCommitSha = execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@localhost',
        'commit-tree',
        badTreeSha,
        '-m',
        'wrong project',
      ],
      { cwd: projectDir, encoding: 'utf8' },
    ).trim();

    const db = (
      manager.store as unknown as {
        db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
      }
    ).db;
    db.prepare('UPDATE checkpoints SET git_commit_sha = ? WHERE revision_id = ?').run(
      badCommitSha,
      'rev-0001',
    );
    const htmlBefore = manager.readState().filmHtml;
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(reopened.manager.readState().filmHtml).toBe(htmlBefore);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-bad-pid')).toHaveLength(1);
    } finally {
      reopened.manager.close();
    }
  });

  it('rolls back consecutive interrupted mutations at the same fromRevision and distinguishes retry vs new journal', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-consecutive');
    const baselineHtml = manager.readState().filmHtml;

    // First interrupted mutation (jrnl-1) -> rollback commit R1.
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-consecutive',
          baseRevision: 'rev-0001',
          requestId: 'req-consec-1',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'first-01',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('24', 24, 1),
              templateId: 'editorial_title',
              version: 1,
              props: { text: 'First Interrupted' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);
    const jrnl1 = manager.store.getOpenRecoveryJournals('proj-rb-consecutive')[0]!;
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'keep-across-all\n');

    const rec1 = await manager.reconcileRecovery('rollback');
    expect(rec1.activeRevision).toBe('rev-0001');
    expect(fs.existsSync(path.join(projectDir, 'shots', 'first-01.html'))).toBe(false);

    // Second new mutation at the SAME fromRevision (jrnl-2) interrupted after_rename_before_git.
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-consecutive',
          baseRevision: 'rev-0001',
          requestId: 'req-consec-rename',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'rename-02',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('24', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Second Rename Interrupted' },
            },
          ],
        },
        'after_rename_before_git',
      ),
    ).rejects.toThrow(/Simulated crash after filesystem rename/);
    const countBeforeRenameRollback = execFileSync('git', ['rev-list', '--count', 'HEAD'], {
      cwd: projectDir,
      encoding: 'utf8',
    }).trim();
    const recRename = await manager.reconcileRecovery('rollback');
    expect(recRename.activeRevision).toBe('rev-0001');
    expect(fs.existsSync(path.join(projectDir, 'shots', 'rename-02.html'))).toBe(false);
    expect(
      execFileSync('git', ['rev-list', '--count', 'HEAD'], {
        cwd: projectDir,
        encoding: 'utf8',
      }).trim(),
    ).toBe(countBeforeRenameRollback);

    // Third new mutation at the SAME fromRevision (jrnl-3) interrupted after_git_before_journal_commit.
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-consecutive',
          baseRevision: 'rev-0001',
          requestId: 'req-consec-3',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'third-03',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('36', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Third Git Interrupted' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);
    const jrnl3 = manager.store.getOpenRecoveryJournals('proj-rb-consecutive')[0]!;
    expect(jrnl3.journalId).not.toBe(jrnl1.journalId);
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      const rec3 = await reopened.manager.reconcileRecovery('rollback');
      expect(rec3.activeRevision).toBe('rev-0001');
      expect(reopened.manager.readState().filmHtml).toBe(baselineHtml);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'third-03.html'))).toBe(false);
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
        'keep-across-all\n',
      );
      const r2Subject = execFileSync('git', ['log', '-1', '--format=%s'], {
        cwd: projectDir,
        encoding: 'utf8',
      }).trim();
      expect(r2Subject).toContain(jrnl3.journalId);

      // Replaying jrnl-3 (retry of same journal) must be idempotent with no duplicate commit.
      const countAfterRec3 = execFileSync('git', ['rev-list', '--count', 'HEAD'], {
        cwd: projectDir,
        encoding: 'utf8',
      }).trim();
      reopened.manager.store.upsertRecoveryJournal({
        ...jrnl3,
        state: 'unreconciled',
        updatedAt: new Date().toISOString(),
      });
      const rec3Retry = await reopened.manager.reconcileRecovery('rollback');
      expect(rec3Retry.activeRevision).toBe('rev-0001');
      expect(
        execFileSync('git', ['rev-list', '--count', 'HEAD'], {
          cwd: projectDir,
          encoding: 'utf8',
        }).trim(),
      ).toBe(countAfterRec3);

      // A normal edit afterwards succeeds cleanly as rev-0002.
      const normal = await reopened.manager.applyHumanEdit({
        projectId: 'proj-rb-consecutive',
        baseRevision: 'rev-0001',
        requestId: 'req-consec-ok',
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
      expect(normal.revisionId).toBe('rev-0002');
      expect(normal.checkpoint.parentRevisionId).toBe('rev-0001');
    } finally {
      reopened.manager.close();
    }
  });

  it('refuses a forged rollback commit whose journalId is not recorded as rolled_back', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-forged');
    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-forged',
          baseRevision: 'rev-0001',
          requestId: 'req-forged-1',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'forged-01',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('24', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'First' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);
    await manager.reconcileRecovery('rollback');

    // Commit a fake rollback-looking commit on top with an unknown journal ID.
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Other',
        '-c',
        'user.email=other@localhost',
        'commit',
        '--allow-empty',
        '-m',
        'Rollback interrupted rev-0002 to rev-0001 (jrnl-unrecorded)',
      ],
      { cwd: projectDir },
    );

    await expect(
      manager.applyHumanEdit(
        {
          projectId: 'proj-rb-forged',
          baseRevision: 'rev-0001',
          requestId: 'req-forged-2',
          actor: 'human',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'forged-02',
              trackId: 't1',
              at: createRationalTime('0', 24, 1),
              duration: createRationalTime('24', 24, 1),
              templateId: 'callout',
              version: 1,
              props: { text: 'Second' },
            },
          ],
        },
        'after_git_before_journal_commit',
      ),
    ).rejects.toThrow(/Simulated crash after Git checkpoint/);
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: projectDir,
      encoding: 'utf8',
    }).trim();
    manager.close();

    const reopened = ProjectManager.open(projectDir, runtimeDir);
    try {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectDir, encoding: 'utf8' }).trim(),
      ).toBe(headBefore);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'forged-02.html'))).toBe(true);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-forged')).toHaveLength(1);
    } finally {
      reopened.manager.close();
    }
  });
});
