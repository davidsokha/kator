import { useId, useState } from 'react';
import { FileTextIcon, LightningIcon, UnlockIcon, CheckIcon, LockIcon } from '../ui/icons.js';
import { useI18n } from '../i18n/index.js';
import { Button, Popover } from '../ui/primitives.js';
import type { EditMode } from './auto-edit.js';

const choices = [
  { icon: FileTextIcon, value: 'propose', label: 'agent.proposeEdits', hint: 'agent.proposeHint' },
  { icon: LightningIcon, value: 'auto', label: 'agent.autoEdit', hint: 'agent.autoHint' },
  { icon: UnlockIcon, value: 'full', label: 'agent.fullAccess', hint: 'agent.fullHint' },
] as const;

export function EditModePicker({
  mode,
  onChange,
  disabled,
}: {
  mode: EditMode;
  onChange: (mode: EditMode) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="chat-edit-mode">
      <div role="group" aria-label={t('agent.editMode')}>
        {choices.map(({ value, label, hint, icon: Icon }) => {
          const selected = mode === value;
          const hintId = id + '-' + value;
          return (
            <Button
              key={value}
              size="sm"
              variant={selected ? 'secondary' : 'ghost'}
              aria-label={t(label)}
              aria-describedby={hintId}
              aria-pressed={selected}
              disabled={disabled}
              data-agent-confirm={
                value === 'propose' ? undefined : t('agent.modeScope') + ' ' + t(hint)
              }
              onClick={() => onChange(value)}
            >
              <Icon size={20} />
              <span className="edit-mode-copy">
                <strong>{t(label)}</strong>
                <span id={hintId}>{t(hint)}</span>
              </span>
              <span className="edit-mode-selection" aria-hidden="true">
                {selected && <CheckIcon size={12} />}
              </span>
            </Button>
          );
        })}
      </div>
      <p className="edit-mode-guard">
        <LockIcon size={15} />
        {t('agent.modeGuard')}
      </p>
    </div>
  );
}

/** The edit mode in the composer: an icon, with its name when the agent may apply edits itself. */
export function EditModeMenu({
  mode,
  onChange,
  disabled,
}: {
  readonly mode: EditMode;
  readonly onChange: (mode: EditMode) => void;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { icon: Icon, label } = choices.find(({ value }) => value === mode)!;
  const name = `${t('agent.editMode')}: ${t(label)}`;
  return (
    <Popover
      ariaLabel={t('agent.editMode')}
      open={open}
      onOpenChange={setOpen}
      triggerLabel={
        <>
          <Icon size={16} />
          {mode === 'propose' ? null : <span>{t(label)}</span>}
        </>
      }
      triggerAriaLabel={name}
      triggerTitle={name}
      triggerVariant="ghost"
      triggerSize="sm"
      triggerClassName={`kator-chat-attach${mode === 'propose' ? ' kator-btn--icon' : ' kator-chat-mode--elevated'}`}
      triggerDisabled={disabled}
      width={320}
      side="top"
      className="kator-chat-mode-popover"
    >
      <p className="kator-chat-mode-popover__scope">{t('agent.allProjects')}</p>
      <EditModePicker
        mode={mode}
        disabled={disabled}
        onChange={(next) => {
          onChange(next);
          setOpen(false);
        }}
      />
    </Popover>
  );
}
