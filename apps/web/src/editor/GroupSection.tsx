import { useEffect, useId, useRef, useState } from 'react';
import { GROUP_NAME_MAX } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { StackIcon } from '../ui/icons.js';
import { Button, InlineError } from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import { planNameGroup } from './group-planning.js';
import { InspectorSection } from './InspectorSection.js';
import type { SubmitEditOptions } from './optimistic-edit.js';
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
  readonly onSubmitEdit: (plan: PlannedEdit, options?: SubmitEditOptions) => Promise<unknown>;
  readonly onEditIntent?: ((intent: EditIntent) => void) | undefined;
  readonly onOpen?: ((groupId: string) => void) | undefined;
}) {
  const { t } = useI18n();
  const draft = useInspectorTextDraft(clip.label);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitTokenRef = useRef<object | null>(null);
  const errorId = useId();
  const showConflict = !saving && draft.conflicted;
  const shownError = showConflict ? t('group.changedExternally') : error;
  const fieldDisabled = disabled || saving;

  useEffect(
    () => () => {
      submitTokenRef.current = null;
    },
    [],
  );

  const commit = () => {
    if (disabled || saving || submitTokenRef.current !== null || draft.conflicted) return;
    const plan = planNameGroup(clip, draft.value);
    if (!plan.ok) {
      draft.reload();
      setError(null);
      return;
    }
    const nextName = draft.value.trim();
    const op = {};
    submitTokenRef.current = op;
    setSaving(true);
    setError(null);
    onSubmitEdit(plan, { waitForCommit: true }).then(
      () => {
        if (submitTokenRef.current !== op) return;
        submitTokenRef.current = null;
        setSaving(false);
        draft.markSubmitted(nextName);
      },
      (err: unknown) => {
        if (submitTokenRef.current !== op) return;
        submitTokenRef.current = null;
        setSaving(false);
        setError(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
      },
    );
  };
  return (
    <InspectorSection title={t('group.title')}>
      <input
        type="text"
        className="kator-input kator-input--sm"
        aria-label={t('group.nameAria')}
        aria-invalid={shownError ? true : undefined}
        aria-describedby={shownError ? errorId : undefined}
        maxLength={GROUP_NAME_MAX}
        value={draft.value}
        disabled={fieldDisabled}
        onChange={(event) => draft.setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (fieldDisabled) return;
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) commit();
          else if (event.key === 'Escape') {
            event.stopPropagation();
            draft.reload();
            setError(null);
          }
        }}
      />
      {shownError ? <InlineError id={errorId}>{shownError}</InlineError> : null}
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
