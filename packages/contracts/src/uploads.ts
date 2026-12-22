/** A browser upload Kator keeps as the imported original of the projects that use it. */
export interface UploadedCopy {
  /** SHA-256 of the content. */
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
  /** Names of reachable projects that use it. It can be removed only when this is empty. */
  readonly usedBy: readonly string[];
  /** Names of projects that used it but are no longer where Kator last saw them. */
  readonly missingProjects: readonly string[];
}

export interface UploadsResponse {
  readonly uploads: readonly UploadedCopy[];
  readonly totalBytes: number;
}
