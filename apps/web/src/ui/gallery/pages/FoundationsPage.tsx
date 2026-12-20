const SWATCH_TOKENS = [
  { name: 'Base', token: '--kator-surface-base' },
  { name: 'Subtle', token: '--kator-surface-subtle' },
  { name: 'Elevated', token: '--kator-surface-elevated' },
  { name: 'Control', token: '--kator-surface-control' },
  { name: 'Hover', token: '--kator-surface-hover' },
  { name: 'Selected', token: '--kator-surface-selected' },
  { name: 'Accent', token: '--kator-accent' },
  { name: 'Export', token: '--kator-export' },
] as const;

export function FoundationsPage() {
  return (
    <div className="kator-gallery__grid">
      <section className="kator-gallery__card" aria-label="Tokens and swatches">
        <h3 className="kator-gallery__card-title">Tokens &amp; Palette</h3>
        <div className="kator-gallery__swatches">
          {SWATCH_TOKENS.map((item) => (
            <div key={item.token} className="kator-gallery__swatch">
              <div
                className="kator-gallery__chip"
                style={{ backgroundColor: `var(${item.token})` }}
              />
              <span>{item.name}</span>
              <span className="kator-muted">{item.token}</span>
            </div>
          ))}
        </div>
        <p className="kator-gallery__khmer-sample" lang="km">
          កាត់តវីដេអូខ្មែរ · សួស្តី · Mixed Khmer/English Title 1080×1920
        </p>
      </section>
    </div>
  );
}
