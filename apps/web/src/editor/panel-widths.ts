import { useLayoutEffect, useRef } from 'react';
import type { ResizableController } from '../ui/primitives.js';

/** A preview narrower than this is worse than narrower panels. */
const MIN_PREVIEW_PX = 480;

const widthOf = (selector: string) =>
  document.querySelector(selector)?.getBoundingClientRect().width ?? 0;

/**
 * Keeps the side panels at their widths when the Projects sidebar opens or closes beside them.
 * The panes hold shares of their group, so without this they would all shrink and grow with it.
 * Where the preview would get too small, the panes keep their shares instead.
 */
export function useKeepPanelWidths(
  projectsShown: boolean,
  columns: ResizableController,
  top: ResizableController,
): void {
  const widths = useRef({ left: 0, right: 0 });
  const shown = useRef(projectsShown);
  const kept = useRef(false);

  useLayoutEffect(() => {
    if (shown.current === projectsShown) return;
    shown.current = projectsShown;
    const { left, right } = widths.current;
    const group = widthOf('.kator-editor-columns');
    if (!left || !group) return;
    const rest = group - left - widthOf('.kator-sidebar-divider');
    const fits = rest - right >= MIN_PREVIEW_PX;
    // Panes that were squeezed on opening grow back by their shares.
    const keep = projectsShown ? fits : kept.current;
    kept.current = projectsShown && fits;
    if (!keep) return;
    columns.resize('kator-left', (left / group) * 100);
    if (right) top.resize('kator-inspector', (right / rest) * 100);
  }, [projectsShown, columns, top]);

  // Runs after the effect above, so that one still sees the widths from before the change.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      widths.current = {
        left: widthOf('.kator-workspace-sidebar'),
        right: widthOf('.kator-side-panel--right'),
      };
    };
    const observer = new ResizeObserver(measure);
    for (const selector of ['.kator-workspace-sidebar', '.kator-side-panel--right']) {
      const element = document.querySelector(selector);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  });
}
