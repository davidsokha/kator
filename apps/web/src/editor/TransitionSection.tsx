import { useState } from 'react';
import type { TransitionType } from '@kator/contracts';
import { TRANSITION_MIN_MS, TRANSITION_TYPES } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { InlineError, NumberField, Select } from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import { InspectorSection } from './InspectorSection.js';
import {
  cutTransition,
  planCutTransition,
  planTransitionType,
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

  // Said before it happens: without unused footage a dissolve moves everything after the cut.
  const seconds = (ms: number) => (ms / 1000).toFixed(2);
  const shorterBy = (plan: TransitionEdit) => (plan.ok ? plan.shorterMs : 0);
  let warning: string | null = null;
  if (cut && now?.type === 'dissolve') {
    const longer = Math.min(cut.maxMs, now.durationMs + TRANSITION_MIN_MS);
    if (shorterBy(planCutTransition(project, clip.id, { ...now, durationMs: longer }))) {
      warning = t('transition.longerShortens');
    }
  } else if (cut) {
    const ms = shorterBy(planTransitionType(project, clip.id, 'dissolve'));
    if (ms) warning = t('transition.dissolveShortens', { seconds: seconds(ms) });
  }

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
          {warning ? <p className="kator-inspector-hint">{warning}</p> : null}
        </>
      ) : (
        <p className="kator-inspector-hint">{t('transition.noCut')}</p>
      )}
      {refusal ? <InlineError>{refusal}</InlineError> : null}
    </InspectorSection>
  );
}
