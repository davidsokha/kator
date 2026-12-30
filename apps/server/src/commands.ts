import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { SessionManager } from './agent/session-manager.js';
import {
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
} from './index.js';
import type { ExportJobState, ExportRange } from './media-export.js';
import { setMediaCacheProfile } from './media-proxy.js';
import { readPreviewStorage } from './preview-storage.js';
import type { ProjectInfo } from './project-info.js';
import {
  createEmptyProject,
  createProjectFromMedia,
  isExistingProject,
  openProjectFolder,
  resolveStateDir,
} from './project-launch.js';
import { defaultProjectLibrary } from './project-library.js';
import { ProjectInUseError, readOpenProject } from './project-lock.js';
import type { SvgRefusal } from './svg-file.js';
import { assertRuntimeReady } from './runtime-tools.js';

/**
 * `kator create`, `export`, `import`, `info` and `list` (ADR-P1-MCP, part B). A command talks to the Kator
 * that has the project open. When none has, it runs the same server itself, without an editor,
 * until it is done, so both cases take the same path.
 */

const COMMANDS = ['create', 'export', 'import', 'info', 'list'] as const;
export type CommandName = (typeof COMMANDS)[number];

export const COMMAND_USAGE = `
Commands:
  kator create <project-folder> [--media <media-folder>] [--name <name>] [--width <px> --height <px>] [--json]
  kator export <project-folder> [--output <file.mp4>] [--overwrite] [--range <start>-<end>]
                                                  Export the project, or part of it, as an MP4
  kator import <project-folder> <file>...         Add media to a project. Files are linked, never copied.
  kator info <project-folder>                     Show what is in a project
  kator list                                      Show recent projects
  kator mcp [<project-folder>]                    Connect an AI agent, from the agent's MCP settings
  Add --json to any command except mcp for output that a script can read.
`;

export function commandNamed(value: string | undefined): CommandName | undefined {
  return COMMANDS.find((name) => name === value);
}

export const EXIT = { ok: 0, failed: 1, usage: 2, interrupted: 130 } as const;

/** How long to wait for another command, or for a Kator that is starting or closing. */
const PROJECT_WAIT_MS = 5000;
const POLL_MS = 200;
/** As in the editor: quieter overshoots are rarely audible. */
const TOO_LOUD_DB = 1;

export class CommandError extends Error {
  readonly code: string;
  readonly exitCode: number;

  constructor(code: string, message: string, exitCode: number = EXIT.failed) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
  }
}

const usageError = (message: string) => new CommandError('USAGE', message, EXIT.usage);
const interrupted = () => new CommandError('INTERRUPTED', 'Interrupted.', EXIT.interrupted);

/** The server stopped answering, as opposed to answering with a refusal. */
class UnreachableError extends CommandError {
  constructor(refused = false) {
    super(
      refused ? 'KATOR_UNREACHABLE' : 'KATOR_CLOSED',
      'Kator closed before the command finished.',
    );
  }
}

export interface CommandIo {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** Whether progress can be redrawn on one line. */
  readonly interactive: boolean;
}

interface Context {
  readonly io: CommandIo;
  readonly signal: AbortSignal;
  readonly stateDir: string;
}

/** `90`, `1:30` or `1:02:03.5` in seconds. */
function parseTime(text: string): number | null {
  const match = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d+)?)$/.exec(text.trim());
  if (!match) return null;
  const seconds = Number(match[3]);
  const minutes = Number(match[2] ?? 0);
  if ((match[2] !== undefined && seconds >= 60) || (match[1] !== undefined && minutes >= 60)) {
    return null;
  }
  return Number(match[1] ?? 0) * 3600 + minutes * 60 + seconds;
}

export function parseRange(text: string): ExportRange {
  const [start, end, ...rest] = text.split('-').map(parseTime);
  if (rest.length || typeof start !== 'number' || typeof end !== 'number') {
    throw usageError(
      'Write --range as start-end in seconds or minutes, such as 5-12.5 or 1:00-1:30.',
    );
  }
  if (end <= start) throw usageError('The end of --range must come after its start.');
  return { startSec: start, endSec: end };
}

