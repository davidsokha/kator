import { useState } from 'react';
import type { TransitionSide, TransitionType } from '@kator/contracts';
import { TRANSITION_MIN_MS, TRANSITION_SIDES, TRANSITION_TYPES } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { InlineError, NumberField, Segmented, Select } from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import { InspectorSection } from './InspectorSection.js';
import {
  cutTransition,
  planCutTransition,
  planTransitionType,
  transitionWarning,
  type TransitionEdit,
} from './transition-planning.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

/** What is between a picture and the one before it. */
export function TransitionSection({
  project,
  clip,
  disabled,
  onSend,
}: {
  /** As it is saved, not as it is at the playhead. */
  readonly project: WorkspaceProjectView;
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onSend: (plan: PlannedEdit) => void;
}) {
  const { t } = useI18n();
  const [refusal, setRefusal] = useState<string | null>(null);
  const cut = cutTransition(project, clip.id);
  const now = cut?.transition ?? null;
  const send = (plan: TransitionEdit) => {
    setRefusal(plan.ok ? null : plan.reason);
    if (plan.ok) onSend(plan);
  };

  const warning = transitionWarning(project, clip.id);

  return (
    <InspectorSection title={t('transition.title')}>
      {cut ? (
        <>
          <Select<TransitionType | 'none'>
            ariaLabel={t('transition.kindAria')}
            size="sm"
            value={now?.type ?? 'none'}
            options={(['none', ...TRANSITION_TYPES] as const).map((value) => ({
              value,
              label: t(`transition.${value}`),
            }))}
            disabled={disabled}
            onChange={(value) => {
              if (value === (now?.type ?? 'none')) return;
              send(planTransitionType(project, clip.id, value === 'none' ? null : value));
            }}
          />
          {now?.from ? (
            <Segmented<TransitionSide>
              ariaLabel={t('transition.fromAria')}
              size="sm"
              value={now.from}
              options={TRANSITION_SIDES.map((value) => ({
                value,
                label: t(`transition.from.${value}`),
              }))}
              disabled={disabled}
              onChange={(side) => send(planTransitionType(project, clip.id, now.type, side))}
            />
          ) : null}
          {now ? (
            <NumberField
              label={t('transition.length')}
              ariaLabel={t('transition.lengthAria')}
              value={now.durationMs / 1000}
              digits={2}
              min={TRANSITION_MIN_MS / 1000}
              max={cut.maxMs / 1000}
              step={0.1}
              unit="s"
              disabled={disabled}
              onCommit={(value) =>
                send(
                  planCutTransition(project, clip.id, {
                    ...now,
                    durationMs: Math.round(value * 1000),
                  }),
                )
              }
            />
          ) : null}
          {warning ? (
            <p className="kator-inspector-hint">{t(warning.key, { seconds: warning.seconds })}</p>
          ) : null}
        </>
      ) : (
        <p className="kator-inspector-hint">{t('transition.noCut')}</p>
      )}
      {refusal ? <InlineError>{refusal}</InlineError> : null}
    </InspectorSection>
  );
}
