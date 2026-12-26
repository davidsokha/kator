import {
  FREE_TITLE_ALIGNS,
  FREE_TITLE_FONTS,
  FREE_TITLE_LIMITS,
  FREE_TITLE_WEIGHTS,
  type FreeTitleProps,
} from '@kator/core';
import { useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { Button, RangeField, Segmented, SwitchField } from '../ui/primitives.js';
import { ColorSwatches } from './ColorSwatches.js';

export interface FreeTitleFieldsProps {
  readonly style: FreeTitleProps;
  readonly disabled?: boolean | undefined;
  readonly onChange: (style: FreeTitleProps) => void;
}

/** How a free-text title looks and where it stands. */
export function FreeTitleFields({ style, disabled = false, onChange }: FreeTitleFieldsProps) {
  const { t } = useI18n();
  const [more, setMore] = useState(false);
  const set = (change: Partial<FreeTitleProps>) => onChange({ ...style, ...change });
  const range = (key: keyof typeof FREE_TITLE_LIMITS, step: number) => {
    const [min, max] = FREE_TITLE_LIMITS[key];
    const update = (value: number) => set({ [key]: value });
    return (
      <RangeField
        label={t(`template.free.${key}`)}
        value={style[key]}
        min={min}
        max={max}
        step={step}
        unit="%"
        disabled={disabled}
        onChange={update}
        onCommit={update}
      />
    );
  };
  return (
    <>
      <div className="kator-template-composer__field">
        <span className="kator-template-composer__label">{t('template.free.font')}</span>
        <Segmented
          ariaLabel={t('template.free.font')}
          value={style.font}
          disabled={disabled}
          options={FREE_TITLE_FONTS.map((value) => ({
            value,
            label: t(`template.free.font.${value}`),
          }))}
          // The serif font has no heavy weight.
          onChange={(font) =>
            set({
              font,
              weight: font === 'serif' && style.weight === 'heavy' ? 'bold' : style.weight,
            })
          }
        />
      </div>
      <div className="kator-template-composer__field">
        <span className="kator-template-composer__label">{t('template.free.weight')}</span>
        <Segmented
          ariaLabel={t('template.free.weight')}
          value={style.weight}
          disabled={disabled}
          options={FREE_TITLE_WEIGHTS.map((value) => ({
            value,
            label: t(`template.free.weight.${value}`),
            disabled: value === 'heavy' && style.font === 'serif',
          }))}
          onChange={(weight) => set({ weight })}
        />
      </div>
      <div className="kator-template-composer__field">
        <span className="kator-template-composer__label">{t('template.free.align')}</span>
        <Segmented
          ariaLabel={t('template.free.align')}
          value={style.align}
          disabled={disabled}
          options={FREE_TITLE_ALIGNS.map((value) => ({
            value,
            label: t(`template.free.align.${value}`),
          }))}
          onChange={(align) => set({ align })}
        />
      </div>
      {range('size', 0.5)}
      {range('x', 1)}
      {range('y', 1)}
      <ColorSwatches
        label={t('captions.colorLabel')}
        ariaLabel={t('template.free.colorAria')}
        customLabel={t('template.free.customColor')}
        value={style.color}
        disabled={disabled}
        onChange={(color) => set({ color })}
      />
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={more}
        onClick={() => setMore(!more)}
      >
        {t('template.free.more')}
      </Button>
      {more ? (
        <>
          {range('letterSpacing', 1)}
          {range('lineHeight', 5)}
          <SwitchField
            label={t('template.free.shadow')}
            checked={style.shadow}
            disabled={disabled}
            onChange={(shadow) => set({ shadow })}
          />
        </>
      ) : null}
    </>
  );
}
