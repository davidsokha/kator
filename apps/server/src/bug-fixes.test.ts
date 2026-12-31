import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import {
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
  type CrashFaultStage,
} from './index.js';
import { assertSupportedGitPaths } from './project/rollback-recovery.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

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

const t24 = (ticks: string) => createRationalTime(ticks, 24, 1);

const templateCmd = (
  clipId: string,
  text: string,
  opts: { at?: string; duration?: string; templateId?: 'editorial_title' | 'callout' } = {},
): EditCommand => ({
  kind: 'applyTemplate',
  clipId,
  trackId: 't1',
  at: t24(opts.at ?? '0'),
  duration: t24(opts.duration ?? '48'),
  templateId: opts.templateId ?? 'callout',
  version: 1,
  props: { text },
});

const trimCmd = (sourceOutTicks: string): EditCommand => ({
  kind: 'trim',
  clipId: 'clip-01',
  sourceIn: t24('0'),
  sourceOut: t24(sourceOutTicks),
});

async function applyEdit(
  manager: ProjectManager,
  projectId: string,
  baseRevision: string,
  requestId: string,
  commands: readonly EditCommand[],
  fault?: CrashFaultStage,
) {
  return manager.applyHumanEdit(
    { projectId, baseRevision, requestId, actor: 'human', commands },
    fault,
  );
}

async function expectCrash(
  manager: ProjectManager,
  projectId: string,
  baseRevision: string,
  requestId: string,
  commands: readonly EditCommand[],
  fault: CrashFaultStage,
) {
  const pattern =
    fault === 'after_git_before_journal_commit'
      ? /Simulated crash after Git checkpoint/
      : /Simulated crash after filesystem rename/;
  await expect(
    applyEdit(manager, projectId, baseRevision, requestId, commands, fault),
  ).rejects.toThrow(pattern);
}

async function withReopened<T>(
  projectDir: string,
  runtimeDir: string,
  fn: (reopened: ReturnType<typeof ProjectManager.open>) => Promise<T>,
): Promise<T> {
  const reopened = ProjectManager.open(projectDir, runtimeDir);
  try {
    return await fn(reopened);
  } finally {
    reopened.manager.close();
  }
}

function storeDb(manager: ProjectManager) {
  return (
    manager.store as unknown as {
      db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
    }
  ).db;
}

