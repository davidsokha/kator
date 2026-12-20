import { KatorMark, ProviderIcon } from '../../icons.js';
import { Chip } from '../../primitives.js';
import { ICON_INVENTORY } from '../inventory.js';

export function IconsPage() {
  return (
    <div className="kator-gallery__grid">
      <section className="kator-gallery__card" aria-label="Phosphor icon wrappers">
        <div className="kator-gallery__card-head">
          <h3 className="kator-gallery__card-title">Phosphor icon wrappers</h3>
          <Chip variant="caption" tone="soft">
            {ICON_INVENTORY.length} icons
          </Chip>
        </div>
        <p className="kator-gallery__note">
          Bold line glyphs for interface actions; transport icons use the filled weight.
        </p>
        <div className="kator-gallery__icon-grid">
          {ICON_INVENTORY.map(({ name, Icon }) => (
            <div key={name} className="kator-gallery__icon">
              <Icon size={20} />
              <span>{name}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="kator-gallery__card" aria-label="Brand and provider marks">
        <h3 className="kator-gallery__card-title">Brand &amp; provider marks</h3>
        <div className="kator-gallery__row">
          <div className="kator-gallery__brand-mark">
            <KatorMark size={24} />
            <span>KatorMark</span>
          </div>
          <div className="kator-gallery__brand-mark">
            <ProviderIcon provider="claude" size={18} />
            <span>ProviderIcon · claude</span>
          </div>
          <div className="kator-gallery__brand-mark">
            <ProviderIcon provider="codex" size={18} />
            <span>ProviderIcon · codex</span>
          </div>
          <div className="kator-gallery__brand-mark">
            <ProviderIcon provider="other" size={18} />
            <span>ProviderIcon · fallback</span>
          </div>
        </div>
        <p className="kator-gallery__note">
          Provider marks are the documented exception to the Phosphor icon family and appear only in
          the agent model picker and provider settings.
        </p>
      </section>
    </div>
  );
}
