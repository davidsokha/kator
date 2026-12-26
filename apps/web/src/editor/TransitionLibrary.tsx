import type { TransitionType } from '@kator/contracts';
import { TRANSITION_TYPES } from '@kator/core';
import { useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { EmptyState, InlineError, ToggleButton } from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import {
  cutTransition,
  planTransitionType,
  selectedCut,
  transitionWarning,
} from './transition-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

/** The transitions, to put at the cut of the selected clip. */
export function TransitionLibrary({
  project,
  selection,
  query,
  onSubmitEdit,
}: {
  readonly project: WorkspaceProjectView;
  /** Clips selected on the timeline. */
  readonly selection: readonly string[];
  readonly query: string;
  /** Absent while edits cannot be sent. */
  readonly onSubmitEdit?: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
}) {
  const { t } = useI18n();
  const clipId = selectedCut(project, selection);
  const [refusal, setRefusal] = useState<{ readonly at: string; readonly reason: string } | null>(
    null,
  );
  const wanted = query.trim().toLowerCase();
  const shown = (['none', ...TRANSITION_TYPES] as const)
    .map((value) => ({
      value,
      name: t(`transition.${value}`),
      about: t(`transition.about.${value}`),
    }))
    .filter(({ name, about }) => `${name} ${about}`.toLowerCase().includes(wanted));
  if (!shown.length) {
    return (
      <EmptyState
        title={t('transition.noMatches')}
        description={t('media.noMatchesQuery', { query })}
      />
    );
  }
  const now = clipId ? (cutTransition(project, clipId)?.transition?.type ?? 'none') : null;
  const at = `${project.revision} ${clipId ?? ''}`;
  const warning = clipId ? transitionWarning(project, clipId) : null;
  const pick = (type: TransitionType | null) => {
    if (!clipId) return;
    const plan = planTransitionType(project, clipId, type);
    setRefusal(plan.ok ? null : { at, reason: plan.reason });
    if (plan.ok) void onSubmitEdit?.(plan);
  };
  const label = project.clips.find((clip) => clip.id === clipId)?.label ?? '';
  return (
    <div className="kator-transitions">
      <p className="kator-inspector-hint">
        {clipId ? t('transition.atCut', { name: label }) : t('transition.selectClip')}
      </p>
      {warning ? (
        <p className="kator-inspector-hint">{t(warning.key, { seconds: warning.seconds })}</p>
      ) : null}
      {refusal?.at === at ? <InlineError>{refusal.reason}</InlineError> : null}
      <ul className="kator-sounds__list" aria-label={t('assets.category.transitions')}>
        {shown.map(({ value, name, about }) => (
          <li key={value}>
            <ToggleButton
              variant="ghost"
              className="kator-transitions__item"
              pressed={now === value}
              disabled={!clipId || !onSubmitEdit}
              aria-label={name}
              data-agent-confirm={`Changes the transition at the selected cut to ${name}`}
              onPressedChange={() => {
                if (now !== value) pick(value === 'none' ? null : value);
              }}
            >
              <span className="kator-transitions__text">
                <span>{name}</span>
                <span className="kator-transitions__about">{about}</span>
              </span>
            </ToggleButton>
          </li>
        ))}
      </ul>
    </div>
  );
}
