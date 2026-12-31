import fs from 'node:fs';
import path from 'node:path';
import type { CheckpointRecord, ProjectMetadata } from '@kator/contracts';
import { parseFilmComposition } from '@kator/core';
import { resolveContainedPath } from '../security.js';
import type { StoredJournalDetails } from '../store/sqlite-store.js';

export interface RollbackRecoveryDeps {
  readonly projectDir: string;
  readonly runGit: (args: readonly string[]) => string;
  readonly runGitRaw: (args: readonly string[]) => string;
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

export interface CompleteCommitDeps extends RollbackRecoveryDeps {
  readonly getCheckpoint: (revisionId: string) => CheckpointRecord | null;
  readonly preflightCompletion: (input: {
    readonly journal: StoredJournalDetails;
    readonly checkpoint: CheckpointRecord | null;
    readonly expectedCommitSha: string | null;
    readonly requireExactCheckpointMeta: boolean;
    readonly idempotencyRecord?: {
      readonly projectId: string;
      readonly requestId: string;
      readonly payloadHash: string;
    } | null;
    readonly appliedProposalId?: string | null;
    readonly createError: (message: string) => Error;
  }) => void;
  readonly completeAtomically: (input: {
    readonly journal: StoredJournalDetails;
    readonly now: string;
    readonly checkpoint: CheckpointRecord;
    readonly requireExactCheckpointMeta: boolean;
    readonly idempotencyRecord?: {
      readonly projectId: string;
      readonly requestId: string;
      readonly payloadHash: string;
      readonly responseJson: string;
    } | null;
    readonly appliedProposalId?: string | null;
    readonly errorMessage?: string | null;
    readonly createError: (message: string) => Error;
  }) => { readonly appliedProposalTransition: boolean };
  readonly createCheckpointId: () => string;
}

export interface CompleteCommitOutcome {
  readonly legacyMetadataMissing: boolean;
  readonly appliedProposalTransition: boolean;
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

function recoveredCommitSubject(
  journal: Pick<StoredJournalDetails, 'journalId' | 'targetRevision'>,
): string {
  return `Recovered commit ${journal.targetRevision} (${journal.journalId})`;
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

export function literalGitSpecs(paths: readonly string[]): string[] {
  return paths.map((relPath) => `:(literal)${relPath}`);
}

export function assertSupportedGitPaths(
  paths: readonly string[],
  createError: (message: string) => Error,
  platform: NodeJS.Platform = process.platform,
): void {
  for (const relPath of paths) {
    if (relPath.length === 0 || /[\0\r\n]/.test(relPath)) {
      throw createError(`Unsupported control character in Git path ${JSON.stringify(relPath)}`);
    }
    if (platform === 'win32' && relPath.split('/').some((seg) => /[ .]$/.test(seg))) {
      throw createError(
        `Unsupported Windows trailing space or dot in Git path ${JSON.stringify(relPath)}`,
      );
    }
  }
}

export function readGitNullList(
  runGitRaw: (args: readonly string[]) => string,
  args: readonly string[],
  createError: (message: string) => Error,
): string[] {
  const paths = runGitRaw(['-c', 'core.quotePath=false', ...args])
    .split('\0')
    .filter(Boolean);
  assertSupportedGitPaths(paths, createError);
  return paths;
}

function readCommitList(deps: RollbackRecoveryDeps, args: readonly string[]): string[] {
  return readGitNullList(deps.runGitRaw, args, deps.createError);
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
    '-z',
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
    '-z',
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
    '-z',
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
  if (
    !subject.startsWith(`${journal.targetRevision}: `) &&
    subject !== recoveredCommitSubject(journal)
  ) {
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
      '-z',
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
  assertSupportedGitPaths(stagedShotFiles, deps.createError);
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
    const ownedSpecs = literalGitSpecs(ownedPaths);
    deps.runGit(['add', '-A', '--', ...ownedSpecs]);
    if (deps.runGitRaw(['status', '--porcelain', '-z', '--', ...ownedSpecs])) {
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
        ...ownedSpecs,
      ]);
    }
  } else {
    const checkSpecs = literalGitSpecs([...new Set([...ownedPaths, ...stagedShotFiles])]);
    if (deps.runGitRaw(['diff', '--cached', '-z', '--name-only', '--', ...checkSpecs])) {
      deps.runGit(['reset', '-q', 'HEAD', '--', ...checkSpecs]);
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

function assertDiskMatchesCommit(
  deps: RollbackRecoveryDeps,
  baseCommit: string,
  commitSha: string,
  diskFilmHtml: string,
  diskProjectJson: string,
  stagedShotFiles: readonly string[],
): void {
  const addedOrModifiedShots = readCommitList(deps, [
    'diff-tree',
    '--no-commit-id',
    '--name-only',
    '--diff-filter=AM',
    '-r',
    '-z',
    baseCommit,
    commitSha,
    '--',
    'shots',
  ]);
  const deletedShots = readCommitList(deps, [
    'diff-tree',
    '--no-commit-id',
    '--name-only',
    '--diff-filter=D',
    '-r',
    '-z',
    baseCommit,
    commitSha,
    '--',
    'shots',
  ]);
  const shotsToMatch = [...new Set([...stagedShotFiles, ...addedOrModifiedShots])];
  const filmSpec = `${commitSha}:film.html`;
  const metaSpec = `${commitSha}:project.json`;
  const shotSpecs = shotsToMatch.map((relPath) => `${commitSha}:${relPath}`);
  const blobs = deps.readGitBlobs([filmSpec, metaSpec, ...shotSpecs]);
  if (blobs.get(filmSpec) !== diskFilmHtml || blobs.get(metaSpec) !== diskProjectJson) {
    throw deps.createError(
      `Disk project files do not match Git commit ${commitSha} during complete_commit`,
    );
  }
  for (const relPath of shotsToMatch) {
    const diskPath = resolveContainedPath(deps.projectDir, relPath);
    if (
      !fs.existsSync(diskPath) ||
      blobs.get(`${commitSha}:${relPath}`) !== fs.readFileSync(diskPath, 'utf8')
    ) {
      throw deps.createError(
        `Disk shot "${relPath}" does not match Git commit ${commitSha} during complete_commit`,
      );
    }
  }
  for (const relPath of deletedShots) {
    if (fs.existsSync(resolveContainedPath(deps.projectDir, relPath))) {
      throw deps.createError(
        `Disk shot "${relPath}" should be absent to match Git commit ${commitSha} during complete_commit`,
      );
    }
  }
}

/**
 * Completes one unreconciled recovery journal into Git and SQLite only after verifying disk,
 * staging (when present), and Git HEAD identity match the target revision.
 */
export function completeRecoveryJournal(
  deps: CompleteCommitDeps,
  journal: StoredJournalDetails,
  now: string,
): CompleteCommitOutcome {
  if (journal.state === 'pending_staging') {
    throw deps.createError(
      `Cannot complete pre-rename journal "${journal.journalId}"; roll back instead`,
    );
  }
  const hasCompleteMeta = Boolean(
    journal.payloadHash && journal.authorKind && journal.sourceId && journal.summary,
  );
  if (
    !hasCompleteMeta &&
    (journal.operationType === 'proposal_apply' ||
      journal.operationType === 'checkpoint_restore') &&
    (!journal.authorKind || !journal.sourceId)
  ) {
    throw deps.createError(
      `Cannot complete legacy ${journal.operationType} journal "${journal.journalId}": authorship or source identity is unavailable; roll back instead`,
    );
  }

  const diskFilmPath = resolveContainedPath(deps.projectDir, 'film.html');
  const diskMetaPath = resolveContainedPath(deps.projectDir, 'project.json');
  if (!fs.existsSync(diskFilmPath) || !fs.existsSync(diskMetaPath)) {
    throw deps.createError(
      `Cannot complete "${journal.journalId}": missing film.html or project.json on disk`,
    );
  }
  const diskFilmHtml = fs.readFileSync(diskFilmPath, 'utf8');
  const diskProjectJson = fs.readFileSync(diskMetaPath, 'utf8');
  const diskMeta = validateSnapshotMeta(
    deps,
    diskProjectJson,
    journal.projectId,
    journal.targetRevision,
    `Project disk state for "${journal.journalId}"`,
  );
  const diskDoc = parseFilmComposition(diskFilmHtml, diskMeta.defaultTimebase);
  const hasStagingDir = Boolean(journal.stagingPath && fs.existsSync(journal.stagingPath));
  const stagedShotFiles =
    hasStagingDir && journal.stagingPath ? listRelativeFiles(journal.stagingPath, 'shots') : [];
  assertSupportedGitPaths(stagedShotFiles, deps.createError);
  if (hasStagingDir && journal.stagingPath) {
    const stagedFilm = path.join(journal.stagingPath, 'film.html');
    const stagedMeta = path.join(journal.stagingPath, 'project.json');
    if (!fs.existsSync(stagedFilm) || !fs.existsSync(stagedMeta)) {
      throw deps.createError(
        `Cannot complete "${journal.journalId}": staging snapshot is missing film.html or project.json`,
      );
    }
    if (
      fs.readFileSync(stagedFilm, 'utf8') !== diskFilmHtml ||
      fs.readFileSync(stagedMeta, 'utf8') !== diskProjectJson
    ) {
      throw deps.createError(
        `Cannot complete "${journal.journalId}": disk state does not match staging snapshot`,
      );
    }
    for (const relPath of stagedShotFiles) {
      const stagedPath = resolveContainedPath(journal.stagingPath, relPath);
      const diskPath = resolveContainedPath(deps.projectDir, relPath);
      if (
        !fs.existsSync(diskPath) ||
        fs.readFileSync(stagedPath, 'utf8') !== fs.readFileSync(diskPath, 'utf8')
      ) {
        throw deps.createError(
          `Cannot complete "${journal.journalId}": disk shot "${relPath}" does not match staging snapshot`,
        );
      }
    }
  }

  const baselineCommit = deps.getCheckpointCommit(journal.fromRevision);
  if (!baselineCommit || !gitCommitExists(deps, baselineCommit)) {
    throw deps.createError(
      `Cannot complete "${journal.journalId}": baseline checkpoint "${journal.fromRevision}" is missing or invalid in Git`,
    );
  }
  const trackedBaselineShots = readCommitList(deps, [
    'ls-tree',
    '-r',
    '-z',
    '--name-only',
    baselineCommit,
    '--',
    'shots',
  ]);
  const trackedBaselineSet = new Set(trackedBaselineShots);
  const stagedShotSet = new Set(stagedShotFiles);
  for (const clip of diskDoc.tracks.flatMap((t) => t.clips)) {
    const rel = clip.sourcePath?.replaceAll('\\', '/');
    if (
      rel?.startsWith('shots/') &&
      (trackedBaselineSet.has(rel) || stagedShotSet.has(rel)) &&
      !fs.existsSync(resolveContainedPath(deps.projectDir, rel))
    ) {
      throw deps.createError(
        `Cannot complete "${journal.journalId}": missing referenced shot "${rel}" on disk`,
      );
    }
  }

  const currentHead = deps.runGit(['rev-parse', 'HEAD']);
  const rolledBackById = new Map(
    deps
      .listRolledBackJournals(journal.projectId, journal.fromRevision)
      .map((entry) => [entry.journalId, entry]),
  );

  let needsCommit = false;
  if (currentHead === baselineCommit) {
    needsCommit = true;
  } else {
    const subject = deps.runGit(['log', '-1', '--format=%s', currentHead]);
    const priorId = rollbackSubjectJournalId(subject);
    if (priorId && priorId !== journal.journalId && rolledBackById.has(priorId)) {
      verifyRolledBackBaselineChain(deps, journal, baselineCommit, currentHead, rolledBackById);
      needsCommit = true;
    } else {
      const baseBeforeCurrent = singleGitParent(deps, currentHead);
      if (!baseBeforeCurrent) {
        throw deps.createError(
          `Cannot complete "${journal.journalId}": Git HEAD ${currentHead} has unexpected history`,
        );
      }
      verifyRolledBackBaselineChain(
        deps,
        journal,
        baselineCommit,
        baseBeforeCurrent,
        rolledBackById,
      );
      if (subject === recoveredCommitSubject(journal)) {
        const metaSpec = `${currentHead}:project.json`;
        const metaJson = deps.readGitBlobs([metaSpec]).get(metaSpec);
        if (metaJson === undefined) {
          throw deps.createError(
            `Cannot complete "${journal.journalId}": recovered commit ${currentHead} is missing project.json`,
          );
        }
        validateSnapshotMeta(
          deps,
          metaJson,
          journal.projectId,
          journal.targetRevision,
          `Recovered commit ${currentHead}`,
        );
        assertOnlyOwnedCommitPaths(deps, journal.journalId, baseBeforeCurrent, currentHead);
      } else {
        verifyOwnedInterruptedCommit(
          deps,
          journal,
          baseBeforeCurrent,
          currentHead,
          hasStagingDir ? new Set(stagedShotFiles) : null,
        );
      }
      assertDiskMatchesCommit(
        deps,
        baseBeforeCurrent,
        currentHead,
        diskFilmHtml,
        diskProjectJson,
        stagedShotFiles,
      );
    }
  }

  const appliedProposalId =
    hasCompleteMeta && journal.operationType === 'proposal_apply' && journal.sourceId
      ? journal.sourceId
      : null;
  const preflightCheckpoint = deps.getCheckpoint(journal.targetRevision);
  deps.preflightCompletion({
    journal,
    checkpoint: needsCommit
      ? null
      : {
          checkpointId: preflightCheckpoint?.checkpointId ?? '',
          revisionId: journal.targetRevision,
          parentRevisionId: journal.fromRevision,
          gitCommitSha: currentHead,
          authorKind: journal.authorKind ?? 'human',
          sourceId: journal.sourceId ?? journal.requestId,
          summary: journal.summary ?? `Recovered checkpoint ${journal.targetRevision}`,
          createdAt: preflightCheckpoint?.createdAt ?? now,
        },
    expectedCommitSha: needsCommit ? null : currentHead,
    requireExactCheckpointMeta: hasCompleteMeta,
    idempotencyRecord:
      hasCompleteMeta && journal.payloadHash
        ? {
            projectId: journal.projectId,
            requestId: journal.requestId,
            payloadHash: journal.payloadHash,
          }
        : null,
    appliedProposalId,
    createError: deps.createError,
  });

  if (needsCommit) {
    if (!hasStagingDir) {
      throw deps.createError(
        `Cannot complete "${journal.journalId}": staging snapshot is missing while Git HEAD is still at baseline; roll back instead`,
      );
    }
    const deletedShots = trackedBaselineShots.filter(
      (relPath) => !fs.existsSync(resolveContainedPath(deps.projectDir, relPath)),
    );
    const ownedPaths = [
      ...new Set(['film.html', 'project.json', ...stagedShotFiles, ...deletedShots]),
    ];
    const ownedSpecs = literalGitSpecs(ownedPaths);
    deps.runGit(['add', '-A', '--', ...ownedSpecs]);
    if (deps.runGitRaw(['status', '--porcelain', '-z', '--', ...ownedSpecs])) {
      deps.runGit([
        '-c',
        'user.name=Kator',
        '-c',
        'user.email=kator@localhost',
        'commit',
        '--only',
        '-m',
        recoveredCommitSubject(journal),
        '--',
        ...ownedSpecs,
      ]);
    }
  }

  const headSha = deps.runGit(['rev-parse', 'HEAD']);
  const existingCheckpoint = deps.getCheckpoint(journal.targetRevision);
  const checkpoint: CheckpointRecord = {
    checkpointId: existingCheckpoint?.checkpointId ?? deps.createCheckpointId(),
    revisionId: journal.targetRevision,
    parentRevisionId: journal.fromRevision,
    gitCommitSha: headSha,
    authorKind: journal.authorKind ?? 'human',
    sourceId: journal.sourceId ?? journal.requestId,
    summary: journal.summary ?? `Recovered checkpoint ${journal.targetRevision}`,
    createdAt: existingCheckpoint?.createdAt ?? now,
  };
  const idempotencyRecord =
    hasCompleteMeta && journal.payloadHash
      ? {
          projectId: journal.projectId,
          requestId: journal.requestId,
          payloadHash: journal.payloadHash,
          responseJson: JSON.stringify({
            revisionId: journal.targetRevision,
            checkpoint,
            metadata: diskMeta,
            filmHtml: diskFilmHtml,
            document: diskDoc,
            deduplicated: false,
          }),
        }
      : null;
  const { appliedProposalTransition } = deps.completeAtomically({
    journal,
    now,
    checkpoint,
    requireExactCheckpointMeta: hasCompleteMeta,
    idempotencyRecord,
    appliedProposalId,
    createError: deps.createError,
    ...(hasCompleteMeta
      ? {}
      : {
          errorMessage:
            'Completed without idempotency record: legacy recovery journal lacked recorded payload metadata',
        }),
  });
  if (journal.stagingPath && fs.existsSync(journal.stagingPath)) {
    fs.rmSync(journal.stagingPath, { recursive: true, force: true });
  }
  return { legacyMetadataMissing: !hasCompleteMeta, appliedProposalTransition };
}
