import { generatedClipHash, keptGeneratedClip } from '../clips/generated-clips.js';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  PHASE_0_PROJECT_SCHEMA_VERSION,
  type CheckpointRecord,
  type DiagnosticEntry,
  type EditCommand,
  type EditRequest,
  type KatorErrorCode,
  type ProjectMetadata,
  type ProposalRecord,
  type RecoveryJournalRecord,
  type SelectedAudioStream,
  type StreamInventory,
} from '@kator/contracts';
import {
  CoreValidationError,
  canonicalJson,
  compileAndLintRoughCut,
  lintEdit,
  inferMediaKind,
  parseFilmComposition,
  propsFrom,
  validateAndCompileEditBatch,
  validateEditRequest,
  type AssembleRoughCutPlan,
  type CompiledEditResult,
  type ParsedFilmDocument,
  type RoughCutRepairSummary,
} from '@kator/core';
import { resolveContainedPath } from '../security.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { KatorSqliteStore, type StoredJournalDetails } from '../store/sqlite-store.js';
import { selectionMatches } from '../audio-selection.js';
import {
  keepSoundEffect,
  keptSoundEffect,
  librarySoundId,
  librarySoundMediaId,
} from '../sound-effects.js';
import { MADE_MEDIA_DIR, locateMedia, withLocatedMedia } from './locate-media.js';
import { shotReader } from '../templates/template-clips.js';
import { probeFileForImport, sha256FileContents, type ImportedAsset } from '../media-import.js';

export type CrashFaultStage =
  'before_rename' | 'after_rename_before_git' | 'after_git_before_journal_commit';

export class ServerOperationError extends Error {
  readonly code: KatorErrorCode;
  readonly statusCode: number;

