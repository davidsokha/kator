import fs from 'node:fs';
import path from 'node:path';
import type { ProjectMetadata } from '@kator/contracts';
import { parseFilmComposition } from '@kator/core';
import { resolveContainedPath } from '../security.js';
import type { StoredJournalDetails } from '../store/sqlite-store.js';

export interface RollbackRecoveryDeps {
  readonly projectDir: string;
  readonly runGit: (args: readonly string[]) => string;
  readonly readGitBlobs: (specs: readonly string[]) => ReadonlyMap<string, string>;
  readonly writeAtomicSync: (targetPath: string, content: string) => void;
  readonly getCheckpointCommit: (revisionId: string) => string | null;
  readonly listRolledBackJournals: (
    projectId: string,
    fromRevision: string,
  ) => readonly StoredJournalDetails[];
  readonly upsertJournal: (entry: StoredJournalDetails) => void;
  readonly createError: (message: string) => Error;
}

interface RollbackBaseline {
  readonly filmHtml: string;
  readonly projectJson: string;
  readonly trackedShots: ReadonlyMap<string, string>;
}

function rollbackCommitSubject(
  journal: Pick<StoredJournalDetails, 'journalId' | 'fromRevision' | 'targetRevision'>,
): string {
  return `Rollback interrupted ${journal.targetRevision} to ${journal.fromRevision} (${journal.journalId})`;
}

function rollbackSubjectJournalId(subject: string): string | null {
  return /^Rollback interrupted .+ to .+ \(([^()]+)\)$/.exec(subject)?.[1] ?? null;
}

