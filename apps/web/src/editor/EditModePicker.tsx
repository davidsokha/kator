import { useId, useState } from 'react';
import {
  CheckIcon,
  ChevronDownIcon,
  LockIcon,
  NewChatIcon as PencilLineIcon,
  ShieldSlashIcon,
} from '../ui/icons.js';
import { useI18n } from '../i18n/index.js';
import { Button, Popover } from '../ui/primitives.js';
import type { EditMode } from './auto-edit.js';

const choices = [
  { icon: LockIcon, value: 'propose', label: 'agent.proposeEdits', hint: 'agent.proposeHint' },
  { icon: PencilLineIcon, value: 'auto', label: 'agent.autoEdit', hint: 'agent.autoHint' },
  { icon: ShieldSlashIcon, value: 'full', label: 'agent.fullAccess', hint: 'agent.fullHint' },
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
        <LockIcon size={16} />
        {t('agent.modeGuard')}
      </p>
    </div>
  );
}

/** The edit mode in the model menu: one icon for each, with the one pointed at explained below. */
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
  const id = useId();
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState<EditMode | null>(null);
  const shown = highlighted ?? mode;
  const { icon: Icon, label } = choices.find(({ value }) => value === mode)!;
  const name = `${t('agent.editMode')}: ${t(label)}`;
  return (
    <Popover
      ariaLabel={t('agent.editMode')}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setHighlighted(null);
      }}
      triggerLabel={
        <>
          <Icon size={16} />
          <span>{t(label)}</span>
          <ChevronDownIcon size={12} className="kator-chat-mode__chevron" />
        </>
      }
      triggerAriaLabel={name}
      triggerTitle={name}
      triggerVariant="ghost"
      triggerSize="sm"
      triggerClassName={`kator-chat-mode${mode === 'propose' ? '' : ' kator-chat-mode--elevated'}`}
      triggerDisabled={disabled}
      width={320}
      side="top"
      align="end"
      className="kator-chat-mode-popover"
    >
      <p className="kator-chat-mode-popover__title" title={t('agent.allProjects')}>
        {t('agent.editMode')}
      </p>
      <div className="kator-chat-mode-popover__modes" role="group" aria-label={t('agent.editMode')}>
        {choices.map(({ value, label: choice, hint, icon: ChoiceIcon }) => (
          <Button
            key={value}
            variant="ghost"
            aria-label={t(choice)}
            aria-describedby={`${id}-${value}`}
            aria-pressed={value === mode}
            disabled={disabled}
            data-agent-confirm={
              value === 'propose' ? undefined : `${t('agent.modeScope')} ${t(hint)}`
            }
            onPointerEnter={() => setHighlighted(value)}
            onPointerLeave={() => setHighlighted(null)}
            onFocus={(event) => {
              if (event.target.matches(':focus-visible')) setHighlighted(value);
            }}
            onBlur={() => setHighlighted(null)}
            onClick={() => {
              onChange(value);
              setOpen(false);
              setHighlighted(null);
            }}
          >
            <ChoiceIcon size={16} />
          </Button>
        ))}
      </div>
      {/* All of them take the room of the longest, so nothing moves while pointing. */}
      <div className="kator-chat-mode-popover__about">
        {choices.map(({ value, label: choice, hint }) => (
          <div key={value} data-shown={value === shown || undefined}>
            <strong>{t(choice)}</strong>
            <p id={`${id}-${value}`}>{t(hint)}</p>
          </div>
        ))}
      </div>
    </Popover>
  );
}
