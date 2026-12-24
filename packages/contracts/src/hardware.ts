/** The computer that runs the Kator server, for Settings → Hardware. Null means not known. */
export interface HardwareGraphics {
  readonly name: string;
  readonly kind: 'discrete' | 'integrated' | null;
  /** Memory of its own; null for integrated graphics, which share the computer's memory. */
  readonly memoryBytes: number | null;
  readonly driver: string | null;
}

export interface HardwareInfo {
  readonly system: string;
  readonly processor: { readonly name: string | null; readonly threads: number };
  readonly memory: { readonly totalBytes: number; readonly freeBytes: number };
  /** Null when Kator could not ask; empty when there is none. */
  readonly graphics: readonly HardwareGraphics[] | null;
  /** The drive that holds Kator's models. */
  readonly storage: { readonly totalBytes: number; readonly freeBytes: number } | null;
  /** What local AI runs on now; null when that part of Kator is not installed. */
  readonly uses: {
    readonly transcription: 'gpu' | 'cpu' | null;
    readonly voice: 'cuda' | 'vulkan' | 'cpu' | null;
    /** The graphics card meant by `gpu`, `cuda` and `vulkan`. */
    readonly gpu: string | null;
    /** NVIDIA acceleration would speed up voices here and is not installed yet. */
    readonly canAddCuda: boolean;
  };
}