function listRelativeFiles(baseDir: string, relPrefix: string): string[] {
  const targetDir = path.join(baseDir, relPrefix);
  if (!fs.existsSync(targetDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const rel = path.posix.join(relPrefix, entry.name);
    if (entry.isDirectory()) results.push(...listRelativeFiles(baseDir, rel));
    else if (entry.isFile()) results.push(rel);
  }
  return results;
}

function readCommitList(deps: RollbackRecoveryDeps, args: readonly string[]): string[] {
  return deps
    .runGit(['-c', 'core.quotePath=false', ...args])
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function gitCommitExists(deps: RollbackRecoveryDeps, sha: string): boolean {
  if (!/^[0-9a-f]{40}$/i.test(sha)) return false;
  try {
    deps.runGit(['cat-file', '-e', `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function singleGitParent(deps: RollbackRecoveryDeps, commitSha: string): string | null {
  const parts = deps
    .runGit(['rev-list', '--parents', '-n', '1', commitSha])
    .split(/\s+/)
    .filter(Boolean);
  return parts.length === 2 ? (parts[1] ?? null) : null;
}

function validateSnapshotMeta(
  deps: RollbackRecoveryDeps,
  metaJson: string,
  expectedProjectId: string,
  expectedRevision: string,
  label: string,
): ProjectMetadata {
  let parsedMeta: ProjectMetadata;
  try {
    parsedMeta = JSON.parse(metaJson) as ProjectMetadata;
  } catch {
    throw deps.createError(`${label} has invalid project.json`);
  }
  if (
    parsedMeta.projectId !== expectedProjectId ||
    parsedMeta.activeRevision !== expectedRevision
  ) {
    throw deps.createError(
      `${label} mismatch: expected ${expectedProjectId}@${expectedRevision}, found ${String(parsedMeta.projectId)}@${String(parsedMeta.activeRevision)}`,
    );
  }
  return parsedMeta;
}

function readRollbackBaseline(
  deps: RollbackRecoveryDeps,
  journal: StoredJournalDetails,
  rollbackCommit: string,
): RollbackBaseline {
  const shotPaths = readCommitList(deps, [
    'ls-tree',
    '-r',
    '--name-only',
    rollbackCommit,
    '--',
    'shots',
  ]);
  const filmSpec = `${rollbackCommit}:film.html`;
  const metaSpec = `${rollbackCommit}:project.json`;
  const blobs = deps.readGitBlobs([
    filmSpec,
    metaSpec,
    ...shotPaths.map((relPath) => `${rollbackCommit}:${relPath}`),
  ]);
  const filmHtml = blobs.get(filmSpec);
  const projectJson = blobs.get(metaSpec);
  if (filmHtml === undefined || projectJson === undefined) {
    throw deps.createError(`Baseline checkpoint commit ${rollbackCommit} is missing project files`);
  }
  const meta = validateSnapshotMeta(
    deps,
    projectJson,
    journal.projectId,
    journal.fromRevision,
    `Baseline checkpoint commit ${rollbackCommit}`,
  );
  parseFilmComposition(filmHtml, meta.defaultTimebase);
  const trackedShots = new Map<string, string>();
  for (const relPath of shotPaths) {
    const content = blobs.get(`${rollbackCommit}:${relPath}`);
    if (content === undefined) {
      throw deps.createError(
        `Baseline checkpoint commit ${rollbackCommit} is missing shot "${relPath}"`,
      );
    }
    trackedShots.set(relPath, content);
  }
  return { filmHtml, projectJson, trackedShots };
}

function assertOnlyOwnedCommitPaths(
  deps: RollbackRecoveryDeps,
  journalId: string,
  baseCommit: string,
  commitSha: string,
): string[] {
  const allChanged = readCommitList(deps, [
    'diff-tree',
    '--no-commit-id',
    '--name-only',
    '-r',
    baseCommit,
    commitSha,
  ]);
  for (const relPath of allChanged) {
    if (relPath !== 'film.html' && relPath !== 'project.json' && !relPath.startsWith('shots/')) {
      throw deps.createError(
        `Cannot roll back "${journalId}": Git commit ${commitSha} contains unrelated file "${relPath}"`,
      );
    }
  }
  return allChanged;
}

function assertMatchesBaselineOwnedPaths(
  deps: RollbackRecoveryDeps,
  journal: StoredJournalDetails,
  baselineCommit: string,
  commitSha: string,
): void {
  const diff = readCommitList(deps, [
    'diff-tree',
    '--no-commit-id',
    '--name-only',
    '-r',
    baselineCommit,
    commitSha,
    '--',
    'film.html',
    'project.json',
    'shots',
  ]);
  if (diff.length > 0) {
    throw deps.createError(
      `Cannot roll back "${journal.journalId}": rollback commit ${commitSha} diverges from baseline ${journal.fromRevision}`,
    );
  }
}

function verifyOwnedInterruptedCommit(
  deps: RollbackRecoveryDeps,
  journal: StoredJournalDetails,
  baseCommit: string,
  commitSha: string,
  stagedShotFiles: ReadonlySet<string> | null,
): string[] {
  if (singleGitParent(deps, commitSha) !== baseCommit) {
    throw deps.createError(
      `Cannot roll back "${journal.journalId}": Git HEAD ${commitSha} does not descend directly from ${baseCommit}`,
    );
  }
  const subject = deps.runGit(['log', '-1', '--format=%s', commitSha]);
  if (!subject.startsWith(`${journal.targetRevision}: `)) {
    throw deps.createError(
      `Cannot roll back "${journal.journalId}": Git HEAD ${commitSha} does not match interrupted revision ${journal.targetRevision}`,
    );
  }
  const metaSpec = `${commitSha}:project.json`;
  const metaJson = deps.readGitBlobs([metaSpec]).get(metaSpec);
  if (metaJson === undefined) {
    throw deps.createError(
      `Cannot roll back "${journal.journalId}": Git HEAD ${commitSha} is missing project.json`,
    );
  }
  validateSnapshotMeta(
    deps,
    metaJson,
    journal.projectId,
    journal.targetRevision,
    `Interrupted commit ${commitSha}`,
  );
  const allChanged = assertOnlyOwnedCommitPaths(deps, journal.journalId, baseCommit, commitSha);
  if (stagedShotFiles) {
    const addedOrModified = readCommitList(deps, [
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '--diff-filter=AM',
      '-r',
      baseCommit,
      commitSha,
      '--',
      'shots',
    ]);
    for (const relPath of addedOrModified) {
      if (!stagedShotFiles.has(relPath)) {
        throw deps.createError(
          `Cannot roll back "${journal.journalId}": shot "${relPath}" in Git HEAD ${commitSha} was not staged by this operation`,
        );
      }
    }
  }
  return allChanged.filter((relPath) => relPath.startsWith('shots/'));
}

function verifyRollbackPair(
  deps: RollbackRecoveryDeps,
  currentJournal: StoredJournalDetails,
  pairJournal: StoredJournalDetails,
  baselineCommit: string,
  rollbackCommit: string,
  stagedShotFiles: ReadonlySet<string> | null,
): string {
  const interruptedCommit = singleGitParent(deps, rollbackCommit);
  const baseBeforeInterrupted = interruptedCommit ? singleGitParent(deps, interruptedCommit) : null;
  if (!interruptedCommit || !baseBeforeInterrupted) {
    throw deps.createError(
      `Cannot roll back "${currentJournal.journalId}": rollback commit ${rollbackCommit} has unexpected history`,
    );
  }
  assertOnlyOwnedCommitPaths(deps, currentJournal.journalId, interruptedCommit, rollbackCommit);
  assertMatchesBaselineOwnedPaths(deps, currentJournal, baselineCommit, rollbackCommit);
  verifyOwnedInterruptedCommit(
    deps,
    pairJournal,
    baseBeforeInterrupted,
    interruptedCommit,
    stagedShotFiles,
  );
  return baseBeforeInterrupted;
}

function verifyRolledBackBaselineChain(
  deps: RollbackRecoveryDeps,
  journal: StoredJournalDetails,
  baselineCommit: string,
  startCommit: string,
  rolledBackById: ReadonlyMap<string, StoredJournalDetails>,
): void {
  const seenJournalIds = new Set<string>([journal.journalId]);
  let cursor = startCommit;
  while (cursor !== baselineCommit) {
    const subject = deps.runGit(['log', '-1', '--format=%s', cursor]);
    const priorId = rollbackSubjectJournalId(subject);
    const prior = priorId ? rolledBackById.get(priorId) : undefined;
    if (
      !priorId ||
      !prior ||
      seenJournalIds.has(priorId) ||
      subject !== rollbackCommitSubject(prior)
    ) {
      throw deps.createError(
        `Cannot roll back "${journal.journalId}": Git commit ${cursor} does not match a recorded rollback for ${journal.fromRevision}`,
      );
    }
    seenJournalIds.add(priorId);
    cursor = verifyRollbackPair(deps, journal, prior, baselineCommit, cursor, null);
  }
}

function verifyHeadForRollback(
  deps: RollbackRecoveryDeps,
  journal: StoredJournalDetails,
  baselineCommit: string,
  currentHead: string,
  rolledBackById: ReadonlyMap<string, StoredJournalDetails>,
  stagedShotFiles: ReadonlySet<string> | null,
): { readonly needsCommit: boolean; readonly interruptedCommitShotFiles: string[] } {
  if (currentHead === baselineCommit) {
    return { needsCommit: false, interruptedCommitShotFiles: [] };
  }
  const subject = deps.runGit(['log', '-1', '--format=%s', currentHead]);
  if (subject === rollbackCommitSubject(journal)) {
    const baseBeforeInterrupted = verifyRollbackPair(
      deps,
      journal,
      journal,
      baselineCommit,
      currentHead,
      stagedShotFiles,
    );
    verifyRolledBackBaselineChain(
      deps,
      journal,
      baselineCommit,
      baseBeforeInterrupted,
      rolledBackById,
    );
    return { needsCommit: false, interruptedCommitShotFiles: [] };
  }
  const priorId = rollbackSubjectJournalId(subject);
  if (priorId && priorId !== journal.journalId && rolledBackById.has(priorId)) {
    verifyRolledBackBaselineChain(deps, journal, baselineCommit, currentHead, rolledBackById);
    return { needsCommit: false, interruptedCommitShotFiles: [] };
  }
  const baseBeforeInterrupted = singleGitParent(deps, currentHead);
  if (!baseBeforeInterrupted) {
    throw deps.createError(
      `Cannot roll back "${journal.journalId}": Git HEAD ${currentHead} has unexpected history`,
    );
  }
  verifyRolledBackBaselineChain(
    deps,
    journal,
    baselineCommit,
    baseBeforeInterrupted,
    rolledBackById,
  );
  const interruptedCommitShotFiles = verifyOwnedInterruptedCommit(
    deps,
    journal,
    baseBeforeInterrupted,
    currentHead,
    stagedShotFiles,
  );
  return { needsCommit: true, interruptedCommitShotFiles };
}

/**
 * Rolls back one unreconciled recovery journal against its verified baseline checkpoint commit,
 * preserving unrelated Git index entries and user files under `shots/`.
 */
export function rollbackRecoveryJournal(
  deps: RollbackRecoveryDeps,
  journal: StoredJournalDetails,
  now: string,
): void {
  const baselineCommit = deps.getCheckpointCommit(journal.fromRevision);
  if (!baselineCommit || !gitCommitExists(deps, baselineCommit)) {
    throw deps.createError(
      `Cannot roll back "${journal.journalId}": baseline checkpoint "${journal.fromRevision}" is missing or invalid in Git`,
    );
  }

  const baseline = readRollbackBaseline(deps, journal, baselineCommit);
  const hasStagingDir = Boolean(journal.stagingPath && fs.existsSync(journal.stagingPath));
  const stagedShotFiles =
    hasStagingDir && journal.stagingPath ? listRelativeFiles(journal.stagingPath, 'shots') : [];
  const currentHead = deps.runGit(['rev-parse', 'HEAD']);
  const rolledBackById = new Map(
    deps
      .listRolledBackJournals(journal.projectId, journal.fromRevision)
      .map((entry) => [entry.journalId, entry]),
  );
  const { needsCommit, interruptedCommitShotFiles } = verifyHeadForRollback(
    deps,
    journal,
    baselineCommit,
    currentHead,
    rolledBackById,
    hasStagingDir ? new Set(stagedShotFiles) : null,
  );

  const ownedAddedShots = new Set(
    [...interruptedCommitShotFiles, ...stagedShotFiles].filter(
      (relPath) => !baseline.trackedShots.has(relPath),
    ),
  );
  deps.writeAtomicSync(resolveContainedPath(deps.projectDir, 'film.html'), baseline.filmHtml);
  deps.writeAtomicSync(resolveContainedPath(deps.projectDir, 'project.json'), baseline.projectJson);
  fs.mkdirSync(resolveContainedPath(deps.projectDir, 'shots'), { recursive: true });
  for (const [relPath, content] of baseline.trackedShots) {
    deps.writeAtomicSync(resolveContainedPath(deps.projectDir, relPath), content);
  }
  for (const relPath of ownedAddedShots) {
    fs.rmSync(resolveContainedPath(deps.projectDir, relPath), { force: true });
  }

  const ownedPaths = [
    ...new Set([
      'film.html',
      'project.json',
      ...baseline.trackedShots.keys(),
      ...interruptedCommitShotFiles,
    ]),
  ];
  if (needsCommit) {
    deps.runGit(['add', '-A', '--', ...ownedPaths]);
    if (deps.runGit(['status', '--porcelain', '--', ...ownedPaths])) {
      deps.runGit([
        '-c',
        'user.name=Kator',
        '-c',
        'user.email=kator@localhost',
        'commit',
        '--only',
        '-m',
        rollbackCommitSubject(journal),
        '--',
        ...ownedPaths,
      ]);
    }
  } else {
    const checkPaths = [...new Set([...ownedPaths, ...stagedShotFiles])];
    if (deps.runGit(['diff', '--cached', '--name-only', '--', ...checkPaths])) {
      deps.runGit(['reset', '-q', 'HEAD', '--', ...checkPaths]);
    }
  }

  // Remove staging only after disk restore and Git sync succeed so retries still know owned paths.
  if (journal.stagingPath && fs.existsSync(journal.stagingPath)) {
    fs.rmSync(journal.stagingPath, { recursive: true, force: true });
  }
  deps.upsertJournal({
    ...journal,
    state: 'rolled_back',
    errorMessage: 'Rolled back interrupted transaction cleanly',
    updatedAt: now,
  });
}
