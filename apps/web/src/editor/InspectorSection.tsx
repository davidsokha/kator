import { useState, type ReactNode } from 'react';
import { Section } from '../ui/primitives.js';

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
  storageKey,
  actions,
  defaultOpen = true,
  children,
}: {
  readonly title: string;
  readonly storageKey?: string | undefined;
  readonly actions?: ReactNode | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly children: ReactNode;
}) {
  const key = storageKey ?? title;
  const [open, setOpen] = useState(() => readOpenSections()[key] ?? defaultOpen);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...readOpenSections(), [key]: next }),
      );
    } catch {
      // Storage can be unavailable (private window); the choice still applies for now.
    }
  };
  return (
    <Section
      title={title}
      actions={actions}
      open={open}
      onOpenChange={handleOpenChange}
      className="kator-section--divided"
    >
      {children}
    </Section>
  );
}