function formatTime(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  return `${String(minutes)}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}

const count = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`;

/** Refusals of the server in plain words. The code stays available through --json. */
function explain(code: string, message: string | undefined): string {
  const [name = '', detail] = code.split(/:(.*)/s);
  const file = detail ? ` (${detail.trim()})` : '';
  const known: Readonly<Record<string, string>> = {
    STALE_REVISION: 'The project changed at the same moment. Try again.',
    EXPORT_ALREADY_RUNNING: 'Kator is already exporting. Wait for it to finish.',
    EXPORT_FILE_EXISTS: 'That file already exists. Add --overwrite to replace it.',
    EXPORT_WOULD_REPLACE_ORIGINAL:
      'That file is an original of this project, so it is never replaced. Choose another name.',
    EXPORT_DIRECTORY_INVALID: 'The folder for the output file does not exist.',
    EXPORT_RANGE_INVALID: 'The project has nothing to export in that range.',
    ORIGINAL_MEDIA_CHANGED: `An original file changed since it was imported${file}.`,
    ORIGINAL_MEDIA_MODIFIED_DURING_EXPORT: `An original file changed during the export${file}.`,
    MISSING_ORIGINAL_ASSET: `An original file is missing${file}. Open the project to relink it.`,
    UNAUTHORIZED: 'The open Kator refused this command. Restart Kator and try again.',
    NOT_FOUND: 'The open Kator does not support this command. Close it or update it.',
  };
  if (name.startsWith('INSUFFICIENT_DISK_SPACE')) return 'There is not enough free disk space.';
  return known[name] ?? message ?? `Kator could not do this: ${code}`;
}

/** The project's routes on whichever server has it open. */
export class ProjectClient {
  constructor(
    private readonly serverUrl: string,
    private readonly key: string,
    private readonly projectId: string,
  ) {}

  /** Not `fetch`: that gives up after five minutes, and importing large files can take longer. */
  call<T>(method: 'GET' | 'POST', route: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const lost = (err?: NodeJS.ErrnoException) =>
        reject(
          signal?.aborted ? interrupted() : new UnreachableError(err?.code === 'ECONNREFUSED'),
        );
      const req = http.request(
        `${this.serverUrl}/api/projects/${encodeURIComponent(this.projectId)}${route}`,
        {
          method,
          agent: false,
          headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
          ...(signal ? { signal } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('error', lost);
          res.on('end', () => {
            let payload: { error?: unknown; message?: unknown };
            try {
              payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof payload;
            } catch {
              lost();
              return;
            }
            if ((res.statusCode ?? 500) < 400) {
              resolve(payload as T);
              return;
            }
            const code = typeof payload.error === 'string' ? payload.error : 'INTERNAL_ERROR';
            const message = typeof payload.message === 'string' ? payload.message : undefined;
            reject(new CommandError(code.split(':')[0]!, explain(code, message)));
          });
        },
      );
      req.on('error', lost);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  info(): Promise<ProjectInfo> {
    return this.call('GET', '/info');
  }
}

/** Runs `use` against the Kator that has the project open, or against a server of its own. */
async function withProject<T>(
  context: Context,
  projectDir: string,
  use: (client: ProjectClient, info: ProjectInfo) => Promise<T>,
): Promise<T> {
  const { stateDir, signal } = context;
  if (!isExistingProject(projectDir)) {
    throw new CommandError('MISSING_PROJECT', `There is no Kator project in ${projectDir}`);
  }
  assertRuntimeReady();
  const deadline = Date.now() + PROJECT_WAIT_MS;
  let opened: ReturnType<typeof openProjectFolder> | undefined;
  while (!opened) {
    if (signal.aborted) throw interrupted();
    try {
      opened = openProjectFolder({ projectDir, stateDir });
    } catch (err) {
      if (!(err instanceof ProjectInUseError)) throw err;
      const record = readOpenProject(stateDir, projectDir);
      if (record) {
        const client = new ProjectClient(record.serverUrl, record.commandKey, record.projectId);
        const info = await client.info().catch((failure: unknown) => {
          if (failure instanceof UnreachableError) return null;
          throw failure;
        });
        if (info) return await use(client, info);
      }
      if (Date.now() > deadline) throw err;
      await sleep(POLL_MS);
    }
  }

  const { manager, metadata } = opened;
  try {
    setMediaCacheProfile(readPreviewStorage(stateDir));
    // The key is never written down: a second command waits for this one instead of joining it.
    const commandKey = createLoopbackCapabilityToken();
    const createSessionManager = () => new SessionManager(manager, { adapters: [] });
    const handle = await startLocalServer(
      { ...createDefaultServerConfig(0, createLoopbackCapabilityToken(), []), commandKey },
      { projectManager: manager, sessionManager: createSessionManager() },
      { library: defaultProjectLibrary(stateDir), createSessionManager },
    );
    try {
      const client = new ProjectClient(handle.url, commandKey, metadata.projectId);
      return await use(client, await client.info());
    } finally {
      await handle.close();
    }
  } finally {
    manager.close();
  }
}

type Result = Readonly<Record<string, unknown>>;

function oneFolder(positionals: readonly string[], command: CommandName): string {
  const [folder, ...rest] = positionals;
  if (!folder) {
    const hint = fs.existsSync(command)
      ? ` To open the folder named "${command}", use "kator ./${command}".`
      : '';
    throw usageError(`"kator ${command}" needs a project folder.${hint}`);
  }
  if (rest.length) throw usageError(`"kator ${command}" takes one project folder.`);
  return path.resolve(folder);
}

async function exportCommand(args: string[], context: Context, json: boolean): Promise<Result> {
  const { io, signal } = context;
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      overwrite: { type: 'boolean' },
      range: { type: 'string' },
    },
  });
  const projectDir = oneFolder(positionals, 'export');
  const range = values.range === undefined ? undefined : parseRange(values.range);
  const outputFile = values.output === undefined ? undefined : path.resolve(values.output);
  if (outputFile !== undefined && path.extname(outputFile).toLowerCase() !== '.mp4') {
    throw usageError('Kator exports MP4 files, so --output needs a name that ends in .mp4.');
  }
  if (values.overwrite && !outputFile) throw usageError('--overwrite needs --output.');

  return withProject(context, projectDir, async (client, info) => {
    if (info.waitingProposals > 0) {
      io.err(
        `${count(info.waitingProposals, 'proposed edit is', 'proposed edits are')} waiting for review and not in this export.\n`,
      );
    }
    let job = await client.call<ExportJobState>('POST', '/export', {
      baseRevision: info.revision,
      ...(outputFile
        ? { outputFile, overwrite: values.overwrite === true }
        : { outputFilename: `${info.name}.mp4` }),
      ...(range ? { range } : {}),
    });
    let cancelled = false;
    let shown = -1;
    while (job.status === 'running') {
      if (signal.aborted && !cancelled) {
        cancelled = true;
        await client.call('POST', `/export/${job.jobId}/cancel`);
      }
      const percent = Math.floor(job.progress * 100);
      if (io.interactive && percent !== shown) io.err(`\rExporting ${String(percent)}%`);
      shown = percent;
      await sleep(POLL_MS, undefined, { signal: cancelled ? undefined : signal }).catch(() => {});
      job = await client.call<ExportJobState>('GET', `/export/${job.jobId}`);
    }
    if (io.interactive) io.err('\r\x1b[K');
    if (job.status !== 'completed') {
      // Ctrl+C can also reach FFmpeg first, which then looks like a failure.
      if (signal.aborted) throw interrupted();
      if (job.status === 'cancelled') {
        throw new CommandError('EXPORT_CANCELLED', 'The export was cancelled in Kator.');
      }
      const reason = job.error ?? 'EXPORT_FAILED';
      if (info.missingMedia.length && /^(AUDIO_PROBE|ORIGINAL_|MISSING_)/.test(reason)) {
        throw new CommandError(
          'MISSING_ORIGINAL_ASSET',
          `Original files are missing: ${info.missingMedia.join(', ')}. Open the project in Kator to relink them.`,
        );
      }
      throw new CommandError(reason.split(/[:\s]/)[0]!, explain(reason, undefined));
    }
    if (job.peakDb !== undefined && job.peakDb >= TOO_LOUD_DB) {
      io.err(
        `The loudest part is ${job.peakDb.toFixed(1)} dB over the limit and may sound distorted.\n`,
      );
    }
    if (!json) io.out(`${job.outputPath ?? ''}\n`);
    return {
      file: job.outputPath,
      revision: job.revision,
      waitingProposals: info.waitingProposals,
      ...(job.peakDb === undefined ? {} : { peakDb: job.peakDb }),
    };
  });
}