describe('@kator/server bug regressions', () => {
  it('restores and cleans up shots/ template files across checkpoint restore and rollback recovery', async () => {
    const { projectDir, manager } = createProject('proj-shots');
    await applyEdit(manager, 'proj-shots', 'rev-0001', 'req-tpl-1', [
      templateCmd('title-01', 'Rev 2 Title', { templateId: 'editorial_title' }),
    ]);
    const shotPath = path.join(projectDir, 'shots', 'title-01.html');
    expect(fs.existsSync(shotPath)).toBe(true);

    const restored = await manager.restoreCheckpoint('rev-0001', 'req-restore-1');
    expect(restored.revisionId).toBe('rev-0003');
    expect(fs.existsSync(shotPath)).toBe(false);

    await expect(
      applyEdit(
        manager,
        'proj-shots',
        'rev-0003',
        'req-tpl-crash',
        [templateCmd('title-02', 'Crash Title')],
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
    expect(
      (await applyEdit(manager, 'proj.dot', 'custom-init', 'req-c1', [trimCmd('72')])).revisionId,
    ).toBe('custom-init-2');
    expect(
      (await applyEdit(manager, 'proj.dot', 'custom-init-2', 'req-c2', [trimCmd('48')])).revisionId,
    ).toBe('custom-init-3');

    const sessionManager = new SessionManager(manager, {
      adapters: [],
      policy: { allowLiveExecution: false },
    });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, { projectManager: manager, sessionManager });
    try {
      const headers = { authorization: `Bearer ${config.capabilityToken}` };
      expect((await fetch(`${server.url}/api/projects/proj.dot`, { headers })).status).toBe(200);
      expect((await fetch(`${server.url}/api/projects/projXdot`, { headers })).status).toBe(404);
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

    await expectCrash(
      manager,
      'proj-rb-git',
      'rev-0001',
      'req-rb-crash',
      [
        trimCmd('48'),
        templateCmd('title-01', 'Interrupted Title', { templateId: 'editorial_title' }),
      ],
      'after_git_before_journal_commit',
    );
    manager.close();

    const commitCountBefore = Number(git(projectDir, 'rev-list', '--count', 'HEAD'));
    expect(commitCountBefore).toBe(2);

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      expect(reopened.unreconciledJournals).toHaveLength(1);
      expect(await reopened.manager.reconcileRecovery('rollback')).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0001',
        strategy: 'rollback',
      });
      const stateAfter = reopened.manager.readState();
      expect(stateAfter.metadata.activeRevision).toBe('rev-0001');
      expect(stateAfter.filmHtml).toBe(baselineHtml);
      expect(stateAfter.document.tracks.find((t) => t.id === 'v1')?.clips[0]?.sourceOut).toEqual(
        t24('120'),
      );
      expect(fs.existsSync(path.join(projectDir, 'shots', 'title-01.html'))).toBe(false);
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-git')).toHaveLength(0);
      expect(git(projectDir, 'status', '--porcelain')).toBe('');
      expect(Number(git(projectDir, 'rev-list', '--count', 'HEAD'))).toBeGreaterThan(
        commitCountBefore,
      );

      const nextEdit = await applyEdit(reopened.manager, 'proj-rb-git', 'rev-0001', 'req-rb-next', [
        trimCmd('72'),
      ]);
      expect(nextEdit.revisionId).toBe('rev-0002');
      expect(nextEdit.checkpoint.parentRevisionId).toBe('rev-0001');
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).not.toBeNull();
    });
  });

  it('rolls back cleanly from the baseline checkpoint commit when the backup snapshot is missing', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-nobackup');
    const baselineHtml = manager.readState().filmHtml;
    await applyEdit(manager, 'proj-rb-nobackup', 'rev-0001', 'req-seed-shot', [
      templateCmd('seed-01', 'Baseline Title', { templateId: 'editorial_title' }),
    ]);
    const rev2Html = manager.readState().filmHtml;
    expect(rev2Html).not.toBe(baselineHtml);

    await expectCrash(
      manager,
      'proj-rb-nobackup',
      'rev-0002',
      'req-rb-nobackup-crash',
      [trimCmd('48'), templateCmd('extra-02', 'Extra Interrupted', { at: '48', duration: '24' })],
      'after_git_before_journal_commit',
    );
    fs.rmSync(path.join(runtimeDir, 'snapshots'), { recursive: true, force: true });
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      expect(await reopened.manager.reconcileRecovery('rollback')).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0002',
        strategy: 'rollback',
      });
      expect(reopened.manager.readState().filmHtml).toBe(rev2Html);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'seed-01.html'))).toBe(true);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'extra-02.html'))).toBe(false);
      expect(reopened.manager.store.getCheckpointByRevision('rev-0003')).toBeNull();
      expect(git(projectDir, 'status', '--porcelain')).toBe('');
    });
  });

  it('removes untracked shot files on rollback after after_rename_before_git when backup snapshot is missing', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-untracked');
    const baselineHtml = manager.readState().filmHtml;
    await expectCrash(
      manager,
      'proj-rb-untracked',
      'rev-0001',
      'req-rb-untracked',
      [templateCmd('untracked-01', 'Untracked Interrupted')],
      'after_rename_before_git',
    );
    expect(fs.existsSync(path.join(projectDir, 'shots', 'untracked-01.html'))).toBe(true);
    fs.rmSync(path.join(runtimeDir, 'snapshots'), { recursive: true, force: true });
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      expect(await reopened.manager.reconcileRecovery('rollback')).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0001',
        strategy: 'rollback',
      });
      expect(reopened.manager.readState().filmHtml).toBe(baselineHtml);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'untracked-01.html'))).toBe(false);
      expect(git(projectDir, 'status', '--porcelain')).toBe('');
    });
  });

  it('isolates the rollback commit from unrelated staged files and preserves unrelated worktree files including under shots/', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-isolated');
    const baselineHtml = manager.readState().filmHtml;
    await expectCrash(
      manager,
      'proj-rb-isolated',
      'rev-0001',
      'req-rb-isolated',
      [templateCmd('owned-01', 'Owned Interrupted', { templateId: 'editorial_title' })],
      'after_git_before_journal_commit',
    );
    manager.close();

    fs.writeFileSync(path.join(projectDir, 'unrelated-staged.txt'), 'staged-keep\n');
    fs.writeFileSync(path.join(projectDir, 'unrelated-worktree.txt'), 'worktree-keep\n');
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'user-shot-note\n');
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-staged.txt'), 'user-shot-staged\n');
    git(projectDir, 'add', 'unrelated-staged.txt', 'shots/user-staged.txt');

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      expect(await reopened.manager.reconcileRecovery('rollback')).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0001',
        strategy: 'rollback',
      });
      expect(reopened.manager.readState().filmHtml).toBe(baselineHtml);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'owned-01.html'))).toBe(false);
      expect(fs.readFileSync(path.join(projectDir, 'unrelated-worktree.txt'), 'utf8')).toBe(
        'worktree-keep\n',
      );
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
        'user-shot-note\n',
      );
      expect(git(projectDir, 'diff', '--cached', '--name-only').split('\n').sort()).toEqual([
        'shots/user-staged.txt',
        'unrelated-staged.txt',
      ]);
      const committed = git(projectDir, 'show', '--pretty=format:', '--name-only', 'HEAD')
        .split('\n')
        .filter(Boolean);
      expect(committed).toContain('shots/owned-01.html');
      for (const file of [
        'unrelated-staged.txt',
        'shots/user-staged.txt',
        'shots/user-note.txt',
        'unrelated-worktree.txt',
      ]) {
        expect(committed).not.toContain(file);
      }
    });
  });

  it('restores all tracked shots from the authoritative checkpoint even when the backup snapshot has partial shots', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-partial-shots');
    await applyEdit(manager, 'proj-rb-partial-shots', 'rev-0001', 'req-seed-two-shots', [
      templateCmd('keep-01', 'Keep One', { duration: '24', templateId: 'editorial_title' }),
      templateCmd('keep-02', 'Keep Two', { at: '24', duration: '24' }),
    ]);
    const keepTwoOriginal = fs.readFileSync(path.join(projectDir, 'shots', 'keep-02.html'), 'utf8');

    await expectCrash(
      manager,
      'proj-rb-partial-shots',
      'rev-0002',
      'req-partial-crash',
      [templateCmd('extra-03', 'Interrupted Extra', { at: '48', duration: '24' })],
      'after_git_before_journal_commit',
    );
    const snapshotsDir = path.join(runtimeDir, 'snapshots');
    for (const entry of fs.readdirSync(snapshotsDir)) {
      fs.rmSync(path.join(snapshotsDir, entry, 'shots', 'keep-02.html'), { force: true });
    }
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'keep-me\n');
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      expect((await reopened.manager.reconcileRecovery('rollback')).activeRevision).toBe(
        'rev-0002',
      );
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'keep-02.html'), 'utf8')).toBe(
        keepTwoOriginal,
      );
      expect(fs.existsSync(path.join(projectDir, 'shots', 'extra-03.html'))).toBe(false);
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
        'keep-me\n',
      );
    });
  });

  it.each([
    {
      label: 'checkpoint SHA invalid and backup missing',
      corruptBackup: 'rm-all' as const,
      dbAction: 'corrupt-sha' as const,
      fault: 'after_git_before_journal_commit' as const,
    },
    {
      label: 'checkpoint SHA invalid and backup missing referenced shot',
      corruptBackup: 'rm-shot' as const,
      dbAction: 'corrupt-sha' as const,
      fault: 'after_rename_before_git' as const,
    },
    {
      label: 'checkpoint row deleted even with valid backup and advanced HEAD',
      corruptBackup: 'keep' as const,
      dbAction: 'delete' as const,
      fault: 'after_git_before_journal_commit' as const,
    },
  ])('fails closed before mutation when $label', async ({ corruptBackup, dbAction, fault }) => {
    const projectId = `proj-rb-fc-${corruptBackup}-${dbAction}`;
    const { projectDir, runtimeDir, manager } = createProject(projectId);
    let baseRev = 'rev-0001';
    if (corruptBackup === 'rm-shot') {
      await applyEdit(manager, projectId, 'rev-0001', 'req-seed-ref', [
        templateCmd('ref-01', 'Referenced', { duration: '24', templateId: 'editorial_title' }),
      ]);
      baseRev = 'rev-0002';
    }
    await expectCrash(
      manager,
      projectId,
      baseRev,
      'req-fc-crash',
      [trimCmd('48'), templateCmd('adv-01', 'Advanced', { at: '24', duration: '24' })],
      fault,
    );

    const snapshotsDir = path.join(runtimeDir, 'snapshots');
    if (corruptBackup === 'rm-all') fs.rmSync(snapshotsDir, { recursive: true, force: true });
    if (corruptBackup === 'rm-shot') {
      for (const entry of fs.readdirSync(snapshotsDir)) {
        fs.rmSync(path.join(snapshotsDir, entry, 'shots', 'ref-01.html'), { force: true });
      }
    } else {
      expect(corruptBackup !== 'keep' || fs.readdirSync(snapshotsDir).length > 0).toBe(true);
    }
    const db = storeDb(manager);
    if (dbAction === 'delete') {
      db.prepare('DELETE FROM checkpoints WHERE revision_id = ?').run(baseRev);
    } else {
      db.prepare('UPDATE checkpoints SET git_commit_sha = ? WHERE revision_id = ?').run(
        '0'.repeat(40),
        baseRev,
      );
    }

    const htmlBefore = manager.readState().filmHtml;
    const metaBefore = fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8');
    const headBefore = git(projectDir, 'rev-parse', 'HEAD');
    const stagingBefore = fs.readdirSync(path.join(runtimeDir, 'staging'));
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(reopened.manager.readState().filmHtml).toBe(htmlBefore);
      expect(fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8')).toBe(metaBefore);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'adv-01.html'))).toBe(true);
      if (corruptBackup === 'rm-shot') {
        expect(fs.existsSync(path.join(projectDir, 'shots', 'ref-01.html'))).toBe(true);
      }
      expect(git(projectDir, 'rev-parse', 'HEAD')).toBe(headBefore);
      expect(fs.readdirSync(path.join(runtimeDir, 'staging'))).toEqual(stagingBefore);
      expect(reopened.manager.store.getOpenRecoveryJournals(projectId)).toHaveLength(1);
    });
  });

  it('completes a repeated rollback idempotently after a second interruption before journal commit', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-repeat');
    const baselineHtml = manager.readState().filmHtml;
    await expectCrash(
      manager,
      'proj-rb-repeat',
      'rev-0001',
      'req-rb-repeat',
      [templateCmd('repeat-01', 'Repeat Interrupted')],
      'after_git_before_journal_commit',
    );
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'survives-repeat\n');

    const journal = manager.store.getOpenRecoveryJournals('proj-rb-repeat')[0]!;
    expect((await manager.reconcileRecovery('rollback')).activeRevision).toBe('rev-0001');
    const commitCountAfterFirst = git(projectDir, 'rev-list', '--count', 'HEAD');
    manager.store.upsertRecoveryJournal({
      ...journal,
      state: 'unreconciled',
      updatedAt: new Date().toISOString(),
    });
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      expect(await reopened.manager.reconcileRecovery('rollback')).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0001',
        strategy: 'rollback',
      });
      expect(git(projectDir, 'rev-list', '--count', 'HEAD')).toBe(commitCountAfterFirst);
      expect(reopened.manager.readState().filmHtml).toBe(baselineHtml);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'repeat-01.html'))).toBe(false);
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
        'survives-repeat\n',
      );
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-repeat')).toHaveLength(0);
    });
  });

  it('refuses unknown Git divergence and preserves unrelated committed files under shots/', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-diverged');
    await expectCrash(
      manager,
      'proj-rb-diverged',
      'rev-0001',
      'req-diverged',
      [templateCmd('owned-01', 'Owned Interrupted', { templateId: 'editorial_title' })],
      'after_git_before_journal_commit',
    );
    manager.close();

    fs.writeFileSync(path.join(projectDir, 'shots', 'user.html'), '<p>User committed</p>\n');
    git(projectDir, 'add', 'shots/user.html');
    git(
      projectDir,
      '-c',
      'user.name=User',
      '-c',
      'user.email=user@localhost',
      'commit',
      '-m',
      'Add user shot note',
    );
    const headBefore = git(projectDir, 'rev-parse', 'HEAD');

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user.html'), 'utf8')).toBe(
        '<p>User committed</p>\n',
      );
      expect(fs.existsSync(path.join(projectDir, 'shots', 'owned-01.html'))).toBe(true);
      expect(git(projectDir, 'rev-parse', 'HEAD')).toBe(headBefore);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-diverged')).toHaveLength(1);
    });
  });

  it('fails closed before mutation when baseline checkpoint projectId does not match the journal', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-bad-pid');
    await expectCrash(
      manager,
      'proj-rb-bad-pid',
      'rev-0001',
      'req-bad-pid',
      [trimCmd('48')],
      'after_git_before_journal_commit',
    );

    const origMeta = JSON.parse(
      fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8'),
    ) as Record<string, unknown>;
    const otherMeta = `${JSON.stringify({ ...origMeta, projectId: 'other-project', activeRevision: 'rev-0001' }, null, 2)}\n`;
    const otherSha = git(projectDir, 'rev-parse', 'HEAD~1');
    const blobSha = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: projectDir,
      input: otherMeta,
      encoding: 'utf8',
    }).trim();
    const treeLines = git(projectDir, 'ls-tree', otherSha)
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
    const badCommitSha = git(
      projectDir,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@localhost',
      'commit-tree',
      badTreeSha,
      '-m',
      'wrong project',
    );
    storeDb(manager)
      .prepare('UPDATE checkpoints SET git_commit_sha = ? WHERE revision_id = ?')
      .run(badCommitSha, 'rev-0001');
    const htmlBefore = manager.readState().filmHtml;
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(reopened.manager.readState().filmHtml).toBe(htmlBefore);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-bad-pid')).toHaveLength(1);
    });
  });

  it('rolls back consecutive interrupted mutations at the same fromRevision and distinguishes retry vs new journal', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-consecutive');
    const baselineHtml = manager.readState().filmHtml;

    await expectCrash(
      manager,
      'proj-rb-consecutive',
      'rev-0001',
      'req-consec-1',
      [
        templateCmd('first-01', 'First Interrupted', {
          duration: '24',
          templateId: 'editorial_title',
        }),
      ],
      'after_git_before_journal_commit',
    );
    const jrnl1 = manager.store.getOpenRecoveryJournals('proj-rb-consecutive')[0]!;
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'keep-across-all\n');
    expect((await manager.reconcileRecovery('rollback')).activeRevision).toBe('rev-0001');
    expect(fs.existsSync(path.join(projectDir, 'shots', 'first-01.html'))).toBe(false);

    await expectCrash(
      manager,
      'proj-rb-consecutive',
      'rev-0001',
      'req-consec-rename',
      [templateCmd('rename-02', 'Second Rename Interrupted', { duration: '24' })],
      'after_rename_before_git',
    );
    const countBeforeRename = git(projectDir, 'rev-list', '--count', 'HEAD');
    expect((await manager.reconcileRecovery('rollback')).activeRevision).toBe('rev-0001');
    expect(fs.existsSync(path.join(projectDir, 'shots', 'rename-02.html'))).toBe(false);
    expect(git(projectDir, 'rev-list', '--count', 'HEAD')).toBe(countBeforeRename);

    await expectCrash(
      manager,
      'proj-rb-consecutive',
      'rev-0001',
      'req-consec-3',
      [templateCmd('third-03', 'Third Git Interrupted', { duration: '36' })],
      'after_git_before_journal_commit',
    );
    const jrnl3 = manager.store.getOpenRecoveryJournals('proj-rb-consecutive')[0]!;
    expect(jrnl3.journalId).not.toBe(jrnl1.journalId);
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      expect((await reopened.manager.reconcileRecovery('rollback')).activeRevision).toBe(
        'rev-0001',
      );
      expect(reopened.manager.readState().filmHtml).toBe(baselineHtml);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'third-03.html'))).toBe(false);
      expect(fs.readFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
        'keep-across-all\n',
      );
      expect(git(projectDir, 'log', '-1', '--format=%s')).toContain(jrnl3.journalId);

      // Replaying jrnl-3 (retry of same journal) creates no duplicate commit.
      const countAfterRec3 = git(projectDir, 'rev-list', '--count', 'HEAD');
      reopened.manager.store.upsertRecoveryJournal({
        ...jrnl3,
        state: 'unreconciled',
        updatedAt: new Date().toISOString(),
      });
      expect((await reopened.manager.reconcileRecovery('rollback')).activeRevision).toBe(
        'rev-0001',
      );
      expect(git(projectDir, 'rev-list', '--count', 'HEAD')).toBe(countAfterRec3);

      const normal = await applyEdit(
        reopened.manager,
        'proj-rb-consecutive',
        'rev-0001',
        'req-consec-ok',
        [trimCmd('72')],
      );
      expect(normal.revisionId).toBe('rev-0002');
      expect(normal.checkpoint.parentRevisionId).toBe('rev-0001');
    });
  });

  it('refuses a forged rollback commit whose journalId is not recorded as rolled_back', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-rb-forged');
    await expectCrash(
      manager,
      'proj-rb-forged',
      'rev-0001',
      'req-forged-1',
      [templateCmd('forged-01', 'First', { duration: '24' })],
      'after_git_before_journal_commit',
    );
    await manager.reconcileRecovery('rollback');
    git(
      projectDir,
      '-c',
      'user.name=Other',
      '-c',
      'user.email=other@localhost',
      'commit',
      '--allow-empty',
      '-m',
      'Rollback interrupted rev-0002 to rev-0001 (jrnl-unrecorded)',
    );
    await expectCrash(
      manager,
      'proj-rb-forged',
      'rev-0001',
      'req-forged-2',
      [templateCmd('forged-02', 'Second', { duration: '24' })],
      'after_git_before_journal_commit',
    );
    const headBefore = git(projectDir, 'rev-parse', 'HEAD');
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('rollback')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(git(projectDir, 'rev-parse', 'HEAD')).toBe(headBefore);
      expect(fs.existsSync(path.join(projectDir, 'shots', 'forged-02.html'))).toBe(true);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-rb-forged')).toHaveLength(1);
    });
  });

  it('rejects complete_commit on pre-rename, mismatched disk/staging, and diverged HEAD before any writes', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-cc-safety');
    const baselineHtml = manager.readState().filmHtml;

    // 1. before_rename rejected both immediately (pending_staging) and after reopen (unreconciled).
    await expect(
      applyEdit(
        manager,
        'proj-cc-safety',
        'rev-0001',
        'req-cc-pre',
        [trimCmd('48')],
        'before_rename',
      ),
    ).rejects.toThrow(/Simulated crash before atomic filesystem rename/);
    const headBefore = git(projectDir, 'rev-parse', 'HEAD');
    const stagingBefore = fs.readdirSync(path.join(runtimeDir, 'staging'));
    await expect(manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
      code: 'UNRECONCILED_RECOVERY_STATE',
    });
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(reopened.manager.readState().filmHtml).toBe(baselineHtml);
      expect(git(projectDir, 'rev-parse', 'HEAD')).toBe(headBefore);
      expect(fs.readdirSync(path.join(runtimeDir, 'staging'))).toEqual(stagingBefore);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-cc-safety')).toHaveLength(1);
      await reopened.manager.reconcileRecovery('rollback');
    });

    // 2. Mismatched disk vs staging snapshot rejected before any writes.
    const { projectDir: p2, runtimeDir: r2, manager: m2 } = createProject('proj-cc-mismatch');
    await expectCrash(
      m2,
      'proj-cc-mismatch',
      'rev-0001',
      'req-cc-mm',
      [templateCmd('mm-01', 'Mismatch', { duration: '24' })],
      'after_rename_before_git',
    );
    fs.appendFileSync(path.join(p2, 'shots', 'mm-01.html'), '<!-- tampered -->\n');
    const head2 = git(p2, 'rev-parse', 'HEAD');
    m2.close();
    await withReopened(p2, r2, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(git(p2, 'rev-parse', 'HEAD')).toBe(head2);
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-cc-mismatch')).toHaveLength(1);
    });

    // 3. Unknown Git divergence rejected before any writes.
    const { projectDir: p3, runtimeDir: r3, manager: m3 } = createProject('proj-cc-diverged');
    await expectCrash(
      m3,
      'proj-cc-diverged',
      'rev-0001',
      'req-cc-div',
      [templateCmd('div-01', 'Diverged', { duration: '24' })],
      'after_git_before_journal_commit',
    );
    fs.writeFileSync(path.join(p3, 'shots', 'user.html'), '<p>User</p>\n');
    git(p3, 'add', 'shots/user.html');
    git(p3, '-c', 'user.name=User', '-c', 'user.email=user@localhost', 'commit', '-m', 'User edit');
    const head3 = git(p3, 'rev-parse', 'HEAD');
    m3.close();
    await withReopened(p3, r3, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(git(p3, 'rev-parse', 'HEAD')).toBe(head3);
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-cc-diverged')).toHaveLength(1);
    });
  });

  it('isolates complete_commit from unrelated files, supports consecutive recovery, and retries idempotently', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-cc-isolate');

    // Roll back a first interrupted edit so HEAD is a compensating rollback commit.
    await expectCrash(
      manager,
      'proj-cc-isolate',
      'rev-0001',
      'req-cc-rb-first',
      [templateCmd('rb-01', 'Rolled back', { duration: '24' })],
      'after_git_before_journal_commit',
    );
    await manager.reconcileRecovery('rollback');

    // Second edit interrupts after rename with unrelated staged and worktree files present.
    await expectCrash(
      manager,
      'proj-cc-isolate',
      'rev-0001',
      'req-cc-keep',
      [templateCmd('keep-02', 'Keep Me', { duration: '24' })],
      'after_rename_before_git',
    );
    const journal = manager.store.getOpenRecoveryJournals('proj-cc-isolate')[0]!;
    fs.writeFileSync(path.join(projectDir, 'unrelated-staged.txt'), 'staged\n');
    fs.writeFileSync(path.join(projectDir, 'unrelated-worktree.txt'), 'worktree\n');
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-note.txt'), 'note\n');
    fs.writeFileSync(path.join(projectDir, 'shots', 'user-staged.txt'), 'user-staged\n');
    git(projectDir, 'add', 'unrelated-staged.txt', 'shots/user-staged.txt');
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      expect(await reopened.manager.reconcileRecovery('complete_commit')).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0002',
        strategy: 'complete_commit',
      });
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).not.toBeNull();
      expect(fs.existsSync(path.join(projectDir, 'shots', 'keep-02.html'))).toBe(true);
      expect(git(projectDir, 'diff', '--cached', '--name-only').split('\n').sort()).toEqual([
        'shots/user-staged.txt',
        'unrelated-staged.txt',
      ]);
      const committed = git(projectDir, 'show', '--pretty=format:', '--name-only', 'HEAD')
        .split('\n')
        .filter(Boolean);
      expect(committed).toContain('shots/keep-02.html');
      for (const file of [
        'unrelated-staged.txt',
        'shots/user-staged.txt',
        'shots/user-note.txt',
        'unrelated-worktree.txt',
      ]) {
        expect(committed).not.toContain(file);
      }

      // Simulate retry after a second interruption before journal marked committed: no duplicate commit.
      const countAfterFirst = git(projectDir, 'rev-list', '--count', 'HEAD');
      reopened.manager.store.upsertRecoveryJournal({
        ...journal,
        state: 'unreconciled',
        updatedAt: new Date().toISOString(),
      });
      expect(await reopened.manager.reconcileRecovery('complete_commit')).toMatchObject({
        reconciledCount: 1,
        activeRevision: 'rev-0002',
        strategy: 'complete_commit',
      });
      expect(git(projectDir, 'rev-list', '--count', 'HEAD')).toBe(countAfterFirst);
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-cc-isolate')).toHaveLength(0);
    });
  });

  it('fails closed when staging is missing at baseline and still verifies all owned shots after Git commit', async () => {
    // 1. Missing staging while HEAD is still at baseline rejects even when disk looks valid.
    const { projectDir: p1, runtimeDir: r1, manager: m1 } = createProject('proj-cc-nostaging-base');
    await expectCrash(
      m1,
      'proj-cc-nostaging-base',
      'rev-0001',
      'req-cc-nsb',
      [templateCmd('nsb-01', 'No Staging', { duration: '24' })],
      'after_rename_before_git',
    );
    fs.rmSync(path.join(r1, 'staging'), { recursive: true, force: true });
    const head1 = git(p1, 'rev-parse', 'HEAD');
    m1.close();
    await withReopened(p1, r1, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(git(p1, 'rev-parse', 'HEAD')).toBe(head1);
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-cc-nostaging-base')).toHaveLength(
        1,
      );
    });

    // 2. Missing staging after Git commit still catches tampered owned shot content on disk.
    const { projectDir: p2, runtimeDir: r2, manager: m2 } = createProject('proj-cc-nostaging-git');
    await expectCrash(
      m2,
      'proj-cc-nostaging-git',
      'rev-0001',
      'req-cc-nsg',
      [templateCmd('nsg-01', 'Committed Shot', { duration: '24' })],
      'after_git_before_journal_commit',
    );
    fs.rmSync(path.join(r2, 'staging'), { recursive: true, force: true });
    fs.appendFileSync(path.join(p2, 'shots', 'nsg-01.html'), '<!-- tampered after commit -->\n');
    const head2 = git(p2, 'rev-parse', 'HEAD');
    m2.close();
    await withReopened(p2, r2, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(git(p2, 'rev-parse', 'HEAD')).toBe(head2);
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-cc-nostaging-git')).toHaveLength(
        1,
      );
    });
  });

  it('persists idempotency records and replays applyHumanEdit and approveProposal across complete_commit and reopen', async () => {
    const humanCases = ['after_rename_before_git', 'after_git_before_journal_commit'] as const;
    for (const fault of humanCases) {
      const projectId = `proj-cc-idemp-${fault}`;
      const { projectDir, runtimeDir, manager } = createProject(projectId);
      const req = {
        projectId,
        baseRevision: 'rev-0001',
        requestId: 'req-cc-h1',
        actor: 'human' as const,
        commands: [trimCmd('60')],
      };
      await expectCrash(manager, projectId, 'rev-0001', 'req-cc-h1', req.commands, fault);
      manager.close();

      await withReopened(projectDir, runtimeDir, async (reopened) => {
        const rec = await reopened.manager.reconcileRecovery('complete_commit');
        expect(rec).toMatchObject({ reconciledCount: 1, activeRevision: 'rev-0002' });
        expect(rec.legacyMetadataMissingCount).toBeUndefined();
        expect(reopened.manager.store.getIdempotencyRecord(projectId, 'req-cc-h1')).not.toBeNull();

        const replay = await reopened.manager.applyHumanEdit(req);
        expect(replay.revisionId).toBe('rev-0002');
        expect(replay.deduplicated).toBe(true);

        await expect(
          reopened.manager.applyHumanEdit({ ...req, commands: [trimCmd('40')] }),
        ).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH', statusCode: 409 });
      });

      await withReopened(projectDir, runtimeDir, async (reopened) => {
        const replayAfterReopen = await reopened.manager.applyHumanEdit(req);
        expect(replayAfterReopen.revisionId).toBe('rev-0002');
        expect(replayAfterReopen.deduplicated).toBe(true);
        expect(reopened.manager.store.listCheckpoints().map((c) => c.revisionId)).toEqual([
          'rev-0001',
          'rev-0002',
        ]);
      });
    }

    // Proposal approval crash -> complete_commit restores agent metadata, marks applied, deduplicates retry.
    for (const fault of humanCases) {
      const projectId = `proj-cc-prop-${fault}`;
      const { projectDir, runtimeDir, manager } = createProject(projectId);
      const transitions: string[] = [];
      manager.setProposalTransitionListener((outcome) => transitions.push(outcome));
      const proposal = await manager.stageProposal({
        sessionId: null,
        summary: 'Trim clip for proposal',
        request: {
          projectId,
          baseRevision: 'rev-0001',
          requestId: 'req-prop-1',
          actor: 'agent',
          commands: [trimCmd('60')],
        },
      });
      await expect(manager.approveProposal(proposal.proposalId, 'rev-0001', fault)).rejects.toThrow(
        /Simulated crash/,
      );
      expect(manager.store.getProposal(proposal.proposalId)?.status).toBe('reviewable');
      manager.close();

      await withReopened(projectDir, runtimeDir, async (reopened) => {
        const reopenTransitions: string[] = [];
        reopened.manager.setProposalTransitionListener((outcome) =>
          reopenTransitions.push(outcome),
        );
        const rec = await reopened.manager.reconcileRecovery('complete_commit');
        expect(rec.activeRevision).toBe('rev-0002');
        const cp = reopened.manager.store.getCheckpointByRevision('rev-0002');
        expect(cp).toMatchObject({ authorKind: 'agent', sourceId: proposal.proposalId });
        expect(reopened.manager.store.getProposal(proposal.proposalId)?.status).toBe('applied');
        expect(reopenTransitions).toEqual(['applied']);

        const replay = await reopened.manager.approveProposal(proposal.proposalId, 'rev-0001');
        expect(replay.revisionId).toBe('rev-0002');
        expect(replay.deduplicated).toBe(true);
        expect(reopened.manager.store.getProposal(proposal.proposalId)?.status).toBe('applied');
        expect(reopenTransitions).toEqual(['applied']);
      });
    }
  });

  it('refuses legacy proposal_apply without identity and does not infer idempotency for legacy command journals', async () => {
    // 1. Legacy proposal_apply journal lacking author/source metadata must refuse instead of fabricating human authorship.
    const { projectDir, runtimeDir, manager } = createProject('proj-cc-legacy');
    const proposal = await manager.stageProposal({
      sessionId: null,
      summary: 'Legacy proposal',
      request: {
        projectId: 'proj-cc-legacy',
        baseRevision: 'rev-0001',
        requestId: 'req-legacy-prop',
        actor: 'agent',
        commands: [trimCmd('60')],
      },
    });
    await expect(
      manager.approveProposal(proposal.proposalId, 'rev-0001', 'after_git_before_journal_commit'),
    ).rejects.toThrow(/Simulated crash/);

    const journal = manager.store.getOpenRecoveryJournals('proj-cc-legacy')[0]!;
    storeDb(manager)
      .prepare(
        'UPDATE recovery_journal SET payload_hash = NULL, author_kind = NULL, source_id = NULL, summary = NULL WHERE journal_id = ?',
      )
      .run(journal.journalId);
    manager.close();

    await withReopened(projectDir, runtimeDir, async (reopened) => {
      await expect(reopened.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
      expect(
        reopened.manager.store.getIdempotencyRecord(
          'proj-cc-legacy',
          `approve:${proposal.proposalId}`,
        ),
      ).toBeNull();
      expect(reopened.manager.store.getProposal(proposal.proposalId)?.status).toBe('reviewable');
      expect(reopened.manager.store.getOpenRecoveryJournals('proj-cc-legacy')).toHaveLength(1);
    });

    // 2. Legacy command journal with NULL metadata completes without fabricating an idempotency record.
    const { projectDir: p2, runtimeDir: r2, manager: m2 } = createProject('proj-cc-legacy-cmd');
    await expectCrash(
      m2,
      'proj-cc-legacy-cmd',
      'rev-0001',
      'req-legacy-cmd',
      [trimCmd('60')],
      'after_git_before_journal_commit',
    );
    const cmdJournal = m2.store.getOpenRecoveryJournals('proj-cc-legacy-cmd')[0]!;
    storeDb(m2)
      .prepare(
        'UPDATE recovery_journal SET payload_hash = NULL, author_kind = NULL, source_id = NULL, summary = NULL WHERE journal_id = ?',
      )
      .run(cmdJournal.journalId);
    m2.close();
    await withReopened(p2, r2, async (reopened) => {
      const rec = await reopened.manager.reconcileRecovery('complete_commit');
      expect(rec.legacyMetadataMissingCount).toBe(1);
      expect(
        reopened.manager.store.getIdempotencyRecord('proj-cc-legacy-cmd', 'req-legacy-cmd'),
      ).toBeNull();
    });
  });

  it('rejects mismatched existing checkpoint, idempotency, or proposal records before committing', async () => {
    const setupProposalCrash = async (projectId: string) => {
      const ctx = createProject(projectId);
      const proposal = await ctx.manager.stageProposal({
        sessionId: null,
        summary: 'Consistent proposal',
        request: {
          projectId,
          baseRevision: 'rev-0001',
          requestId: 'req-match-prop',
          actor: 'agent',
          commands: [trimCmd('60')],
        },
      });
      await expect(
        ctx.manager.approveProposal(
          proposal.proposalId,
          'rev-0001',
          'after_git_before_journal_commit',
        ),
      ).rejects.toThrow(/Simulated crash/);
      return { ...ctx, proposal };
    };

    // 1. Mismatched existing checkpoint SHA rolls back before modifying proposal/idempotency/journal.
    const c1 = await setupProposalCrash('proj-cc-bad-cp');
    c1.manager.store.saveCheckpoint({
      checkpointId: 'cp-bad',
      revisionId: 'rev-0002',
      parentRevisionId: 'rev-0001',
      gitCommitSha: '0'.repeat(40),
      authorKind: 'agent',
      sourceId: c1.proposal.proposalId,
      summary: 'Wrong SHA',
      createdAt: new Date().toISOString(),
    });
    await expect(c1.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
      code: 'UNRECONCILED_RECOVERY_STATE',
    });
    expect(c1.manager.store.getProposal(c1.proposal.proposalId)?.status).toBe('reviewable');
    expect(
      c1.manager.store.getIdempotencyRecord('proj-cc-bad-cp', `approve:${c1.proposal.proposalId}`),
    ).toBeNull();
    expect(c1.manager.store.getOpenRecoveryJournals('proj-cc-bad-cp')).toHaveLength(1);
    c1.manager.close();

    // 2. Mismatched existing idempotency record rolls back checkpoint/proposal/journal together.
    const c2 = await setupProposalCrash('proj-cc-bad-idemp');
    c2.manager.store.saveIdempotencyRecord(
      'proj-cc-bad-idemp',
      `approve:${c2.proposal.proposalId}`,
      'f'.repeat(64),
      JSON.stringify({ revisionId: 'rev-0099', checkpoint: { gitCommitSha: '0'.repeat(40) } }),
      new Date().toISOString(),
    );
    await expect(c2.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
      code: 'UNRECONCILED_RECOVERY_STATE',
    });
    expect(c2.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
    expect(c2.manager.store.getProposal(c2.proposal.proposalId)?.status).toBe('reviewable');
    expect(c2.manager.store.getOpenRecoveryJournals('proj-cc-bad-idemp')).toHaveLength(1);
    c2.manager.close();

    // 3. Rejected/non-reviewable proposal refuses completion and rolls back checkpoint/idempotency.
    const c3 = await setupProposalCrash('proj-cc-bad-prop');
    await c3.manager.rejectProposal(c3.proposal.proposalId, 'nope');
    await expect(c3.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
      code: 'UNRECONCILED_RECOVERY_STATE',
    });
    expect(c3.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
    expect(
      c3.manager.store.getIdempotencyRecord(
        'proj-cc-bad-prop',
        `approve:${c3.proposal.proposalId}`,
      ),
    ).toBeNull();
    expect(c3.manager.store.getOpenRecoveryJournals('proj-cc-bad-prop')).toHaveLength(1);
    c3.manager.close();

    // 4. after_rename_before_git with rejected proposal leaves Git HEAD and index unchanged.
    const c4 = createProject('proj-cc-preflight-prop');
    const p4 = await c4.manager.stageProposal({
      sessionId: null,
      summary: 'Preflight reject',
      request: {
        projectId: 'proj-cc-preflight-prop',
        baseRevision: 'rev-0001',
        requestId: 'req-pf-prop',
        actor: 'agent',
        commands: [trimCmd('60')],
      },
    });
    await expect(
      c4.manager.approveProposal(p4.proposalId, 'rev-0001', 'after_rename_before_git'),
    ).rejects.toThrow(/Simulated crash/);
    await c4.manager.rejectProposal(p4.proposalId, 'no');
    const head4 = git(c4.projectDir, 'rev-parse', 'HEAD');
    const index4 = git(c4.projectDir, 'diff', '--cached', '--name-only');
    await expect(c4.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
      code: 'UNRECONCILED_RECOVERY_STATE',
    });
    expect(git(c4.projectDir, 'rev-parse', 'HEAD')).toBe(head4);
    expect(git(c4.projectDir, 'diff', '--cached', '--name-only')).toBe(index4);
    c4.manager.close();

    // 5. after_rename_before_git with existing idempotency key (even matching hash & revision,
    //    but wrong/missing checkpoint SHA) leaves Git HEAD and index unchanged.
    const c5 = createProject('proj-cc-preflight-idemp');
    await expectCrash(
      c5.manager,
      'proj-cc-preflight-idemp',
      'rev-0001',
      'req-pf-idemp',
      [trimCmd('60')],
      'after_rename_before_git',
    );
    const j5 = c5.manager.store.getOpenRecoveryJournals('proj-cc-preflight-idemp')[0]!;
    c5.manager.store.saveIdempotencyRecord(
      'proj-cc-preflight-idemp',
      'req-pf-idemp',
      j5.payloadHash!,
      JSON.stringify({ revisionId: 'rev-0002', checkpoint: { gitCommitSha: '0'.repeat(40) } }),
      new Date().toISOString(),
    );
    const head5 = git(c5.projectDir, 'rev-parse', 'HEAD');
    const index5 = git(c5.projectDir, 'diff', '--cached', '--name-only');
    await expect(c5.manager.reconcileRecovery('complete_commit')).rejects.toMatchObject({
      code: 'UNRECONCILED_RECOVERY_STATE',
    });
    expect(git(c5.projectDir, 'rev-parse', 'HEAD')).toBe(head5);
    expect(git(c5.projectDir, 'diff', '--cached', '--name-only')).toBe(index5);
    c5.manager.close();
  });

  it('allows rollback after complete_commit committed a recovered commit before failing SQLite completion', async () => {
    const { projectDir, manager } = createProject('proj-cc-then-rb');
    const baselineHtml = manager.readState().filmHtml;
    await expectCrash(
      manager,
      'proj-cc-then-rb',
      'rev-0001',
      'req-cc-then-rb',
      [templateCmd('rec-01', 'Recovered Then Rolled Back', { duration: '24' })],
      'after_rename_before_git',
    );
    const db = storeDb(manager);
    (db as unknown as { exec: (sql: string) => void }).exec(
      "CREATE TRIGGER fail_journal_after_git BEFORE UPDATE OF state ON recovery_journal BEGIN SELECT RAISE(ABORT, 'sql failed'); END;",
    );
    await expect(manager.reconcileRecovery('complete_commit')).rejects.toThrow(/sql failed/);
    (db as unknown as { exec: (sql: string) => void }).exec('DROP TRIGGER fail_journal_after_git;');

    expect(git(projectDir, 'log', '-1', '--format=%s')).toMatch(/^Recovered commit rev-0002 \(/);
    expect(manager.store.getCheckpointByRevision('rev-0002')).toBeNull();

    const rec = await manager.reconcileRecovery('rollback');
    expect(rec).toMatchObject({
      reconciledCount: 1,
      activeRevision: 'rev-0001',
      strategy: 'rollback',
    });
    expect(manager.readState().filmHtml).toBe(baselineHtml);
    expect(fs.existsSync(path.join(projectDir, 'shots', 'rec-01.html'))).toBe(false);
    expect(git(projectDir, 'status', '--porcelain')).toBe('');
    expect(manager.store.getOpenRecoveryJournals('proj-cc-then-rb')).toHaveLength(0);
    manager.close();
  });

  it('commits normal finalization atomically so failures roll back cleanly for rollback or complete_commit', async () => {
    const setupFailTrigger = async (projectId: string, triggerSql: string) => {
      const ctx = createProject(projectId);
      const transitions: string[] = [];
      ctx.manager.setProposalTransitionListener((outcome) => transitions.push(outcome));
      const proposal = await ctx.manager.stageProposal({
        sessionId: null,
        summary: 'Atomic save proposal',
        request: {
          projectId,
          baseRevision: 'rev-0001',
          requestId: 'req-atomic-save',
          actor: 'agent',
          commands: [trimCmd('60')],
        },
      });
      const db = storeDb(ctx.manager) as unknown as { exec: (sql: string) => void };
      db.exec(triggerSql);
      await expect(ctx.manager.approveProposal(proposal.proposalId, 'rev-0001')).rejects.toThrow(
        /forced atomic failure/,
      );
      db.exec('DROP TRIGGER fail_save;');
      expect(transitions).toEqual(['staged']);
      expect(ctx.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
      expect(
        ctx.manager.store.getIdempotencyRecord(projectId, `approve:${proposal.proposalId}`),
      ).toBeNull();
      expect(ctx.manager.store.getProposal(proposal.proposalId)?.status).toBe('reviewable');
      expect(fs.readdirSync(path.join(ctx.runtimeDir, 'staging')).length).toBeGreaterThan(0);
      ctx.manager.close();
      return { ...ctx, proposal };
    };

    // 1. Failure on idempotency insert -> reopen -> rollback -> next edit succeeds without UNIQUE error.
    const c1 = await setupFailTrigger(
      'proj-atom-rb',
      "CREATE TRIGGER fail_save BEFORE INSERT ON idempotency_keys BEGIN SELECT RAISE(ABORT, 'forced atomic failure'); END;",
    );
    await withReopened(c1.projectDir, c1.runtimeDir, async (reopened) => {
      expect(reopened.unreconciledJournals).toHaveLength(1);
      expect(await reopened.manager.reconcileRecovery('rollback')).toMatchObject({
        activeRevision: 'rev-0001',
        strategy: 'rollback',
      });
      expect(reopened.manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
      const next = await applyEdit(reopened.manager, 'proj-atom-rb', 'rev-0001', 'req-after-rb', [
        trimCmd('72'),
      ]);
      expect(next.revisionId).toBe('rev-0002');
    });

    // 2. Failure on proposal update -> reopen -> complete_commit -> applied status, single notification, replay.
    const c2 = await setupFailTrigger(
      'proj-atom-cc',
      "CREATE TRIGGER fail_save BEFORE UPDATE OF status ON proposals BEGIN SELECT RAISE(ABORT, 'forced atomic failure'); END;",
    );
    await withReopened(c2.projectDir, c2.runtimeDir, async (reopened) => {
      const transitions: string[] = [];
      reopened.manager.setProposalTransitionListener((outcome) => transitions.push(outcome));
      expect(reopened.unreconciledJournals).toHaveLength(1);
      expect(await reopened.manager.reconcileRecovery('complete_commit')).toMatchObject({
        activeRevision: 'rev-0002',
        strategy: 'complete_commit',
      });
      expect(reopened.manager.store.getProposal(c2.proposal.proposalId)?.status).toBe('applied');
      expect(transitions).toEqual(['applied']);
      const replay = await reopened.manager.approveProposal(c2.proposal.proposalId, 'rev-0001');
      expect(replay.revisionId).toBe('rev-0002');
      expect(replay.deduplicated).toBe(true);
      expect(transitions).toEqual(['applied']);
    });
  });

  it('keeps durable commit result and applied notification when post-commit staging cleanup fails', async () => {
    const { runtimeDir, manager } = createProject('proj-atom-cleanup-fail');
    const transitions: string[] = [];
    manager.setProposalTransitionListener((outcome) => transitions.push(outcome));
    const proposal = await manager.stageProposal({
      sessionId: null,
      summary: 'Cleanup fail proposal',
      request: {
        projectId: 'proj-atom-cleanup-fail',
        baseRevision: 'rev-0001',
        requestId: 'req-cleanup-fail',
        actor: 'agent',
        commands: [trimCmd('60')],
      },
    });
    const stagingDir = path.join(runtimeDir, 'staging');
    const origRmSync = fs.rmSync.bind(fs);
    const rmSpy = vi.spyOn(fs, 'rmSync').mockImplementation((target, opts) => {
      if (opts?.recursive === true && String(target).startsWith(stagingDir)) {
        throw new Error('simulated staging cleanup EACCES');
      }
      origRmSync(target, opts);
    });
    try {
      const applied = await manager.approveProposal(proposal.proposalId, 'rev-0001');
      expect(applied.revisionId).toBe('rev-0002');
      expect(applied.deduplicated).toBe(false);
      expect(manager.store.getProposal(proposal.proposalId)?.status).toBe('applied');
      expect(transitions).toEqual(['staged', 'applied']);
      expect(manager.store.getOpenRecoveryJournals('proj-atom-cleanup-fail')).toHaveLength(0);
      expect(
        manager.store.getIdempotencyRecord(
          'proj-atom-cleanup-fail',
          `approve:${proposal.proposalId}`,
        ),
      ).not.toBeNull();
      const replay = await manager.approveProposal(proposal.proposalId, 'rev-0001');
      expect(replay.revisionId).toBe('rev-0002');
      expect(replay.deduplicated).toBe(true);
      expect(transitions).toEqual(['staged', 'applied']);
    } finally {
      rmSpy.mockRestore();
      manager.close();
    }
  });

  it('preserves restore metadata on complete_commit and rolls back SQLite completion atomically on error', async () => {
    const { projectDir, runtimeDir, manager } = createProject('proj-cc-atomic');
    const proposal = await manager.stageProposal({
      sessionId: null,
      summary: 'Atomic test proposal',
      request: {
        projectId: 'proj-cc-atomic',
        baseRevision: 'rev-0001',
        requestId: 'req-atomic-prop',
        actor: 'agent',
        commands: [trimCmd('60')],
      },
    });
    await expect(
      manager.approveProposal(proposal.proposalId, 'rev-0001', 'after_git_before_journal_commit'),
    ).rejects.toThrow(/Simulated crash/);
    const journal = manager.store.getOpenRecoveryJournals('proj-cc-atomic')[0]!;

    // Force an error on the final journal update inside completeRecoveryJournalAtomically.
    const db = storeDb(manager);
    (db as unknown as { exec: (sql: string) => void }).exec(
      "CREATE TRIGGER fail_journal_commit BEFORE UPDATE OF state ON recovery_journal BEGIN SELECT RAISE(ABORT, 'forced failure'); END;",
    );
    await expect(manager.reconcileRecovery('complete_commit')).rejects.toThrow(/forced failure/);
    // All SQLite writes rolled back together.
    expect(manager.store.getCheckpointByRevision('rev-0002')).toBeNull();
    expect(manager.store.getProposal(proposal.proposalId)?.status).toBe('reviewable');
    expect(
      manager.store.getIdempotencyRecord('proj-cc-atomic', `approve:${proposal.proposalId}`),
    ).toBeNull();
    expect(manager.store.getOpenRecoveryJournals('proj-cc-atomic')).toHaveLength(1);

    // Drop the failing trigger and verify retry completes cleanly with full metadata.
    (db as unknown as { exec: (sql: string) => void }).exec('DROP TRIGGER fail_journal_commit;');
    const rec = await manager.reconcileRecovery('complete_commit');
    expect(rec.activeRevision).toBe('rev-0002');
    expect(manager.store.getCheckpointByRevision('rev-0002')).toMatchObject({
      authorKind: 'agent',
      sourceId: proposal.proposalId,
    });
    expect(manager.store.getProposal(proposal.proposalId)?.status).toBe('applied');
    expect(
      manager.store.getIdempotencyRecord('proj-cc-atomic', `approve:${proposal.proposalId}`),
    ).not.toBeNull();
    expect(journal.journalId).toBeTruthy();

    // Verify restoreCheckpoint metadata fields round-trip cleanly through recovery_journal.
    const restoreHash = sha256Hex('{"requestId":"req-cc-rest","restoreRevision":"rev-0001"}');
    manager.store.upsertRecoveryJournal({
      journalId: 'jrnl-rest-meta',
      projectId: 'proj-cc-atomic',
      operationType: 'checkpoint_restore',
      requestId: 'req-cc-rest',
      fromRevision: 'rev-0002',
      targetRevision: 'rev-0003',
      stagingPath: null,
      backupPath: null,
      state: 'unreconciled',
      payloadHash: restoreHash,
      authorKind: 'restore',
      sourceId: 'rev-0001',
      summary: 'Restored checkpoint rev-0001',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const stored = manager.store
      .getOpenRecoveryJournals('proj-cc-atomic')
      .find((entry) => entry.journalId === 'jrnl-rest-meta');
    expect(stored).toMatchObject({
      payloadHash: restoreHash,
      authorKind: 'restore',
      sourceId: 'rev-0001',
      summary: 'Restored checkpoint rev-0001',
    });
    manager.close();
  });

  it('isolates normal and restore commitRevision commits from unrelated staged and worktree files', async () => {
    // 1. Normal commit + restoreCheckpoint (replaceShotsDir) preserve unrelated index/worktree files
    //    while committing intended shot additions and deletions.
    const c1 = createProject('proj-co-restore');
    await applyEdit(c1.manager, 'proj-co-restore', 'rev-0001', 'req-co-seed', [
      templateCmd('seed-01', 'Keep', { duration: '24', templateId: 'editorial_title' }),
    ]);
    await applyEdit(c1.manager, 'proj-co-restore', 'rev-0002', 'req-co-later', [
      templateCmd('later-02', 'Added Later', { at: '24', duration: '24' }),
    ]);
    fs.writeFileSync(path.join(c1.projectDir, 'unrelated-staged.txt'), 'staged\n');
    fs.writeFileSync(path.join(c1.projectDir, 'shots', 'user-staged.txt'), 'user-staged\n');
    fs.writeFileSync(path.join(c1.projectDir, 'shots', 'user-note.txt'), 'user-note\n');
    git(c1.projectDir, 'add', 'unrelated-staged.txt', 'shots/user-staged.txt');

    await applyEdit(c1.manager, 'proj-co-restore', 'rev-0003', 'req-co-trim', [trimCmd('72')]);
    const editCommitted = git(c1.projectDir, 'show', '--pretty=format:', '--name-only', 'HEAD')
      .split('\n')
      .filter(Boolean);
    expect(editCommitted).not.toContain('unrelated-staged.txt');
    expect(editCommitted).not.toContain('shots/user-staged.txt');
    expect(editCommitted).not.toContain('shots/user-note.txt');
    expect(git(c1.projectDir, 'diff', '--cached', '--name-only').split('\n').sort()).toEqual([
      'shots/user-staged.txt',
      'unrelated-staged.txt',
    ]);

    await c1.manager.restoreCheckpoint('rev-0002', 'req-co-rest');
    expect(fs.existsSync(path.join(c1.projectDir, 'shots', 'seed-01.html'))).toBe(true);
    expect(fs.existsSync(path.join(c1.projectDir, 'shots', 'later-02.html'))).toBe(false);
    expect(fs.readFileSync(path.join(c1.projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
      'user-note\n',
    );
    expect(git(c1.projectDir, 'diff', '--cached', '--name-only').split('\n').sort()).toEqual([
      'shots/user-staged.txt',
      'unrelated-staged.txt',
    ]);
    const restoreCommitted = git(c1.projectDir, 'show', '--pretty=format:', '--name-only', 'HEAD')
      .split('\n')
      .filter(Boolean);
    expect(restoreCommitted).toContain('shots/later-02.html');
    expect(restoreCommitted).not.toContain('unrelated-staged.txt');
    expect(restoreCommitted).not.toContain('shots/user-staged.txt');
    expect(restoreCommitted).not.toContain('shots/user-note.txt');
    c1.manager.close();

    // 2. Interrupted edits with unrelated staged files remain recoverable via both rollback and complete_commit.
    for (const strategy of ['rollback', 'complete_commit'] as const) {
      const pid = `proj-co-int-${strategy}`;
      const ctx = createProject(pid);
      fs.writeFileSync(path.join(ctx.projectDir, 'unrelated-staged.txt'), 'staged\n');
      fs.writeFileSync(path.join(ctx.projectDir, 'shots', 'user-staged.txt'), 'user-staged\n');
      git(ctx.projectDir, 'add', 'unrelated-staged.txt', 'shots/user-staged.txt');
      await expectCrash(
        ctx.manager,
        pid,
        'rev-0001',
        'req-co-int',
        [trimCmd('60'), templateCmd('owned-01', 'Owned', { duration: '24' })],
        'after_git_before_journal_commit',
      );
      const rec = await ctx.manager.reconcileRecovery(strategy);
      expect(rec.activeRevision).toBe(strategy === 'rollback' ? 'rev-0001' : 'rev-0002');
      expect(git(ctx.projectDir, 'diff', '--cached', '--name-only').split('\n').sort()).toEqual([
        'shots/user-staged.txt',
        'unrelated-staged.txt',
      ]);
      ctx.manager.close();
    }
  });

  it('fails closed before mutation on shot path collisions and recovers interrupted replaceShotsDir restores cleanly', async () => {
    // 1. Restore collision: deleted tracked shot replaced by unrelated untracked file.
    const c1 = createProject('proj-co-coll-untracked');
    await applyEdit(c1.manager, 'proj-co-coll-untracked', 'rev-0001', 'req-s1', [
      templateCmd('target-01', 'Originally Tracked', { duration: '24' }),
    ]);
    await c1.manager.restoreCheckpoint('rev-0001', 'req-del-s1');
    expect(fs.existsSync(path.join(c1.projectDir, 'shots', 'target-01.html'))).toBe(false);
    fs.writeFileSync(path.join(c1.projectDir, 'shots', 'target-01.html'), 'USER UNTRACKED\n');
    const head1 = git(c1.projectDir, 'rev-parse', 'HEAD');
    await expect(c1.manager.restoreCheckpoint('rev-0002', 'req-coll-1')).rejects.toMatchObject({
      code: 'UNRECONCILED_RECOVERY_STATE',
    });
    expect(fs.readFileSync(path.join(c1.projectDir, 'shots', 'target-01.html'), 'utf8')).toBe(
      'USER UNTRACKED\n',
    );
    expect(git(c1.projectDir, 'rev-parse', 'HEAD')).toBe(head1);
    expect(c1.manager.readState().metadata.activeRevision).toBe('rev-0003');
    expect(c1.manager.store.getOpenRecoveryJournals('proj-co-coll-untracked')).toHaveLength(0);
    c1.manager.close();

    // 2. Restore collision: deleted tracked shot staged as unrelated user file (absent on disk).
    const c2 = createProject('proj-co-coll-staged');
    await applyEdit(c2.manager, 'proj-co-coll-staged', 'rev-0001', 'req-s2', [
      templateCmd('target-02', 'Originally Tracked', { duration: '24' }),
    ]);
    await c2.manager.restoreCheckpoint('rev-0001', 'req-del-s2');
    fs.writeFileSync(path.join(c2.projectDir, 'shots', 'target-02.html'), 'USER STAGED\n');
    git(c2.projectDir, 'add', 'shots/target-02.html');
    fs.rmSync(path.join(c2.projectDir, 'shots', 'target-02.html'));
    const head2 = git(c2.projectDir, 'rev-parse', 'HEAD');
    await expect(c2.manager.restoreCheckpoint('rev-0002', 'req-coll-2')).rejects.toMatchObject({
      code: 'UNRECONCILED_RECOVERY_STATE',
    });
    expect(git(c2.projectDir, 'show', ':shots/target-02.html')).toBe('USER STAGED');
    expect(fs.existsSync(path.join(c2.projectDir, 'shots', 'target-02.html'))).toBe(false);
    expect(git(c2.projectDir, 'rev-parse', 'HEAD')).toBe(head2);
    expect(c2.manager.store.getOpenRecoveryJournals('proj-co-coll-staged')).toHaveLength(0);
    c2.manager.close();

    // 3. Dirty tracked shot about to be deleted on restore fails closed before mutation.
    const c3 = createProject('proj-co-coll-dirty');
    await applyEdit(c3.manager, 'proj-co-coll-dirty', 'rev-0001', 'req-s3', [
      templateCmd('dirty-03', 'Tracked Shot', { duration: '24' }),
    ]);
    const dirtyPath = path.join(c3.projectDir, 'shots', 'dirty-03.html');
    fs.writeFileSync(dirtyPath, 'USER DIRTY EDIT\n');
    const head3 = git(c3.projectDir, 'rev-parse', 'HEAD');
    await expect(c3.manager.restoreCheckpoint('rev-0001', 'req-coll-3')).rejects.toMatchObject({
      code: 'UNRECONCILED_RECOVERY_STATE',
    });
    expect(fs.readFileSync(dirtyPath, 'utf8')).toBe('USER DIRTY EDIT\n');
    expect(git(c3.projectDir, 'rev-parse', 'HEAD')).toBe(head3);
    expect(c3.manager.store.getOpenRecoveryJournals('proj-co-coll-dirty')).toHaveLength(0);
    c3.manager.close();

    // 4. Interrupted checkpoint_restore (replaceShotsDir) after_rename_before_git recovers cleanly
    //    via both rollback and complete_commit while preserving unrelated user files.
    for (const strategy of ['rollback', 'complete_commit'] as const) {
      const pid = `proj-co-int-restore-${strategy}`;
      const ctx = createProject(pid);
      const rev1Html = ctx.manager.readState().filmHtml;
      await applyEdit(ctx.manager, pid, 'rev-0001', 'req-seed-int-r', [
        templateCmd('later-01', 'Added Later', { duration: '24' }),
      ]);
      fs.writeFileSync(path.join(ctx.projectDir, 'shots', 'user-note.txt'), 'user-note\n');
      fs.writeFileSync(path.join(ctx.projectDir, 'unrelated-staged.txt'), 'staged\n');
      git(ctx.projectDir, 'add', 'unrelated-staged.txt');
      const state = ctx.manager.readState();
      const internalCommit = (
        ctx.manager as unknown as {
          commitRevision: (input: Record<string, unknown>) => unknown;
        }
      ).commitRevision.bind(ctx.manager);
      expect(() =>
        internalCommit({
          metadata: state.metadata,
          nextFilmHtml: rev1Html,
          shotFiles: {},
          replaceShotsDir: true,
          operationType: 'checkpoint_restore',
          authorKind: 'restore',
          sourceId: 'rev-0001',
          requestId: 'req-int-restore',
          payloadHash: sha256Hex('int-restore'),
          summary: 'Restored checkpoint rev-0001',
          faultInjection: 'after_rename_before_git',
        }),
      ).toThrow(/Simulated crash after filesystem rename/);

      const rec = await ctx.manager.reconcileRecovery(strategy);
      expect(rec.activeRevision).toBe(strategy === 'rollback' ? 'rev-0002' : 'rev-0003');
      expect(fs.existsSync(path.join(ctx.projectDir, 'shots', 'later-01.html'))).toBe(
        strategy === 'rollback',
      );
      expect(fs.readFileSync(path.join(ctx.projectDir, 'shots', 'user-note.txt'), 'utf8')).toBe(
        'user-note\n',
      );
      expect(git(ctx.projectDir, 'diff', '--cached', '--name-only')).toBe('unrelated-staged.txt');
      if (strategy === 'complete_commit') {
        expect(ctx.manager.store.getCheckpointByRevision('rev-0003')).toMatchObject({
          authorKind: 'restore',
          sourceId: 'rev-0001',
        });
      }
      ctx.manager.close();
    }

    // 5. Literal exact path handling (no glob expansion on bracketed shot name).
    const c5 = createProject('proj-co-literal');
    const siblingPath = path.join(c5.projectDir, 'shots', 'clip 1.html');
    fs.writeFileSync(siblingPath, 'SIBLING\n');
    git(c5.projectDir, 'add', 'shots/clip 1.html');
    git(
      c5.projectDir,
      '-c',
      'user.name=User',
      '-c',
      'user.email=user@localhost',
      'commit',
      '-m',
      'Add sibling',
    );
    const literalState = c5.manager.readState();
    const commitFn = (
      c5.manager as unknown as {
        commitRevision: (input: Record<string, unknown>) => unknown;
      }
    ).commitRevision.bind(c5.manager);
    commitFn({
      metadata: literalState.metadata,
      nextFilmHtml: literalState.filmHtml,
      shotFiles: { 'shots/clip [1].html': '<p>Literal</p>\n' },
      operationType: 'command',
      authorKind: 'human',
      sourceId: 'req-lit-add',
      requestId: 'req-lit-add',
      payloadHash: sha256Hex('lit-add'),
      summary: 'Add bracketed shot',
    });
    expect(fs.existsSync(path.join(c5.projectDir, 'shots', 'clip [1].html'))).toBe(true);
    expect(fs.readFileSync(siblingPath, 'utf8')).toBe('SIBLING\n');
    c5.manager.close();
  });

  it('preserves trailing-space shot paths in restoreCheckpoint and literal pathspecs across recovery', async () => {
    // 1. restoreCheckpoint preserves trailing-space shot path via raw NUL ls-tree parser on POSIX;
    //    on Windows, trailing space/dot segments fail closed before any journal, disk, or Git write.
    const c1 = createProject('proj-co-trailing');
    try {
      const c1Commit = (
        c1.manager as unknown as {
          commitRevision: (input: Record<string, unknown>) => unknown;
        }
      ).commitRevision.bind(c1.manager);
      const trailingInput = {
        metadata: c1.manager.readState().metadata,
        nextFilmHtml: c1.manager.readState().filmHtml,
        shotFiles: { 'shots/trailing.html ': '<p>Trailing Space</p>\n' },
        operationType: 'command',
        authorKind: 'human',
        sourceId: 'req-tr-add',
        requestId: 'req-tr-add',
        payloadHash: sha256Hex('tr-add'),
        summary: 'Add trailing space shot',
      };
      if (process.platform === 'win32') {
        const siblingPath = path.join(c1.projectDir, 'shots', 'trailing.html');
        fs.writeFileSync(siblingPath, 'NORMALIZED SIBLING\n');
        git(c1.projectDir, 'add', 'shots/trailing.html');
        git(
          c1.projectDir,
          '-c',
          'user.name=User',
          '-c',
          'user.email=user@localhost',
          'commit',
          '-m',
          'Add normalized sibling',
        );
        const headBefore = git(c1.projectDir, 'rev-parse', 'HEAD');
        for (const badPath of ['shots/trailing.html ', 'shots/trailing.html.']) {
          expect(() =>
            c1Commit({ ...trailingInput, shotFiles: { [badPath]: '<p>Bad</p>\n' } }),
          ).toThrow(/Unsupported Windows trailing space or dot/);
        }
        expect(fs.readFileSync(siblingPath, 'utf8')).toBe('NORMALIZED SIBLING\n');
        expect(git(c1.projectDir, 'rev-parse', 'HEAD')).toBe(headBefore);
        expect(c1.manager.store.getOpenRecoveryJournals('proj-co-trailing')).toHaveLength(0);
      } else {
        c1Commit(trailingInput);
        c1Commit({
          metadata: c1.manager.readState().metadata,
          nextFilmHtml: c1.manager.readState().filmHtml,
          shotFiles: {},
          replaceShotsDir: true,
          operationType: 'command',
          authorKind: 'human',
          sourceId: 'req-tr-del',
          requestId: 'req-tr-del',
          payloadHash: sha256Hex('tr-del'),
          summary: 'Remove trailing space shot',
        });
        expect(fs.existsSync(path.join(c1.projectDir, 'shots', 'trailing.html '))).toBe(false);
        await c1.manager.restoreCheckpoint('rev-0002', 'req-tr-restore');
        expect(fs.readFileSync(path.join(c1.projectDir, 'shots', 'trailing.html '), 'utf8')).toBe(
          '<p>Trailing Space</p>\n',
        );
      }
      // Exercise the Windows rejection guard on all platforms too.
      for (const badPath of [
        'shots/trailing.html ',
        'shots/trailing.html.',
        'shots/dir /clip.html',
        'shots/dir./clip.html',
      ]) {
        expect(() => assertSupportedGitPaths([badPath], (msg) => new Error(msg), 'win32')).toThrow(
          /Unsupported Windows trailing space or dot/,
        );
      }
    } finally {
      c1.manager.close();
    }

    // 2. Interrupted bracketed restore with unrelated staged sibling preserves sibling across all
    //    three rollback/complete_commit Git pathspec branches.
    const cases: readonly {
      readonly name: string;
      readonly fault: 'after_rename_before_git' | 'after_git_before_journal_commit';
      readonly strategy: 'rollback' | 'complete_commit';
    }[] = [
      {
        name: 'rollback-no-commit',
        fault: 'after_rename_before_git',
        strategy: 'rollback',
      },
      {
        name: 'rollback-with-commit',
        fault: 'after_git_before_journal_commit',
        strategy: 'rollback',
      },
      {
        name: 'complete-with-commit',
        fault: 'after_rename_before_git',
        strategy: 'complete_commit',
      },
    ];
    for (const tc of cases) {
      const pid = `proj-co-brk-${tc.name}`;
      const ctx = createProject(pid);
      try {
        const commitFn = (
          ctx.manager as unknown as {
            commitRevision: (input: Record<string, unknown>) => unknown;
          }
        ).commitRevision.bind(ctx.manager);
        commitFn({
          metadata: ctx.manager.readState().metadata,
          nextFilmHtml: ctx.manager.readState().filmHtml,
          shotFiles: { 'shots/clip [1].html': '<p>Bracketed</p>\n' },
          operationType: 'command',
          authorKind: 'human',
          sourceId: 'req-brk-add',
          requestId: 'req-brk-add',
          payloadHash: sha256Hex('brk-add'),
          summary: 'Add bracketed shot',
        });
        const state2 = ctx.manager.readState();
        expect(() =>
          commitFn({
            metadata: state2.metadata,
            nextFilmHtml: state2.filmHtml,
            shotFiles: {},
            replaceShotsDir: true,
            operationType: 'checkpoint_restore',
            authorKind: 'restore',
            sourceId: 'rev-0001',
            requestId: 'req-brk-restore',
            payloadHash: sha256Hex('brk-restore'),
            summary: 'Interrupted bracketed restore',
            faultInjection: tc.fault,
          }),
        ).toThrow(/Simulated crash/);

        const siblingPath = path.join(ctx.projectDir, 'shots', 'clip 1.html');
        fs.writeFileSync(siblingPath, 'SIBLING STAGED\n');
        git(ctx.projectDir, 'add', 'shots/clip 1.html');
        const headBefore = git(ctx.projectDir, 'rev-parse', 'HEAD');

        await ctx.manager.reconcileRecovery(tc.strategy);
        expect(git(ctx.projectDir, 'diff', '--cached', '--name-only')).toBe('shots/clip 1.html');
        expect(git(ctx.projectDir, 'show', ':shots/clip 1.html')).toBe('SIBLING STAGED');
        expect(fs.readFileSync(siblingPath, 'utf8')).toBe('SIBLING STAGED\n');

        const headAfter = git(ctx.projectDir, 'rev-parse', 'HEAD');
        if (tc.fault === 'after_rename_before_git' && tc.strategy === 'rollback') {
          expect(headAfter).toBe(headBefore);
        } else {
          expect(headAfter).not.toBe(headBefore);
          const committed = git(
            ctx.projectDir,
            'diff-tree',
            '--no-commit-id',
            '--name-only',
            '-r',
            'HEAD',
          )
            .split('\n')
            .filter(Boolean);
          expect(committed).not.toContain('shots/clip 1.html');
          expect(committed).toContain('shots/clip [1].html');
        }
      } finally {
        ctx.manager.close();
      }
    }

    // 3. Unsupported control-character paths fail closed before any journal, disk, or Git writes.
    const c3 = createProject('proj-co-ctrl');
    try {
      const c3Commit = (
        c3.manager as unknown as {
          commitRevision: (input: Record<string, unknown>) => unknown;
        }
      ).commitRevision.bind(c3.manager);
      const c3HeadBefore = git(c3.projectDir, 'rev-parse', 'HEAD');
      expect(() =>
        c3Commit({
          metadata: c3.manager.readState().metadata,
          nextFilmHtml: c3.manager.readState().filmHtml,
          shotFiles: { 'shots/bad\nname.html': '<p>Bad</p>\n' },
          operationType: 'command',
          authorKind: 'human',
          sourceId: 'req-ctrl-bad',
          requestId: 'req-ctrl-bad',
          payloadHash: sha256Hex('ctrl-bad'),
          summary: 'Add newline path',
        }),
      ).toThrow(/Unsupported control character/);
      expect(git(c3.projectDir, 'rev-parse', 'HEAD')).toBe(c3HeadBefore);
      expect(c3.manager.store.getOpenRecoveryJournals('proj-co-ctrl')).toHaveLength(0);

      // Construct a commit containing a newline-named shot via Git plumbing (no illegal worktree
      // filename on Windows) and verify restore + recovery fail closed before mutation.
      const blobSha = execFileSync(
        'git',
        ['-c', 'core.hooksPath=/dev/null', 'hash-object', '-w', '--stdin'],
        { cwd: c3.projectDir, input: '<p>External Bad</p>\n', encoding: 'utf8' },
      ).trim();
      const shotsTreeSha = execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'mktree', '-z'], {
        cwd: c3.projectDir,
        input: `100644 blob ${blobSha}\tbad\nname.html\0`,
        encoding: 'utf8',
      }).trim();
      const rootEntries = execFileSync(
        'git',
        ['-c', 'core.hooksPath=/dev/null', 'ls-tree', '-z', c3HeadBefore],
        { cwd: c3.projectDir, encoding: 'utf8' },
      )
        .split('\0')
        .filter((entry) => entry && !entry.endsWith('\tshots'));
      rootEntries.push(`040000 tree ${shotsTreeSha}\tshots`);
      const rootTreeSha = execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'mktree', '-z'], {
        cwd: c3.projectDir,
        input: `${rootEntries.join('\0')}\0`,
        encoding: 'utf8',
      }).trim();
      const badHead = execFileSync(
        'git',
        [
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'user.name=User',
          '-c',
          'user.email=user@localhost',
          'commit-tree',
          rootTreeSha,
          '-p',
          c3HeadBefore,
          '-m',
          'External newline shot',
        ],
        { cwd: c3.projectDir, encoding: 'utf8' },
      ).trim();
      git(c3.projectDir, 'update-ref', 'HEAD', badHead);
      c3.manager.store.saveCheckpoint({
        checkpointId: 'cp-bad-ctrl',
        revisionId: 'rev-0001-bad',
        parentRevisionId: 'rev-0001',
        gitCommitSha: badHead,
        authorKind: 'human',
        sourceId: 'ext-bad',
        summary: 'External bad path checkpoint',
        createdAt: new Date().toISOString(),
      });
      await expect(
        c3.manager.restoreCheckpoint('rev-0001-bad', 'req-ctrl-restore'),
      ).rejects.toThrow(/Unsupported control character/);
      expect(git(c3.projectDir, 'rev-parse', 'HEAD')).toBe(badHead);
      expect(c3.manager.store.getOpenRecoveryJournals('proj-co-ctrl')).toHaveLength(0);
      c3.manager.store.upsertRecoveryJournal({
        journalId: 'jrnl-bad-ctrl',
        projectId: 'proj-co-ctrl',
        operationType: 'command',
        requestId: 'req-ctrl-jrnl',
        fromRevision: 'rev-0001-bad',
        targetRevision: 'rev-0002',
        stagingPath: null,
        backupPath: null,
        state: 'pending_git',
        payloadHash: null,
        authorKind: 'human',
        sourceId: 'req-ctrl-jrnl',
        summary: 'Bad path recovery',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await expect(c3.manager.reconcileRecovery('rollback')).rejects.toThrow(
        /Unsupported control character/,
      );
      const metaPath = path.join(c3.projectDir, 'project.json');
      const originalMeta = fs.readFileSync(metaPath, 'utf8');
      fs.writeFileSync(
        metaPath,
        `${JSON.stringify({ ...JSON.parse(originalMeta), activeRevision: 'rev-0002' }, null, 2)}\n`,
      );
      await expect(c3.manager.reconcileRecovery('complete_commit')).rejects.toThrow(
        /Unsupported control character/,
      );
      expect(git(c3.projectDir, 'rev-parse', 'HEAD')).toBe(badHead);
      expect(c3.manager.store.getOpenRecoveryJournals('proj-co-ctrl')).toHaveLength(1);
    } finally {
      c3.manager.close();
    }
  });
});
