import { useId } from 'react';
import { GROUP_NAME_MAX } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { StackIcon } from '../ui/icons.js';
import { Button, InlineError } from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import { planNameGroup } from './group-planning.js';
import { InspectorSection } from './InspectorSection.js';
import type { EditIntent } from './shortcuts.js';
import { useInspectorTextDraft } from './useInspectorTextDraft.js';
import type { TimelineClipView } from './workspace-store.js';

/** A group's name, and the ways into and out of it. */
export function GroupSection({
  clip,
  disabled,
  onSubmitEdit,
  onEditIntent,
  onOpen,
}: {
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onSubmitEdit: (plan: PlannedEdit) => Promise<unknown>;
  readonly onEditIntent?: ((intent: EditIntent) => void) | undefined;
  readonly onOpen?: ((groupId: string) => void) | undefined;
}) {
  const { t } = useI18n();
  const draft = useInspectorTextDraft(clip.label);
  const errorId = useId();
  const commit = () => {
    if (disabled || draft.conflicted) return;
    const plan = planNameGroup(clip, draft.value);
    if (plan.ok) {
      draft.markSubmitted(draft.value.trim());
      void onSubmitEdit(plan);
    } else {
      draft.reload();
    }
  };
  return (
    <InspectorSection title={t('group.title')}>
      <input
        type="text"
        className="kator-input kator-input--sm"
        aria-label={t('group.nameAria')}
        aria-invalid={draft.conflicted || undefined}
        aria-describedby={draft.conflicted ? errorId : undefined}
        maxLength={GROUP_NAME_MAX}
        value={draft.value}
        disabled={disabled}
        onChange={(event) => draft.setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) commit();
          else if (event.key === 'Escape') {
            event.stopPropagation();
            draft.reload();
          }
        }}
      />
      {draft.conflicted ? (
        <InlineError id={errorId}>{t('group.changedExternally')}</InlineError>
      ) : null}
      <div className="kator-group-actions">
        {onOpen ? (
          <Button size="sm" onClick={() => onOpen(clip.id)}>
            <StackIcon size={14} />
            {t('group.open')}
          </Button>
        ) : null}
        {onEditIntent ? (
          <Button
            size="sm"
            disabled={disabled}
            title={`${t('group.ungroup')} (Ctrl+Shift+G)`}
            onClick={() => onEditIntent({ kind: 'ungroup' })}
          >
            {t('group.ungroup')}
          </Button>
        ) : null}
      </div>
    </InspectorSection>
  );
}
