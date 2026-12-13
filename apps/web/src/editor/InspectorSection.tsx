import { useId, useState, type ReactNode } from 'react';
import { ChevronDownIcon } from '../ui/icons.js';

const STORAGE_KEY = 'kator.inspector.sections';

function readOpenSections(): Record<string, boolean> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(
      Object.entries(raw).filter((entry): entry is [string, boolean] => {
        return typeof entry[1] === 'boolean';
      }),
    );
  } catch {
    return {};
  }
}

/**
 * One group of inspector settings that folds under its title. Which groups are open is a viewer
 * preference kept on this computer, so it stays the same from clip to clip.
 */
export function InspectorSection({
  title,
  actions,
  defaultOpen = true,
  children,
}: {
  readonly title: string;
  readonly actions?: ReactNode | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly children: ReactNode;
}) {
  const bodyId = useId();
  const [open, setOpen] = useState(() => readOpenSections()[title] ?? defaultOpen);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...readOpenSections(), [title]: next }),
      );
    } catch {
      // Storage can be unavailable (private window); the choice still applies for now.
    }
  };
  return (
    <section className="kator-inspector-section" aria-label={title}>
      <div className="kator-inspector-row">
        <button
          type="button"
          className="kator-inspector-section__toggle kator-section-label"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
        >
          <ChevronDownIcon size={12} className="kator-inspector-section__chevron" />
          {title}
        </button>
        {open ? actions : null}
      </div>
      <div id={bodyId} className="kator-inspector-section__body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}
