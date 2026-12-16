import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  LOCAL_MODEL_INVENTORY,
  type LocalModelArtifact,
  type LocalModelId,
  type LocalModelPackage,
  type LocalModelsResponse,
  type LocalModelStatus,
} from '@kator/contracts';
import { ServerOperationError } from './project/project-manager.js';

const MARKER_FILE = '.kator-model.json';
const MIN_FREE_HEADROOM_BYTES = 16 * 1024 * 1024;

interface InstalledMarker {
  readonly schema: 1;
  readonly modelId: LocalModelId;
  readonly verifiedAt: string;
  readonly totalBytes: number;
  readonly artifacts: readonly LocalModelArtifact[];
}

export interface LocalModelManagerOptions {
  readonly modelsDir: string;
  /** Test seam; defaults to the frozen research inventory. */
  readonly inventory?: readonly LocalModelPackage[];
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
 * re-verification, and removal. No downloads and no inference run here.
 */
export class LocalModelManager {
  readonly modelsDir: string;
  readonly #inventory: readonly LocalModelPackage[];
  readonly #byId: ReadonlyMap<LocalModelId, LocalModelPackage>;
  readonly #busy = new Set<LocalModelId>();

  constructor(options: LocalModelManagerOptions) {
    this.modelsDir = path.resolve(options.modelsDir);
    this.#inventory = options.inventory ?? LOCAL_MODEL_INVENTORY;
    this.#byId = new Map(this.#inventory.map((model) => [model.id, model]));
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

  async #statusFor(model: LocalModelPackage): Promise<LocalModelStatus> {
    const directory = this.directoryFor(model.id);
    let exists = true;
    try {
      const stat = await fsp.lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) exists = false;
    } catch {
      exists = false;
    }
    if (!exists) {
      return {
        package: model,
        state: 'not-installed',
        installedBytes: null,
        installedAt: null,
        directory,
        problem: null,
      };
    }

    let marker: unknown = null;
    try {
      marker = JSON.parse(await fsp.readFile(path.join(directory, MARKER_FILE), 'utf8')) as unknown;
    } catch {
      marker = null;
    }
    if (!markerMatchesPackage(marker, model)) {
      return {
        package: model,
        state: 'invalid',
        installedBytes: null,
        installedAt: null,
        directory,
        problem: 'Files are present but are not a verified installation for this model.',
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
        installedBytes,
        installedAt: null,
        directory,
        problem: 'Installed files are incomplete or changed.',
      };
    }
    return {
      package: model,
      state: 'installed',
      installedBytes,
      installedAt: marker.verifiedAt,
      directory,
      problem: null,
    };
  }

  async list(): Promise<LocalModelsResponse> {
    const models = await Promise.all(this.#inventory.map((model) => this.#statusFor(model)));
    return {
      models,
      storageDir: this.modelsDir,
      diskFreeBytes: diskFreeBytes(this.modelsDir),
    };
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
    if (this.#busy.has(model.id)) {
      throw new ServerOperationError('MODEL_BUSY', 'This model is already being changed.', 409);
    }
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

    this.#busy.add(model.id);
    const stagingParent = path.join(this.modelsDir, '.staging');
    const staging = path.join(stagingParent, `${model.id}-${randomBytes(6).toString('hex')}`);
    try {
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

      const marker: InstalledMarker = {
        schema: 1,
        modelId: model.id,
        verifiedAt: new Date().toISOString(),
        totalBytes: model.totalBytes,
        artifacts: model.artifacts.map((artifact) => ({ ...artifact })),
      };
      await fsp.writeFile(path.join(staging, MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      await fsp.mkdir(this.modelsDir, { recursive: true, mode: 0o700 });
      await fsp.rename(staging, target);
      return await this.list();
    } catch (error) {
      await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    } finally {
      this.#busy.delete(model.id);
    }
  }

  async verifyPackage(modelId: string): Promise<LocalModelsResponse> {
    const model = this.packageFor(modelId);
    if (this.#busy.has(model.id)) {
      throw new ServerOperationError('MODEL_BUSY', 'This model is already being changed.', 409);
    }
    const status = await this.#statusFor(model);
    if (status.state !== 'installed') {
      throw new ServerOperationError(
        'MODEL_INVALID',
        'That model is not installed and verified.',
        400,
      );
    }
    this.#busy.add(model.id);
    const directory = this.directoryFor(model.id);
    try {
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
      const previous = JSON.parse(
        await fsp.readFile(path.join(directory, MARKER_FILE), 'utf8'),
      ) as InstalledMarker;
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
    if (this.#busy.has(model.id)) {
      throw new ServerOperationError('MODEL_BUSY', 'This model is already being changed.', 409);
    }
    const directory = this.directoryFor(model.id);
    if (!isWithin(this.modelsDir, directory) || directory === this.modelsDir) {
      throw new ServerOperationError('MODEL_INVALID', 'That model folder is not valid.', 400);
    }
    let exists = true;
    try {
      await fsp.lstat(directory);
    } catch {
      exists = false;
    }
    if (exists) {
      this.#busy.add(model.id);
      try {
        await fsp.rm(directory, { recursive: true, force: true });
      } catch {
        throw new ServerOperationError(
          'MODEL_BUSY',
          'Kator could not remove the model files.',
          400,
        );
      } finally {
        this.#busy.delete(model.id);
      }
    }
    return this.list();
  }
}
