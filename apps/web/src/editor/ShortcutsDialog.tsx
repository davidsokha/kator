import { useI18n } from '../i18n/index.js';
import { Modal } from '../ui/primitives.js';
import { EDITOR_SHORTCUTS, SHORTCUT_GROUPS } from './shortcuts.js';

/** Every editor shortcut, by task. */
export function ShortcutsDialog({ onClose }: { readonly onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Modal open onClose={onClose} title={t('shortcuts.title')} size="lg">
      <div className="kator-shortcuts">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group} aria-label={t(`shortcuts.group.${group}`)}>
            <h3 className="kator-section-label">{t(`shortcuts.group.${group}`)}</h3>
            <dl>
              {EDITOR_SHORTCUTS.filter((item) => item.group === group).map((item) => (
                <div key={item.id} className="kator-shortcuts__row">
                  <dt>{t(`shortcuts.item.${item.id}`)}</dt>
                  <dd>
                    {item.keys.map((keys) => (
                      <kbd key={keys}>{keys}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
