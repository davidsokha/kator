# 11 — Project lifecycle, portability and resources

Status: proposed operational baseline. Extends [editing contracts](03-editing-contract.md) and [security](05-security-reliability.md); does not create another canonical timeline or a new workspace package.

## 1. Ownership and format

The user owns their content and controls the project folder. Kator-managed metadata declares a project identity, explicit schema version and compatible composition/template versions; validate actual fields and supported format versions through Kator Core, using historical OpenFilm format research as reference (ADR-G6-01). Keep accepted creative state in film.html and related lightweight project files; Git is history, SQLite is runtime/recovery state. Keep provider credentials and machine-local preferences outside portable project files. Do not embed absolute paths in portable references where logical/relative IDs suffice.

Opening an unknown newer schema must refuse writes with actionable explanation, or use a genuinely safe read-only mode. Never silently downgrade, drop unknown attributes or overwrite an unreadable project with an empty one.

## 2. Open, import, move and relink

Only one Kator server or command can have a project open at a time; see [project lock and command key](05-security-reliability.md#project-lock-and-command-key).

Import policy explicitly distinguishes linking existing media versus copying to a managed location. Original source files are read-only to editing/analysis. Asset identity uses verified fingerprint and relevant stream metadata; size/mtime are hints only. Missing media remains a visible unresolved reference; offer relink without silently replacing content. A mismatched fingerprint requires explicit replacement approval and revalidation of affected timing, caches and proposals. Respect Unicode paths, Khmer and spaces, case differences, removable drives, symlinks/junctions and containment.

### Moving a project folder

`project.json` records full paths. When a registered file is not at its path, Kator looks for it at the same place inside the project folder: the last folders of the recorded path, longest first, with at least one folder and the file name, never the name alone, and never outside the project folder. Paths written on Windows are understood. A file that is found is used from there, and the next saved edit records the new path; opening a project writes nothing.

- Only the place is looked up. Content is still checked against the recorded SHA-256, so a different file at that place is reported as changed and is not exported.
- Files Kator makes for a project (library sounds, still frames, generated voice, generated clips and their pages) are kept in `media/kator` in the project folder, so they move with it. New projects leave `media/` out of their Git history. Files that older versions kept in the runtime folder still work where they are, but do not move.
- Media linked from outside the project folder stays where it is. On another computer it is missing until the person finds it.
- A copied project keeps using the first project's files while they exist at the recorded paths.

### Deleting a project

**Delete project** removes only what Kator made in the project folder: `project.json`, `film.html`, `.git`, `.gitignore`, the pages in `shots` and `media/kator`. Any other file stays, and the folder is removed only when nothing is left in it. Links are not followed. A project that is open anywhere is refused. `media/kator` stays when a project on the recent list uses it, or when a listed project cannot be read. A copy that is no longer on the list is not known to Kator.

### Managed browser uploads

A browser page receives file bytes without a path, so it cannot link an original. `POST /api/projects/:id/media-upload` streams one file to `<state directory>/uploads/<sha256>/<name>`, outside every project and Git worktree, and then imports it through the same revision-checked path as a linked file. The managed copy is the project's source from then on; the file the user chose is never touched.

- Identical content is stored once. Copies are read-only. A file may be up to 32 GiB, a request may take up to one hour, and an upload that would leave less than 1 GiB free is refused.
- A cancelled, interrupted or failed upload deletes its partial file and creates no revision. Files that finished earlier in the same batch stay imported. Partial files left by a crash are removed after 24 hours.
- Uploads are source media, not cache: automatic cleanup never removes them, and deleting a project does not delete its uploads, because another project may use the same copy. 
- **Settings → General → Uploaded media** lists each copy with its size and the projects that use it. A person can remove a copy only when no project Kator can reach lists it as media. The server checks again at removal, refuses while an upload is running, and removes only the stored media file. `uploads/usage.json` remembers which project folders used each copy, because the recent list keeps 20 projects. If that record or a recent project cannot be read, nothing is removable. A copy used only by a project that is no longer in its folder can be removed one at a time, after a warning that the project may have been moved. A project folder that was copied or moved and never opened from its new place is not known to Kator.
- The desktop app receives real paths and links files in place, so it does not upload.

A portable project export (later UI) includes accepted creative files, manifest, needed template/version metadata and optional lightweight history, with media inclusion explicit. It excludes credentials, provider sessions by default, caches and machine-local settings. A manifest records what is omitted and how to relink. Copy or move to a new directory must not change originals or reuse another project's runtime identity inadvertently. Verify target path, free space, hashes and rights; stage before publishing, refuse unexpected overwrite, handle cancellation without leaving a misleading complete archive.

## 3. Backup, migrations and recovery

A Git checkpoint is not a media backup. Document exactly which files a checkpoint, project copy and full backup protect. Before schema migrations or risky operations create and verify a recoverable snapshot of affected durable files, journal migration steps and maintain original media references. If backup or migration fails, stop writes and provide recovery instructions. Repeat migrations safely or restore pre-migration state; test interrupted operations and incompatible future versions. Do not delete old data simply to make a migration pass.

Maintain server-side project mutation locking and revision checks across windows/processes. Reconcile interrupted filesystem, Git and SQLite changes before accepting new edits. Restore creates a new accepted revision, not destructive history truncation. Preserve the distinction between user-deleted project data, recoverable drafts, and disposable caches. Never promise recovery after data loss without verified backup.

### Dubbing recovery

The desktop server stores the latest dubbing checkpoint for each project ID, asset ID and source fingerprint under its local state directory. Checkpoints contain transcript and translation text, speaker assignments, edits, locks and references to locally generated audio. They are derived work outside the canonical composition and do not travel with project copies. They remain on the device across restarts. The server replaces the checkpoint atomically at step boundaries and after each generated line. Opening a project does not resume processing, send provider requests, or stage edits. A user resumes interrupted work in Voice → Dub. Missing derived audio requires regeneration. An unreadable checkpoint is reported and preserved.

## 4. Resource lifecycle

Derived artifacts include proxies, thumbnails, waveforms, transcripts, contact sheets and temporary render outputs; transcripts and images remain private content despite being rebuildable. Use fingerprint + algorithm/version/configuration cache keys. Invalidate only affected artifacts. Cache indexes must record ownership and active job leases; cleanup only Kator-owned derived paths, never linked originals, user exports or required recovery state. Canonicalize paths at open/delete, reject escaping symlinks/junctions, do not follow unexpected targets.

Set configurable cache limits based on disk and workload evidence. Check free space before copy/proxy/export, reserve reasonable headroom, pause or fail clearly on exhaustion; never purge originals. Bound worker concurrency and queue size, release locks/leases on failure or cancellation, recover orphan staging on restart, and keep partial export distinct from completed output. Publish completed exports atomically where filesystem semantics permit and only after validation. Do not silently overwrite existing exports.

## 5. Language and portability

English-first interface for Phase 0; keep new user-facing strings separable from logic, avoid concatenating translatable fragments, use explicit timecode and locale-aware numeric display without changing persisted formats. Khmer-ready Unicode paths, text input, captions and titles; test font fallback, shaping, long labels, mixed Latin/Khmer text and renderer/export parity with licensed fonts. Translation completeness and full localization are later, not Phase 0 requirements.

## 6. Acceptance and phase boundaries

Gate 2 exercises import, close/reopen, missing asset/relink and original hashes. Gate 5 exercises checkpoint/restore and stale proposal behavior. Gate 6 exercises crash/migration boundary fixtures as applicable, cancellation, disk exhaustion, Unicode paths and cleanup containment. If schema migration is not yet implemented, explicitly refuse unsupported versions and test refusal rather than inventing migration success. Basic CLI/manual copy and restore instructions suffice for feasibility. Full backup scheduler, archive UX, cloud sync, automatic repair and localization expansion are deferred.
