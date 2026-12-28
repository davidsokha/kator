import type { LocalModelId, LocalModelPackage, LocalModelsResponse } from '@kator/contracts';
import type { ListFolder } from './FileBrowser.js';

export interface LocalAiApi {
  readonly kramaReady?: () => Promise<boolean | undefined>;
  readonly list: () => Promise<LocalModelsResponse>;
  /** Queues the download and answers at once; `list` then reports its progress and outcome. */
  readonly downloadModel?: (modelId: string) => Promise<LocalModelsResponse>;
  readonly cancelDownload?: (modelId: string) => Promise<LocalModelsResponse>;
  readonly importPackage: (modelId: string, sourceDir: string) => Promise<LocalModelsResponse>;
  readonly verify: (modelId: string) => Promise<LocalModelsResponse>;
  readonly remove: (modelId: string) => Promise<LocalModelsResponse>;
  readonly listFolder: ListFolder;
  /** A downloaded model was installed. */
  readonly onChanged?: () => void;
}

export type LocalModelOperation = 'download' | 'import' | 'verify' | 'remove';

/** What the last action on one model ended with, shown in its row. */
export type LocalModelResult =
  | { readonly kind: 'verified' | 'removed' | 'installed' | 'cancelled' | 'stopped' }
  /** An empty message means the generic one. */
  | { readonly kind: 'failed'; readonly message: string };

export interface LocalModelsSnapshot {
  readonly response: LocalModelsResponse | null;
  readonly kramaReady: boolean | undefined;
  readonly checking: boolean;
  readonly checkedAt: number | null;
  readonly loadError: string | null;
  readonly operations: ReadonlyMap<string, LocalModelOperation>;
  readonly cancelling: ReadonlySet<string>;
  readonly results: ReadonlyMap<string, LocalModelResult>;
  /** The last download that ended while Local AI was not open, for the header. */
  readonly outcome: { readonly model: string; readonly kind: 'installed' | 'failed' } | null;
}

/** Names people know. The exact variant is in the model's details. */
const NAMES: Partial<Record<LocalModelId, string>> = {
  'whisper-large-v3-turbo': 'Whisper Large v3 Turbo',
  'krama-km': 'Krama',
  'cohere-transcribe-2-nano': 'Cohere Transcribe 2 Nano',
  'pyannote-campplus': 'Pyannote 3 + CAM++',
  htdemucs: 'HTDemucs',
  voxcpm2: 'VoxCPM2',
  'voxpocket-v6.3': 'VoxPocket v6.3',
  'voxpocket-cuda': 'NVIDIA acceleration',
  'kokoro-82m': 'Kokoro-82M',
  'kokoro-voices-en': 'Kokoro English voices',
  'clip-browser': 'Chrome Headless Shell',
};

export const localModelName = (pkg: LocalModelPackage): string => NAMES[pkg.id] ?? pkg.model;

const POLL_MS = 750;
const DONE = { import: 'installed', verify: 'verified', remove: 'removed' } as const;

const errorText = (err: unknown) =>
  err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : '';

function withEntry<V>(map: ReadonlyMap<string, V>, id: string, value: V | null) {
  const next = new Map(map);
  if (value === null) next.delete(id);
  else next.set(id, value);
  return next;
}

function withoutItem(set: ReadonlySet<string>, id: string) {
  const next = new Set(set);
  next.delete(id);
  return next;
}

/**
 * Local model state for one connection. It lives outside Settings, which unmounts when it closes,
 * so a running download and its outcome are still there when Settings opens again.
 */
