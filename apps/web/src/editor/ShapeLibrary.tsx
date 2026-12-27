import { DRAWN_SHAPES, type DrawnShapeKind } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { ArrowUpRightIcon, CircleIcon, LineIcon, RectangleIcon } from '../ui/icons.js';
import { Button, EmptyState } from '../ui/primitives.js';

export const SHAPE_ICONS = {
  rectangle: RectangleIcon,
  ellipse: CircleIcon,
  line: LineIcon,
  arrow: ArrowUpRightIcon,
} as const satisfies Record<DrawnShapeKind, unknown>;

/** Boxes, circles, lines and arrows, to put at the playhead. */
export function ShapeLibrary({
  query,
  onAdd,
}: {
  readonly query: string;
  /** Absent while edits cannot be sent. */
  readonly onAdd?: ((kind: DrawnShapeKind) => void) | undefined;
}) {
  const { t } = useI18n();
  const wanted = query.trim().toLowerCase();
  const shown = DRAWN_SHAPES.map((kind) => ({
    kind,
    name: t(`shape.${kind}`),
    about: t(`shape.about.${kind}`),
  })).filter(({ name, about }) => `${name} ${about}`.toLowerCase().includes(wanted));
  if (!shown.length) {
    return (
      <EmptyState title={t('shape.noMatches')} description={t('media.noMatchesQuery', { query })} />
    );
  }
  return (
    <div className="kator-transitions">
      <p className="kator-inspector-hint">{t('shape.libraryHint')}</p>
      <ul className="kator-sounds__list" aria-label={t('assets.category.shapes')}>
        {shown.map(({ kind, name, about }) => {
          const Icon = SHAPE_ICONS[kind];
          return (
            <li key={kind}>
              <Button
                variant="ghost"
                className="kator-transitions__item kator-shapes__item"
                disabled={!onAdd}
                aria-label={t('sounds.add', { name })}
                title={t('media.insertAtPlayhead')}
                data-agent-confirm={`Adds ${name} to the timeline at the playhead`}
                onClick={() => onAdd?.(kind)}
              >
                <Icon size={20} />
                <span className="kator-transitions__text">
                  <span>{name}</span>
                  <span className="kator-transitions__about">{about}</span>
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