interface ImportReply {
  readonly result: { readonly metadata: { readonly activeRevision: string } } | null;
  readonly importedIds: readonly string[];
  readonly existingIds: readonly string[];
  readonly relinkedIds: readonly string[];
  readonly unreadable: readonly string[];
  readonly refusedLogos: readonly { readonly name: string; readonly reason: SvgRefusal }[];
  readonly logosWithText: readonly string[];
}

/** Why an SVG was not imported, after its name. */
const LOGO_REFUSALS: Readonly<Record<SvgRefusal, string>> = {
  unreadable: 'cannot be read',
  script: 'contains a script; save it as a plain SVG',
  link: 'uses pictures, fonts or styles from other files or websites; embed them, turn words into outlines and save it again',
  page: 'contains a piece of a web page, which Kator cannot draw',
  size: 'does not say how large it is; save it again with a size or a viewBox',
  empty: 'shows nothing',
  no_reader: 'needs an FFmpeg that can read SVG files (built with librsvg)',
};

async function importCommand(args: string[], context: Context, json: boolean): Promise<Result> {
  const { io, signal } = context;
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [folder, ...files] = positionals;
  if (!folder || !files.length) {
    throw usageError('"kator import" needs a project folder and at least one file.');
  }
  return withProject(context, path.resolve(folder), async (client, info) => {
    const reply = await client.call<ImportReply>(
      'POST',
      '/media',
      {
        requestId: `command-${randomUUID()}`,
        baseRevision: info.revision,
        paths: files.map((file) => path.resolve(file)),
      },
      signal,
    );
    const summary = {
      imported: reply.importedIds.length,
      alreadyThere: reply.existingIds.length,
      relinked: reply.relinkedIds.length,
      unreadable: reply.unreadable,
      refusedLogos: reply.refusedLogos,
      logosWithText: reply.logosWithText,
      revision: reply.result?.metadata.activeRevision ?? info.revision,
    };
    if (!json) {
      io.out(`Imported ${count(summary.imported, 'file')} into "${info.name}".\n`);
      if (summary.relinked) io.out(`Relinked ${count(summary.relinked, 'missing file')}.\n`);
      if (summary.alreadyThere) {
        io.out(
          `${count(summary.alreadyThere, 'file was', 'files were')} already in the project.\n`,
        );
      }
    }
    if (reply.unreadable.length) {
      io.err(`Not a video, picture or sound Kator can read: ${reply.unreadable.join(', ')}\n`);
    }
    for (const { name, reason } of reply.refusedLogos) {
      io.err(`Not imported: ${name} ${LOGO_REFUSALS[reason]}.\n`);
    }
    if (reply.logosWithText.length) {
      io.err(
        `Check how the words look, because they were drawn with this computer's fonts: ${reply.logosWithText.join(', ')}\n`,
      );
    }
    return { ...summary, ok: !reply.unreadable.length && !reply.refusedLogos.length };
  });
}

