import {
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { Button as UiButton } from '@ui-sdk/react/button';
import {
  Dialog as UiDialog,
  DialogBackdrop as UiDialogBackdrop,
  DialogContent as UiDialogContent,
  DialogDescription as UiDialogDescription,
  DialogTitle as UiDialogTitle,
} from '@ui-sdk/react/dialog';
import { Input as UiInput } from '@ui-sdk/react/input';
import {
  Menu as UiMenu,
  MenuContent as UiMenuContent,
  MenuContextTrigger as UiMenuContextTrigger,
  MenuItem as UiMenuItem,
  MenuSeparator as UiMenuSeparator,
} from '@ui-sdk/react/menu';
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
import { CheckIcon, ChevronDownIcon, CloseIcon } from './icons.js';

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
  readonly dot?: boolean | undefined;
  readonly dotLabel?: string | undefined;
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
            title={item.label}
            aria-controls={item.panelId}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.dot ? (
              <span className="kator-tab__dot" aria-label={item.dotLabel ?? 'Pending review'} />
            ) : null}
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
          className="kator-number-input__control kator-num"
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

export interface ModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly hideTitle?: boolean | undefined;
  readonly description?: string | undefined;
  readonly size?: 'sm' | 'md' | 'lg' | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
  readonly footer?: ReactNode | undefined;
}

/** A task that takes the whole screen's attention until it is finished or closed. */
export function Modal({
  open,
  onClose,
  title,
  hideTitle = false,
  description,
  size = 'md',
  className,
  children,
  footer,
}: ModalProps) {
  return (
    <UiDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <UiDialogBackdrop className="kator-modal__backdrop" />
      <UiDialogContent
        className={['kator-modal', `kator-modal--${size}`, className].filter(Boolean).join(' ')}
      >
        <header className="kator-modal__header">
          <div className="kator-modal__heading">
            <UiDialogTitle className={hideTitle ? 'kator-sr-only' : 'kator-modal__title'}>
              {title}
            </UiDialogTitle>
            {description ? (
              <UiDialogDescription className="kator-modal__description">
                {description}
              </UiDialogDescription>
            ) : null}
          </div>
          <IconButton
            className="kator-modal__close"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon size={18} />
          </IconButton>
        </header>
        <div className="kator-modal__body">{children}</div>
        {footer ? <footer className="kator-modal__footer">{footer}</footer> : null}
      </UiDialogContent>
    </UiDialog>
  );
}

export interface RangeFieldProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string | undefined;
  readonly disabled?: boolean | undefined;
  /** Called while dragging or typing, for a preview that saves nothing. */
  readonly onChange: (value: number) => void;
  /** Called once when the person lets go. */
  readonly onCommit: (value: number) => void;
}

/**
 * A slider with its number beside it. Dragging only previews; the value is saved once, when the
 * pointer, key or field is released, so one drag is one undo step.
 */
export function RangeField({
  label,
  value,
  min,
  max,
  step,
  unit = '',
  disabled = false,
  onChange,
  onCommit,
}: RangeFieldProps) {
  const pending = useRef<number | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const digits = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
  const commit = () => {
    if (pending.current === null) return;
    const next = pending.current;
    pending.current = null;
    onCommit(next);
  };
  const commitTyped = () => {
    if (typed === null) return;
    const next = Number(typed);
    setTyped(null);
    if (typed.trim() && Number.isFinite(next) && clamp(next) !== value) onCommit(clamp(next));
  };
  return (
    <div className="kator-range-field">
      <span className="kator-range-field__label">{label}</span>
      <input
        type="range"
        className="kator-scrub-slider"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        style={
          {
            '--kator-slider-pct': `${String(((value - min) / (max - min)) * 100)}%`,
          } as CSSProperties
        }
        onChange={(event) => {
          const next = Number(event.target.value);
          pending.current = next;
          onChange(next);
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="kator-field-box">
        <input
          className="kator-num"
          inputMode="decimal"
          aria-label={`${label}, exact value`}
          value={typed ?? value.toFixed(digits)}
          disabled={disabled}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={commitTyped}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commitTyped();
            else if (event.key === 'Escape') setTyped(null);
          }}
        />
        {unit ? <span className="kator-field-box__note">{unit}</span> : null}
      </span>
    </div>
  );
}

export interface NumberFieldProps {
  /** Short name shown inside the field, such as X or W. */
  readonly label: string;
  readonly ariaLabel: string;
  readonly value: number;
  readonly digits?: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly step?: number | undefined;
  readonly unit?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onCommit: (value: number) => void;
}

