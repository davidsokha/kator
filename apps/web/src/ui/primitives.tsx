import {
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { Button as UiButton } from '@ui-sdk/react/button';
import { Input as UiInput } from '@ui-sdk/react/input';
import {
  NumberInput as UiNumberInput,
  NumberInputControl as UiNumberInputControl,
  NumberInputDecrement as UiNumberInputDecrement,
  NumberInputGroup as UiNumberInputGroup,
  NumberInputIncrement as UiNumberInputIncrement,
} from '@ui-sdk/react/number-input';
import {
  Resizable as UiResizable,
  ResizableHandle as UiResizableHandle,
  ResizablePanel as UiResizablePanel,
  type ResizableSize,
} from '@ui-sdk/react/resizable';
import {
  Select as UiSelect,
  SelectContent as UiSelectContent,
  SelectItem as UiSelectItem,
  SelectItemIndicator as UiSelectItemIndicator,
  SelectTrigger as UiSelectTrigger,
  SelectValue as UiSelectValue,
} from '@ui-sdk/react/select';
import { Tabs as UiTabs, TabsList as UiTabsList, TabsTab as UiTabsTab } from '@ui-sdk/react/tabs';
import { Toggle as UiToggle } from '@ui-sdk/react/toggle';
import { CheckIcon, ChevronDownIcon } from './icons.js';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
}

export function Button({
  variant = 'secondary',
  size = 'sm',
  type = 'button',
  className,
  children,
  disabled,
  style,
  onClick,
  ...rest
}: ButtonProps) {
  const classes = ['kator-btn', `kator-btn--${variant}`, `kator-btn--${size}`, className]
    .filter(Boolean)
    .join(' ');
  return (
    <UiButton
      type={type}
      className={classes}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(style !== undefined ? { style } : {})}
      {...(onClick ? { onClick: (event) => onClick(event as MouseEvent<HTMLButtonElement>) } : {})}
      {...rest}
    >
      {children}
    </UiButton>
  );
}

export interface IconButtonProps extends Omit<ButtonProps, 'aria-label' | 'title'> {
  readonly 'aria-label': string;
  readonly title: string;
}

export function IconButton({
  variant = 'ghost',
  size = 'sm',
  className,
  children,
  ...rest
}: IconButtonProps) {
  const classes = ['kator-btn--icon', className].filter(Boolean).join(' ');
  return (
    <Button variant={variant} size={size} className={classes} {...rest}>
      {children}
    </Button>
  );
}

export interface ToggleButtonProps extends Omit<ButtonProps, 'aria-pressed'> {
  readonly pressed: boolean;
  readonly onPressedChange?: ((pressed: boolean) => void) | undefined;
}

export function ToggleButton({
  pressed,
  onPressedChange,
  variant = 'secondary',
  size = 'sm',
  className,
  children,
  disabled,
  style,
  onClick,
  value: _value,
  defaultValue: _defaultValue,
  type: _type,
  onChange: _onChange,
  onSelect: _onSelect,
  ...rest
}: ToggleButtonProps) {
  const classes = ['kator-btn', `kator-btn--${variant}`, `kator-btn--${size}`, className]
    .filter(Boolean)
    .join(' ');
  return (
    <UiToggle
      pressed={pressed}
      className={classes}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(style !== undefined ? { style } : {})}
      {...(onClick ? { onClick } : {})}
      onPressedChange={(nextPressed, details) => {
        onPressedChange?.(nextPressed);
        if (details.source === 'agent' && !onPressedChange) {
          onClick?.({} as MouseEvent<HTMLButtonElement>);
        }
      }}
      {...rest}
    >
      {children}
    </UiToggle>
  );
}

export interface TabItem<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly panelId: string;
  readonly icon?: ReactNode | undefined;
}

export interface TabsProps<T extends string = string> {
  readonly items: readonly TabItem<T>[];
  readonly activeId: T;
  readonly onSelect: (id: T) => void;
  readonly ariaLabel: string;
}

export function Tabs<T extends string>({ items, activeId, onSelect, ariaLabel }: TabsProps<T>) {
  return (
    <UiTabs
      value={activeId}
      onValueChange={(nextValue) => {
        if (nextValue) {
          onSelect(nextValue as T);
        }
      }}
    >
      <UiTabsList className="kator-tabs" aria-label={ariaLabel}>
        {items.map((item) => (
          <UiTabsTab
            key={item.id}
            id={`tab-${item.id}`}
            value={item.id}
            className="kator-tab"
            aria-controls={item.panelId}
          >
            {item.icon}
            <span>{item.label}</span>
          </UiTabsTab>
        ))}
      </UiTabsList>
    </UiTabs>
  );
}

