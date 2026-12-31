import { useI18n } from '../i18n/index.js';
import { EDITOR_SHORTCUTS, SHORTCUT_GROUPS } from './shortcuts.js';

/** Settings page listing every editor shortcut, by task. */
export function ShortcutsSettings() {
  const { t } = useI18n();
  return (
    <section className="kator-settings__section" aria-labelledby="kator-settings-shortcuts">
      <h3 id="kator-settings-shortcuts" className="kator-settings__section-title">
        {t('shortcuts.title')}
      </h3>
      <div className="kator-shortcuts">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group} aria-label={t(`shortcuts.group.${group}`)}>
            <h4 className="kator-settings__group-title">{t(`shortcuts.group.${group}`)}</h4>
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
    </section>
  );
}