/** A number with its name inside the field. Arrow keys step it; Enter or leaving it saves. */
export function NumberField({
  label,
  ariaLabel,
  value,
  digits = 0,
  min = -Infinity,
  max = Infinity,
  step = 1,
  unit,
  disabled,
  onCommit,
}: NumberFieldProps) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = value.toFixed(digits);
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const commit = () => {
    if (typed === null) return;
    const next = Number(typed);
    setTyped(null);
    if (typed.trim() && typed !== shown && Number.isFinite(next)) onCommit(clamp(next));
  };
  return (
    <label className="kator-field-box">
      <span className="kator-field-box__note" aria-hidden="true">
        {label}
      </span>
      <input
        className="kator-num"
        inputMode="decimal"
        aria-label={ariaLabel}
        title={ariaLabel}
        value={typed ?? shown}
        disabled={disabled}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
          else if (event.key === 'Escape') setTyped(null);
          else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            const from = Number(typed ?? shown);
            const by = (event.shiftKey ? 10 : 1) * step * (event.key === 'ArrowUp' ? 1 : -1);
            if (Number.isFinite(from)) setTyped(clamp(from + by).toFixed(digits));
          }
        }}
      />
      {unit ? <span className="kator-field-box__note">{unit}</span> : null}
    </label>
  );
}

export interface SwitchFieldProps {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean | undefined;
  readonly onChange: (checked: boolean) => void;
}

export function CheckField({ label, checked, disabled, onChange }: SwitchFieldProps) {
  return (
    <label className="kator-check-field">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

export interface SegmentedProps<T extends string> {
  readonly ariaLabel: string;
  readonly value: T | null;
  readonly options: readonly (SelectOption<T> & { readonly icon?: ReactNode })[];
  readonly disabled?: boolean | undefined;
  readonly onChange: (value: T) => void;
}

/** Two to four choices shown at once; the pressed one is current. */
export function Segmented<T extends string>({
  ariaLabel,
  value,
  options,
  disabled,
  onChange,
}: SegmentedProps<T>) {
  return (
    <div className="kator-segmented" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export type ContextMenuEntry =
  | {
      readonly type?: 'item' | undefined;
      readonly id: string;
      readonly label: string;
      readonly shortcut?: string | undefined;
      readonly icon?: ReactNode | undefined;
      readonly tone?: 'default' | 'danger' | undefined;
      readonly disabled?: boolean | undefined;
      readonly onSelect: () => void;
    }
  | {
      readonly type: 'separator';
      readonly id: string;
    };

export interface ContextMenuGroupProps<TPayload> {
  readonly items: (payload: TPayload | null) => readonly ContextMenuEntry[];
  readonly children: ReactNode;
}

/**
 * Shared payload-driven context menu for a region or list of targets.
 * One Menu instance handles any number of nested ContextMenuTrigger targets.
 */
export function ContextMenuGroup<TPayload>({ items, children }: ContextMenuGroupProps<TPayload>) {
  const [payload, setPayload] = useState<TPayload | null>(null);
  // Opening draws the items again, so they match the moment the menu opens even when the owner
  // has not redrawn, such as after the playhead moved.
  const [, setOpened] = useState(0);
  const resolved = items(payload);

  return (
    <UiMenu
      onOpenChange={(open) => {
        if (open) setOpened((count) => count + 1);
      }}
      onPayloadChange={(next) => {
        setPayload((next as TPayload | undefined) ?? null);
      }}
    >
      {children}
      <UiMenuContent className="kator-select-menu kator-context-menu">
        {resolved.map((entry) => {
          if (entry.type === 'separator') {
            return <UiMenuSeparator key={entry.id} className="kator-menu-separator" />;
          }
          return (
            <UiMenuItem
              key={entry.id}
              value={entry.id}
              label={entry.label}
              disabled={entry.disabled ?? false}
              className={[
                'kator-menu-item',
                entry.tone === 'danger' ? 'kator-menu-item--danger' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onSelect={entry.onSelect}
            >
              <span className="kator-menu-item__label">{entry.label}</span>
              {entry.shortcut ? (
                <span className="kator-menu-shortcut" aria-hidden="true">
                  {entry.shortcut}
                </span>
              ) : null}
            </UiMenuItem>
          );
        })}
      </UiMenuContent>
    </UiMenu>
  );
}

export interface ContextMenuTriggerProps<TPayload> {
  readonly payload: TPayload;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly tabIndex?: number | undefined;
  readonly onContextMenu?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
  readonly children: ReactNode;
}

/** Marks an element or region as a right-click / Shift+F10 context-menu target. */
export function ContextMenuTrigger<TPayload>({
  payload,
  disabled,
  className,
  style,
  tabIndex,
  onContextMenu,
  children,
}: ContextMenuTriggerProps<TPayload>) {
  return (
    <UiMenuContextTrigger
      payload={payload}
      disabled={disabled ?? false}
      className={['kator-context-trigger', className].filter(Boolean).join(' ')}
      {...(style === undefined ? {} : { style })}
      {...(tabIndex === undefined ? {} : { tabIndex })}
      {...(onContextMenu === undefined ? {} : { onContextMenu })}
    >
      {children}
    </UiMenuContextTrigger>
  );
}
