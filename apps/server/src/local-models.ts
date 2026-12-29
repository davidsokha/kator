import { clipBrowserPackage } from './clips/clip-browser.js';
import { kramaPackage, pythonPreviewConfigured } from './krama.js';
import {
  canDownload,
  downloadOverheadBytes,
  downloadPackage,
  type DownloadSources,
} from './model-download.js';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  LOCAL_MODEL_INVENTORY,
  type LocalModelActivity,
  type LocalModelArtifact,
  type LocalModelId,
  type LocalModelPackage,
  type LocalModelsResponse,
  type LocalModelStatus,
} from '@kator/contracts';
import { ServerOperationError } from './project/project-manager.js';
import type { DiagnosticEventInput } from './diagnostics/diagnostics-store.js';

const MARKER_FILE = '.kator-model.json';
const OWNER_FILE = '.kator-owned.json';
/** The optional CUDA build of the voice worker, kept in the model store across app updates. */
export const CUDA_VOICE_ID = 'voxpocket-cuda';
export const CUDA_VOICE_BINARY = 'voxcpm_tts.exe';

const MIN_FREE_HEADROOM_BYTES = 16 * 1024 * 1024;

interface InstalledMarker {
  readonly schema: 1;
  readonly modelId: LocalModelId;
  readonly verifiedAt: string;
  readonly totalBytes: number;
  readonly artifacts: readonly LocalModelArtifact[];
}

interface OwnerMarker {
  readonly schema: 1;
  readonly modelId: LocalModelId;
}

