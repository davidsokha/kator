import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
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
  MenuTrigger as UiMenuTrigger,
} from '@ui-sdk/react/menu';
import {
  NumberInput as UiNumberInput,
  NumberInputControl as UiNumberInputControl,
  NumberInputDecrement as UiNumberInputDecrement,
  NumberInputGroup as UiNumberInputGroup,
  NumberInputIncrement as UiNumberInputIncrement,
} from '@ui-sdk/react/number-input';
import {
  createResizableController,
  type ResizableController,
  Resizable as UiResizable,
  ResizableHandle as UiResizableHandle,
  ResizablePanel as UiResizablePanel,
  type ResizableSize,
} from '@ui-sdk/react/resizable';

export { createResizableController, type ResizableController };
import {
  Select as UiSelect,
  SelectContent as UiSelectContent,
  SelectItem as UiSelectItem,
  SelectItemIndicator as UiSelectItemIndicator,
  SelectTrigger as UiSelectTrigger,
  SelectValue as UiSelectValue,
} from '@ui-sdk/react/select';
import { Tabs as UiTabs, TabsList as UiTabsList, TabsTab as UiTabsTab } from '@ui-sdk/react/tabs';
import { Switch as UiSwitch, SwitchThumb as UiSwitchThumb } from '@ui-sdk/react/switch';
import {
  Field as UiField,
  FieldDescription as UiFieldDescription,
  FieldLabel as UiFieldLabel,
} from '@ui-sdk/react/field';
import { Toggle as UiToggle } from '@ui-sdk/react/toggle';
import {
  Tooltip as UiTooltip,
  TooltipContent as UiTooltipContent,
  TooltipTrigger as UiTooltipTrigger,
} from '@ui-sdk/react/tooltip';
import { useI18n } from '../i18n/index.js';
import { CheckIcon, ChevronDownIcon, CloseIcon, MinusIcon, PlusIcon, SearchIcon } from './icons.js';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'export';
export type ButtonSize = 'sm' | 'md' | 'lg';
export type ControlSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly focusableWhenDisabled?: boolean | undefined;
  readonly 'data-agent-confirm'?: string | undefined;
}

export function buttonClassName(
  variant: ButtonVariant = 'secondary',
  size: ButtonSize = 'sm',
  className?: string,
): string {
  return ['kator-btn', `kator-btn--${variant}`, `kator-btn--${size}`, className]
    .filter(Boolean)
    .join(' ');
}

export function Button({
  variant = 'secondary',
  size = 'sm',
  type = 'button',
  className,
  children,
  disabled,
  focusableWhenDisabled,
  style,
  onClick,
  ...rest
}: ButtonProps) {
  const classes = buttonClassName(variant, size, className);
  return (
    <UiButton
      type={type}
      className={classes}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(focusableWhenDisabled !== undefined ? { focusableWhenDisabled } : {})}
      {...(style !== undefined ? { style } : {})}
      {...(onClick ? { onClick: (event) => onClick(event as MouseEvent<HTMLButtonElement>) } : {})}
      {...rest}
    >
      {children}
    </UiButton>
  );
}

export interface LinkButtonProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
}

/** Link styled identically to canonical Button variants (e.g. completed Export Download CTA). */
export function LinkButton({
  variant = 'secondary',
  size = 'md',
  className,
  children,
  ...rest
}: LinkButtonProps) {
  return (
    <a className={buttonClassName(variant, size, className)} {...rest}>
      {children}
    </a>
  );
}