export interface PanelHeaderProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: ReactNode;
  readonly actions?: ReactNode;
}

/** Consistent header bar shared across workspace regions. */
export function PanelHeader({ title, subtitle, badge, actions }: PanelHeaderProps) {
  return (
    <div className="kator-panel-header">
      <div className="kator-panel-header__meta">
        <h2 className="kator-panel-header__title">{title}</h2>
        {subtitle ? <span className="kator-panel-header__subtitle">{subtitle}</span> : null}
        {badge}
      </div>
      {actions ? <div className="kator-panel-header__actions">{actions}</div> : null}
    </div>
  );
}

export interface SplitHandleProps {
  readonly orientation: 'vertical' | 'horizontal';
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly invertDrag?: boolean;
  readonly onResize: (nextValue: number) => void;
}

function clampResize(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Pointer- and keyboard-accessible separator for resizing workspace panels. */
export function SplitHandle({
  orientation,
  label,
  value,
  min,
  max,
  step = 16,
  invertDrag = false,
  onResize,
}: SplitHandleProps) {
  const dragStateRef = useRef<{ startCoord: number; startValue: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const coord = orientation === 'vertical' ? event.clientX : event.clientY;
    dragStateRef.current = { startCoord: coord, startValue: value };
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragStateRef.current;
    if (!drag) return;
    const coord = orientation === 'vertical' ? event.clientX : event.clientY;
    const rawDelta = coord - drag.startCoord;
    const delta = invertDrag ? -rawDelta : rawDelta;
    onResize(clampResize(drag.startValue + delta, min, max));
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!dragStateRef.current) return;
    dragStateRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const direction = invertDrag ? -1 : 1;
    let next: number | null = null;
    if (orientation === 'vertical') {
      if (event.key === 'ArrowRight') next = value + step * direction;
      if (event.key === 'ArrowLeft') next = value - step * direction;
    } else {
      if (event.key === 'ArrowDown') next = value + step * direction;
      if (event.key === 'ArrowUp') next = value - step * direction;
    }
    if (event.key === 'Home') next = min;
    if (event.key === 'End') next = max;
    if (next === null) return;
    event.preventDefault();
    onResize(clampResize(next, min, max));
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      data-dragging={dragging ? 'true' : undefined}
      className={`kator-split-handle kator-split-handle--${orientation}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
    />
  );
}

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export interface StatusBadgeProps {
  readonly tone?: StatusTone;
  readonly label: string;
  readonly icon?: ReactNode | undefined;
}

/** Semantic status indicator combining text label, optional icon glyph, and tonal surface. */
export function StatusBadge({ tone = 'neutral', label, icon }: StatusBadgeProps) {
  const toneClass = tone === 'neutral' ? '' : `kator-badge--${tone}`;
  return (
    <span className={`kator-badge ${toneClass}`.trim()}>
      {icon ?? null}
      <span>{label}</span>
    </span>
  );
}

export interface EmptyStateProps {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}

/** Honest empty/disconnected/no-match state block with optional recovery action. */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="kator-empty-state">
      <h3 className="kator-empty-state__title">{title}</h3>
      <p className="kator-empty-state__description">{description}</p>
      {action}
    </div>
  );
}

export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

export interface SelectProps<T extends string = string> {
  readonly id?: string | undefined;
  readonly ariaLabel: string;
  readonly value: T;
  readonly options: readonly SelectOption<T>[];
  readonly onChange: (value: T) => void;
  readonly size?: 'sm' | 'md' | undefined;
  readonly placement?: 'bottom' | 'top' | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
}

export function Select<T extends string>({
  id,
  ariaLabel,
  value,
  options,
  onChange,
  size = 'md',
  placement = 'bottom',
  disabled = false,
  className,
}: SelectProps<T>) {
  const items = options.map((opt) => ({ value: opt.value, label: opt.label }));

  return (
    <div className={['kator-select-root', className].filter(Boolean).join(' ')}>
      <UiSelect<T>
        value={value}
        items={items}
        disabled={disabled}
        onValueChange={(nextValue) => {
          if (nextValue !== null) {
            onChange(nextValue);
          }
        }}
      >
        <UiSelectTrigger
          id={id}
          aria-label={ariaLabel}
          className={`kator-select-trigger kator-select-trigger--${size}`}
        >
          <UiSelectValue className="kator-select-trigger__label" />
          <ChevronDownIcon size={12} className="kator-select-trigger__chevron" />
        </UiSelectTrigger>

        <UiSelectContent
          side={placement}
          sideOffset={4}
          align="start"
          className="kator-select-menu"
        >
          {options.map((option) => (
            <UiSelectItem
              key={option.value}
              value={option.value}
              label={option.label}
              className="kator-select-option"
            >
              <span className="kator-select-option__check" aria-hidden="true">
                <UiSelectItemIndicator>
                  <CheckIcon size={12} />
                </UiSelectItemIndicator>
              </span>
              <span className="kator-select-option__label">{option.label}</span>
            </UiSelectItem>
          ))}
        </UiSelectContent>
      </UiSelect>
    </div>
  );
}

export interface InputProps {
  readonly id?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string | undefined;
  readonly type?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly className?: string | undefined;
}

export function Input({
  id,
  ariaLabel,
  value,
  onValueChange,
  placeholder,
  type,
  disabled,
  readOnly,
  className,
}: InputProps) {
  return (
    <UiInput
      value={value}
      onValueChange={(nextValue) => onValueChange(nextValue)}
      className={['kator-input', className].filter(Boolean).join(' ')}
      {...(id !== undefined ? { id } : {})}
      {...(ariaLabel !== undefined ? { 'aria-label': ariaLabel } : {})}
      {...(placeholder !== undefined ? { placeholder } : {})}
      {...(type !== undefined ? { type } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(readOnly !== undefined ? { readOnly } : {})}
    />
  );
}

export interface NumberInputProps {
  readonly ariaLabel: string;
  readonly value: number;
  readonly onValueChange?: ((value: number) => void) | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly step?: number | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly unit?: string | undefined;
  readonly className?: string | undefined;
}

export function NumberInput({
  ariaLabel,
  value,
  onValueChange,
  min,
  max,
  step = 0.1,
  disabled,
  readOnly,
  unit,
  className,
}: NumberInputProps) {
  return (
    <UiNumberInput
      value={value}
      step={step}
      className={['kator-number-input-root', className].filter(Boolean).join(' ')}
      {...(onValueChange
        ? {
            onValueChange: (next) => {
              if (next !== null && Number.isFinite(next)) {
                onValueChange(next);
              }
            },
          }
        : {})}
      {...(min !== undefined ? { min } : {})}
      {...(max !== undefined ? { max } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(readOnly !== undefined ? { readOnly } : {})}
    >
      <UiNumberInputGroup className="kator-number-input">
        <UiNumberInputControl
          aria-label={ariaLabel}
          className="kator-number-input__control kator-mono"
        />
        {unit ? <span className="kator-number-input__unit">{unit}</span> : null}
        {!readOnly ? (
          <>
            <UiNumberInputDecrement
              aria-label={`Decrease ${ariaLabel}`}
              className="kator-number-input__step"
            >
              -
            </UiNumberInputDecrement>
            <UiNumberInputIncrement
              aria-label={`Increase ${ariaLabel}`}
              className="kator-number-input__step"
            >
              +
            </UiNumberInputIncrement>
          </>
        ) : null}
      </UiNumberInputGroup>
    </UiNumberInput>
  );
}

export interface ResizableGroupProps {
  readonly orientation?: 'horizontal' | 'vertical' | undefined;
  readonly autoSaveId?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function ResizableGroup({
  orientation,
  autoSaveId,
  ariaLabel,
  className,
  children,
}: ResizableGroupProps) {
  return (
    <UiResizable
      {...(orientation !== undefined ? { orientation } : {})}
      {...(autoSaveId !== undefined ? { autoSaveId } : {})}
      {...(ariaLabel !== undefined ? { 'aria-label': ariaLabel } : {})}
      {...(className !== undefined ? { className } : {})}
    >
      {children}
    </UiResizable>
  );
}

export interface ResizablePaneProps {
  readonly id?: string | undefined;
  readonly defaultSize?: ResizableSize | undefined;
  readonly minSize?: ResizableSize | undefined;
  readonly maxSize?: ResizableSize | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function ResizablePane({
  id,
  defaultSize,
  minSize,
  maxSize,
  className,
  children,
}: ResizablePaneProps) {
  return (
    <UiResizablePanel
      {...(id !== undefined ? { id } : {})}
      {...(defaultSize !== undefined ? { defaultSize } : {})}
      {...(minSize !== undefined ? { minSize } : {})}
      {...(maxSize !== undefined ? { maxSize } : {})}
      {...(className !== undefined ? { className } : {})}
    >
      {children}
    </UiResizablePanel>
  );
}

export interface ResizableDividerProps {
  readonly orientation: 'vertical' | 'horizontal';
  readonly label: string;
  readonly className?: string | undefined;
}

export function ResizableDivider({ orientation, label, className }: ResizableDividerProps) {
  const classes = ['kator-split-handle', `kator-split-handle--${orientation}`, className]
    .filter(Boolean)
    .join(' ');
  return <UiResizableHandle aria-label={label} className={classes} />;
}
