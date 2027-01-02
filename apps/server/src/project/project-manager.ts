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
  closeSlips,
  createRationalTime,
  lintEdit,
  inferMediaKind,
  parseFilmComposition,
  planMotionSequence,
  propsFrom,
  validateAndCompileEditBatch,
  validateClipMotionSequence,
  validateEditRequest,
  type AssembleRoughCutPlan,
  type CompiledEditResult,
  type ParsedFilmDocument,
  type RoughCutRepairSummary,
} from '@kator/core';
import { sampleSubjects } from '../clips/footage-samples.js';
import { resolveContainedPath } from '../security.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { KatorSqliteStore, type StoredJournalDetails } from '../store/sqlite-store.js';
import {
  assertSupportedGitPaths,
  completeRecoveryJournal,
  literalGitSpecs,
  readGitNullList,
  rollbackRecoveryJournal,
} from './rollback-recovery.js';
import { selectionMatches } from '../audio-selection.js';
import {
  keepMusicTrack,
  keptMusicTrack,
  libraryMusicId,
  libraryMusicMediaId,
} from '../music-tracks.js';
import {
  keepSoundEffect,
  keptSoundEffect,
  librarySoundId,
  librarySoundMediaId,
} from '../sound-effects.js';
import { MADE_MEDIA_DIR, locateMedia, withLocatedMedia } from './locate-media.js';
import { shotReader } from '../templates/template-clips.js';
import { probeFileForImport, sha256FileContents, type ImportedAsset } from '../media-import.js';
import {
  keptMotionClip,
  motionCacheKeyFromMediaId,
  motionMediaId,
} from '../motion/motion-sequence-media.js';
import { motionOutputSize, motionSequenceBakeKey } from '../motion/motion-sequence-key.js';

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

function runGitRaw(projectDir: string, args: readonly string[]): string {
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
  });
}

