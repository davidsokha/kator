import { Chip } from '../../primitives.js';
import { EDITOR_GROUPS, EDITOR_INVENTORY, editorComponentsForGroup } from '../inventory.js';

export function EditorInventoryPage() {
  return (
    <div className="kator-gallery__editor-page">
      <section className="kator-gallery__card" aria-label="Editor inventory summary">
        <div className="kator-gallery__card-head">
          <h3 className="kator-gallery__card-title">Coverage summary</h3>
          <Chip variant="caption" tone="soft">
            {EDITOR_INVENTORY.length} components
          </Chip>
        </div>
        <p className="kator-gallery__note">
          Every visual component file under apps/web/src/editor, plus the root App. These components
          depend on project revisions, media grants, or provider sessions, so this page catalogues
          their source and responsibility instead of mounting isolated fakes. Open the editor at /
          for live behavior.
        </p>
      </section>

      <div className="kator-gallery__inventory-columns">
        {EDITOR_GROUPS.map((group) => {
          const entries = editorComponentsForGroup(group.id);
          return (
            <section key={group.id} className="kator-gallery__card" aria-label={group.title}>
              <div className="kator-gallery__card-head">
                <h3 className="kator-gallery__card-title">{group.title}</h3>
                <Chip variant="caption" tone="soft">
                  {entries.length}
                </Chip>
              </div>
              <p className="kator-gallery__note">{group.description}</p>
              <ul className="kator-gallery__inventory-list">
                {entries.map((entry) => (
                  <li key={entry.name} className="kator-gallery__inventory-item">
                    <div className="kator-gallery__inventory-head">
                      <code>{entry.displayName}</code>
                      <span className="kator-gallery__inventory-source">{entry.source}</span>
                    </div>
                    <p>{entry.summary}</p>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