async function infoCommand(args: string[], context: Context, json: boolean): Promise<Result> {
  const { io } = context;
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const projectDir = oneFolder(positionals, 'info');
  return withProject(context, projectDir, (_client, info) => {
    if (!json) {
      const rate = info.frameRate.numerator / info.frameRate.denominator;
      const lines = [
        ['Name', info.name],
        ['Revision', info.revision],
        ['Length', formatTime(info.durationSeconds)],
        [
          'Picture',
          `${String(info.width)} × ${String(info.height)}, ${String(Number(rate.toFixed(3)))} fps`,
        ],
        [
          'Tracks',
          info.tracks.map((track) => `${track.id} (${count(track.clips, 'clip')})`).join(', '),
        ],
        ['Media', count(info.mediaCount, 'file')],
        ['Missing media', info.missingMedia.join(', ') || 'None'],
        ['Waiting for review', count(info.waitingProposals, 'proposed edit')],
      ];
      io.out(lines.map(([label, value]) => `${`${label!}:`.padEnd(20)}${value!}\n`).join(''));
    }
    if (info.needsRecovery) {
      io.err('An interrupted operation needs resolving. Open the project in Kator to do that.\n');
    }
    return Promise.resolve({ ...info });
  });
}

function listCommand(args: string[], context: Context, json: boolean): Promise<Result> {
  const { io } = context;
  parseArgs({ args, allowPositionals: false, options: {} });
  const library = defaultProjectLibrary(context.stateDir);
  const projects = library.recent();
  if (library.recentDamaged()) {
    io.err('The list of recent projects is damaged, so some projects may not be shown.\n');
  }
  if (!json) {
    if (!projects.length) io.err('There are no recent projects.\n');
    for (const project of projects) {
      io.out(`${project.name}${project.available ? '' : ' (not found)'}\n  ${project.path}\n`);
    }
  }
  return Promise.resolve({ projects });
}