function runGit(projectDir: string, args: readonly string[]): string {
  return runGitRaw(projectDir, args).trim();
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
    legacyMetadataMissingCount?: number;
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
      const recoveryDeps = {
        projectDir: this.projectDir,
        runGit: (args: readonly string[]) => runGit(this.projectDir, args),
        runGitRaw: (args: readonly string[]) => runGitRaw(this.projectDir, args),
        readGitBlobs: (specs: readonly string[]) => readGitBlobs(this.projectDir, specs),
        writeAtomicSync,
        getCheckpointCommit: (rev: string) =>
          this.store.getCheckpointByRevision(rev)?.gitCommitSha ?? null,
        listRolledBackJournals: (projectId: string, fromRevision: string) =>
          this.store.listRolledBackRecoveryJournals(projectId, fromRevision),
        upsertJournal: (entry: StoredJournalDetails) => this.store.upsertRecoveryJournal(entry),
        createError: (message: string) =>
          new ServerOperationError('UNRECONCILED_RECOVERY_STATE', message, 409),
      };
      let legacyMetadataMissingCount = 0;
      for (const journal of open) {
        if (strategy === 'rollback') {
          rollbackRecoveryJournal(recoveryDeps, journal, now);
        } else {
          const outcome = completeRecoveryJournal(
            {
              ...recoveryDeps,
              getCheckpoint: (rev) => this.store.getCheckpointByRevision(rev),
              preflightCompletion: (input) => this.store.validateRecoveryCompletionRecords(input),
              completeAtomically: (input) => this.store.completeRecoveryJournalAtomically(input),
              createCheckpointId: () => randomUUID(),
            },
            journal,
            now,
          );
          if (outcome.legacyMetadataMissing) legacyMetadataMissingCount += 1;
          if (outcome.appliedProposalTransition) this.proposalTransitionListener?.('applied');
        }
      }

      const reconciledState = this.readState();
      return {
        reconciledCount: open.length,
        activeRevision: reconciledState.metadata.activeRevision,
        strategy,
        ...(legacyMetadataMissingCount > 0 ? { legacyMetadataMissingCount } : {}),
      };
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
    return this.runSerialized(async () => {
      const { metadata: baseMetadata, filmHtml } = this.readState();
      this.assertReconciled(baseMetadata.projectId);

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
        baseMetadata.projectId,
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

      const commands = this.reuseLibraryMusic(
        baseMetadata,
        this.reuseLibrarySounds(baseMetadata, validatedRequest.commands),
      );
      const metadata = await this.proposalMetadata(baseMetadata, { commands });
      const compiled = this.compileWithServerErrors(filmHtml, metadata, {
        ...validatedRequest,
        commands,
      });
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
   * Registers the baked picture and library sounds a prepared motion edit references, without
   * touching the composition, so the editor can show the edit at once before submitting it as one
   * revision-checked command batch. Nothing is written when every asset is already registered.
   */
  async registerMotionSequenceMedia(input: {
    readonly requestId: string;
    readonly baseRevision: string;
    readonly commands: readonly EditCommand[];
  }): Promise<{
    readonly result: AppliedMutationResult | null;
    readonly commands: readonly EditCommand[];
    readonly importedIds: readonly string[];
    readonly existingIds: readonly string[];
    readonly relinkedIds: readonly string[];
  }> {
    return this.runSerialized(async () => {
      const { metadata: baseMetadata, filmHtml } = this.readState();
      this.assertReconciled(baseMetadata.projectId);
      if (input.baseRevision !== baseMetadata.activeRevision) {
        throw new ServerOperationError(
          'STALE_REVISION',
          `The project is at ${baseMetadata.activeRevision}, not ${input.baseRevision}`,
          409,
        );
      }
      const commands = this.reuseLibraryMusic(
        baseMetadata,
        this.reuseLibrarySounds(baseMetadata, input.commands),
      );
      const mediaIds = [
        ...new Set(
          commands.flatMap((command) => (command.kind === 'insertClip' ? [command.mediaId] : [])),
        ),
      ];
      const existingIds = mediaIds.filter((mediaId) =>
        baseMetadata.assets.some((asset) => asset.assetId === mediaId),
      );
      const metadata = await this.proposalMetadata(baseMetadata, { commands });
      const added = metadata.assets
        .slice(baseMetadata.assets.length)
        .map((asset) => asset.assetId)
        .filter((assetId) => mediaIds.includes(assetId));
      if (added.length === 0) {
        return {
          result: null,
          commands,
          importedIds: [],
          existingIds,
          relinkedIds: [],
        };
      }
      const result = this.commitRevision({
        metadata,
        nextFilmHtml: filmHtml,
        shotFiles: {},
        operationType: 'media_import',
        authorKind: 'human',
        sourceId: input.requestId,
        requestId: input.requestId,
        payloadHash: sha256Hex(canonicalJson(['motion-media', baseMetadata.activeRevision, added])),
        summary: `Registered ${String(added.length)} motion media asset(s)`,
      });
      return {
        result,
        commands,
        importedIds: added,
        existingIds,
        relinkedIds: [],
      };
    });
  }

  /**
   * The project's media with what an edit brings along: sounds from Kator's own library, named by
   * a closed list of IDs, and clips and speech made for this project, named by their content.
   * Never take a path from a command.
   */
  async proposalMetadata(base: ProjectMetadata, proposal: Pick<ProposalRecord, 'commands'>) {
    const { commands } = proposal;
    const withSounds = await this.withLibrarySounds(base, commands);
    const withMusic = await this.withLibraryMusic(withSounds, commands);
    const withGenerated = await this.withGeneratedClips(withMusic, commands);
    const withMotion = await this.withMotionClips(
      withGenerated,
      commands,
      this.readState().document,
    );
    return this.withGeneratedAudio(withMotion, commands);
  }

  /**
   * Registers baked mannequin motion pictures named by a motion media ID and checks that a
   * clip's declarative sequence still matches the cached bake for the project's stage and rate.
   */
  private async withMotionClips(
    metadata: ProjectMetadata,
    commands: readonly EditCommand[],
    document: ParsedFilmDocument,
  ): Promise<ProjectMetadata> {
    const motionCommands = commands.filter(
      (command): command is Extract<EditCommand, { kind: 'insertClip' }> =>
        command.kind === 'insertClip' &&
        (command.motion !== undefined || motionCacheKeyFromMediaId(command.mediaId) !== null),
    );
    if (motionCommands.length === 0) return metadata;
    let width = document.width;
    let height = document.height;
    for (const command of commands) {
      if (command.kind === 'setStage') {
        width = command.width;
        height = command.height;
      }
    }
    const output = motionOutputSize(width, height);
    const assets = [...metadata.assets];
    for (const command of motionCommands) {
      let exactDuration: ReturnType<typeof createRationalTime> | undefined;
      if (command.motion) {
        let expected: string;
        try {
          const motion = validateClipMotionSequence(command.motion);
          expected = motionMediaId(
            motionSequenceBakeKey({
              spec: motion.sequence,
              timebase: metadata.defaultTimebase,
              width: output.width,
              height: output.height,
            }),
          );
          const plan = planMotionSequence(motion.sequence, metadata.defaultTimebase);
          exactDuration = createRationalTime(
            plan.frameCount,
            metadata.defaultTimebase.rateNumerator,
            metadata.defaultTimebase.rateDenominator,
          );
        } catch (error) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            error instanceof Error ? error.message : 'Invalid motion sequence',
            400,
          );
        }
        if (command.mediaId !== expected) {
          throw new ServerOperationError(
            'MISSING_ASSET',
            'The motion picture does not match its sequence revision. Bake the sequence again.',
            409,
          );
        }
      }
      const cacheKey = motionCacheKeyFromMediaId(command.mediaId);
      if (!cacheKey || assets.some((asset) => asset.assetId === command.mediaId)) continue;
      let file: string | null = null;
      try {
        file = fs.existsSync(this.madeMediaDir)
          ? keptMotionClip(this.madeMediaDir, cacheKey)
          : null;
      } catch {
        file = null;
      }
      const video = file && fs.existsSync(file) ? await probeFileForImport(file) : null;
      if (!video || video.kind !== 'video') {
        throw new ServerOperationError(
          'MISSING_ASSET',
          'The baked motion clip is missing. Bake the sequence again.',
          409,
        );
      }
      assets.push({
        ...video.record,
        ...(exactDuration ? { duration: exactDuration } : {}),
        displayName: 'Mannequin motion',
        assetId: command.mediaId,
        aliasPath: `assets/originals/${command.mediaId}.mp4`,
      });
    }
    return assets.length === metadata.assets.length ? metadata : { ...metadata, assets };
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

  /** Uses the copy of a library music track the project already has, instead of adding it again. */
  private reuseLibraryMusic(
    metadata: ProjectMetadata,
    commands: readonly EditCommand[],
  ): readonly EditCommand[] {
    return commands.map((command) => {
      const trackId = command.kind === 'insertClip' ? libraryMusicId(command.mediaId) : null;
      if (command.kind !== 'insertClip' || !trackId) return command;
      const copy = keptMusicTrack(trackId, this.madeMediaDir);
      const known = metadata.assets.find((asset) => asset.locator === copy);
      return known ? { ...command, mediaId: known.assetId } : command;
    });
  }

  private async withLibraryMusic(
    metadata: ProjectMetadata,
    commands: readonly EditCommand[],
  ): Promise<ProjectMetadata> {
    const assets = [...metadata.assets];
    for (const command of commands) {
      const trackId = command.kind === 'insertClip' ? libraryMusicId(command.mediaId) : null;
      if (!trackId) continue;
      const assetId = libraryMusicMediaId(trackId);
      if (assets.some((asset) => asset.assetId === assetId)) continue;
      const track = await probeFileForImport(await keepMusicTrack(trackId, this.madeMediaDir));
      if (track?.kind !== 'audio') {
        throw new ServerOperationError(
          'MISSING_ASSET',
          'The music track could not be prepared',
          503,
        );
      }
      const taken = new Set(assets.map((asset) => asset.aliasPath.toLowerCase()));
      let aliasPath = `assets/originals/${trackId}.wav`;
      for (let n = 2; taken.has(aliasPath); n += 1) {
        aliasPath = `assets/originals/${trackId} (${String(n)}).wav`;
      }
      assets.push({ ...track.record, assetId, aliasPath });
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
        aliasPath: `assets/originals/${mediaId}${path.extname(video.record.locator)}`,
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
      let commands = this.reuseLibraryMusic(
        base,
        this.reuseLibrarySounds(base, input.request.commands),
      );
      const now = new Date().toISOString();
      const proposalId = `prop-${randomUUID().slice(0, 8)}`;

      const metadata = await this.proposalMetadata(base, { commands });
      const readShot = shotReader(this.projectDir);
      const compile = (batch: readonly EditCommand[]) =>
        validateAndCompileEditBatch({
          html: filmHtml,
          metadata,
          currentRevision: metadata.activeRevision,
          request: { ...input.request, commands: batch },
          readShot,
        });
      try {
        let compiled = compile(commands);
        if (input.sessionId !== null) {
          const trims = closeSlips(
            parseFilmComposition(filmHtml, metadata.defaultTimebase),
            compiled.document,
            metadata,
          );
          if (trims.length > 0) {
            try {
              compiled = compile([...commands, ...trims]);
              commands = [...commands, ...trims];
            } catch {
              // A locked clip, or too many commands: the lint below names the gaps instead.
            }
          }
        }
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
                await sampleSubjects(metadata.assets, compiled.document),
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

      const payloadHash = sha256Hex(canonicalJson({ restoreRevision: revisionId, requestId }));
      const existingIdemp = this.store.getIdempotencyRecord(metadata.projectId, requestId);
      if (existingIdemp) {
        if (existingIdemp.payloadHash !== payloadHash) {
          throw new ServerOperationError(
            'IDEMPOTENCY_MISMATCH',
            `Request id "${requestId}" already used with different payload`,
            409,
          );
        }
        const cached = JSON.parse(existingIdemp.responseJson) as AppliedMutationResult;
        return { ...cached, deduplicated: true };
      }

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

      const shotPaths = readGitNullList(
        (args) => runGitRaw(this.projectDir, args),
        ['ls-tree', '-r', '-z', '--name-only', targetCp.gitCommitSha, '--', 'shots'],
        (message) => new ServerOperationError('UNRECONCILED_RECOVERY_STATE', message, 409),
      );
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
        payloadHash,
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
    const createPathError = (message: string) =>
      new ServerOperationError('UNRECONCILED_RECOVERY_STATE', message, 409);
    const prevTrackedShots = readGitNullList(
      (args) => runGitRaw(this.projectDir, args),
      ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', 'shots'],
      createPathError,
    );
    const prevTrackedShotSet = new Set(prevTrackedShots);
    const nextShotPaths = Object.keys(input.shotFiles).map((relPath) =>
      relPath.replaceAll('\\', '/'),
    );
    assertSupportedGitPaths(nextShotPaths, createPathError);
    const nextShotPathSet = new Set(nextShotPaths);
    const shotsToDelete = input.replaceShotsDir
      ? prevTrackedShots.filter((relPath) => !nextShotPathSet.has(relPath))
      : [];

    // Fail closed before any journal, snapshot, disk, or index mutation when an owned shot path
    // collides with an unrelated untracked, staged, or dirty user file.
    const untrackedWrites = nextShotPaths.filter((relPath) => !prevTrackedShotSet.has(relPath));
    for (const relPath of untrackedWrites) {
      const target = resolveContainedPath(this.projectDir, relPath);
      try {
        fs.lstatSync(target);
        throw new ServerOperationError(
          'UNRECONCILED_RECOVERY_STATE',
          `Refusing to overwrite unrelated file at "${relPath}"`,
          409,
        );
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    if (untrackedWrites.length > 0) {
      const stagedOut = runGitRaw(this.projectDir, [
        '-c',
        'core.quotePath=false',
        'diff',
        '--cached',
        '-z',
        '--name-only',
        '--',
        ...literalGitSpecs(untrackedWrites),
      ]);
      const stagedCollision = stagedOut.split('\0').find(Boolean);
      if (stagedCollision) {
        throw new ServerOperationError(
          'UNRECONCILED_RECOVERY_STATE',
          `Refusing to overwrite staged file at "${stagedCollision}"`,
          409,
        );
      }
    }
    const existingWrites = nextShotPaths.filter((relPath) => prevTrackedShotSet.has(relPath));
    const pathsToCheckDirty = [...new Set([...existingWrites, ...shotsToDelete])];
    if (pathsToCheckDirty.length > 0) {
      const dirtyOut = runGitRaw(this.projectDir, [
        '-c',
        'core.quotePath=false',
        'status',
        '--porcelain',
        '-z',
        '--',
        ...literalGitSpecs(pathsToCheckDirty),
      ]);
      const dirtyEntry = dirtyOut.split('\0').find(Boolean);
      if (dirtyEntry) {
        throw new ServerOperationError(
          'UNRECONCILED_RECOVERY_STATE',
          `Refusing to modify uncommitted changes at "${dirtyEntry.slice(3)}"`,
          409,
        );
      }
    }
    for (const relPath of shotsToDelete) {
      const target = resolveContainedPath(this.projectDir, relPath);
      try {
        if (fs.lstatSync(target).isSymbolicLink()) {
          throw new ServerOperationError(
            'UNRECONCILED_RECOVERY_STATE',
            `Refusing to delete symlink at "${relPath}"`,
            409,
          );
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }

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
      payloadHash: input.payloadHash,
      authorKind: input.authorKind,
      sourceId: input.sourceId,
      summary: input.summary,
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
    const touchedFiles = ['film.html', 'project.json'];
    for (const [relPath, html] of Object.entries(input.shotFiles)) {
      const target = resolveContainedPath(this.projectDir, relPath);
      writeAtomicSync(target, html);
      touchedFiles.push(relPath.replaceAll('\\', '/'));
    }
    if (input.replaceShotsDir) {
      fs.mkdirSync(shotsDir, { recursive: true });
      for (const relPath of shotsToDelete) {
        fs.rmSync(resolveContainedPath(this.projectDir, relPath), { force: true });
      }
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

    const ownedLiteralSpecs = literalGitSpecs([...new Set([...touchedFiles, ...shotsToDelete])]);
    runGit(this.projectDir, ['add', '-A', '--', ...ownedLiteralSpecs]);
    runGit(this.projectDir, [
      '-c',
      'user.name=Kator',
      '-c',
      'user.email=kator@localhost',
      'commit',
      '--only',
      '-m',
      `${newRevision}: ${input.summary}`,
      '--',
      ...ownedLiteralSpecs,
    ]);
    const commitSha = readGitHeadSha(this.projectDir);

    if (input.faultInjection === 'after_git_before_journal_commit') {
      throw new ServerOperationError(
        'UNRECONCILED_RECOVERY_STATE',
        'Simulated crash after Git checkpoint before SQLite journal commit',
        500,
      );
    }

    const committedAt = new Date().toISOString();
    const checkpoint: CheckpointRecord = {
      checkpointId: randomUUID(),
      revisionId: newRevision,
      parentRevisionId: input.metadata.activeRevision,
      gitCommitSha: commitSha,
      authorKind: input.authorKind,
      sourceId: input.sourceId,
      summary: input.summary,
      createdAt: committedAt,
    };
    const result: AppliedMutationResult = {
      revisionId: newRevision,
      checkpoint,
      metadata: nextMetadata,
      filmHtml: input.nextFilmHtml,
      document: doc,
      deduplicated: false,
    };
    const { appliedProposalTransition } = this.store.completeRecoveryJournalAtomically({
      journal,
      now: committedAt,
      checkpoint,
      requireExactCheckpointMeta: true,
      idempotencyRecord: {
        projectId: input.metadata.projectId,
        requestId: input.requestId,
        payloadHash: input.payloadHash,
        responseJson: JSON.stringify(result),
      },
      appliedProposalId: input.operationType === 'proposal_apply' ? input.sourceId : null,
      createError: (message) =>
        new ServerOperationError('UNRECONCILED_RECOVERY_STATE', message, 409),
    });
    if (appliedProposalTransition) {
      this.proposalTransitionListener?.('applied');
    }
    try {
      fs.rmSync(stagingPath, { recursive: true, force: true });
    } catch {
      // Durable state is already committed in Git and SQLite; do not misreport cleanup failures.
    }
    return result;
  }
}
