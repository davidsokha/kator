import { useState } from 'react';
import { GROUP_NAME_MAX } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { StackIcon } from '../ui/icons.js';
import { Button } from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import { planNameGroup } from './group-planning.js';
import { InspectorSection } from './InspectorSection.js';
import type { EditIntent } from './shortcuts.js';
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
  const [name, setName] = useState(clip.label);
  const commit = () => {
    const plan = planNameGroup(clip, name);
    if (plan.ok) void onSubmitEdit(plan);
    else setName(clip.label);
  };
  return (
    <InspectorSection title={t('group.title')}>
      <input
        type="text"
        className="kator-input kator-input--sm"
        aria-label={t('group.nameAria')}
        maxLength={GROUP_NAME_MAX}
        value={name}
        disabled={disabled}
        onChange={(event) => setName(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) commit();
          else if (event.key === 'Escape') {
            event.stopPropagation();
            setName(clip.label);
          }
        }}
      />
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
