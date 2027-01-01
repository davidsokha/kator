import {
  FREE_TITLE_FONTS,
  FREE_TITLE_WEIGHTS,
  freeTitleWeights,
  nearestFreeTitleWeight,
  type FreeTitleProps,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { Segmented } from '../ui/primitives.js';

type FontChoice = Pick<FreeTitleProps, 'font' | 'weight'>;

/** The font and weight of a title, or of the letters a clip is seen through. */
export function FontFields({
  font,
  weight,
  disabled = false,
  onChange,
}: FontChoice & {
  readonly disabled?: boolean | undefined;
  readonly onChange: (choice: FontChoice) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <div className="kator-template-composer__field">
        <span className="kator-template-composer__label">{t('template.free.font')}</span>
        <Segmented
          ariaLabel={t('template.free.font')}
          value={font}
          disabled={disabled}
          options={FREE_TITLE_FONTS.map((value) => ({
            value,
            label: t(`template.free.font.${value}`),
          }))}
          onChange={(next) =>
            onChange({ font: next, weight: nearestFreeTitleWeight(next, weight) })
          }
        />
      </div>
      <div className="kator-template-composer__field">
        <span className="kator-template-composer__label">{t('template.free.weight')}</span>
        <Segmented
          ariaLabel={t('template.free.weight')}
          value={weight}
          disabled={disabled}
          options={FREE_TITLE_WEIGHTS.map((value) => ({
            value,
            label: t(`template.free.weight.${value}`),
            disabled: !freeTitleWeights(font).includes(value),
          }))}
          onChange={(next) => onChange({ font, weight: next })}
        />
      </div>
    </>
  );
}
