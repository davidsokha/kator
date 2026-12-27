import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { createRationalTime, parseFilmComposition, validateAndCompileEditBatch } from '@kator/core';
import { toFrames, type EditPlan } from './edit-planning.js';
import { predictTemplateProps } from './optimistic-edit.js';
import { projectSnapshotToWorkspaceView, type WorkspaceProjectView } from './workspace-store.js';

const timebase = { rateNumerator: 24, rateDenominator: 1 };
export const t = (frames: number) => createRationalTime(String(frames), 24, 1);

/**
 * p1 (0–96) and its linked sound s1 on a1, then p2 (96–144) with its own sound, and music under
 * both on a2. Every plan goes through the validator the server uses.
 */
export const FILM = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<section id="v1">
  <video id="p1" src="assets/originals/one.mp4#t=0,4" at="0" data-kator-link="k1" data-kator-audio="off"></video>
  <video id="p2" src="assets/originals/two.mp4#t=1,3" at="4"></video>
</section>
<section id="a1" data-kind="audio">
  <audio id="s1" src="assets/originals/one.mp4#t=0,4" at="0" data-kator-link="k1"></audio>
</section>
<section id="a2" data-kind="audio">
  <audio id="music" src="assets/originals/two.mp4#t=0,1" at="7"></audio>
</section>
</body></html>
`;

export class Film {
  html: string;
  view: WorkspaceProjectView;
  private readonly metadata: ProjectMetadata;
  /** What titles and shapes look like, which the server reads from their files. */
  private designs: ReturnType<typeof predictTemplateProps> = {};
  private shots: Readonly<Record<string, string>> = {};

  constructor(html = FILM, locks: ProjectMetadata['locks'] = []) {
    const asset = (assetId: string, name: string, seconds: number, hasAudio = true) => ({
      assetId,
      aliasPath: `assets/originals/${name}`,
      locator: `/media/${name}`,
      sha256: 'a'.repeat(64),
      duration: t(seconds * 24),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true as const,
      hasAudio,
    });
    this.metadata = {
      schemaVersion: 1,
      projectId: 'proj',
      name: 'Test',
      defaultTimebase: timebase,
      activeRevision: 'rev-0001',
      locks,
      assets: [
        asset('one', 'one.mp4', 5),
        asset('two', 'two.mp4', 4),
        asset('silent', 'silent.mp4', 2, false),
      ],
    };
    this.html = html;
    this.view = this.read();
  }

  private read() {
    return projectSnapshotToWorkspaceView({
      metadata: this.metadata,
      document: parseFilmComposition(this.html, timebase),
      templateProps: this.designs,
    });
  }

  run(plan: EditPlan): this {
    if (!plan.ok) throw new Error(plan.reason);
    this.apply(plan.commands);
    return this;
  }

  private apply(commands: readonly EditCommand[]) {
    const result = validateAndCompileEditBatch({
      html: this.html,
      metadata: this.metadata,
      currentRevision: 'rev-0001',
      request: {
        projectId: 'proj',
        baseRevision: 'rev-0001',
        requestId: 'test',
        actor: 'human',
        commands,
      },
      readShot: (path) => this.shots[path],
    });
    this.shots = { ...this.shots, ...result.shotFiles };
    this.html = result.nextHtml;
    this.designs = { ...this.designs, ...predictTemplateProps(commands) };
    this.view = this.read();
  }

  /** `id: track start–end`, in frames. */
  spans(): Record<string, string> {
    return Object.fromEntries(
      this.view.clips.map((clip) => {
        const start = toFrames(clip.startTime, this.view);
        const end = start + toFrames(clip.durationTime, this.view);
        return [clip.id, `${clip.trackId} ${String(start)}-${String(end)}`];
      }),
    );
  }

  clip(id: string) {
    const found = this.view.clips.find((clip) => clip.id === id);
    if (!found) throw new Error(`No clip ${id}`);
    return found;
  }
}
