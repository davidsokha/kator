/** How much space one project's rebuildable previews may use: 512 MiB or 2 GiB. */
export type PreviewStorageSize = 'standard' | 'extended';

export interface PreviewStorageResponse {
  readonly size: PreviewStorageSize;
}
