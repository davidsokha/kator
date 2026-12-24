import { useI18n } from '../i18n/index.js';
import {
  AlignBottomIcon,
  AlignCenterIcon,
  AlignLeftIcon,
  AlignMiddleIcon,
  AlignRightIcon,
  AlignTopIcon,
} from '../ui/icons.js';
import { IconButton } from '../ui/primitives.js';
import { planAlign, type Alignment } from './align-planning.js';
import type { PlannedEdit } from './edit-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const ACROSS = [
  ['left', 'inspector.alignLeft', AlignLeftIcon],
  ['center', 'inspector.alignCenter', AlignCenterIcon],
  ['right', 'inspector.alignRight', AlignRightIcon],
] as const;
const UP_DOWN = [
  ['top', 'inspector.alignTop', AlignTopIcon],
  ['middle', 'inspector.alignMiddle', AlignMiddleIcon],
  ['bottom', 'inspector.alignBottom', AlignBottomIcon],
] as const;

export interface AlignControlsProps {
  readonly project: WorkspaceProjectView;
  readonly clipIds: readonly string[];
  readonly disabled: boolean;
  readonly onAlign: (plan: PlannedEdit) => void;
}

/** Puts the chosen pictures against an edge or the middle of the frame. */
export function AlignControls({ project, clipIds, disabled, onAlign }: AlignControlsProps) {
  const { t } = useI18n();
  const canMove = (alignment: Alignment) => planAlign(project, clipIds, alignment).ok;
  const rows = [ACROSS, UP_DOWN].map((row) => ({
    row,
    // A picture as wide or tall as the frame, and in place, has nowhere to go in that direction.
    fits: !row.some(([alignment]) => canMove(alignment)),
  }));
  return (
    <>
      <div className="kator-align-controls" role="group" aria-label={t('inspector.align')}>
        {rows.map(({ row, fits }) => (
          <div key={row[0][0]} className="kator-align-controls__row">
            {row.map(([alignment, label, Icon]) => (
              <IconButton
                key={alignment}
                size="sm"
                variant="secondary"
                disabled={disabled || fits}
                aria-label={t(label)}
                title={t(label)}
                onClick={() => {
                  const plan = planAlign(project, clipIds, alignment);
                  if (plan.ok) onAlign(plan);
                }}
              >
                <Icon size={16} />
              </IconButton>
            ))}
          </div>
        ))}
      </div>
      {!disabled && rows.some(({ fits }) => fits) ? (
        <p className="kator-inspector-hint">{t('inspector.alignHint')}</p>
      ) : null}
    </>
  );
}