export interface LocalModelManagerOptions {
  readonly modelsDir: string;
  /** Test seam; defaults to the frozen research inventory. */
  readonly inventory?: readonly LocalModelPackage[];
  /** Test seam; defaults to the pinned sources in model-download.ts. */
  readonly downloadSources?: DownloadSources;
  readonly onDiagnostic?: (event: DiagnosticEventInput) => void;
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function safeRelativeArtifactPath(root: string, relativePath: string): string {
  if (
    !relativePath ||
    path.isAbsolute(relativePath) ||
    relativePath.includes('\0') ||
    relativePath.split(/[\\/]/).some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new ServerOperationError('MODEL_INVALID', 'The model package path is not valid.', 400);
  }
  const candidate = path.resolve(root, relativePath);
  if (!isWithin(root, candidate)) {
    throw new ServerOperationError('MODEL_INVALID', 'The model package path is not valid.', 400);
  }
  return candidate;
}

function nearestExistingDirectory(target: string): string {
  let current = path.resolve(target);
  for (;;) {
    if (fs.existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

function diskFreeBytes(target: string): number | null {
  if (typeof fs.statfsSync !== 'function') return null;
  try {
    const stats = fs.statfsSync(nearestExistingDirectory(target));
    const free = Number(stats.bavail) * Number(stats.bsize);
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch {
    return null;
  }
}

function markerMatchesPackage(value: unknown, model: LocalModelPackage): value is InstalledMarker {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const marker = value as Partial<InstalledMarker>;
  if (marker.schema !== 1 || marker.modelId !== model.id) return false;
  if (typeof marker.verifiedAt !== 'string' || marker.verifiedAt.length === 0) return false;
  if (marker.totalBytes !== model.totalBytes) return false;
  if (!Array.isArray(marker.artifacts) || marker.artifacts.length !== model.artifacts.length) {
    return false;
  }
  return model.artifacts.every((expected, index) => {
    const actual = marker.artifacts?.[index];
    return (
      actual &&
      actual.relativePath === expected.relativePath &&
      actual.bytes === expected.bytes &&
      actual.sha256 === expected.sha256
    );
  });
}

function ownerMarkerMatchesPackage(value: unknown, model: LocalModelPackage): value is OwnerMarker {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const marker = value as Partial<OwnerMarker>;
  return marker.schema === 1 && marker.modelId === model.id;
}

async function readJsonFile(filePath: string): Promise<unknown> {
  try {
    const stat = await fsp.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return JSON.parse(await fsp.readFile(filePath, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

async function regularFileBytes(filePath: string): Promise<number | null> {
  try {
    const stat = await fsp.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return stat.size;
  } catch {
    return null;
  }
}

/**
 * Machine-level local model store: verified import from a local package folder, explicit
 * re-verification, and removal. Only an explicit model request can initiate a download.
 */
export class LocalModelManager {
  readonly modelsDir: string;
  readonly #inventory: readonly LocalModelPackage[];
  readonly #byId: ReadonlyMap<LocalModelId, LocalModelPackage>;
  readonly #busy = new Set<LocalModelId>();
  /** Live download state, reported by list() so the UI can show measured progress. */
  readonly #activity = new Map<
    LocalModelId,
    {
      phase: LocalModelActivity['phase'];
      receivedBytes: number;
      readonly controller: AbortController;
    }
  >();
  /** Settles when every download requested so far has ended; the next one starts after it. */
  #downloads: Promise<unknown> = Promise.resolve();
  readonly #downloadErrors = new Map<LocalModelId, string>();
  readonly #downloadSources: DownloadSources | undefined;
  readonly #onDiagnostic: ((event: DiagnosticEventInput) => void) | undefined;

  constructor(options: LocalModelManagerOptions) {
    this.modelsDir = path.resolve(options.modelsDir);
    this.#inventory = options.inventory ?? [
      // The Python preview reads its own folder, so there is no package to manage.
      ...(pythonPreviewConfigured()
        ? LOCAL_MODEL_INVENTORY
        : LOCAL_MODEL_INVENTORY.flatMap((pkg) =>
            pkg.id === 'whisper-large-v3-turbo' ? [pkg, kramaPackage] : [pkg],
          )),
      ...[clipBrowserPackage()].filter((pkg) => pkg !== null),
    ];
    this.#downloadSources = options.downloadSources;
    this.#onDiagnostic = options.onDiagnostic;
    this.#byId = new Map(this.#inventory.map((model) => [model.id, model]));
  }

  /** A model is being downloaded, imported, verified or removed. */
  isBusy(): boolean {
    return this.#busy.size > 0;
  }

  inventory(): readonly LocalModelPackage[] {
    return this.#inventory;
  }

  packageFor(modelId: string): LocalModelPackage {
    const model = this.#byId.get(modelId as LocalModelId);
    if (!model) {
      throw new ServerOperationError(
        'MODEL_NOT_FOUND',
        'That local model is not in the inventory.',
        404,
      );
    }
    return model;
  }

  directoryFor(modelId: LocalModelId): string {
    return path.join(this.modelsDir, modelId);
  }

  #acquire(model: LocalModelPackage): void {
    if (this.#busy.has(model.id)) {
      throw new ServerOperationError('MODEL_BUSY', 'This model is already being changed.', 409);
    }
    this.#busy.add(model.id);
    this.#downloadErrors.delete(model.id);
  }

  async #isOwnedDirectory(directory: string, model: LocalModelPackage): Promise<boolean> {
    const marker = await readJsonFile(path.join(directory, OWNER_FILE));
    return ownerMarkerMatchesPackage(marker, model);
  }

  async #assertManagedContents(directory: string, model: LocalModelPackage): Promise<void> {
    const expectedFiles = new Set<string>([
      OWNER_FILE,
      MARKER_FILE,
      ...model.artifacts.map((artifact) => artifact.relativePath.split('/').join(path.sep)),
    ]);
    const expectedDirectories = new Set<string>();
    for (const relative of expectedFiles) {
      let parent = path.dirname(relative);
      while (parent !== '.' && parent !== path.sep && parent !== '') {
        expectedDirectories.add(parent);
        parent = path.dirname(parent);
      }
    }
    const unowned = () =>
      new ServerOperationError(
        'MODEL_UNOWNED',
        'This folder contains files Kator does not manage and nothing was removed.',
        409,
      );
    const walk = async (relativeDirectory: string): Promise<void> => {
      const absolute = path.join(directory, relativeDirectory);
      const entries = await fsp.readdir(absolute, { withFileTypes: true });
      for (const entry of entries) {
        const relative = relativeDirectory ? path.join(relativeDirectory, entry.name) : entry.name;
        if (entry.isSymbolicLink()) throw unowned();
        if (entry.isDirectory()) {
          if (!expectedDirectories.has(relative)) throw unowned();
          await walk(relative);
        } else if (entry.isFile()) {
          if (!expectedFiles.has(relative)) throw unowned();
        } else {
          throw unowned();
        }
      }
    };
    await walk('');
  }

  async #statusFor(model: LocalModelPackage): Promise<LocalModelStatus> {
    const directory = this.directoryFor(model.id);
    let stat: fs.Stats;
    try {
      stat = await fsp.lstat(directory);
    } catch {
      return {
        package: model,
        state: 'not-installed',
        owned: false,
        installedBytes: null,
        installedAt: null,
        directory,
        problem: null,
      };
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      return {
        package: model,
        state: 'unmanaged',
        owned: false,
        installedBytes: null,
        installedAt: null,
        directory,
        problem: 'This location contains something Kator did not install and is left untouched.',
      };
    }
    if (!(await this.#isOwnedDirectory(directory, model))) {
      return {
        package: model,
        state: 'unmanaged',
        owned: false,
        installedBytes: null,
        installedAt: null,
        directory,
        problem: 'This folder was not installed by Kator and is left untouched.',
      };
    }

    const marker = await readJsonFile(path.join(directory, MARKER_FILE));
    if (!markerMatchesPackage(marker, model)) {
      return {
        package: model,
        state: 'invalid',
        owned: true,
        installedBytes: null,
        installedAt: null,
        directory,
        problem: 'Installed files are not verified for this model. Remove and install it again.',
      };
    }

    let installedBytes = 0;
    let complete = true;
    for (const artifact of model.artifacts) {
      const filePath = path.join(directory, ...artifact.relativePath.split('/'));
      const bytes = await regularFileBytes(filePath);
      if (bytes === null || bytes !== artifact.bytes) {
        complete = false;
        if (bytes !== null) installedBytes += bytes;
      } else {
        installedBytes += bytes;
      }
    }
    if (!complete) {
      return {
        package: model,
        state: 'invalid',
        owned: true,
        installedBytes,
        installedAt: null,
        directory,
        problem: 'Installed files are incomplete or changed.',
      };
    }
    return {
      package: model,
      state: 'installed',
      owned: true,
      installedBytes,
      installedAt: marker.verifiedAt,
      directory,
      problem: null,
    };
  }

  /** Path of one artifact of an installed, verified package; null in every other state. */
  async installedFile(modelId: LocalModelId, relativePath: string): Promise<string | null> {
    const model = this.#byId.get(modelId);
    if (!model || this.#busy.has(modelId)) return null;
    const status = await this.#statusFor(model);
    return status.state === 'installed' ? path.join(status.directory, relativePath) : null;
  }

  async list(): Promise<LocalModelsResponse> {
    const models = await Promise.all(
      this.#inventory.map(async (model) => {
        const activity = this.#activity.get(model.id);
        const status = await this.#statusFor(model);
        const downloadable = canDownload(model, this.#downloadSources);
        const downloadError = this.#downloadErrors.get(model.id);
        return {
          ...status,
          downloadable,
          ...(downloadError !== undefined && status.state === 'not-installed'
            ? { downloadError }
            : {}),
          ...(downloadable && !activity && status.state === 'not-installed'
            ? { requiredFreeBytes: this.#requiredFreeBytes(model) }
            : {}),
          ...(activity
            ? {
                activity: {
                  phase: activity.phase,
                  receivedBytes: activity.receivedBytes,
                  totalBytes: model.totalBytes,
                },
              }
            : {}),
        };
      }),
    );
    return {
      models,
      storageDir: this.modelsDir,
      diskFreeBytes: diskFreeBytes(this.modelsDir),
    };
  }

  /**
   * Room for the download and the installed copy at the same time. Downloads run one after another,
   * so of those before it only the installed copies remain by then.
   */
  #requiredFreeBytes(model: LocalModelPackage): number {
    const copies = (item: LocalModelPackage) =>
      2 * item.totalBytes + downloadOverheadBytes(item, this.#downloadSources);
    let kept = 0;
    let peak = 0;
    for (const [id, activity] of this.#activity) {
      if (id === model.id) break;
      const other = this.#byId.get(id);
      if (!other) continue;
      peak = Math.max(peak, kept + copies(other) - activity.receivedBytes);
      kept += other.totalBytes - activity.receivedBytes;
    }
    return Math.max(peak, kept + copies(model)) + MIN_FREE_HEADROOM_BYTES;
  }

  #assertSpace(model: LocalModelPackage): void {
    const free = diskFreeBytes(this.modelsDir);
    if (free !== null && free < this.#requiredFreeBytes(model))
      throw new ServerOperationError(
        'MODEL_UNAVAILABLE',
        'Free space for the download and installation first.',
        400,
      );
  }

  /** Downloads and installs a model, after any downloads requested before it. */
  async installDownload(modelId: string, consent: unknown): Promise<LocalModelsResponse> {
    return await (
      await this.#beginDownload(modelId, consent)
    ).finished;
  }

  /** Same, without waiting for it: `list()` reports its activity and, if it fails, why. */
  async queueDownload(modelId: string, consent: unknown): Promise<LocalModelsResponse> {
    const { finished } = await this.#beginDownload(modelId, consent);
    finished.catch(() => undefined);
    return await this.list();
  }

  /** Refuses at once what cannot work; `finished` settles when the download has ended. */
  async #beginDownload(modelId: string, consent: unknown) {
    const model = this.packageFor(modelId);
    if (consent !== true || !canDownload(model, this.#downloadSources))
      throw new ServerOperationError('MODEL_INVALID', 'Confirm the model download.', 400);
    this.#acquire(model);
    const phase = this.#activity.size === 0 ? 'downloading' : 'queued';
    this.#activity.set(model.id, { phase, receivedBytes: 0, controller: new AbortController() });
    try {
      if ((await this.#statusFor(model)).state !== 'not-installed')
        throw new ServerOperationError(
          'MODEL_BUSY',
          'Check the existing model before downloading.',
          409,
        );
      this.#assertSpace(model);
    } catch (error) {
      this.#activity.delete(model.id);
      this.#busy.delete(model.id);
      throw error;
    }
    const before = this.#downloads;
    const finished = this.#runDownload(model, before);
    this.#downloads = Promise.allSettled([before, finished]);
    return { finished };
  }

  async #runDownload(
    model: LocalModelPackage,
    before: Promise<unknown>,
  ): Promise<LocalModelsResponse> {
    const startPerf = performance.now();
    try {
      const result = await this.#downloadInTurn(model, before);
      this.#onDiagnostic?.({
        type: 'local_ai.download.completed',
        modelId: model.id,
        outcome: 'success',
        durationMs: Math.max(0, Math.round(performance.now() - startPerf)),
      });
      return result;
    } catch (error) {
      const durationMs = Math.max(0, Math.round(performance.now() - startPerf));
      if (error instanceof ServerOperationError && error.code === 'MODEL_CANCELLED') {
        this.#onDiagnostic?.({
          type: 'local_ai.download.cancelled',
          modelId: model.id,
          outcome: 'cancelled',
          errorCode: 'MODEL_CANCELLED',
          durationMs,
        });
      } else {
        if (error instanceof ServerOperationError) {
          this.#downloadErrors.set(model.id, error.message);
        }
        this.#onDiagnostic?.({
          type: 'local_ai.download.failed',
          modelId: model.id,
          outcome: 'failure',
          errorCode: error instanceof ServerOperationError ? error.code : 'MODEL_UNAVAILABLE',
          durationMs,
        });
      }
      throw error;
    }
  }

  async #downloadInTurn(
    model: LocalModelPackage,
    before: Promise<unknown>,
  ): Promise<LocalModelsResponse> {
    const activity = this.#activity.get(model.id)!;
    const { signal } = activity.controller;
    let dir: string;
    try {
      // A cancelled download leaves the queue at once, not when its turn comes.
      await Promise.race([
        before,
        new Promise<never>((_resolve, reject) => {
          const abort = () => reject(new Error('cancelled'));
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
        }),
      ]);
      activity.phase = 'downloading';
      // The disk may have filled while it waited.
      this.#assertSpace(model);
      dir = await downloadPackage(this.modelsDir, model, this.#downloadSources, {
        signal,
        onProgress: (bytes) => {
          activity.receivedBytes = bytes;
        },
      });
    } catch (error) {
      this.#activity.delete(model.id);
      if (error instanceof ServerOperationError) throw error;
      if (activity.controller.signal.aborted)
        throw new ServerOperationError(
          'MODEL_CANCELLED',
          'Download cancelled. Downloaded files are kept so the next download resumes.',
          409,
        );
      throw new ServerOperationError(
        'MODEL_UNAVAILABLE',
        'Model download interrupted. Retry to resume or install from a folder.',
        502,
      );
    } finally {
      this.#busy.delete(model.id);
    }
    activity.phase = 'verifying';
    activity.receivedBytes = model.totalBytes;
    try {
      const result = await this.importPackage(model.id, dir);
      for (const artifact of model.artifacts)
        await fsp.unlink(path.join(dir, artifact.relativePath)).catch(() => {});
      return result;
    } catch (error) {
      if (error instanceof ServerOperationError && error.code === 'MODEL_HASH_MISMATCH')
        for (const artifact of model.artifacts)
          await fsp.unlink(path.join(dir, artifact.relativePath)).catch(() => {});
      throw error;
    } finally {
      this.#activity.delete(model.id);
    }
  }

