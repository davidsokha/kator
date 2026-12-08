import { createEmptyWorkspaceSummary } from './workspace.js';

export function App() {
  const summary = createEmptyWorkspaceSummary();

  return (
    <div className="kator-shell">
      <header className="kator-header">
        <div className="kator-brand">
          <span>Kator</span>
          <span className="kator-muted">Phase 0 · Schema v{summary.schemaVersion}</span>
        </div>
        <div className="kator-muted">{summary.projectName ?? 'No project open'}</div>
      </header>

      <div className="kator-workspace">
        <aside className="kator-panel" aria-label="Media panel">
          <h2 className="kator-panel-title">Media</h2>
          <p className="kator-muted">
            {summary.clipCount} imported clips. Import integration starts in Gate 2.
          </p>
        </aside>

        <main className="kator-center" aria-label="Editor workspace">
          <section className="kator-preview" aria-label="Preview monitor">
            <p className="kator-muted">Preview inactive — no project loaded.</p>
          </section>
          <section className="kator-timeline" aria-label="Timeline">
            <h2 className="kator-panel-title">Timeline</h2>
            <p className="kator-mono">Playhead: {summary.playheadTimecode}</p>
          </section>
        </main>

        <aside className="kator-panel kator-panel--right" aria-label="Inspector and agent panel">
          <h2 className="kator-panel-title">Inspector / Agent</h2>
          <p className="kator-muted">
            Select a clip or start an agent session once Gates 2–3 are enabled.
          </p>
        </aside>
      </div>

      <footer className="kator-statusbar" aria-label="Status bar">
        <span>{summary.statusMessage}</span>
        <span className="kator-mono">Server: disconnected</span>
      </footer>
    </div>
  );
}