export interface IconButtonProps extends Omit<ButtonProps, 'aria-label' | 'title'> {
  readonly 'aria-label': string;
  readonly title?: string | undefined;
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
  focusableWhenDisabled,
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
      {...(focusableWhenDisabled !== undefined ? { focusableWhenDisabled } : {})}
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

export type TabsVariant = 'underline' | 'segmented' | 'bar';

export interface TabsProps<T extends string = string> {
  readonly items: readonly TabItem<T>[];
  readonly activeId: T;
  readonly onSelect: (id: T) => void;
  readonly ariaLabel: string;
  readonly variant?: TabsVariant | undefined;
  readonly className?: string | undefined;
}

export function Tabs<T extends string>({
  items,
  activeId,
  onSelect,
  ariaLabel,
  variant = 'underline',
  className,
}: TabsProps<T>) {
  const { t } = useI18n();
  const variantClass = variant === 'underline' ? '' : `kator-tabs--${variant}`;
  return (
    <UiTabs
      value={activeId}
      onValueChange={(nextValue) => {
        if (nextValue) {
          onSelect(nextValue as T);
        }
      }}
    >
      <UiTabsList
        className={['kator-tabs', variantClass, className].filter(Boolean).join(' ')}
        aria-label={ariaLabel}
      >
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
              <span
                className="kator-tab__dot"
                aria-label={item.dotLabel ?? t('common.pendingReview')}
              />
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
export type ChipVariant = 'bold' | 'subtle' | 'caption';
export type ChipTone = StatusTone | 'soft' | 'gray' | 'overlay';

export function chipClassName(
  variant: ChipVariant = 'bold',
  tone: ChipTone = 'neutral',
  className?: string,
): string {
  return [
    'kator-chip',
    `kator-chip--${variant}`,
    tone === 'neutral' ? '' : `kator-chip--${tone}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');
}

export interface ChipProps extends HTMLAttributes<HTMLSpanElement> {
  readonly variant?: ChipVariant | undefined;
  readonly tone?: ChipTone | undefined;
  readonly icon?: ReactNode | undefined;
  readonly children: ReactNode;
}

/** Compact label, value, or tag chip sharing the badge palette and radius. */
export function Chip({
  variant = 'bold',
  tone = 'neutral',
  icon,
  className,
  children,
  ...rest
}: ChipProps) {
  return (
    <span className={chipClassName(variant, tone, className)} {...rest}>
      {icon ?? null}
      {children}
    </span>
  );
}

export interface ChipButtonProps extends Omit<
  ToggleButtonProps,
  'variant' | 'size' | 'pressed' | 'onPressedChange'
> {
  readonly pressed: boolean;
  readonly onPressedChange?: ((pressed: boolean) => void) | undefined;
  readonly tone?: ChipTone | undefined;
}

/** Interactive filter chip built on the shared toggle primitive. */
export function ChipButton({
  pressed,
  onPressedChange,
  tone = 'neutral',
  className,
  children,
  disabled,
  focusableWhenDisabled,
  style,
  onClick,
  value: _value,
  defaultValue: _defaultValue,
  type: _type,
  onChange: _onChange,
  onSelect: _onSelect,
  ...rest
}: ChipButtonProps) {
  const classes = [
    'kator-chip',
    'kator-chip--bold',
    'kator-chip--button',
    tone === 'neutral' ? '' : `kator-chip--${tone}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <UiToggle
      pressed={pressed}
      className={classes}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(focusableWhenDisabled !== undefined ? { focusableWhenDisabled } : {})}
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

export interface StatusBadgeProps {
  readonly tone?: StatusTone;
  readonly label: string;
  readonly icon?: ReactNode | undefined;
  readonly variant?: ChipVariant | undefined;
  readonly className?: string | undefined;
}

/** Semantic status indicator combining text label, optional icon glyph, and tonal surface. */
export function StatusBadge({
  tone = 'neutral',
  label,
  icon,
  variant = 'bold',
  className,
}: StatusBadgeProps) {
  return (
    <Chip
      variant={variant}
      tone={tone}
      icon={icon}
      className={['kator-badge', className].filter(Boolean).join(' ')}
    >
      {label}
    </Chip>
  );
}

export interface EmptyStateProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly action?: ReactNode;
}

/** Honest empty/disconnected/no-match state block with optional recovery action. */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="kator-empty-state">
      <h3 className="kator-empty-state__title">{title}</h3>
      {description ? <p className="kator-empty-state__description">{description}</p> : null}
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
  readonly icon?: ReactNode | undefined;
  readonly size?: ControlSize | undefined;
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
  icon,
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
          {icon ? (
            <span className="kator-select-trigger__icon" aria-hidden="true">
              {icon}
            </span>
          ) : null}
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
  readonly ariaDescribedBy?: string | undefined;
  readonly invalid?: boolean | undefined;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string | undefined;
  readonly type?: string | undefined;
  readonly size?: ControlSize | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly className?: string | undefined;
}

export function Input({
  id,
  ariaLabel,
  ariaDescribedBy,
  invalid,
  value,
  onValueChange,
  placeholder,
  type,
  size = 'sm',
  disabled,
  readOnly,
  autoFocus,
  className,
}: InputProps) {
  return (
    <UiInput
      value={value}
      onValueChange={(nextValue) => onValueChange(nextValue)}
      className={['kator-input', `kator-input--${size}`, className].filter(Boolean).join(' ')}
      {...(id !== undefined ? { id } : {})}
      {...(ariaLabel !== undefined ? { 'aria-label': ariaLabel } : {})}
      {...(ariaDescribedBy !== undefined ? { 'aria-describedby': ariaDescribedBy } : {})}
      {...(invalid ? { 'aria-invalid': true } : {})}
      {...(placeholder !== undefined ? { placeholder } : {})}
      {...(type !== undefined ? { type } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(readOnly !== undefined ? { readOnly } : {})}
      {...(autoFocus ? { autoFocus: true } : {})}
    />
  );
}

export interface SearchFieldProps {
  readonly id?: string | undefined;
  readonly ariaLabel: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string | undefined;
  readonly size?: ControlSize | undefined;
  readonly clearLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
}

/** Shared search input with leading lens icon and optional clear button. */
export function SearchField({
  id,
  ariaLabel,
  value,
  onValueChange,
  placeholder,
  size = 'sm',
  clearLabel,
  disabled,
  className,
}: SearchFieldProps) {
  const { t } = useI18n();
  const resolvedPlaceholder = placeholder ?? t('common.searchEllipsis');
  const resolvedClearLabel = clearLabel ?? t('common.clearSearch');
  const showClear = value.length > 0 && !disabled;
  return (
    <div
      className={['kator-search-field', `kator-search-field--${size}`, className]
        .filter(Boolean)
        .join(' ')}
    >
      <span className="kator-search-field__icon" aria-hidden="true">
        <SearchIcon size={16} />
      </span>
      <Input
        id={id}
        type="search"
        ariaLabel={ariaLabel}
        value={value}
        placeholder={resolvedPlaceholder}
        size={size}
        disabled={disabled}
        onValueChange={onValueChange}
        className={[
          'kator-search-field__input',
          showClear ? 'kator-search-field__input--clearable' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      />
      {showClear ? (
        <IconButton
          size="sm"
          aria-label={resolvedClearLabel}
          title={resolvedClearLabel}
          className="kator-search-field__clear"
          onClick={() => onValueChange('')}
        >
          <CloseIcon size={12} />
        </IconButton>
      ) : null}
    </div>
  );
}

export interface NumberInputProps {
  readonly ariaLabel: string;
  readonly value: number;
  readonly onValueChange?: ((value: number) => void) | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly step?: number | undefined;
  readonly size?: 'sm' | 'md' | undefined;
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
  size = 'sm',
  disabled,
  readOnly,
  unit,
  className,
}: NumberInputProps) {
  const { t } = useI18n();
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
      <UiNumberInputGroup className={`kator-number-input kator-number-input--${size}`}>
        <UiNumberInputControl
          aria-label={ariaLabel}
          className="kator-number-input__control kator-num"
        />
        {unit ? <span className="kator-number-input__unit">{unit}</span> : null}
        {!readOnly ? (
          <>
            <UiNumberInputDecrement
              aria-label={t('common.decreaseValue', { label: ariaLabel })}
              className="kator-number-input__step"
            >
              <MinusIcon size={12} />
            </UiNumberInputDecrement>
            <UiNumberInputIncrement
              aria-label={t('common.increaseValue', { label: ariaLabel })}
              className="kator-number-input__step"
            >
              <PlusIcon size={12} />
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
  readonly controller?: ResizableController | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function ResizableGroup({
  orientation,
  autoSaveId,
  controller,
  ariaLabel,
  className,
  children,
}: ResizableGroupProps) {
  return (
    <UiResizable
      {...(orientation !== undefined ? { orientation } : {})}
      {...(autoSaveId !== undefined ? { autoSaveId } : {})}
      {...(controller !== undefined ? { controller } : {})}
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
  /** Selector of the control that gets the focus; the first one by default. */
  readonly initialFocus?: string | undefined;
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
  initialFocus,
  children,
  footer,
}: ModalProps) {
  const { t } = useI18n();
  // Native modal inertness blocks even the exposed frameless window controls.
  const hasTitlebar =
    typeof document !== 'undefined' && !!document.querySelector('.kator-editor-header--desktop');
  return (
    <UiDialog
      open={open}
      modal={hasTitlebar ? 'trap-focus' : true}
      closeOnOutsidePress={!hasTitlebar}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {/* Stop pointerdown bubbling so enclosing UiResizable handles do not capture modal clicks. */}
      <UiDialogBackdrop
        className="kator-modal__backdrop"
        onClick={hasTitlebar ? onClose : undefined}
        onPointerDown={(event) => event.stopPropagation()}
      />
      <UiDialogContent
        className={['kator-modal', `kator-modal--${size}`, className].filter(Boolean).join(' ')}
        onPointerDown={(event) => event.stopPropagation()}
        {...(initialFocus ? { initialFocus } : {})}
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
            aria-label={t('common.close')}
            title={t('common.closeEsc')}
            onClick={onClose}
          >
            <CloseIcon size={16} />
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
  /** Show tick marks along the track and snap typed/dragged values to step increments. */
  readonly showTicks?: boolean | undefined;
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
  showTicks = false,
  onChange,
  onCommit,
}: RangeFieldProps) {
  const { t } = useI18n();
  const pending = useRef<number | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const digits = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
  const snap = (next: number) => {
    const clamped = clamp(next);
    if (!showTicks || step <= 0) return clamped;
    const snapped = min + Math.round((clamped - min) / step) * step;
    return Number(clamp(snapped).toFixed(digits));
  };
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
    if (typed.trim() && Number.isFinite(next)) {
      const target = snap(next);
      if (target !== value) onCommit(target);
    }
  };
  const tickValues =
    showTicks && max > min && step > 0 && Math.floor((max - min) / step) <= 20
      ? Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, index) =>
          Number((min + index * step).toFixed(digits)),
        )
      : [];
  const pct = max > min ? ((clamp(value) - min) / (max - min)) * 100 : 0;
  const slider = (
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
          '--kator-slider-pct': `${String(pct)}%`,
        } as CSSProperties
      }
      onChange={(event) => {
        const next = snap(Number(event.target.value));
        pending.current = next;
        onChange(next);
      }}
      onPointerUp={commit}
      onKeyUp={commit}
      onBlur={commit}
    />
  );
  return (
    <div className="kator-range-field">
      <span className="kator-range-field__label">{label}</span>
      {tickValues.length > 0 ? (
        <div className="kator-range-field__slider-wrap">
          <div className="kator-range-field__ticks" aria-hidden="true">
            {tickValues.map((tick) => (
              <span
                key={tick}
                className="kator-range-field__tick"
                data-active={tick <= value || undefined}
                style={{ left: `${String(((tick - min) / (max - min)) * 100)}%` }}
              />
            ))}
          </div>
          {slider}
        </div>
      ) : (
        slider
      )}
      <span className="kator-field-box">
        <input
          className="kator-num"
          inputMode="decimal"
          aria-label={t('common.exactValue', { label })}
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
  readonly ariaDescribedBy?: string | undefined;
  readonly invalid?: boolean | undefined;
  readonly inputMode?: 'decimal' | 'numeric' | undefined;
  readonly value: number;
  readonly digits?: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly step?: number | undefined;
  readonly unit?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onChange?: ((value: number) => void) | undefined;
  readonly onCommit: (value: number) => void;
}

/** A number with its name inside the field. Drag the label, use Arrow keys, or type to change. */
export function NumberField({
  label,
  ariaLabel,
  ariaDescribedBy,
  invalid,
  inputMode = 'decimal',
  value,
  digits = 0,
  min = -Infinity,
  max = Infinity,
  step = 1,
  unit,
  disabled,
  onChange,
  onCommit,
}: NumberFieldProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const shown = value.toFixed(digits);
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const commit = () => {
    if (typed === null) return;
    const next = Number(typed);
    setTyped(null);
    if (typed.trim() && typed !== shown && Number.isFinite(next)) onCommit(clamp(next));
  };
  const startScrub = (event: PointerEvent<HTMLSpanElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const parsed = Number(typed ?? shown);
    const startVal = Number.isFinite(parsed) ? parsed : value;
    let moved = false;
    let latest = startVal;
    const onMove = (moveEvent: globalThis.PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!moved && Math.abs(dx) < 2) return;
      moved = true;
      const multiplier = moveEvent.shiftKey ? 10 : moveEvent.altKey ? 0.1 : 1;
      const next = Number(clamp(startVal + Math.round(dx / 2) * step * multiplier).toFixed(digits));
      if (next !== latest) {
        latest = next;
        setTyped(next.toFixed(digits));
        onChange?.(next);
      }
    };
    const onEnd = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onEnd);
      target.removeEventListener('pointercancel', onEnd);
      if (target.hasPointerCapture?.(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
      if (moved) {
        setTyped(null);
        if (latest !== value) onCommit(latest);
      } else {
        inputRef.current?.focus();
      }
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onEnd);
    target.addEventListener('pointercancel', onEnd);
  };
  return (
    <label className="kator-field-box">
      <span
        className="kator-field-box__note kator-field-box__scrub"
        aria-hidden="true"
        onPointerDown={startScrub}
      >
        {label}
      </span>
      <input
        ref={inputRef}
        className="kator-num"
        inputMode={inputMode}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={invalid || undefined}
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

export interface FieldProps {
  readonly label?: string | undefined;
  readonly hint?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/** A form row: a quiet label above its control, with an optional hint below. */
export function Field({ label, hint, className, children }: FieldProps) {
  return (
    <div className={['kator-field', className].filter(Boolean).join(' ')}>
      {label ? <span className="kator-field__label">{label}</span> : null}
      {children}
      {hint ? <p className="kator-field__hint">{hint}</p> : null}
    </div>
  );
}

export interface SwitchFieldProps {
  readonly label: string;
  /** Keeps the label for screen readers only, when the row already shows what the switch is for. */
  readonly hideLabel?: boolean | undefined;
  /** Explains the setting under its label; the switch then sits at the end of the row. */
  readonly description?: string | undefined;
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

/** Accessible on/off switch backed by @ui-sdk/react Switch. */
export function SwitchField({
  label,
  hideLabel,
  description,
  checked,
  disabled,
  onChange,
}: SwitchFieldProps) {
  if (description !== undefined) {
    return (
      <UiField className="kator-switch-field kator-switch-field--row">
        <span className="kator-switch-field__copy">
          <UiFieldLabel className="kator-switch-field__label">{label}</UiFieldLabel>
          <UiFieldDescription className="kator-switch-field__description">
            {description}
          </UiFieldDescription>
        </span>
        <UiSwitch
          className="kator-switch"
          checked={checked}
          {...(disabled !== undefined ? { disabled } : {})}
          onCheckedChange={(nextChecked) => onChange(nextChecked)}
        >
          <UiSwitchThumb className="kator-switch__thumb" />
        </UiSwitch>
      </UiField>
    );
  }
  return (
    <label className="kator-switch-field">
      <UiSwitch
        className="kator-switch"
        checked={checked}
        {...(disabled !== undefined ? { disabled } : {})}
        onCheckedChange={(nextChecked) => onChange(nextChecked)}
      >
        <UiSwitchThumb className="kator-switch__thumb" />
      </UiSwitch>
      <span className={hideLabel ? 'kator-sr-only' : undefined}>{label}</span>
    </label>
  );
}

export interface SegmentedProps<T extends string> {
  readonly ariaLabel: string;
  readonly value: T | null;
  readonly options: readonly (SelectOption<T> & {
    readonly icon?: ReactNode | undefined;
    readonly ariaLabel?: string | undefined;
    readonly title?: string | undefined;
    readonly disabled?: boolean | undefined;
  })[];
  readonly size?: ControlSize | undefined;
  readonly fit?: 'stretch' | 'content' | undefined;
  readonly disabled?: boolean | undefined;
  readonly onChange: (value: T) => void;
}

/** Two to four choices shown at once; the pressed one is current. */
export function Segmented<T extends string>({
  ariaLabel,
  value,
  options,
  size = 'sm',
  fit = 'stretch',
  disabled,
  onChange,
}: SegmentedProps<T>) {
  return (
    <div
      className={[
        'kator-segmented',
        size !== 'sm' ? `kator-segmented--${size}` : '',
        fit === 'content' ? 'kator-segmented--content' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={option.icon && !option.label ? 'kator-segmented__icon-btn' : undefined}
          aria-label={option.ariaLabel}
          title={option.title}
          aria-pressed={option.value === value}
          disabled={disabled || option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label ? (
            <span className="kator-segmented__label" data-label={option.label}>
              {option.label}
            </span>
          ) : null}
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
      /** What choosing it changes for good; agents need approval first. */
      readonly agentConfirm?: string | undefined;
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

function renderMenuEntries(entries: readonly ContextMenuEntry[]) {
  return entries.map((entry) => {
    if (entry.type === 'separator') {
      return <UiMenuSeparator key={entry.id} className="kator-menu-separator" />;
    }
    return (
      <UiMenuItem
        key={entry.id}
        value={entry.id}
        label={entry.label}
        disabled={entry.disabled ?? false}
        className={['kator-menu-item', entry.tone === 'danger' ? 'kator-menu-item--danger' : '']
          .filter(Boolean)
          .join(' ')}
        onSelect={entry.onSelect}
        {...(entry.agentConfirm ? { 'data-agent-confirm': entry.agentConfirm } : {})}
      >
        {entry.icon ? (
          <span className="kator-menu-item__icon" aria-hidden="true">
            {entry.icon}
          </span>
        ) : null}
        <span className="kator-menu-item__label">{entry.label}</span>
        {entry.shortcut ? (
          <span className="kator-menu-shortcut" aria-hidden="true">
            {entry.shortcut}
          </span>
        ) : null}
      </UiMenuItem>
    );
  });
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
        {renderMenuEntries(resolved)}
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

export interface DropdownMenuProps {
  readonly triggerLabel: ReactNode;
  readonly ariaLabel: string;
  readonly title?: string | undefined;
  readonly items: readonly ContextMenuEntry[];
  readonly variant?: ButtonVariant | undefined;
  readonly size?: ButtonSize | undefined;
  readonly side?: 'top' | 'bottom' | undefined;
  readonly align?: 'start' | 'end' | undefined;
  readonly sideOffset?: number | undefined;
  readonly disabled?: boolean | undefined;
  readonly triggerClassName?: string | undefined;
}

/** Shared button-triggered dropdown menu built on @ui-sdk/react/menu. */
export function DropdownMenu({
  triggerLabel,
  ariaLabel,
  title,
  items,
  variant = 'ghost',
  size = 'sm',
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  disabled = false,
  triggerClassName,
}: DropdownMenuProps) {
  return (
    <UiMenu>
      <UiMenuTrigger
        className={['kator-btn', `kator-btn--${variant}`, `kator-btn--${size}`, triggerClassName]
          .filter(Boolean)
          .join(' ')}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
      >
        {triggerLabel}
      </UiMenuTrigger>
      <UiMenuContent
        side={side}
        align={align}
        sideOffset={sideOffset}
        className="kator-select-menu"
      >
        {renderMenuEntries(items)}
      </UiMenuContent>
    </UiMenu>
  );
}

export interface PopoverProps {
  readonly id?: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly triggerLabel: ReactNode;
  readonly triggerAriaLabel?: string | undefined;
  readonly triggerTitle?: string | undefined;
  readonly triggerVariant?: ButtonVariant | undefined;
  readonly triggerSize?: ButtonSize | undefined;
  readonly triggerClassName?: string | undefined;
  readonly triggerDisabled?: boolean | undefined;
  readonly onTriggerClick?: (() => void) | undefined;
  readonly openOnHover?: boolean | undefined;
  readonly ariaLabel: string;
  readonly width?: number | undefined;
  readonly side?: 'top' | 'bottom' | undefined;
  readonly align?: 'start' | 'center' | 'end' | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/**
 * Anchored floating panel portaled to document.body to escape overflow-clipped workspace panes,
 * with scoped focus entry/return, Escape arbitration above nested Select menus, and ancestor
 * resize/scroll repositioning.
 */
export function Popover({
  id,
  open,
  onOpenChange,
  triggerLabel,
  triggerAriaLabel,
  triggerTitle,
  triggerVariant = 'ghost',
  triggerSize = 'sm',
  triggerClassName,
  triggerDisabled = false,
  onTriggerClick,
  openOnHover = false,
  ariaLabel,
  width = 280,
  side = 'top',
  align = 'start',
  className,
  children,
}: PopoverProps) {
  const generatedId = useId();
  const popoverId = id ?? generatedId;
  const anchorRef = useRef<HTMLSpanElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const cancelHoverClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleHoverClose = () => {
    cancelHoverClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onOpenChange(false);
    }, 140);
  };

  useEffect(() => cancelHoverClose, []);
  const wasOpenRef = useRef(false);
  const outsidePointerCloseRef = useRef(false);
  const selectOpenAtEscapeRef = useRef(false);
  const [floatingStyle, setFloatingStyle] = useState<CSSProperties>({ left: '8px', bottom: '8px' });

  useLayoutEffect(() => {
    if (!open) return;
    let rafId = 0;
    const applyStyle = (next: CSSProperties) => {
      setFloatingStyle((prev) =>
        prev.width === next.width &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.bottom === next.bottom &&
        prev.maxHeight === next.maxHeight
          ? prev
          : next,
      );
    };
    function updatePosition() {
      const anchor = anchorRef.current;
      const trigger = align === 'end' ? anchor?.querySelector('button') : anchor;
      const rect = trigger?.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const rawLeft =
        align === 'end'
          ? rect.right - width
          : align === 'center'
            ? rect.left + rect.width / 2 - width / 2
            : rect.left;
      const left = Math.min(Math.max(8, rawLeft), Math.max(8, vw - width - 8));
      const preferTop =
        side === 'top'
          ? rect.top >= (align === 'end' ? 154 : 280) || rect.top >= vh - rect.bottom
          : rect.bottom + 280 > vh;
      if (preferTop) {
        const bottom = Math.min(
          Math.max(8, vh - rect.top + (align === 'end' ? 4 : 6)),
          Math.max(8, vh - 16),
        );
        applyStyle({
          width: `${width}px`,
          left: `${left}px`,
          bottom: `${bottom}px`,
          maxHeight: `${Math.max(140, rect.top - 14)}px`,
        });
      } else {
        const top = Math.max(8, rect.bottom + 6);
        applyStyle({
          width: `${width}px`,
          left: `${left}px`,
          top: `${top}px`,
          maxHeight: `${Math.max(140, vh - top - 8)}px`,
        });
      }
    }
    const scheduleUpdate = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        updatePosition();
      });
    };
    updatePosition();
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('scroll', scheduleUpdate, { passive: true, capture: true });
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleUpdate) : null;
    if (observer && anchorRef.current) {
      const trigger = anchorRef.current.querySelector('button');
      if (trigger) observer.observe(trigger);
      let node: HTMLElement | null = anchorRef.current;
      while (node && node !== document.body) {
        observer.observe(node);
        node = node.parentElement;
      }
    }
    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('scroll', scheduleUpdate, { capture: true });
      observer?.disconnect();
    };
  }, [align, open, side, width]);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (openOnHover) return;
    if (!wasOpen && open) {
      outsidePointerCloseRef.current = false;
      const firstControl = contentRef.current?.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      firstControl?.focus();
    } else if (wasOpen && !open) {
      const suppressFocusRestore = outsidePointerCloseRef.current;
      outsidePointerCloseRef.current = false;
      if (!suppressFocusRestore) {
        const triggerBtn = anchorRef.current?.querySelector<HTMLButtonElement>('button');
        if (triggerBtn?.isConnected) triggerBtn.focus();
      }
    }
  }, [open, openOnHover]);

  useEffect(() => {
    if (!open) return;
    const nestedPopovers = () =>
      [...(contentRef.current?.querySelectorAll('[aria-expanded="true"][aria-controls]') ?? [])]
        .map((trigger) => document.getElementById(trigger.getAttribute('aria-controls')!))
        .filter((nested) => nested !== null)
        .filter((nested) => nested.classList.contains('kator-popover'));
    function handlePointerDown(event: globalThis.PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (contentRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.kator-select-menu')) return;
      // A popover opened from this one is part of it, though it is elsewhere in the page.
      if (nestedPopovers().some((nested) => nested.contains(target))) return;
      outsidePointerCloseRef.current = true;
      onOpenChange(false);
    }
    function handleEscapeCapture(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;
      selectOpenAtEscapeRef.current = Boolean(
        document.querySelector('.kator-select-menu[data-open]'),
      );
      // Dismiss the nested popup before the dialog handles Escape.
      if (contentRef.current?.closest('.kator-modal') && !selectOpenAtEscapeRef.current) {
        handleKeyDown(event);
      }
    }
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;
      // Escape closes one popover at a time, the innermost first.
      if (nestedPopovers().length > 0) return;
      const selectHandled = selectOpenAtEscapeRef.current;
      selectOpenAtEscapeRef.current = false;
      if (
        selectHandled ||
        event.defaultPrevented ||
        document.querySelector('.kator-select-menu[data-open]')
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      outsidePointerCloseRef.current = false;
      onOpenChange(false);
    }
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleEscapeCapture, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      selectOpenAtEscapeRef.current = false;
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleEscapeCapture, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onOpenChange, open]);

  const handleBlur = (nextTarget: EventTarget | null) => {
    if (!openOnHover) return;
    const node = nextTarget instanceof Node ? nextTarget : null;
    if (node && (anchorRef.current?.contains(node) || contentRef.current?.contains(node))) {
      return;
    }
    scheduleHoverClose();
  };

  return (
    <span
      ref={anchorRef}
      className="kator-popover-anchor"
      onPointerEnter={
        openOnHover
          ? () => {
              if (triggerDisabled) return;
              cancelHoverClose();
              onOpenChange(true);
            }
          : undefined
      }
      onPointerLeave={openOnHover ? scheduleHoverClose : undefined}
      onFocus={
        openOnHover
          ? (event) => {
              if (triggerDisabled) return;
              if (!(event.target instanceof Element) || !event.target.matches(':focus-visible')) {
                return;
              }
              cancelHoverClose();
              onOpenChange(true);
            }
          : undefined
      }
      onBlur={openOnHover ? (event) => handleBlur(event.relatedTarget) : undefined}
    >
      <Button
        size={triggerSize}
        variant={triggerVariant}
        className={triggerClassName}
        aria-label={triggerAriaLabel}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        title={triggerTitle}
        disabled={triggerDisabled}
        onClick={() => (onTriggerClick ? onTriggerClick() : onOpenChange(!open))}
      >
        {triggerLabel}
      </Button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              id={popoverId}
              ref={contentRef}
              className={['kator-popover', className].filter(Boolean).join(' ')}
              role="dialog"
              aria-label={ariaLabel}
              style={floatingStyle}
              onPointerEnter={openOnHover ? cancelHoverClose : undefined}
              onPointerLeave={openOnHover ? scheduleHoverClose : undefined}
              onBlur={openOnHover ? (event) => handleBlur(event.relatedTarget) : undefined}
            >
              {children}
            </div>,
            // A body portal sits below the dialog's top layer, outside its focus scope.
            anchorRef.current?.closest('.kator-modal') ?? document.body,
          )
        : null}
    </span>
  );
}

export interface SectionProps {
  readonly title: string;
  readonly actions?: ReactNode | undefined;
  readonly open?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/** Shared collapsible panel section with accessible heading toggle. */
export function Section({
  title,
  actions,
  open: controlledOpen,
  defaultOpen = true,
  onOpenChange,
  className,
  children,
}: SectionProps) {
  const bodyId = useId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;

  const toggle = () => {
    const next = !open;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  return (
    <section className={['kator-section', className].filter(Boolean).join(' ')} aria-label={title}>
      <div className="kator-section__header">
        <button
          type="button"
          className="kator-section__toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
        >
          <ChevronDownIcon size={12} className="kator-section__chevron" />
          <span>{title}</span>
        </button>
        {open ? actions : null}
      </div>
      <div id={bodyId} className="kator-section__body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

export interface InlineErrorProps {
  readonly id?: string | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/** Form or control validation error message. */
export function InlineError({ id, className, children }: InlineErrorProps) {
  return (
    <p id={id} className={['kator-inline-error', className].filter(Boolean).join(' ')} role="alert">
      {children}
    </p>
  );
}

export interface NoticeProps {
  readonly tone?: StatusTone | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/** Non-modal status notice banner for forms and panels. */
export function Notice({ tone = 'info', className, children }: NoticeProps) {
  const toneClass = tone === 'neutral' ? '' : `kator-notice--${tone}`;
  return (
    <div className={['kator-notice', toneClass, className].filter(Boolean).join(' ')} role="status">
      {children}
    </div>
  );
}

export interface ProgressProps {
  readonly ariaLabel: string;
  readonly label?: string | undefined;
  /** Progress percentage 0..100, or null/undefined for indeterminate activity. */
  readonly value?: number | null | undefined;
  readonly className?: string | undefined;
}

/** Determinate or indeterminate progress bar backed by real job progress. */
export function Progress({ ariaLabel, label, value, className }: ProgressProps) {
  const indeterminate = value === null || value === undefined || !Number.isFinite(value);
  const clamped = indeterminate ? undefined : Math.min(100, Math.max(0, Math.round(value)));
  return (
    <div className={['kator-progress', className].filter(Boolean).join(' ')}>
      {label || clamped !== undefined ? (
        <div className="kator-progress__head">
          <span>{label ?? ariaLabel}</span>
          {clamped !== undefined ? <span className="kator-num">{clamped}%</span> : null}
        </div>
      ) : null}
      <div
        className="kator-progress__track"
        role="progressbar"
        aria-label={ariaLabel}
        aria-valuemin={indeterminate ? undefined : 0}
        aria-valuemax={indeterminate ? undefined : 100}
        aria-valuenow={clamped}
      >
        <div
          className={[
            'kator-progress__fill',
            indeterminate ? 'kator-progress__fill--indeterminate' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={clamped !== undefined ? { width: `${clamped}%` } : undefined}
        />
      </div>
    </div>
  );
}

export interface TooltipProps {
  readonly content: ReactNode;
  readonly side?: 'top' | 'bottom' | 'left' | 'right' | undefined;
  readonly align?: 'start' | 'center' | 'end' | undefined;
  readonly delay?: number | undefined;
  readonly disabled?: boolean | undefined;
  readonly type?: 'label' | 'description' | undefined;
  readonly children: ReactElement;
}

/** Hover and focus tooltip built on @ui-sdk/react/tooltip with top-layer placement. */
export function Tooltip({
  content,
  side = 'top',
  align = 'center',
  delay = 250,
  disabled,
  type,
  children,
}: TooltipProps) {
  return (
    <UiTooltip
      delay={delay}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(type !== undefined ? { type } : {})}
    >
      <UiTooltipTrigger render={children} />
      <UiTooltipContent
        className="kator-tooltip"
        side={side}
        align={align}
        sideOffset={6}
        collisionPadding={8}
      >
        {content}
      </UiTooltipContent>
    </UiTooltip>
  );
}
