import {
  useRef,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
}

/** Shared accessible button primitive using Kator semantic tokens. */
export function Button({
  variant = 'secondary',
  size = 'sm',
  type = 'button',
  className,
  children,
  ...rest
}: ButtonProps) {
  const classes = ['kator-btn', `kator-btn--${variant}`, `kator-btn--${size}`, className]
    .filter(Boolean)
    .join(' ');
  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonProps, 'aria-label' | 'title'> {
  readonly 'aria-label': string;
  readonly title: string;
}

/** Icon-only control that enforces an accessible name and tooltip. */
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
}

/** Stateful toggle button exposing aria-pressed for assistive technology. */
export function ToggleButton({
  pressed,
  variant = 'secondary',
  size = 'sm',
  ...rest
}: ToggleButtonProps) {
  return <Button variant={variant} size={size} aria-pressed={pressed} {...rest} />;
}

export interface TabItem<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly panelId: string;
}

export interface TabsProps<T extends string = string> {
  readonly items: readonly TabItem<T>[];
  readonly activeId: T;
  readonly onSelect: (id: T) => void;
  readonly ariaLabel: string;
}

/** Accessible WAI-ARIA tablist supporting Left/Right/Home/End keyboard navigation. */
export function Tabs<T extends string>({ items, activeId, onSelect, ariaLabel }: TabsProps<T>) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function handleKeyDown(index: number, event: KeyboardEvent<HTMLButtonElement>) {
    if (items.length === 0) return;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % items.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + items.length) % items.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = items.length - 1;
    }

    if (nextIndex === null) return;
    const nextItem = items[nextIndex];
    if (!nextItem) return;
    event.preventDefault();
    onSelect(nextItem.id);
    buttonRefs.current[nextIndex]?.focus();
  }

  return (
    <div className="kator-tabs" role="tablist" aria-label={ariaLabel}>
      {items.map((item, index) => {
        const selected = item.id === activeId;
        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            id={`tab-${item.id}`}
            type="button"
            role="tab"
            className="kator-tab"
            aria-selected={selected}
            aria-controls={item.panelId}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(item.id)}
            onKeyDown={(event) => handleKeyDown(index, event)}
          >
            {item.label}
          </button>
        );
      })}
    </div>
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

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    const coord = orientation === 'vertical' ? event.clientX : event.clientY;
    dragStateRef.current = { startCoord: coord, startValue: value };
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
}

/** Semantic status indicator combining text label, dot glyph, and tonal surface. */
export function StatusBadge({ tone = 'neutral', label }: StatusBadgeProps) {
  const toneClass = tone === 'neutral' ? '' : `kator-badge--${tone}`;
  return (
    <span className={`kator-badge ${toneClass}`.trim()}>
      <span className="kator-badge__dot" aria-hidden="true" />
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