  constructor(code: KatorErrorCode, message: string, statusCode = 400) {
    super(message);
    this.name = 'ServerOperationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ProjectOpenResult {
  readonly projectDir: string;
  readonly runtimeDir: string;
  readonly metadata: ProjectMetadata;
  readonly document: ParsedFilmDocument;
  readonly filmHtml: string;
  readonly unreconciledJournals: readonly RecoveryJournalRecord[];
}

export interface AppliedMutationResult {
  readonly revisionId: string;
  readonly checkpoint: CheckpointRecord;
  readonly metadata: ProjectMetadata;
  readonly filmHtml: string;
  readonly document: ParsedFilmDocument;
  readonly deduplicated: boolean;
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function gitEnvironment(gitBinary: string): NodeJS.ProcessEnv {
  const gitDirectory = path.dirname(gitBinary);
  const currentPath = process.env['PATH'] ?? '';
  const env: NodeJS.ProcessEnv = {
    PATH: currentPath ? `${gitDirectory}${path.delimiter}${currentPath}` : gitDirectory,
    HOME: process.env['HOME'] ?? process.env['USERPROFILE'] ?? '/tmp',
    GIT_TERMINAL_PROMPT: '0',
  };
  // Portable Git for Windows needs the Windows system directories; pass only non-secret
  // machine settings so provider credentials never reach the Git child process.
  for (const key of ['SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE'] as const) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

const GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

function runGit(projectDir: string, args: readonly string[]): string {
  const gitBinary = resolveRuntimeTool('git');
  // This history is internal to Kator. Never run the user's global or repository hooks on it; they
  // could block a checkpoint, and the packaged Git has no shell to run them with.
  return execFileSync(gitBinary, ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: projectDir,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    windowsHide: true,
    // Kept out of the terminal: Git's line-ending warnings mean nothing to the person. A failed
    // command still carries them in its error.
    stdio: ['ignore', 'pipe', 'pipe'],
    env: gitEnvironment(gitBinary),
  }).trim();
}

/** Reads the current HEAD commit SHA directly from `.git` when possible to avoid a `git.exe` spawn. */
function readGitHeadSha(projectDir: string): string {
  try {
    const gitDir = path.join(projectDir, '.git');
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/i.test(head)) return head;
    const refMatch = /^ref:\s+(.+)$/.exec(head);
    if (refMatch?.[1]) {
      const refPath = path.join(gitDir, ...refMatch[1].split('/'));
      if (fs.existsSync(refPath)) {
        const sha = fs.readFileSync(refPath, 'utf8').trim();
        if (/^[0-9a-f]{40}$/i.test(sha)) return sha;
      }
    }
  } catch {
    // Fall back to `git rev-parse HEAD` (e.g. packed-refs or unusual gitdir layout).
  }
  return runGit(projectDir, ['rev-parse', 'HEAD']);
}

/** Reads multiple blobs from a Git commit in a single `git cat-file --batch` invocation. */
function gitCommitExists(projectDir: string, sha: string): boolean {
  if (!/^[0-9a-f]{40}$/i.test(sha)) return false;
  try {
    runGit(projectDir, ['cat-file', '-e', `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function listRelativeFiles(baseDir: string, relPrefix: string): string[] {
  const targetDir = path.join(baseDir, relPrefix);
  if (!fs.existsSync(targetDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const rel = path.posix.join(relPrefix, entry.name);
    if (entry.isDirectory()) {
      results.push(...listRelativeFiles(baseDir, rel));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results;
}

function validateSnapshotMeta(
  metaJson: string,
  expectedProjectId: string,
  expectedRevision: string,
  label: string,
): ProjectMetadata {
  let parsedMeta: ProjectMetadata;
  try {
    parsedMeta = JSON.parse(metaJson) as ProjectMetadata;
  } catch {
    throw new ServerOperationError(
      'UNRECONCILED_RECOVERY_STATE',
      `${label} has invalid project.json`,
      409,
    );
  }
  if (
    parsedMeta.projectId !== expectedProjectId ||
    parsedMeta.activeRevision !== expectedRevision
  ) {
    throw new ServerOperationError(
      'UNRECONCILED_RECOVERY_STATE',
      `${label} mismatch: expected ${expectedProjectId}@${expectedRevision}, found ${String(parsedMeta.projectId)}@${String(parsedMeta.activeRevision)}`,
      409,
    );
  }
  return parsedMeta;
}

function readGitCommitList(projectDir: string, args: readonly string[]): string[] {
  const out = runGit(projectDir, ['-c', 'core.quotePath=false', ...args]);
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function singleGitParent(projectDir: string, commitSha: string): string | null {
  const parts = runGit(projectDir, ['rev-list', '--parents', '-n', '1', commitSha])
    .split(/\s+/)
    .filter(Boolean);
  return parts.length === 2 ? (parts[1] ?? null) : null;
}

function readRollbackBaseline(
  projectDir: string,
  journal: StoredJournalDetails,
  rollbackCommit: string,
): {
  readonly filmHtml: string;
  readonly projectJson: string;
  readonly trackedShots: ReadonlyMap<string, string>;
} {
  const shotPaths = readGitCommitList(projectDir, [
    'ls-tree',
    '-r',
    '--name-only',
    rollbackCommit,
    '--',
    'shots',
  ]);
  const filmSpec = `${rollbackCommit}:film.html`;
  const metaSpec = `${rollbackCommit}:project.json`;
  const shotSpecs = shotPaths.map((relPath) => `${rollbackCommit}:${relPath}`);
  const blobs = readGitBlobs(projectDir, [filmSpec, metaSpec, ...shotSpecs]);
  const filmHtml = blobs.get(filmSpec);
  const projectJson = blobs.get(metaSpec);
  if (filmHtml === undefined || projectJson === undefined) {
    throw new ServerOperationError(
      'UNRECONCILED_RECOVERY_STATE',
      `Baseline checkpoint commit ${rollbackCommit} is missing project files`,
      409,
    );
  }
  const meta = validateSnapshotMeta(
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
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        `Baseline checkpoint commit ${rollbackCommit} is missing shot "${relPath}"`,
        409,
      );
    }
    trackedShots.set(relPath, content);
  }
  return { filmHtml, projectJson, trackedShots };
}

function rollbackCommitSubject(
  journal: Pick<StoredJournalDetails, 'journalId' | 'fromRevision' | 'targetRevision'>,
): string {
  return `Rollback interrupted ${journal.targetRevision} to ${journal.fromRevision} (${journal.journalId})`;
}

function rollbackSubjectJournalId(subject: string): string | null {
  const match = /^Rollback interrupted .+ to .+ \(([^()]+)\)$/.exec(subject);
  return match?.[1] ?? null;
}

function assertOnlyOwnedCommitPaths(
  projectDir: string,
  journalId: string,
  baseCommit: string,
  commitSha: string,
): string[] {
  const allChanged = readGitCommitList(projectDir, [
    'diff-tree',
    '--no-commit-id',
    '--name-only',
    '-r',
    baseCommit,
    commitSha,
  ]);
  for (const relPath of allChanged) {
    if (relPath !== 'film.html' && relPath !== 'project.json' && !relPath.startsWith('shots/')) {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        `Cannot roll back "${journalId}": Git commit ${commitSha} contains unrelated file "${relPath}"`,
        409,
      );
    }
  }
  return allChanged;
}

function assertMatchesBaselineOwnedPaths(
  projectDir: string,
  journal: StoredJournalDetails,
  baselineCommit: string,
  commitSha: string,
): void {
  const remainingDiff = readGitCommitList(projectDir, [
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
  if (remainingDiff.length > 0) {
    throw new ServerOperationError(
      'UNRECONCILED_RECOVERY_STATE',
      `Cannot roll back "${journal.journalId}": rollback commit ${commitSha} diverges from baseline ${journal.fromRevision}`,
      409,
    );
  }
}

function verifyOwnedInterruptedCommit(
  projectDir: string,
  journal: StoredJournalDetails,
  baseCommit: string,
  commitSha: string,
  stagedShotFiles: ReadonlySet<string> | null,
): string[] {
  const parent = singleGitParent(projectDir, commitSha);
  if (parent !== baseCommit) {
    throw new ServerOperationError(
      'UNRECONCILED_RECOVERY_STATE',
      `Cannot roll back "${journal.journalId}": Git HEAD ${commitSha} does not descend directly from ${baseCommit}`,
      409,
    );
  }
  const subject = runGit(projectDir, ['log', '-1', '--format=%s', commitSha]);
  if (!subject.startsWith(`${journal.targetRevision}: `)) {
    throw new ServerOperationError(
      'UNRECONCILED_RECOVERY_STATE',
      `Cannot roll back "${journal.journalId}": Git HEAD ${commitSha} does not match interrupted revision ${journal.targetRevision}`,
      409,
    );
  }
  const metaSpec = `${commitSha}:project.json`;
  const metaJson = readGitBlobs(projectDir, [metaSpec]).get(metaSpec);
  if (metaJson === undefined) {
    throw new ServerOperationError(
      'UNRECONCILED_RECOVERY_STATE',
      `Cannot roll back "${journal.journalId}": Git HEAD ${commitSha} is missing project.json`,
      409,
    );
  }
  validateSnapshotMeta(
    metaJson,
    journal.projectId,
    journal.targetRevision,
    `Interrupted commit ${commitSha}`,
  );
  const allChanged = assertOnlyOwnedCommitPaths(
    projectDir,
    journal.journalId,
    baseCommit,
    commitSha,
  );
  if (stagedShotFiles) {
    const addedOrModifiedShots = readGitCommitList(projectDir, [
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
    for (const relPath of addedOrModifiedShots) {
      if (!stagedShotFiles.has(relPath)) {
        throw new ServerOperationError(
          'UNRECONCILED_RECOVERY_STATE',
          `Cannot roll back "${journal.journalId}": shot "${relPath}" in Git HEAD ${commitSha} was not staged by this operation`,
          409,
        );
      }
    }
  }
  return allChanged.filter((relPath) => relPath.startsWith('shots/'));
}

function verifyRolledBackBaselineChain(
  projectDir: string,
  journal: StoredJournalDetails,
  baselineCommit: string,
  startCommit: string,
  rolledBackById: ReadonlyMap<string, StoredJournalDetails>,
): void {
  const seenJournalIds = new Set<string>([journal.journalId]);
  let cursor = startCommit;
  while (cursor !== baselineCommit) {
    const subject = runGit(projectDir, ['log', '-1', '--format=%s', cursor]);
    const priorId = rollbackSubjectJournalId(subject);
    const prior = priorId ? rolledBackById.get(priorId) : undefined;
    if (
      !priorId ||
      !prior ||
      seenJournalIds.has(priorId) ||
      subject !== rollbackCommitSubject(prior)
    ) {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        `Cannot roll back "${journal.journalId}": Git commit ${cursor} does not match a recorded rollback for ${journal.fromRevision}`,
        409,
      );
    }
    seenJournalIds.add(priorId);
    assertMatchesBaselineOwnedPaths(projectDir, journal, baselineCommit, cursor);
    const interruptedCommit = singleGitParent(projectDir, cursor);
    const baseBeforeInterrupted = interruptedCommit
      ? singleGitParent(projectDir, interruptedCommit)
      : null;
    if (!interruptedCommit || !baseBeforeInterrupted) {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        `Cannot roll back "${journal.journalId}": rollback commit ${cursor} has unexpected history`,
        409,
      );
    }
    assertOnlyOwnedCommitPaths(projectDir, journal.journalId, interruptedCommit, cursor);
    verifyOwnedInterruptedCommit(projectDir, prior, baseBeforeInterrupted, interruptedCommit, null);
    cursor = baseBeforeInterrupted;
  }
}

function verifyHeadForRollback(
  projectDir: string,
  journal: StoredJournalDetails,
  baselineCommit: string,
  currentHead: string,
  rolledBackById: ReadonlyMap<string, StoredJournalDetails>,
  stagedShotFiles: ReadonlySet<string> | null,
): { readonly needsCommit: boolean; readonly interruptedCommitShotFiles: string[] } {
  if (currentHead === baselineCommit) {
    return { needsCommit: false, interruptedCommitShotFiles: [] };
  }
  const subject = runGit(projectDir, ['log', '-1', '--format=%s', currentHead]);
  if (subject === rollbackCommitSubject(journal)) {
    const interruptedCommit = singleGitParent(projectDir, currentHead);
    const baseBeforeInterrupted = interruptedCommit
      ? singleGitParent(projectDir, interruptedCommit)
      : null;
    if (!interruptedCommit || !baseBeforeInterrupted) {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        `Cannot roll back "${journal.journalId}": prior rollback commit ${currentHead} has unexpected history`,
        409,
      );
    }
    assertOnlyOwnedCommitPaths(projectDir, journal.journalId, interruptedCommit, currentHead);
    assertMatchesBaselineOwnedPaths(projectDir, journal, baselineCommit, currentHead);
    verifyRolledBackBaselineChain(
      projectDir,
      journal,
      baselineCommit,
      baseBeforeInterrupted,
      rolledBackById,
    );
    verifyOwnedInterruptedCommit(
      projectDir,
      journal,
      baseBeforeInterrupted,
      interruptedCommit,
      stagedShotFiles,
    );
    return { needsCommit: false, interruptedCommitShotFiles: [] };
  }
  const priorId = rollbackSubjectJournalId(subject);
  if (priorId && priorId !== journal.journalId && rolledBackById.has(priorId)) {
    verifyRolledBackBaselineChain(projectDir, journal, baselineCommit, currentHead, rolledBackById);
    return { needsCommit: false, interruptedCommitShotFiles: [] };
  }
  const baseBeforeInterrupted = singleGitParent(projectDir, currentHead);
  if (!baseBeforeInterrupted) {
    throw new ServerOperationError(
      'UNRECONCILED_RECOVERY_STATE',
      `Cannot roll back "${journal.journalId}": Git HEAD ${currentHead} has unexpected history`,
      409,
    );
  }
  verifyRolledBackBaselineChain(
    projectDir,
    journal,
    baselineCommit,
    baseBeforeInterrupted,
    rolledBackById,
  );
  const interruptedCommitShotFiles = verifyOwnedInterruptedCommit(
    projectDir,
    journal,
    baseBeforeInterrupted,
    currentHead,
    stagedShotFiles,
  );
  return { needsCommit: true, interruptedCommitShotFiles };
}

function readGitBlobs(projectDir: string, specs: readonly string[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (specs.length === 0) return out;
  const gitBinary = resolveRuntimeTool('git');
  const raw = execFileSync(gitBinary, ['-c', 'core.hooksPath=/dev/null', 'cat-file', '--batch'], {
    cwd: projectDir,
    input: `${specs.join('\n')}\n`,
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: gitEnvironment(gitBinary),
  });
  let offset = 0;
  for (const spec of specs) {
    const nl = raw.indexOf(0x0a, offset);
    if (nl < 0) throw new Error(`Unexpected end of git cat-file output for ${spec}`);
    const header = raw.subarray(offset, nl).toString('utf8');
    offset = nl + 1;
    const parts = header.split(' ');
    if (parts[parts.length - 1] === 'missing') {
      throw new Error(`Missing Git object: ${spec}`);
    }
    const size = Number(parts[2]);
    if (!Number.isInteger(size) || size < 0 || offset + size > raw.length) {
      throw new Error(`Malformed git cat-file header for ${spec}: ${header}`);
    }
    out.set(spec, raw.subarray(offset, offset + size).toString('utf8'));
    offset += size;
    if (raw[offset] === 0x0a) offset += 1;
  }
  return out;
}

function writeAtomicSync(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

function copyTreeSync(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeSync(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

const MAX_GENERATED_NAME = 60;

/** One short line for the name of a recording Kator made, from the words it speaks. */
export function generatedAudioName(text: string): string {
  const line = text.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  const letters = [...line];
  return letters.length > MAX_GENERATED_NAME
    ? `${letters
        .slice(0, MAX_GENERATED_NAME - 1)
        .join('')
        .trimEnd()}…`
    : line;
}

function nextRevisionId(currentRevision: string): string {
  const m = /^rev-(\d+)$/.exec(currentRevision);
  if (m?.[1]) {
    return `rev-${String(Number(m[1]) + 1).padStart(4, '0')}`;
  }
  const suffixMatch = /^(.*)-(\d+)$/.exec(currentRevision);
  if (suffixMatch?.[1] && suffixMatch[2]) {
    return `${suffixMatch[1]}-${String(Number(suffixMatch[2]) + 1)}`;
  }
  return `${currentRevision}-2`;
}

/**
 * Owns canonical project persistence (`film.html` + `project.json`), coordinated SQLite/Git
 * checkpoints, crash-recovery reconciliation, and staged proposal acceptance for one project.
 */
export class ProjectManager {
  readonly projectDir: string;
  readonly runtimeDir: string;
  readonly store: KatorSqliteStore;
  private mutationQueue: Promise<unknown> = Promise.resolve();
  private readonly closedListeners: (() => void)[] = [];
  private proposalTransitionListener:
    ((outcome: 'staged' | 'applied' | 'rejected' | 'stale' | 'superseded') => void) | undefined;

  setProposalTransitionListener(
    listener:
      ((outcome: 'staged' | 'applied' | 'rejected' | 'stale' | 'superseded') => void) | undefined,
  ): void {
    this.proposalTransitionListener = listener;
  }

  private readonly mediaPlaces = new Map<string, string>();

  private constructor(projectDir: string, runtimeDir: string, store: KatorSqliteStore) {
    this.projectDir = fs.realpathSync(path.resolve(projectDir));
    this.runtimeDir = path.resolve(runtimeDir);
    this.store = store;
  }

  /** Initializes a clean local project directory + Git history + SQLite operational DB. */
  static initialize(options: {
    readonly projectDir: string;
    readonly runtimeDir: string;
    readonly metadata: ProjectMetadata;
    readonly initialFilmHtml: string;
    /** Shots of the project this one is a copy of. */
    readonly shotsFrom?: string | undefined;
  }): ProjectManager {
    const { projectDir, runtimeDir, metadata, initialFilmHtml, shotsFrom } = options;
    if (metadata.schemaVersion !== PHASE_0_PROJECT_SCHEMA_VERSION) {
      throw new ServerOperationError(
        'UNSUPPORTED_SCHEMA_VERSION',
        `Unsupported schema version ${String(metadata.schemaVersion)}`,
        400,
      );
    }

    // Validate canonical HTML and timing before writing to disk.
    parseFilmComposition(initialFilmHtml, metadata.defaultTimebase);

    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'shots'), { recursive: true });
    fs.mkdirSync(runtimeDir, { recursive: true });

    const gitignore = [
      '*.sqlite*',
      'originals/',
      'media/',
      'proxies/',
      'cache/',
      'exports/',
      '.openfilm/',
      '*.tmp',
      '',
    ].join('\n');
    writeAtomicSync(path.join(projectDir, '.gitignore'), gitignore);
    writeAtomicSync(
      path.join(projectDir, 'project.json'),
      `${JSON.stringify(metadata, null, 2)}\n`,
    );
    writeAtomicSync(path.join(projectDir, 'film.html'), initialFilmHtml);
    if (shotsFrom && fs.existsSync(shotsFrom)) {
      copyTreeSync(shotsFrom, path.join(projectDir, 'shots'));
    }

    if (!fs.existsSync(path.join(projectDir, '.git'))) {
      runGit(projectDir, ['init', '-b', 'main']);
    }
    // Git accepts the shots folder only once it holds a file.
    const shots = fs.readdirSync(path.join(projectDir, 'shots')).length > 0 ? ['shots'] : [];
    runGit(projectDir, ['add', '.gitignore', 'project.json', 'film.html', ...shots]);
    runGit(projectDir, [
      '-c',
      'user.name=Kator',
      '-c',
      'user.email=kator@localhost',
      'commit',
      '-m',
      `Initial project revision ${metadata.activeRevision}`,
    ]);
    const headSha = readGitHeadSha(projectDir);

    const store = new KatorSqliteStore(path.join(runtimeDir, 'runtime.sqlite'));
    store.saveCheckpoint({
      checkpointId: randomUUID(),
      revisionId: metadata.activeRevision,
      parentRevisionId: null,
      gitCommitSha: headSha,
      authorKind: 'human',
      sourceId: 'init',
      summary: `Initial revision ${metadata.activeRevision}`,
      createdAt: new Date().toISOString(),
    });

    return new ProjectManager(projectDir, runtimeDir, store);
  }

  /** Reopens an existing project directory and checks schema version, timing, and crash journals. */
  static open(
    projectDir: string,
    runtimeDir: string,
  ): ProjectOpenResult & { manager: ProjectManager } {
    const projectJsonPath = resolveContainedPath(projectDir, 'project.json');
    if (!fs.existsSync(projectJsonPath)) {
      throw new ServerOperationError(
        'MISSING_ASSET',
        'Missing project.json in project directory',
        404,
      );
    }
    const rawMeta = JSON.parse(fs.readFileSync(projectJsonPath, 'utf8')) as {
      schemaVersion?: unknown;
    } & ProjectMetadata;
    if (rawMeta.schemaVersion !== PHASE_0_PROJECT_SCHEMA_VERSION) {
      throw new ServerOperationError(
        'UNSUPPORTED_SCHEMA_VERSION',
        `Refusing unsupported project schemaVersion=${String(rawMeta.schemaVersion)}; expected ${String(PHASE_0_PROJECT_SCHEMA_VERSION)}`,
        400,
      );
    }

    const filmHtmlPath = resolveContainedPath(projectDir, 'film.html');
    if (!fs.existsSync(filmHtmlPath)) {
      throw new ServerOperationError('MISSING_ASSET', 'Missing canonical film.html', 404);
    }
    const filmHtml = fs.readFileSync(filmHtmlPath, 'utf8');
    const document = parseFilmComposition(filmHtml, rawMeta.defaultTimebase);

    const store = new KatorSqliteStore(path.join(runtimeDir, 'runtime.sqlite'));
    const manager = new ProjectManager(projectDir, runtimeDir, store);

    // Inspect open recovery journals cleanly on reopen without erasing evidence.
    const openJournals = store.getOpenRecoveryJournals(rawMeta.projectId);
    for (const j of openJournals) {
      if (j.state !== 'unreconciled') {
        store.upsertRecoveryJournal({
          ...j,
          state: 'unreconciled',
          errorMessage:
            j.errorMessage ??
            `Interrupted ${j.operationType} (${j.state}) detected on project open; explicit reconcile required`,
          updatedAt: new Date().toISOString(),
        });
      }
    }

    return {
      manager,
      projectDir: manager.projectDir,
      runtimeDir: manager.runtimeDir,
      metadata: manager.located(rawMeta),
      document,
      filmHtml,
      unreconciledJournals: store.getOpenRecoveryJournals(rawMeta.projectId),
    };
  }

  /** Runs once the project is closed, such as giving up the lock that kept it to this process. */
  onClosed(listener: () => void): void {
    this.closedListeners.push(listener);
  }

  close(): void {
    try {
      this.store.close();
    } finally {
      for (const listener of this.closedListeners.splice(0)) listener();
    }
  }

  private runSerialized<T>(fn: () => T | Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(fn, fn);
    this.mutationQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** Folder for files Kator makes for this project, so that they move with it. */
  get madeMediaDir(): string {
    return path.join(this.projectDir, MADE_MEDIA_DIR);
  }

  /** A new place is remembered while the project is open; the next saved edit records it. */
  private located(metadata: ProjectMetadata): ProjectMetadata {
    return withLocatedMedia(metadata, (locator) => {
      const found = this.mediaPlaces.get(locator) ?? locateMedia(this.projectDir, locator);
      if (found !== locator) this.mediaPlaces.set(locator, found);
      return found;
    });
  }

  readState(): { metadata: ProjectMetadata; filmHtml: string; document: ParsedFilmDocument } {
    const metadata = this.located(
      JSON.parse(
        fs.readFileSync(resolveContainedPath(this.projectDir, 'project.json'), 'utf8'),
      ) as ProjectMetadata,
    );
    const filmHtml = fs.readFileSync(resolveContainedPath(this.projectDir, 'film.html'), 'utf8');
    const document = parseFilmComposition(filmHtml, metadata.defaultTimebase);
    return { metadata, filmHtml, document };
  }

  assertReconciled(projectId: string): void {
    const open = this.store.getOpenRecoveryJournals(projectId);
    if (open.length > 0) {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        `Project "${projectId}" has ${String(open.length)} unreconciled recovery journal(s); reconcile before mutating`,
        409,
      );
    }
  }

  /** Reconciles interrupted journal entries cleanly by rolling back to pre-mutation snapshot. */
  async reconcileRecovery(strategy: 'rollback' | 'complete_commit' = 'rollback'): Promise<{
    reconciledCount: number;
    activeRevision: string;
    strategy: string;
  }> {
    return this.runSerialized(() => {
      const { metadata } = this.readState();
      const open = this.store.getOpenRecoveryJournals(metadata.projectId);
      if (open.length === 0) {
        return {
          reconciledCount: 0,
          activeRevision: metadata.activeRevision,
          strategy,
        };
      }

      const now = new Date().toISOString();
      for (const journal of open) {
        if (strategy === 'rollback') {
          this.rollbackJournal(journal, now);
        } else {
          // Complete interrupted commit: stage current validated files into Git + record checkpoint.
          const latestMeta = JSON.parse(
            fs.readFileSync(resolveContainedPath(this.projectDir, 'project.json'), 'utf8'),
          ) as ProjectMetadata;
          const latestHtml = fs.readFileSync(
            resolveContainedPath(this.projectDir, 'film.html'),
            'utf8',
          );
          parseFilmComposition(latestHtml, latestMeta.defaultTimebase);
          const status = runGit(this.projectDir, ['status', '--porcelain']);
          if (status) {
            runGit(this.projectDir, ['add', 'film.html', 'project.json', 'shots']);
            runGit(this.projectDir, [
              '-c',
              'user.name=Kator',
              '-c',
              'user.email=kator@localhost',
              'commit',
              '-m',
              `Recovered commit ${latestMeta.activeRevision}`,
            ]);
          }
          const headSha = runGit(this.projectDir, ['rev-parse', 'HEAD']);
          if (!this.store.getCheckpointByRevision(latestMeta.activeRevision)) {
            this.store.saveCheckpoint({
              checkpointId: randomUUID(),
              revisionId: latestMeta.activeRevision,
              parentRevisionId: journal.fromRevision,
              gitCommitSha: headSha,
              authorKind: 'human',
              sourceId: journal.requestId,
              summary: `Recovered checkpoint ${latestMeta.activeRevision}`,
              createdAt: now,
            });
          }
          if (journal.stagingPath && fs.existsSync(journal.stagingPath)) {
            fs.rmSync(journal.stagingPath, { recursive: true, force: true });
          }
          this.store.upsertRecoveryJournal({
            ...journal,
            state: 'committed',
            updatedAt: now,
          });
        }
      }

      const reconciledState = this.readState();
      return {
        reconciledCount: open.length,
        activeRevision: reconciledState.metadata.activeRevision,
        strategy,
      };
    });
  }

  private rollbackJournal(journal: StoredJournalDetails, now: string): void {
    const recordedRollbackCommit =
      this.store.getCheckpointByRevision(journal.fromRevision)?.gitCommitSha ?? null;
    if (!recordedRollbackCommit || !gitCommitExists(this.projectDir, recordedRollbackCommit)) {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        `Cannot roll back "${journal.journalId}": baseline checkpoint "${journal.fromRevision}" is missing or invalid in Git`,
        409,
      );
    }

    const baseline = readRollbackBaseline(this.projectDir, journal, recordedRollbackCommit);
    const hasStagingDir = Boolean(journal.stagingPath && fs.existsSync(journal.stagingPath));
    const stagedShotFiles =
      hasStagingDir && journal.stagingPath ? listRelativeFiles(journal.stagingPath, 'shots') : [];
    const currentHead = runGit(this.projectDir, ['rev-parse', 'HEAD']);
    const rolledBackById = new Map(
      this.store
        .listRolledBackRecoveryJournals(journal.projectId, journal.fromRevision)
        .map((entry) => [entry.journalId, entry]),
    );
    const { needsCommit, interruptedCommitShotFiles } = verifyHeadForRollback(
      this.projectDir,
      journal,
      recordedRollbackCommit,
      currentHead,
      rolledBackById,
      hasStagingDir ? new Set(stagedShotFiles) : null,
    );

    const ownedAddedShots = new Set(
      [...interruptedCommitShotFiles, ...stagedShotFiles].filter(
        (relPath) => !baseline.trackedShots.has(relPath),
      ),
    );
    const shotsDir = resolveContainedPath(this.projectDir, 'shots');
    writeAtomicSync(resolveContainedPath(this.projectDir, 'film.html'), baseline.filmHtml);
    writeAtomicSync(resolveContainedPath(this.projectDir, 'project.json'), baseline.projectJson);
    fs.mkdirSync(shotsDir, { recursive: true });
    for (const [relPath, content] of baseline.trackedShots) {
      writeAtomicSync(resolveContainedPath(this.projectDir, relPath), content);
    }
    for (const relPath of ownedAddedShots) {
      fs.rmSync(resolveContainedPath(this.projectDir, relPath), { force: true });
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
      runGit(this.projectDir, ['add', '-A', '--', ...ownedPaths]);
      const scopedStatus = runGit(this.projectDir, ['status', '--porcelain', '--', ...ownedPaths]);
      if (scopedStatus) {
        runGit(this.projectDir, [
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
      const stagedOwned = runGit(this.projectDir, [
        'diff',
        '--cached',
        '--name-only',
        '--',
        ...checkPaths,
      ]);
      if (stagedOwned) {
        runGit(this.projectDir, ['reset', '-q', 'HEAD', '--', ...checkPaths]);
      }
    }

    if (journal.stagingPath && fs.existsSync(journal.stagingPath)) {
      fs.rmSync(journal.stagingPath, { recursive: true, force: true });
    }
    this.store.upsertRecoveryJournal({
      ...journal,
      state: 'rolled_back',
      errorMessage: 'Rolled back interrupted transaction cleanly',
      updatedAt: now,
    });
  }

  /** Verifies every registered original media file exists and matches its immutable SHA-256 hash. */
  verifyOriginalsIntegrity(): { ok: boolean; checkedCount: number } {
    const { metadata } = this.readState();
    for (const asset of metadata.assets) {
      if (!fs.existsSync(asset.locator)) {
        throw new ServerOperationError(
          'MISSING_ASSET',
          `Missing registered original media asset "${asset.aliasPath}"`,
          404,
        );
      }
      const actualHash = sha256FileContents(asset.locator);
      if (actualHash !== asset.sha256) {
        throw new ServerOperationError(
          'ASSET_FINGERPRINT_MISMATCH',
          `SHA-256 mismatch for "${asset.aliasPath}": expected ${asset.sha256}, got ${actualHash}`,
          409,
        );
      }
    }
    return { ok: true, checkedCount: metadata.assets.length };
  }

  /** Direct human edit path: validates atomically against Core and commits via coordinated recovery journal. */
  async applyHumanEdit(
    request: EditRequest,
    faultInjection?: CrashFaultStage,
  ): Promise<AppliedMutationResult> {
    return this.runSerialized(() => {
      const { metadata, filmHtml } = this.readState();
      this.assertReconciled(metadata.projectId);

      let validatedRequest: EditRequest;
      try {
        validatedRequest = validateEditRequest(request);
      } catch (err) {
        if (err instanceof CoreValidationError) {
          throw new ServerOperationError(err.code, err.message, 400);
        }
        throw err;
      }

      const payloadHash = sha256Hex(canonicalJson(validatedRequest));
      const existingIdemp = this.store.getIdempotencyRecord(
        metadata.projectId,
        validatedRequest.requestId,
      );
      if (existingIdemp) {
        if (existingIdemp.payloadHash !== payloadHash) {
          throw new ServerOperationError(
            'IDEMPOTENCY_MISMATCH',
            `Request id "${validatedRequest.requestId}" already used with different payload`,
            409,
          );
        }
        const cached = JSON.parse(existingIdemp.responseJson) as AppliedMutationResult;
        return { ...cached, deduplicated: true };
      }

      const compiled = this.compileWithServerErrors(filmHtml, metadata, validatedRequest);
      return this.commitRevision({
        metadata,
        nextFilmHtml: compiled.nextHtml,
        shotFiles: compiled.shotFiles,
        operationType: 'command',
        authorKind: validatedRequest.actor,
        sourceId: validatedRequest.requestId,
        requestId: validatedRequest.requestId,
        payloadHash,
        summary: `Applied ${String(validatedRequest.commands.length)} command(s)`,
        faultInjection,
      });
    });
  }

  /**
   * Registers probed originals in the project as one revision. Files stay where they are. A file
   * whose contents are already registered is not added twice; if the registered copy has gone
   * missing, it is relinked to the new location. Registering media never changes the
   * composition, so it applies on top of any edit saved while the files were being read.
   */
  async importMedia(input: {
    readonly requestId: string;
    readonly assets: readonly (Omit<ImportedAsset, 'record'> & {
      readonly record: Omit<ImportedAsset['record'], 'assetId' | 'aliasPath'>;
      readonly name: string;
    })[];
    /** Frame rate for an empty project, taken from its first video. */
    readonly timebase?: ProjectMetadata['defaultTimebase'] | undefined;
  }): Promise<{
    readonly result: AppliedMutationResult | null;
    readonly importedIds: readonly string[];
    readonly existingIds: readonly string[];
    readonly relinkedIds: readonly string[];
  }> {
    return this.runSerialized(() => {
      const { metadata, filmHtml, document } = this.readState();
      this.assertReconciled(metadata.projectId);
      const assets = [...metadata.assets];
      const importedIds: string[] = [];
      const existingIds: string[] = [];
      const relinkedIds: string[] = [];
      let nextNumber =
        Math.max(0, ...assets.map((a) => Number(/^asset-(\d+)$/.exec(a.assetId)?.[1] ?? 0))) + 1;

      for (const { record, name } of input.assets) {
        const index = assets.findIndex((a) => a.sha256 === record.sha256);
        const known = assets[index];
        if (known) {
          if (!fs.existsSync(known.locator)) {
            assets[index] = { ...known, locator: record.locator };
            relinkedIds.push(known.assetId);
          } else {
            existingIds.push(known.assetId);
          }
          continue;
        }
        const { name: stem, ext } = path.parse(name);
        const taken = new Set(assets.map((a) => a.aliasPath.toLowerCase()));
        let aliasPath = `assets/originals/${name}`;
        for (let n = 2; taken.has(aliasPath.toLowerCase()); n += 1) {
          aliasPath = `assets/originals/${stem} (${String(n)})${ext}`;
        }
        const assetId = `asset-${String(nextNumber).padStart(2, '0')}`;
        nextNumber += 1;
        assets.push({ ...record, assetId, aliasPath });
        importedIds.push(assetId);
      }
      if (!importedIds.length && !relinkedIds.length) {
        return { result: null, importedIds, existingIds, relinkedIds };
      }

      const empty = document.tracks.every((track) => track.clips.length === 0);
      const hadVideo = metadata.assets.some((a) => a.width > 0 && a.duration.rateNumerator !== 1);
      const result = this.commitRevision({
        metadata: {
          ...metadata,
          assets,
          ...(input.timebase && empty && !hadVideo ? { defaultTimebase: input.timebase } : {}),
        },
        nextFilmHtml: filmHtml,
        shotFiles: {},
        operationType: 'media_import',
        authorKind: 'human',
        sourceId: input.requestId,
        requestId: input.requestId,
        payloadHash: sha256Hex(canonicalJson([importedIds, relinkedIds, assets.length])),
        summary: `Imported ${String(importedIds.length + relinkedIds.length)} media file(s)`,
      });
      return { result, importedIds, existingIds, relinkedIds };
    });
  }

  /**
   * Records, replaces or clears the audio stream an asset plays (ADR-M1-02) as one revision on
   * the revision-checked path: refused when the project moved since `baseRevision`, when the
   * asset is not a video, or when the stream is not an audio stream of that file with that codec.
   * `inventory` is the asset's stream inventory for its registered SHA-256, read by the caller.
   * A locked track is not involved: this is playback metadata of the original, not a clip edit.
   * Returns the previous selection so the editor can undo with the same call.
   */
  async setAudioStream(input: {
    readonly requestId: string;
    readonly baseRevision: string;
    readonly assetId: string;
    /** `null` clears the choice. */
    readonly selection: SelectedAudioStream | null;
    readonly inventory: StreamInventory;
  }): Promise<{
    readonly result: AppliedMutationResult;
    readonly previous: SelectedAudioStream | null;
  }> {
    return this.runSerialized(() => {
      const { metadata, filmHtml } = this.readState();
      this.assertReconciled(metadata.projectId);
      if (input.baseRevision !== metadata.activeRevision) {
        throw new ServerOperationError(
          'STALE_REVISION',
          `The project is at ${metadata.activeRevision}, not ${input.baseRevision}`,
          409,
        );
      }
      const index = metadata.assets.findIndex((asset) => asset.assetId === input.assetId);
      const asset = metadata.assets[index];
      if (!asset) {
        throw new ServerOperationError('MISSING_ASSET', `Unknown media "${input.assetId}"`, 404);
      }
      if (inferMediaKind(asset.codec, asset.aliasPath) !== 'video') {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'Only a video has a choice of audio track',
          400,
        );
      }
      if (input.inventory.assetSha256 !== asset.sha256) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'The stream list does not belong to this media',
          409,
        );
      }
      if (input.selection && !selectionMatches(input.selection, input.inventory)) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'That is not an audio track of this media',
          400,
        );
      }
      const previous = asset.selectedAudioStream ?? null;
      const { selectedAudioStream: _dropped, ...rest } = asset;
      const assets = [...metadata.assets];
      assets[index] = input.selection ? { ...rest, selectedAudioStream: input.selection } : rest;
      const result = this.commitRevision({
        metadata: { ...metadata, assets },
        nextFilmHtml: filmHtml,
        shotFiles: {},
        operationType: 'media_audio_stream',
        authorKind: 'human',
        sourceId: input.requestId,
        requestId: input.requestId,
        payloadHash: sha256Hex(canonicalJson([input.assetId, input.selection])),
        summary: input.selection
          ? `Chose audio track ${String(input.selection.streamIndex)} for ${asset.aliasPath}`
          : `Cleared the audio track choice for ${asset.aliasPath}`,
      });
      return { result, previous };
    });
  }

  /**
   * Changes the project's name as one revision; its folder and composition stay the same. Null when
   * the name is already that. Refused while an edit waits for a decision, because a new revision
   * would make that edit out of date.
   */
  async rename(input: {
    readonly requestId: string;
    /** The revision the person saw; left out for a project that was not open. */
    readonly baseRevision?: string | undefined;
    readonly name: string;
  }): Promise<AppliedMutationResult | null> {
    return this.runSerialized(() => {
      const { metadata, filmHtml } = this.readState();
      this.assertReconciled(metadata.projectId);
      if (input.baseRevision !== undefined && input.baseRevision !== metadata.activeRevision) {
        throw new ServerOperationError('STALE_REVISION', 'The project changed; try again', 409);
      }
      if (input.name === metadata.name) return null;
      const waiting = this.store
        .listProposals(metadata.projectId)
        .some(
          (proposal) =>
            proposal.status === 'reviewable' && proposal.baseRevision === metadata.activeRevision,
        );
      if (waiting) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'This project has a proposed edit. Accept or reject it, then rename the project.',
          409,
        );
      }
      return this.commitRevision({
        metadata: { ...metadata, name: input.name },
        nextFilmHtml: filmHtml,
        shotFiles: {},
        operationType: 'project_rename',
        authorKind: 'human',
        sourceId: input.requestId,
        requestId: input.requestId,
        payloadHash: sha256Hex(canonicalJson({ rename: input.name })),
        summary: 'Renamed the project',
      });
    });
  }

  private saveReviewableProposal(input: {
    readonly proposalId: string;
    readonly sessionId: string | null;
    readonly metadata: ProjectMetadata;
    readonly requestId: string;
    readonly summary: string;
    readonly commands: readonly EditCommand[];
    readonly compiled: CompiledEditResult;
    readonly now: string;
    readonly replaces?: string | undefined;
    readonly allowCrossSessionReplace?: boolean | undefined;
  }): ProposalRecord {
    const proposalHash = sha256Hex(
      canonicalJson({
        baseRevision: input.metadata.activeRevision,
        commands: input.commands,
        nextHtml: input.compiled.nextHtml,
      }),
    );
    const record: ProposalRecord = {
      proposalId: input.proposalId,
      sessionId: input.sessionId,
      projectId: input.metadata.projectId,
      requestId: input.requestId,
      baseRevision: input.metadata.activeRevision,
      proposalHash,
      status: 'reviewable',
      summary: input.summary,
      commands: input.commands,
      diff: input.compiled.diff,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.store.saveProposal(record);
    this.proposalTransitionListener?.('staged');
    if (input.replaces) {
      this.supersede(input.replaces, record, input.allowCrossSessionReplace === true);
    }
    return record;
  }

  /** Only an edit of the same conversation (or an explicitly refined chat edit) can be replaced. */
  private supersede(proposalId: string, by: ProposalRecord, allowCrossSession = false): void {
    const earlier = this.store.getProposal(proposalId);
    if (
      earlier?.status !== 'reviewable' ||
      earlier.sessionId === null ||
      earlier.projectId !== by.projectId ||
      (earlier.sessionId !== by.sessionId &&
        (!allowCrossSession || earlier.agentName !== undefined))
    ) {
      return;
    }
    this.store.saveProposal({ ...earlier, status: 'superseded', updatedAt: by.createdAt });
    this.proposalTransitionListener?.('superseded');
  }

  /** Freeze a generated take outside the mutable worker output directory. */
  async prepareGeneratedAudio(file: string, name: string) {
    const hash = sha256FileContents(file);
    const target = this.generatedAudioFile(hash);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!fs.existsSync(target)) fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
    // Kept beside the recording because approval looks it up again from the hash alone.
    const displayName = generatedAudioName(name);
    if (displayName) fs.writeFileSync(`${target}.name`, displayName, { mode: 0o600 });
    return this.generatedAudio(hash);
  }

  private generatedAudioFile(hash: string): string {
    return resolveContainedPath(this.projectDir, `${MADE_MEDIA_DIR}/generated-audio/${hash}.wav`);
  }

  private async generatedAudio(hash: string) {
    let file = this.generatedAudioFile(hash);
    // Prepared by a version that kept recordings outside the project folder.
    if (!fs.existsSync(file))
      file = resolveContainedPath(this.runtimeDir, 'generated-audio/' + hash + '.wav');
    const audio = fs.existsSync(file) ? await probeFileForImport(file) : null;
    if (!audio || audio.kind !== 'audio' || audio.record.sha256 !== hash) {
      throw new ServerOperationError(
        'MISSING_ASSET',
        'The generated recording is missing or changed. Generate it again.',
        409,
      );
    }
    let displayName = '';
    try {
      displayName = generatedAudioName(fs.readFileSync(`${file}.name`, 'utf8'));
    } catch {
      // Prepared before recordings had names.
    }
    return {
      ...audio.record,
      ...(displayName ? { displayName } : {}),
      assetId: 'generated-' + hash,
      aliasPath: 'assets/originals/generated-' + hash + '.wav',
    };
  }

  /**
   * The project's media with what an edit brings along: sounds from Kator's own library, named by
   * a closed list of IDs, and clips and speech made for this project, named by their content.
   * Never take a path from a command.
   */
  async proposalMetadata(base: ProjectMetadata, proposal: Pick<ProposalRecord, 'commands'>) {
    const { commands } = proposal;
    const withSounds = await this.withLibrarySounds(base, commands);
    return this.withGeneratedAudio(await this.withGeneratedClips(withSounds, commands), commands);
  }

  /** Adds the speech Kator made for this project, checked against the hash in its ID. */
  private async withGeneratedAudio(
    metadata: ProjectMetadata,
    commands: readonly EditCommand[],
  ): Promise<ProjectMetadata> {
    const assets = [...metadata.assets];
    for (const command of commands) {
      const mediaId = command.kind === 'insertClip' ? command.mediaId : '';
      const hash = /^generated-([a-f0-9]{64})$/.exec(mediaId)?.[1];
      if (!hash || assets.some((asset) => asset.assetId === mediaId)) continue;
      assets.push(await this.generatedAudio(hash));
    }
    return assets.length === metadata.assets.length ? metadata : { ...metadata, assets };
  }

  /** Uses the copy of a library sound the project already has, instead of adding it again. */
  private reuseLibrarySounds(
    metadata: ProjectMetadata,
    commands: readonly EditCommand[],
  ): readonly EditCommand[] {
    return commands.map((command) => {
      const soundId = command.kind === 'insertClip' ? librarySoundId(command.mediaId) : null;
      if (command.kind !== 'insertClip' || !soundId) return command;
      // Older versions kept the copy outside the project folder.
      const copies = [this.madeMediaDir, this.runtimeDir].map((dir) =>
        keptSoundEffect(soundId, dir),
      );
      const known = metadata.assets.find((asset) => copies.includes(asset.locator));
      return known ? { ...command, mediaId: known.assetId } : command;
    });
  }

  private async withLibrarySounds(
    metadata: ProjectMetadata,
    commands: readonly EditCommand[],
  ): Promise<ProjectMetadata> {
    const assets = [...metadata.assets];
    for (const command of commands) {
      const soundId = command.kind === 'insertClip' ? librarySoundId(command.mediaId) : null;
      if (!soundId) continue;
      const assetId = librarySoundMediaId(soundId);
      if (assets.some((asset) => asset.assetId === assetId)) continue;
      const sound = await probeFileForImport(await keepSoundEffect(soundId, this.madeMediaDir));
      if (sound?.kind !== 'audio') {
        throw new ServerOperationError('MISSING_ASSET', 'The sound could not be prepared', 503);
      }
      const taken = new Set(assets.map((asset) => asset.aliasPath.toLowerCase()));
      let aliasPath = `assets/originals/${soundId}.wav`;
      for (let n = 2; taken.has(aliasPath); n += 1) {
        aliasPath = `assets/originals/${soundId} (${String(n)}).wav`;
      }
      assets.push({ ...sound.record, assetId, aliasPath });
    }
    return assets.length === metadata.assets.length ? metadata : { ...metadata, assets };
  }

  /** Adds the clips an agent made with `make_clip`, checked against the hash in their ID. */
  private async withGeneratedClips(
    metadata: ProjectMetadata,
    commands: readonly EditCommand[],
  ): Promise<ProjectMetadata> {
    const assets = [...metadata.assets];
    for (const command of commands) {
      if (command.kind !== 'insertClip') continue;
      const { mediaId } = command;
      const hash = generatedClipHash(mediaId);
      if (!hash || assets.some((asset) => asset.assetId === mediaId)) continue;
      const kept = keptGeneratedClip(this.madeMediaDir, hash);
      const video = kept && (await probeFileForImport(kept.file));
      if (video?.kind !== 'video' || video.record.sha256 !== hash) {
        throw new ServerOperationError(
          'MISSING_ASSET',
          'The generated clip is missing or changed. Make it again.',
          409,
        );
      }
      assets.push({
        ...video.record,
        ...(kept?.name ? { displayName: kept.name } : {}),
        assetId: mediaId,
        aliasPath: `assets/originals/${mediaId}.mp4`,
      });
    }
    return assets.length === metadata.assets.length ? metadata : { ...metadata, assets };
  }

  /**
   * Stages an agent proposal without mutating canonical film.html or project revision. An edit of
   * an agent's session is also linted; its warnings are kept with the proposal. With `replaces`,
   * that earlier proposal is superseded, or a refused edit throws and leaves it as it was.
   */
  async stageProposal(input: {
    readonly sessionId: string | null;
    readonly request: EditRequest;
    readonly summary: string;
    readonly replaces?: string | undefined;
    readonly allowCrossSessionReplace?: boolean | undefined;
  }): Promise<ProposalRecord> {
    return this.runSerialized(async () => {
      const { metadata: base, filmHtml } = this.readState();
      const commands = this.reuseLibrarySounds(base, input.request.commands);
      const now = new Date().toISOString();
      const proposalId = `prop-${randomUUID().slice(0, 8)}`;

      const metadata = await this.proposalMetadata(base, { commands });
      const readShot = shotReader(this.projectDir);
      try {
        const compiled = validateAndCompileEditBatch({
          html: filmHtml,
          metadata,
          currentRevision: metadata.activeRevision,
          request: { ...input.request, commands },
          readShot,
        });
        const warnings =
          input.sessionId === null
            ? []
            : lintEdit(
                parseFilmComposition(filmHtml, metadata.defaultTimebase),
                compiled.document,
                metadata,
                {
                  before: propsFrom(readShot),
                  after: propsFrom((path) => compiled.shotFiles[path] ?? readShot(path)),
                },
              );
        return this.saveReviewableProposal({
          proposalId,
          sessionId: input.sessionId,
          metadata,
          requestId: input.request.requestId,
          summary: input.summary,
          commands: commands,
          compiled: {
            ...compiled,
            diff: { ...compiled.diff, diagnostics: [...compiled.diff.diagnostics, ...warnings] },
          },
          now,
          replaces: input.replaces,
          allowCrossSessionReplace: input.allowCrossSessionReplace,
        });
      } catch (err) {
        const code = err instanceof CoreValidationError ? err.code : 'UNSUPPORTED_MUTATION';
        const message = err instanceof Error ? err.message : String(err);
        if (input.replaces) throw new ServerOperationError(code, message, 400);
        const currentDoc = parseFilmComposition(filmHtml, metadata.defaultTimebase);
        const fallbackDur = currentDoc.tracks[0]?.clips[0]?.sourceOut ?? {
          ticks: '0',
          rateNumerator: metadata.defaultTimebase.rateNumerator,
          rateDenominator: metadata.defaultTimebase.rateDenominator,
        };
        const record: ProposalRecord = {
          proposalId,
          sessionId: input.sessionId,
          projectId: metadata.projectId,
          requestId: input.request.requestId,
          baseRevision: input.request.baseRevision,
          proposalHash: sha256Hex(canonicalJson({ ...input.request, commands })),
          status: 'invalid',
          summary: input.summary,
          commands: commands,
          diff: {
            baseRevision: metadata.activeRevision,
            affectedClipIds: [],
            beforeDuration: fallbackDur,
            afterDuration: fallbackDur,
            deltaSeconds: 0,
            diagnostics: [{ code, message }],
          },
          createdAt: now,
          updatedAt: now,
        };
        this.store.saveProposal(record);
        return record;
      }
    });
  }

  /**
   * Compiles, lints (with at most one bounded repair), and stages a rough-cut proposal inside
   * the serialized project boundary. Refusals throw without persisting any proposal row.
   */
  async stageRoughCut(input: {
    readonly sessionId: string | null;
    readonly summary: string;
    readonly plan: AssembleRoughCutPlan;
    readonly replaces?: string | undefined;
    readonly allowCrossSessionReplace?: boolean | undefined;
  }): Promise<{
    readonly proposal: ProposalRecord;
    readonly warnings: readonly DiagnosticEntry[];
    readonly repair: RoughCutRepairSummary;
  }> {
    return this.runSerialized(() => {
      const { metadata, filmHtml } = this.readState();
      const now = new Date().toISOString();
      const proposalId = `prop-${randomUUID().slice(0, 8)}`;

      let assembly;
      try {
        assembly = compileAndLintRoughCut({
          html: filmHtml,
          metadata,
          currentRevision: metadata.activeRevision,
          plan: input.plan,
        });
      } catch (err) {
        if (err instanceof CoreValidationError) {
          const status =
            err.code === 'STALE_REVISION'
              ? 409
              : err.code === 'LOCKED_PROPERTY'
                ? 403
                : err.code === 'MISSING_ASSET'
                  ? 404
                  : 400;
          throw new ServerOperationError(err.code, err.message, status);
        }
        throw err;
      }

      const proposal = this.saveReviewableProposal({
        proposalId,
        sessionId: input.sessionId,
        metadata,
        requestId: input.plan.requestId,
        summary: input.summary,
        commands: assembly.commands,
        compiled: assembly.compiled,
        now,
        replaces: input.replaces,
        allowCrossSessionReplace: input.allowCrossSessionReplace,
      });
      return { proposal, warnings: assembly.warnings, repair: assembly.repair };
    });
  }

  /** Revalidates a reviewable proposal against current revision/locks/hash and applies atomically. */
  async approveProposal(
    proposalId: string,
    expectedBaseRevision: string,
    faultInjection?: CrashFaultStage,
  ): Promise<AppliedMutationResult> {
    return this.runSerialized(async () => {
      let { metadata, filmHtml } = this.readState();
      this.assertReconciled(metadata.projectId);

      const proposal = this.store.getProposal(proposalId);
      if (!proposal) {
        throw new ServerOperationError('MISSING_ASSET', `Unknown proposal "${proposalId}"`, 404);
      }
      if (proposal.status === 'rejected') {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          `Proposal "${proposalId}" was already rejected`,
          409,
        );
      }
      if (proposal.status === 'superseded') {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          `Proposal "${proposalId}" was replaced by a later one`,
          409,
        );
      }
      if (proposal.status === 'invalid') {
        throw new ServerOperationError(
          proposal.diff.diagnostics[0]?.code ?? 'UNSUPPORTED_MUTATION',
          proposal.diff.diagnostics[0]?.message ?? `Proposal "${proposalId}" is invalid`,
          400,
        );
      }

      const idempKey = `approve:${proposalId}`;
      const payloadHash = sha256Hex(canonicalJson({ proposalId, expectedBaseRevision }));
      const existingIdemp = this.store.getIdempotencyRecord(metadata.projectId, idempKey);
      if (existingIdemp) {
        if (existingIdemp.payloadHash !== payloadHash) {
          throw new ServerOperationError(
            'IDEMPOTENCY_MISMATCH',
            `Proposal approval "${proposalId}" conflicts with prior approval revision`,
            409,
          );
        }
        return {
          ...(JSON.parse(existingIdemp.responseJson) as AppliedMutationResult),
          deduplicated: true,
        };
      }

      if (
        proposal.baseRevision !== metadata.activeRevision ||
        expectedBaseRevision !== metadata.activeRevision
      ) {
        const now = new Date().toISOString();
        if (proposal.status !== 'stale') {
          this.store.saveProposal({
            ...proposal,
            status: 'stale',
            updatedAt: now,
            rejectionReason: `Base moved to ${metadata.activeRevision}`,
          });
          this.proposalTransitionListener?.('stale');
        }
        throw new ServerOperationError(
          'STALE_REVISION',
          `Proposal "${proposalId}" targeted "${proposal.baseRevision}" but active revision is "${metadata.activeRevision}"`,
          409,
        );
      }

      metadata = await this.proposalMetadata(metadata, proposal);
      const compiled = this.compileWithServerErrors(filmHtml, metadata, {
        projectId: metadata.projectId,
        baseRevision: proposal.baseRevision,
        requestId: proposal.requestId,
        actor: 'agent',
        commands: proposal.commands,
      });

      const currentHash = sha256Hex(
        canonicalJson({
          baseRevision: proposal.baseRevision,
          commands: proposal.commands,
          nextHtml: compiled.nextHtml,
        }),
      );
      if (currentHash !== proposal.proposalHash) {
        throw new ServerOperationError(
          'STALE_REVISION',
          `Proposal content hash mismatch on "${proposalId}"; replan required`,
          409,
        );
      }

      const result = this.commitRevision({
        metadata,
        nextFilmHtml: compiled.nextHtml,
        shotFiles: compiled.shotFiles,
        operationType: 'proposal_apply',
        authorKind: 'agent',
        sourceId: proposal.proposalId,
        requestId: idempKey,
        payloadHash,
        summary: `Applied proposal ${proposal.proposalId}: ${proposal.summary}`,
        faultInjection,
      });

      this.store.saveProposal({
        ...proposal,
        status: 'applied',
        updatedAt: new Date().toISOString(),
      });
      this.proposalTransitionListener?.('applied');

      return result;
    });
  }

  /** Rejects a staged proposal explicitly without mutating accepted film.html or checkpoints. */
  async rejectProposal(
    proposalId: string,
    reason = 'Rejected by reviewer',
  ): Promise<ProposalRecord> {
    return this.runSerialized(() => {
      const proposal = this.store.getProposal(proposalId);
      if (!proposal) {
        throw new ServerOperationError('MISSING_ASSET', `Unknown proposal "${proposalId}"`, 404);
      }
      if (proposal.status === 'applied' || proposal.status === 'superseded') {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          `Cannot reject already ${proposal.status} proposal "${proposalId}"`,
          409,
        );
      }
      const wasRejected = proposal.status === 'rejected';
      const next: ProposalRecord = {
        ...proposal,
        status: 'rejected',
        rejectionReason: reason,
        updatedAt: new Date().toISOString(),
      };
      this.store.saveProposal(next);
      if (!wasRejected) {
        this.proposalTransitionListener?.('rejected');
      }
      return next;
    });
  }

  /** Restores an earlier checkpoint as a new revision + checkpoint without destroying Git history. */
  async restoreCheckpoint(
    revisionId: string,
    requestId: string,
    expectedRevision?: string,
  ): Promise<AppliedMutationResult> {
    return this.runSerialized(() => {
      const { metadata } = this.readState();
      this.assertReconciled(metadata.projectId);

      if (expectedRevision !== undefined && expectedRevision !== metadata.activeRevision) {
        throw new ServerOperationError(
          'STALE_REVISION',
          'The project changed before checkpoint restoration',
          409,
        );
      }
      const targetCp = this.store.getCheckpointByRevision(revisionId);
      if (!targetCp) {
        throw new ServerOperationError('MISSING_ASSET', `Unknown checkpoint "${revisionId}"`, 404);
      }

      const shotTreeList = runGit(this.projectDir, [
        '-c',
        'core.quotePath=false',
        'ls-tree',
        '-r',
        '--name-only',
        targetCp.gitCommitSha,
        '--',
        'shots',
      ]);
      const shotPaths = shotTreeList
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const filmSpec = `${targetCp.gitCommitSha}:film.html`;
      const metaSpec = `${targetCp.gitCommitSha}:project.json`;
      const shotSpecs = shotPaths.map((relPath) => `${targetCp.gitCommitSha}:${relPath}`);
      const blobs = readGitBlobs(this.projectDir, [filmSpec, metaSpec, ...shotSpecs]);
      const restoredHtml = blobs.get(filmSpec) ?? '';
      const restoredMetaRaw = JSON.parse(blobs.get(metaSpec) ?? '{}') as ProjectMetadata;
      // Restoring an earlier edit does not un-import media: files registered since then stay in
      // the library, where the restored composition simply does not use them.
      const restoredAssetIds = new Set(restoredMetaRaw.assets.map((asset) => asset.assetId));
      const mergedMeta: ProjectMetadata = {
        ...restoredMetaRaw,
        // Nor does it take back the project's name, which is not part of the video.
        name: metadata.name,
        assets: [
          ...restoredMetaRaw.assets,
          ...metadata.assets.filter((asset) => !restoredAssetIds.has(asset.assetId)),
        ],
        activeRevision: metadata.activeRevision,
      };
      parseFilmComposition(restoredHtml, mergedMeta.defaultTimebase);

      const restoredShots: Record<string, string> = {};
      for (const relPath of shotPaths) {
        const content = blobs.get(`${targetCp.gitCommitSha}:${relPath}`);
        if (content !== undefined) restoredShots[relPath] = content;
      }

      return this.commitRevision({
        metadata: mergedMeta,
        nextFilmHtml: `${restoredHtml.replace(/\n*$/, '')}\n`,
        shotFiles: restoredShots,
        replaceShotsDir: true,
        operationType: 'checkpoint_restore',
        authorKind: 'restore',
        sourceId: revisionId,
        requestId,
        payloadHash: sha256Hex(canonicalJson({ restoreRevision: revisionId, requestId })),
        summary: `Restored checkpoint ${revisionId}`,
      });
    });
  }

  /**
   * The composition as it would be with a session's newest edit that still waits for the user, or
   * null when there is none for the current revision. Nothing is written.
   */
  async waitingEdit(sessionId: string): Promise<{
    readonly metadata: ProjectMetadata;
    readonly filmHtml: string;
    readonly shotFiles: Readonly<Record<string, string>>;
  } | null> {
    const { metadata, filmHtml } = this.readState();
    const proposal = this.store
      .listProposals(metadata.projectId)
      .find(
        (item) =>
          item.sessionId === sessionId &&
          item.status === 'reviewable' &&
          item.baseRevision === metadata.activeRevision,
      );
    if (!proposal) return null;
    const known = await this.proposalMetadata(metadata, proposal);
    const compiled = this.compileWithServerErrors(filmHtml, known, {
      projectId: known.projectId,
      baseRevision: proposal.baseRevision,
      requestId: proposal.requestId,
      actor: 'agent',
      commands: proposal.commands,
    });
    return { metadata: known, filmHtml: compiled.nextHtml, shotFiles: compiled.shotFiles };
  }

  private compileWithServerErrors(
    filmHtml: string,
    metadata: ProjectMetadata,
    request: EditRequest,
  ) {
    try {
      return validateAndCompileEditBatch({
        html: filmHtml,
        metadata,
        currentRevision: metadata.activeRevision,
        request,
        readShot: shotReader(this.projectDir),
      });
    } catch (err) {
      if (err instanceof CoreValidationError) {
        const status =
          err.code === 'STALE_REVISION' || err.code === 'LOCKED_PROPERTY'
            ? 409
            : err.code === 'MISSING_ASSET'
              ? 404
              : 400;
        throw new ServerOperationError(err.code, err.message, status);
      }
      throw err;
    }
  }

  private commitRevision(input: {
    readonly metadata: ProjectMetadata;
    readonly nextFilmHtml: string;
    readonly shotFiles: Readonly<Record<string, string>>;
    readonly replaceShotsDir?: boolean;
    readonly operationType: RecoveryJournalRecord['operationType'];
    readonly authorKind: CheckpointRecord['authorKind'];
    readonly sourceId: string;
    readonly requestId: string;
    readonly payloadHash: string;
    readonly summary: string;
    readonly faultInjection?: CrashFaultStage | undefined;
  }): AppliedMutationResult {
    const doc = parseFilmComposition(input.nextFilmHtml, input.metadata.defaultTimebase);
    const newRevision = nextRevisionId(input.metadata.activeRevision);
    const nextMetadata: ProjectMetadata = {
      ...input.metadata,
      activeRevision: newRevision,
    };
    const nextMetadataJson = `${JSON.stringify(nextMetadata, null, 2)}\n`;
    const journalId = `jrnl-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    const backupPath = path.join(this.runtimeDir, 'snapshots', journalId);
    const stagingPath = path.join(this.runtimeDir, 'staging', journalId);
    fs.mkdirSync(backupPath, { recursive: true });
    fs.mkdirSync(stagingPath, { recursive: true });

    // Pre-commit durable snapshot (non-destructive recovery anchor).
    fs.copyFileSync(
      resolveContainedPath(this.projectDir, 'film.html'),
      path.join(backupPath, 'film.html'),
    );
    fs.copyFileSync(
      resolveContainedPath(this.projectDir, 'project.json'),
      path.join(backupPath, 'project.json'),
    );
    const shotsDir = resolveContainedPath(this.projectDir, 'shots');
    if (fs.existsSync(shotsDir)) {
      copyTreeSync(shotsDir, path.join(backupPath, 'shots'));
    }

    // Write candidate artifacts to external staging area first.
    writeAtomicSync(path.join(stagingPath, 'film.html'), input.nextFilmHtml);
    writeAtomicSync(path.join(stagingPath, 'project.json'), nextMetadataJson);
    for (const [relPath, html] of Object.entries(input.shotFiles)) {
      writeAtomicSync(resolveContainedPath(stagingPath, relPath), html);
    }

    const journal: StoredJournalDetails = {
      journalId,
      projectId: input.metadata.projectId,
      operationType: input.operationType,
      requestId: input.requestId,
      fromRevision: input.metadata.activeRevision,
      targetRevision: newRevision,
      stagingPath,
      backupPath,
      state: 'pending_staging',
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertRecoveryJournal(journal);

    if (input.faultInjection === 'before_rename') {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        'Simulated crash before atomic filesystem rename',
        500,
      );
    }

    // Promote staged artifacts atomically into contained canonical paths.
    writeAtomicSync(resolveContainedPath(this.projectDir, 'film.html'), input.nextFilmHtml);
    writeAtomicSync(resolveContainedPath(this.projectDir, 'project.json'), nextMetadataJson);
    if (input.replaceShotsDir) {
      fs.rmSync(shotsDir, { recursive: true, force: true });
      fs.mkdirSync(shotsDir, { recursive: true });
    }
    const touchedFiles = ['film.html', 'project.json'];
    for (const [relPath, html] of Object.entries(input.shotFiles)) {
      const target = resolveContainedPath(this.projectDir, relPath);
      writeAtomicSync(target, html);
      touchedFiles.push(relPath);
    }

    this.store.upsertRecoveryJournal({
      ...journal,
      state: 'pending_git',
      updatedAt: new Date().toISOString(),
    });

    if (input.faultInjection === 'after_rename_before_git') {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        'Simulated crash after filesystem rename before Git checkpoint',
        500,
      );
    }

    if (input.replaceShotsDir) {
      runGit(this.projectDir, ['add', '-A', '--', 'film.html', 'project.json', 'shots']);
    } else {
      runGit(this.projectDir, ['add', ...touchedFiles]);
    }
    runGit(this.projectDir, [
      '-c',
      'user.name=Kator',
      '-c',
      'user.email=kator@localhost',
      'commit',
      '-m',
      `${newRevision}: ${input.summary}`,
    ]);
    const commitSha = readGitHeadSha(this.projectDir);

    if (input.faultInjection === 'after_git_before_journal_commit') {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        'Simulated crash after Git checkpoint before SQLite journal commit',
        500,
      );
    }

    const checkpoint: CheckpointRecord = {
      checkpointId: randomUUID(),
      revisionId: newRevision,
      parentRevisionId: input.metadata.activeRevision,
      gitCommitSha: commitSha,
      authorKind: input.authorKind,
      sourceId: input.sourceId,
      summary: input.summary,
      createdAt: new Date().toISOString(),
    };
    this.store.saveCheckpoint(checkpoint);
    this.store.upsertRecoveryJournal({
      ...journal,
      state: 'committed',
      updatedAt: new Date().toISOString(),
    });
    fs.rmSync(stagingPath, { recursive: true, force: true });

    const result: AppliedMutationResult = {
      revisionId: newRevision,
      checkpoint,
      metadata: nextMetadata,
      filmHtml: input.nextFilmHtml,
      document: doc,
      deduplicated: false,
    };
    this.store.saveIdempotencyRecord(
      input.metadata.projectId,
      input.requestId,
      input.payloadHash,
      JSON.stringify(result),
      new Date().toISOString(),
    );
    return result;
  }
}