export class LocalModelsStore {
  readonly #api: LocalAiApi;
  readonly #listeners = new Set<() => void>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  /** Rises with every completed action, so an older list cannot replace a newer one. */
  #version = 0;
  #state: LocalModelsSnapshot = {
    response: null,
    kramaReady: undefined,
    checking: false,
    checkedAt: null,
    loadError: null,
    operations: new Map(),
    cancelling: new Set(),
    results: new Map(),
    outcome: null,
  };

  constructor(api: LocalAiApi) {
    this.#api = api;
  }

  readonly getSnapshot = (): LocalModelsSnapshot => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    this.#schedule();
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size > 0) return;
      if (this.#timer !== null) clearTimeout(this.#timer);
      this.#timer = null;
    };
  };

  readonly load = async (): Promise<void> => {
    if (this.#state.checking) return;
    this.#set({ checking: true, loadError: null });
    const version = this.#version;
    try {
      const [response, kramaReady] = await Promise.all([
        this.#api.list(),
        this.#api.kramaReady?.().catch(() => undefined),
      ]);
      if (version === this.#version) this.#apply(response);
      this.#set({ kramaReady, checkedAt: Date.now() });
    } catch (err) {
      this.#set({ loadError: errorText(err) });
    } finally {
      this.#set({ checking: false });
    }
  };

  /** Forgets outcomes that need no action; errors stay until the next action on that model. */
  readonly clearNotices = (): void => {
    this.#set({
      results: new Map(
        [...this.#state.results].filter(
          ([, result]) => result.kind === 'failed' || result.kind === 'stopped',
        ),
      ),
    });
  };

  readonly clearOutcome = (): void => {
    if (this.#state.outcome !== null) this.#set({ outcome: null });
  };

  async run(
    id: string,
    operation: LocalModelOperation,
    action: (api: LocalAiApi) => Promise<LocalModelsResponse>,
  ): Promise<void> {
    if (this.#state.operations.has(id)) return;
    this.#set({
      operations: withEntry(this.#state.operations, id, operation),
      results: withEntry(this.#state.results, id, null),
    });
    let result: LocalModelResult | null;
    try {
      const response = await action(this.#api);
      if (id === 'krama-km') {
        const kramaReady = await this.#api.kramaReady?.().catch(() => undefined);
        this.#set({ kramaReady });
      }
      this.#version += 1;
      this.#apply(response);
      const status = response.models.find((item) => item.package.id === id);
      if (operation !== 'download') {
        result = { kind: DONE[operation] };
      } else if (status?.activity || status?.downloadError !== undefined) {
        // It is under way, or its row already says what went wrong.
        result = null;
      } else {
        result = { kind: status?.state === 'installed' ? 'installed' : 'stopped' };
        if (result.kind === 'installed') this.#api.onChanged?.();
      }
    } catch (err) {
      result = { kind: 'failed', message: errorText(err) };
      // A failed check or removal changes the model's state on disk.
      this.#version += 1;
      const version = this.#version;
      await this.#api.list().then(
        (response) => {
          if (version === this.#version) this.#apply(response);
        },
        () => undefined,
      );
    }
    this.#set({
      operations: withEntry(this.#state.operations, id, null),
      results: withEntry(this.#state.results, id, result),
    });
  }

  async cancel(id: string): Promise<void> {
    if (!this.#api.cancelDownload || this.#state.cancelling.has(id)) return;
    this.#set({
      cancelling: new Set(this.#state.cancelling).add(id),
      results: withEntry(this.#state.results, id, null),
    });
    try {
      await this.#api.cancelDownload(id);
    } catch (err) {
      this.#set({
        cancelling: withoutItem(this.#state.cancelling, id),
        results: withEntry(this.#state.results, id, { kind: 'failed', message: errorText(err) }),
      });
    }
  }

  #set(change: Partial<LocalModelsSnapshot>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
    this.#schedule();
  }

  /** Takes a list, and notices the downloads that have ended since the last one. */
  #apply(response: LocalModelsResponse): void {
    let { results, cancelling, outcome } = this.#state;
    let finished = false;
    for (const before of this.#state.response?.models ?? []) {
      const { id } = before.package;
      if (!before.activity) continue;
      const now = response.models.find((item) => item.package.id === id);
      if (now?.activity) continue;
      const installed = now?.state === 'installed';
      finished ||= installed;
      const cancelled = !installed && cancelling.has(id);
      // The server's own reason, when there is one, is shown from the list.
      results = withEntry(
        results,
        id,
        now?.downloadError !== undefined
          ? null
          : { kind: installed ? 'installed' : cancelled ? 'cancelled' : 'stopped' },
      );
      if (!cancelled)
        outcome = {
          model: localModelName(before.package),
          kind: installed ? 'installed' : 'failed',
        };
      if (installed && id === 'krama-km')
        void this.#api.kramaReady?.().then(
          (kramaReady) => this.#set({ kramaReady }),
          () => undefined,
        );
      cancelling = withoutItem(cancelling, id);
    }
    this.#set({ response, results, cancelling, outcome });
    if (finished) this.#api.onChanged?.();
  }

  /** Reads the measured byte counts while a download runs and something shows them. */
  #schedule(): void {
    if (this.#timer !== null || this.#listeners.size === 0) return;
    const downloading = this.#state.response?.models.some((item) => item.activity);
    if (!downloading) return;
    const timer = setTimeout(() => {
      const version = this.#version;
      void this.#api
        .list()
        .then(
          (response) => {
            if (version === this.#version) this.#apply(response);
          },
          () => undefined,
        )
        .finally(() => {
          // Settings may have closed and opened again meanwhile, with a timer of its own.
          if (this.#timer !== timer) return;
          this.#timer = null;
          this.#schedule();
        });
    }, POLL_MS);
    this.#timer = timer;
  }
}

const stores = new WeakMap<LocalAiApi, LocalModelsStore>();

export function localModelsStore(api: LocalAiApi): LocalModelsStore {
  let store = stores.get(api);
  if (!store) {
    store = new LocalModelsStore(api);
    stores.set(api, store);
  }
  return store;
}
