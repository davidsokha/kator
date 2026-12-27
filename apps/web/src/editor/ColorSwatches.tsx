import { useEffect, useRef } from 'react';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { PlusIcon } from '../ui/icons.js';

const COLORS: readonly { readonly value: string; readonly labelKey: MessageKey }[] = [
  { value: 'FFFFFF', labelKey: 'captions.color.white' },
  { value: 'FFE14D', labelKey: 'captions.color.yellow' },
  { value: '7FE3FF', labelKey: 'captions.color.blue' },
  { value: '9CF28A', labelKey: 'captions.color.green' },
];

export interface ColorSwatchesProps {
  readonly label: string;
  readonly ariaLabel: string;
  /** RRGGBB */
  readonly value: string;
  readonly disabled?: boolean | undefined;
  /** Name of the picker for any other colour; without it only the ready colours are offered. */
  readonly customLabel?: string | undefined;
  readonly onChange: (value: string) => void;
  /**
   * Called for each colour passed over in the picker, for a preview that saves nothing. `onChange`
   * then follows once, when the picker is closed.
   */
  readonly onPreview?: ((value: string) => void) | undefined;
}

/** Text colours that read well over pictures, and optionally any other. */
export function ColorSwatches({
  label,
  ariaLabel,
  value,
  disabled = false,
  customLabel,
  onChange,
  onPreview,
}: ColorSwatchesProps) {
  const { t } = useI18n();
  const pickerRef = useRef<HTMLInputElement>(null);
  const pickedRef = useRef(onChange);
  pickedRef.current = onChange;
  const previews = onPreview !== undefined;
  useEffect(() => {
    const picker = pickerRef.current;
    if (!picker || !previews) return;
    // React calls every `input` event a change; the browser's own `change` comes at the end.
    const pick = () => pickedRef.current(picker.value.slice(1).toUpperCase());
    picker.addEventListener('change', pick);
    return () => picker.removeEventListener('change', pick);
  }, [previews]);
  const current = value.toUpperCase();
  const custom = !COLORS.some((color) => color.value === current);
  return (
    <div className="kator-captions__colors" role="group" aria-label={ariaLabel}>
      <span className="kator-range-field__label">{label}</span>
      {COLORS.map((color) => {
        const colorLabel = t(color.labelKey);
        return (
          <button
            key={color.value}
            type="button"
            className="kator-swatch"
            aria-label={colorLabel}
            title={colorLabel}
            aria-pressed={current === color.value}
            disabled={disabled}
            style={{ backgroundColor: `#${color.value}` }}
            onClick={() => onChange(color.value)}
          />
        );
      })}
      {customLabel ? (
        <label
          className="kator-swatch kator-swatch--custom"
          title={customLabel}
          data-current={custom}
          style={custom ? { backgroundColor: `#${current}` } : undefined}
        >
          {custom ? null : <PlusIcon size={12} />}
          <input
            ref={pickerRef}
            type="color"
            aria-label={customLabel}
            disabled={disabled}
            value={`#${current}`}
            onChange={(event) => (onPreview ?? onChange)(event.target.value.slice(1).toUpperCase())}
          />
        </label>
      ) : null}
    </div>
  );
}