  /** Stops a running or waiting download. Verification, once started, runs to completion. */
  cancelDownload(modelId: string): boolean {
    const model = this.packageFor(modelId);
    const activity = this.#activity.get(model.id);
    if (!activity || activity.phase === 'verifying') return false;
    activity.controller.abort();
    return true;
  }

  async importPackage(modelId: string, sourceDir: string): Promise<LocalModelsResponse> {
    const model = this.packageFor(modelId);
    if (!model.installable) {
      throw new ServerOperationError(
        'MODEL_UNAVAILABLE',
        'This model is not available for installation yet.',
        400,
      );
    }
    this.#acquire(model);
    let staging: string | null = null;
    try {
      let sourceRoot: string;
      let sourceStat: fs.Stats;
      try {
        sourceRoot = await fsp.realpath(sourceDir);
        sourceStat = await fsp.stat(sourceRoot);
      } catch {
        throw new ServerOperationError(
          'MODEL_INVALID',
          'The selected model folder is not available.',
          400,
        );
      }
      if (!sourceStat.isDirectory()) {
        throw new ServerOperationError(
          'MODEL_INVALID',
          'Choose a folder containing the model files.',
          400,
        );
      }
      const target = this.directoryFor(model.id);
      if (isWithin(target, sourceRoot) || isWithin(sourceRoot, target)) {
        throw new ServerOperationError(
          'MODEL_INVALID',
          'Choose the downloaded model package folder, not Kator’s model store.',
          400,
        );
      }

      const current = await this.#statusFor(model);
      if (current.state === 'unmanaged') {
        throw new ServerOperationError(
          'MODEL_BUSY',
          'A folder not installed by Kator already exists at this model location. Move it away before installing.',
          409,
        );
      }
      if (current.state !== 'not-installed') {
        throw new ServerOperationError(
          'MODEL_BUSY',
          'Remove the existing model files before installing this model again.',
          409,
        );
      }

      const free = diskFreeBytes(this.modelsDir);
      if (free !== null && free < model.totalBytes + MIN_FREE_HEADROOM_BYTES) {
        throw new ServerOperationError(
          'MODEL_UNAVAILABLE',
          'There is not enough free disk space to install this model.',
          400,
        );
      }

      const stagingParent = path.join(this.modelsDir, '.staging');
      staging = path.join(stagingParent, `${model.id}-${randomBytes(6).toString('hex')}`);
      await fsp.mkdir(stagingParent, { recursive: true, mode: 0o700 });
      await fsp.mkdir(staging, { recursive: false, mode: 0o700 });
      for (const artifact of model.artifacts) {
        const sourcePath = safeRelativeArtifactPath(sourceRoot, artifact.relativePath);
        let resolvedSource: string;
        try {
          resolvedSource = await fsp.realpath(sourcePath);
        } catch {
          throw new ServerOperationError(
            'MODEL_INVALID',
            `The selected folder is missing ${artifact.relativePath}.`,
            400,
          );
        }
        if (!isWithin(sourceRoot, resolvedSource)) {
          throw new ServerOperationError(
            'MODEL_INVALID',
            'The selected folder contains a link outside the package.',
            400,
          );
        }
        const sourceBytes = await regularFileBytes(resolvedSource);
        if (sourceBytes === null || sourceBytes !== artifact.bytes) {
          throw new ServerOperationError(
            'MODEL_HASH_MISMATCH',
            `The selected folder does not match the verified ${model.model} package.`,
            400,
          );
        }
        const stagePath = safeRelativeArtifactPath(staging, artifact.relativePath);
        await fsp.mkdir(path.dirname(stagePath), { recursive: true, mode: 0o700 });
        const hash = createHash('sha256');
        let copiedBytes = 0;
        try {
          await pipeline(
            fs.createReadStream(resolvedSource),
            new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                hash.update(chunk);
                copiedBytes += chunk.length;
                callback(null, chunk);
              },
            }),
            fs.createWriteStream(stagePath, { flags: 'wx', mode: 0o600 }),
          );
        } catch {
          throw new ServerOperationError(
            'MODEL_INVALID',
            `Kator could not read ${artifact.relativePath} from the selected folder.`,
            400,
          );
        }
        if (copiedBytes !== artifact.bytes || hash.digest('hex') !== artifact.sha256) {
          throw new ServerOperationError(
            'MODEL_HASH_MISMATCH',
            `The selected folder does not match the verified ${model.model} package.`,
            400,
          );
        }
      }

      const owner: OwnerMarker = { schema: 1, modelId: model.id };
      const marker: InstalledMarker = {
        schema: 1,
        modelId: model.id,
        verifiedAt: new Date().toISOString(),
        totalBytes: model.totalBytes,
        artifacts: model.artifacts.map((artifact) => ({ ...artifact })),
      };
      await fsp.writeFile(path.join(staging, OWNER_FILE), `${JSON.stringify(owner, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      await fsp.writeFile(path.join(staging, MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      await fsp.mkdir(this.modelsDir, { recursive: true, mode: 0o700 });
      await fsp.rename(staging, target);
      staging = null;
      return await this.list();
    } catch (error) {
      if (staging) await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    } finally {
      this.#busy.delete(model.id);
    }
  }

  async verifyPackage(modelId: string): Promise<LocalModelsResponse> {
    const model = this.packageFor(modelId);
    this.#acquire(model);
    const directory = this.directoryFor(model.id);
    try {
      const status = await this.#statusFor(model);
      if (status.state !== 'installed') {
        throw new ServerOperationError(
          'MODEL_INVALID',
          'That model is not installed and verified.',
          400,
        );
      }
      for (const artifact of model.artifacts) {
        const filePath = path.join(directory, ...artifact.relativePath.split('/'));
        const digest = createHash('sha256');
        let bytes = 0;
        try {
          await pipeline(
            fs.createReadStream(filePath),
            new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                digest.update(chunk);
                bytes += chunk.length;
                callback(null, chunk);
              },
            }),
            new Writable({
              write(_chunk, _encoding, callback) {
                callback();
              },
            }),
          );
        } catch {
          await fsp.rm(path.join(directory, MARKER_FILE), { force: true }).catch(() => undefined);
          throw new ServerOperationError(
            'MODEL_INVALID',
            'Kator could not read the installed model files. Remove and install it again.',
            400,
          );
        }
        if (bytes !== artifact.bytes || digest.digest('hex') !== artifact.sha256) {
          await fsp.rm(path.join(directory, MARKER_FILE), { force: true }).catch(() => undefined);
          throw new ServerOperationError(
            'MODEL_HASH_MISMATCH',
            'Installed model files do not match the verified package. Remove and install it again.',
            400,
          );
        }
      }
      let previous: InstalledMarker;
      try {
        previous = JSON.parse(
          await fsp.readFile(path.join(directory, MARKER_FILE), 'utf8'),
        ) as InstalledMarker;
      } catch {
        throw new ServerOperationError(
          'MODEL_INVALID',
          'The verification record could not be saved. Remove and install the model again.',
          400,
        );
      }
      const updated: InstalledMarker = { ...previous, verifiedAt: new Date().toISOString() };
      await fsp.writeFile(
        path.join(directory, MARKER_FILE),
        `${JSON.stringify(updated, null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
      return await this.list();
    } finally {
      this.#busy.delete(model.id);
    }
  }

  async removePackage(modelId: string): Promise<LocalModelsResponse> {
    const model = this.packageFor(modelId);
    this.#acquire(model);
    try {
      const directory = this.directoryFor(model.id);
      if (!isWithin(this.modelsDir, directory) || directory === this.modelsDir) {
        throw new ServerOperationError('MODEL_INVALID', 'That model folder is not valid.', 400);
      }
      let stat: fs.Stats;
      try {
        stat = await fsp.lstat(directory);
      } catch {
        return await this.list();
      }
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new ServerOperationError(
          'MODEL_UNOWNED',
          'This location was not installed by Kator and is left untouched.',
          409,
        );
      }
      if (!(await this.#isOwnedDirectory(directory, model))) {
        throw new ServerOperationError(
          'MODEL_UNOWNED',
          'This folder was not installed by Kator and is left untouched.',
          409,
        );
      }
      try {
        await this.#assertManagedContents(directory, model);
      } catch (error) {
        if (error instanceof ServerOperationError) throw error;
        throw new ServerOperationError(
          'MODEL_BUSY',
          'Kator could not inspect the model folder and did not remove anything.',
          409,
        );
      }
      try {
        await fsp.rm(directory, { recursive: true, force: true });
      } catch {
        throw new ServerOperationError(
          'MODEL_BUSY',
          'Kator could not remove the model files.',
          400,
        );
      }
      return await this.list();
    } finally {
      this.#busy.delete(model.id);
    }
  }
}
