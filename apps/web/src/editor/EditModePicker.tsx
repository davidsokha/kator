import { useId } from 'react';
import { FileTextIcon, LightningIcon, UnlockIcon, CheckIcon, LockIcon } from '../ui/icons.js';
import { useI18n } from '../i18n/index.js';
import { Button } from '../ui/primitives.js';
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
  detailed = false,
}: {
  mode: EditMode;
  onChange: (mode: EditMode) => void;
  disabled: boolean;
  detailed?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className={detailed ? 'chat-edit-mode chat-edit-mode--settings' : 'chat-edit-mode'}>
      {!detailed && <p className="chat-edit-mode__scope">{t('agent.allProjects')}</p>}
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
              aria-describedby={detailed ? hintId : undefined}
              aria-pressed={selected}
              disabled={disabled}
              data-agent-confirm={
                value === 'propose' ? undefined : t('agent.modeScope') + ' ' + t(hint)
              }
              onClick={() => onChange(value)}
            >
              {detailed ? (
                <>
                  <Icon size={20} />
                  <span className="edit-mode-copy">
                    <strong>{t(label)}</strong>
                    <span id={hintId}>{t(hint)}</span>
                  </span>
                  <span className="edit-mode-selection" aria-hidden="true">
                    {selected && <CheckIcon size={12} />}
                  </span>
                </>
              ) : (
                t(label)
              )}
            </Button>
          );
        })}
      </div>
      {detailed ? (
        <p className="edit-mode-guard">
          <LockIcon size={15} />
          {t('agent.modeGuard')}
        </p>
      ) : (
        <p>{t(choices.find((c) => c.value === mode)!.hint)}</p>
      )}
    </div>
  );
}