async function createCommand(args: string[], context: Context, json: boolean): Promise<Result> {
  const {
    positionals,
    values: { media, name, width, height },
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      media: { type: 'string' },
      name: { type: 'string' },
      width: { type: 'string' },
      height: { type: 'string' },
    },
  });
  const projectDir = oneFolder(positionals, 'create');
  if ((width === undefined) !== (height === undefined))
    throw usageError('Pass --width and --height together');
  if (media === '') throw usageError('Provide a media folder');
  const options = {
    projectDir,
    stateDir: context.stateDir,
    ...(name !== undefined ? { name } : {}),
    ...(width !== undefined ? { stage: { width: Number(width), height: Number(height) } } : {}),
  };
  const created = media
    ? createProjectFromMedia({ ...options, mediaDir: path.resolve(media) })
    : createEmptyProject(options);
  try {
    const { metadata, manager, skipped } = created;
    defaultProjectLibrary(context.stateDir).remember(projectDir, metadata.name);
    const { document } = manager.readState();
    if (!json) context.io.out(`Created ${metadata.name} in ${projectDir}\n`);
    return {
      projectId: metadata.projectId,
      path: projectDir,
      name: metadata.name,
      width: document.width,
      height: document.height,
      assets: metadata.assets.length,
      skipped,
    };
  } finally {
    created.manager.close();
  }
}
const HANDLERS = {
  create: createCommand,
  export: exportCommand,
  import: importCommand,
  info: infoCommand,
  list: listCommand,
};

/** Results go to `out`, everything else to `err`. Returns the exit code. */
export async function execute(
  command: CommandName,
  args: readonly string[],
  io: CommandIo,
  signal: AbortSignal,
  stateDir: string = resolveStateDir(),
): Promise<number> {
  const end = args.indexOf('--');
  const options = end < 0 ? args : args.slice(0, end);
  if (options.includes('--help') || options.includes('-h')) {
    io.out(COMMAND_USAGE.trimStart());
    return EXIT.ok;
  }
  const json = options.includes('--json');
  const rest = [...options.filter((arg) => arg !== '--json'), ...(end < 0 ? [] : args.slice(end))];
  const print = (body: Result) => {
    if (json) io.out(`${JSON.stringify({ version: 1, command, ok: true, ...body })}\n`);
  };
  try {
    const result = await HANDLERS[command](rest, { io, signal, stateDir }, json);
    print(result);
    return result['ok'] === false ? EXIT.failed : EXIT.ok;
  } catch (err) {
    const raw = (err as { code?: unknown }).code;
    const code = typeof raw === 'string' ? raw : 'INTERNAL_ERROR';
    const message = err instanceof Error ? err.message : String(err);
    print({ ok: false, error: { code, message } });
    io.err(`kator: ${message}\n`);
    if (err instanceof CommandError) return err.exitCode;
    return code.startsWith('ERR_PARSE_ARGS') ? EXIT.usage : EXIT.failed;
  }
}

export async function runCommand(command: CommandName, args: readonly string[]): Promise<number> {
  const controller = new AbortController();
  const stop = () => {
    // Asked twice: leave now, even when the first request is still being cleaned up.
    if (controller.signal.aborted) process.exit(EXIT.interrupted);
    controller.abort();
  };
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(name, stop);
  const exitCode = await execute(
    command,
    args,
    {
      out: (text) => void process.stdout.write(text),
      err: (text) => void process.stderr.write(text),
      interactive: process.stderr.isTTY,
    },
    controller.signal,
  );
  // Leaving at once could cut off output that a pipe has not taken yet.
  await Promise.all(
    [process.stdout, process.stderr].map(
      (stream) => new Promise<void>((resolve) => stream.write('', () => resolve())),
    ),
  );
  return exitCode;
}
