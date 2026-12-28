import { memo, useMemo } from 'react';
import {
  DRAWN_SHAPE_DEFAULTS,
  drawnShapeKeys,
  layoutTemplate,
  normalizeTemplateProps,
  type AssetRegistryEntry,
  type DrawnShapeKind,
  type ShapeContours,
  type TitleTemplateId,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { AudioWaveformIcon } from '../ui/icons.js';
import { conciseVoiceTag, voiceOfEntry } from './asset-browser.js';

const STAGE = { width: 320, height: 180 } as const;

const contoursPath = (contours: ShapeContours) =>
  contours
    .map((points) => `M${points.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L')}Z`)
    .join('');

function CaptionThumb({
  nativeId,
  variant,
}: {
  readonly nativeId: string;
  readonly variant: 'card' | 'preview';
}) {
  const { locale } = useI18n();
  const isPreview = variant === 'preview';
  const isHook = nativeId === 'glow_hook';
  const showSpeaker = nativeId === 'amber_pill' && isPreview;
  const setupLine = locale === 'km' ? 'ពេលនេះយើង' : 'Now we';
  const heroLine =
    locale === 'km'
      ? isPreview
        ? 'កាត់តវីដេអូបានលឿន'
        : 'សួស្តី'
      : isPreview
        ? 'Cut clean reels'
        : 'Caption';

  return (
    <div
      className={`kator-asset-thumb__caption kator-asset-thumb__caption--${variant}`}
      data-preset={nativeId}
      aria-hidden="true"
    >
      {showSpeaker ? <span className="kator-asset-thumb__caption-speaker">SPEAKER</span> : null}
      <span className="kator-asset-thumb__caption-pill" data-preset={nativeId}>
        {isHook ? (
          <span className="kator-asset-thumb__caption-stack">
            <span className="kator-asset-thumb__caption-setup">{setupLine}</span>
            <span className="kator-asset-thumb__caption-hero">{heroLine}</span>
          </span>
        ) : (
          <span>{heroLine}</span>
        )}
      </span>
    </div>
  );
}

function TitleThumb({
  templateId,
  variant,
}: {
  readonly templateId: TitleTemplateId;
  readonly variant: 'card' | 'preview';
}) {
  const { locale } = useI18n();
  const layout = useMemo(() => {
    if (templateId === 'free_text') return null;
    try {
      const props =
        templateId === 'editorial_title'
          ? { text: 'Kator', subtitle: 'Cut. Join. Create.' }
          : templateId === 'lower_third'
            ? { text: 'Sothea', subtitle: 'Editor' }
            : { text: 'Note', anchor: 'top_right' };
      return layoutTemplate(templateId, normalizeTemplateProps(templateId, 1, props), STAGE);
    } catch {
      return null;
    }
  }, [templateId]);

  if (templateId === 'free_text') {
    const label = locale === 'km' ? (variant === 'preview' ? 'ចំណងជើងខ្មែរ' : 'ខ្មែរ') : 'Title';
    return (
      <div
        className={`kator-asset-thumb__freetext kator-asset-thumb__freetext--${variant}`}
        aria-hidden="true"
      >
        <span className="kator-asset-thumb__freetext-word">{label}</span>
        {variant === 'preview' ? (
          <span className="kator-asset-thumb__freetext-sub">Inter · Noto Sans Khmer</span>
        ) : null}
      </div>
    );
  }

  if (!layout) return null;

  const isCard = variant === 'card';
  const primaryBox = layout.boxes[0];

  // Keep layoutTemplate() coordinates and palette authoritative, while sizing card text
  // large enough to stay legible at ~110×62 px with consistent 16 px stage margins.
  if (templateId === 'editorial_title' && primaryBox) {
    const cx = STAGE.width / 2;
    const bandH = isCard ? Math.max(primaryBox.h, 76) : Math.max(primaryBox.h, 66);
    const bandY = primaryBox.y + primaryBox.h / 2 - bandH / 2;
    return (
      <svg
        className="kator-asset-thumb__svg"
        viewBox={`0 0 ${String(STAGE.width)} ${String(STAGE.height)}`}
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        <rect
          x={16}
          y={bandY}
          width={STAGE.width - 32}
          height={bandH}
          rx={4}
          fill={`#${primaryBox.color}`}
          opacity={primaryBox.opacity}
        />
        <text
          x={cx}
          y={bandY + bandH * 0.5}
          fill="var(--kator-chalk)"
          fontSize={isCard ? 36 : 30}
          fontWeight={600}
          textAnchor="middle"
          fontFamily="var(--kator-font-sans)"
        >
          Title
        </text>
        <text
          x={cx}
          y={bandY + bandH * 0.8}
          fill="var(--kator-text-muted)"
          fontSize={isCard ? 18 : 15}
          fontWeight={400}
          textAnchor="middle"
          fontFamily="var(--kator-font-sans)"
        >
          Cut. Join. Create.
        </text>
      </svg>
    );
  }

  if (templateId === 'lower_third' && primaryBox) {
    const plateH = isCard ? Math.max(primaryBox.h, 60) : Math.max(primaryBox.h, 52);
    const plateW = isCard ? Math.max(primaryBox.w, 176) : Math.max(primaryBox.w, 160);
    const plateX = 16;
    const plateY = STAGE.height - 16 - plateH;
    return (
      <svg
        className="kator-asset-thumb__svg"
        viewBox={`0 0 ${String(STAGE.width)} ${String(STAGE.height)}`}
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        <rect
          x={plateX}
          y={plateY}
          width={plateW}
          height={plateH}
          rx={4}
          fill={`#${primaryBox.color}`}
          opacity={primaryBox.opacity}
        />
        <text
          x={plateX + 14}
          y={plateY + plateH * 0.46}
          fill="var(--kator-chalk)"
          fontSize={isCard ? 26 : 22}
          fontWeight={600}
          textAnchor="start"
          fontFamily="var(--kator-font-sans)"
        >
          Sothea
        </text>
        <text
          x={plateX + 14}
          y={plateY + plateH * 0.8}
          fill="var(--kator-text-muted)"
          fontSize={isCard ? 17 : 14}
          fontWeight={400}
          textAnchor="start"
          fontFamily="var(--kator-font-sans)"
        >
          Editor
        </text>
      </svg>
    );
  }

  if (templateId === 'callout' && primaryBox) {
    const badgeW = isCard ? Math.max(primaryBox.w, 112) : Math.max(primaryBox.w, 98);
    const badgeH = isCard ? Math.max(primaryBox.h, 48) : Math.max(primaryBox.h, 42);
    const badgeX = STAGE.width - 16 - badgeW;
    const badgeY = 16;
    return (
      <svg
        className="kator-asset-thumb__svg"
        viewBox={`0 0 ${String(STAGE.width)} ${String(STAGE.height)}`}
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        <rect
          x={badgeX}
          y={badgeY}
          width={badgeW}
          height={badgeH}
          rx={4}
          fill={`#${primaryBox.color}`}
          opacity={primaryBox.opacity}
        />
        <text
          x={badgeX + badgeW / 2}
          y={badgeY + badgeH * 0.65}
          fill="var(--kator-chalk)"
          fontSize={isCard ? 24 : 21}
          fontWeight={600}
          textAnchor="middle"
          fontFamily="var(--kator-font-sans)"
        >
          Note
        </text>
      </svg>
    );
  }

  return (
    <svg
      className="kator-asset-thumb__svg"
      viewBox={`0 0 ${String(STAGE.width)} ${String(STAGE.height)}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      {layout.boxes.map((box, index) => (
        <rect
          key={index}
          x={box.x}
          y={box.y}
          width={box.w}
          height={box.h}
          fill={`#${box.color}`}
          opacity={box.opacity}
        />
      ))}
      {layout.lines.map((line, index) => (
        <text
          key={index}
          x={line.x}
          y={line.baseline}
          fill={`#${line.color}`}
          fontSize={line.size}
          fontWeight={index === 0 ? 600 : 400}
          textAnchor={line.align === 'center' ? 'middle' : 'start'}
          fontFamily="var(--kator-font-sans)"
        >
          {line.text}
        </text>
      ))}
    </svg>
  );
}

function ShapeThumb({ kind }: { readonly kind: DrawnShapeKind }) {
  const layout = useMemo(() => {
    try {
      const defaults = DRAWN_SHAPE_DEFAULTS[kind];
      const props = Object.fromEntries(drawnShapeKeys(kind).map((key) => [key, defaults[key]]));
      return layoutTemplate('shape', normalizeTemplateProps('shape', 1, props), STAGE).shape;
    } catch {
      return null;
    }
  }, [kind]);

  if (!layout) return null;

  return (
    <svg
      className="kator-asset-thumb__svg"
      viewBox={`0 0 ${String(STAGE.width)} ${String(STAGE.height)}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      {layout.parts.map(({ color, contours, opacity }, index) => (
        <path
          key={index}
          d={contoursPath(contours)}
          fill={color.toUpperCase() === 'FFFFFF' ? 'var(--kator-text-primary)' : `#${color}`}
          opacity={opacity}
        />
      ))}
    </svg>
  );
}

function TransitionThumb({ nativeId }: { readonly nativeId: string }) {
  return (
    <svg
      className="kator-asset-thumb__svg kator-asset-thumb__transition"
      viewBox="0 0 160 90"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <rect x="8" y="8" width="144" height="74" rx="6" className="kator-asset-tx__frame" />
      {nativeId === 'dissolve' ? (
        <>
          <rect x="18" y="18" width="76" height="54" rx="4" className="kator-asset-tx__a" />
          <rect
            x="66"
            y="18"
            width="76"
            height="54"
            rx="4"
            className="kator-asset-tx__b"
            opacity="0.72"
          />
          <text x="38" y="50" className="kator-asset-tx__label">
            A
          </text>
          <text x="112" y="50" className="kator-asset-tx__label kator-asset-tx__label--b">
            B
          </text>
        </>
      ) : nativeId === 'fade_black' ? (
        <>
          <rect x="18" y="18" width="44" height="54" rx="4" className="kator-asset-tx__a" />
          <rect x="64" y="18" width="32" height="54" rx="2" className="kator-asset-tx__dark" />
          <rect x="98" y="18" width="44" height="54" rx="4" className="kator-asset-tx__b" />
          <text x="40" y="50" className="kator-asset-tx__label">
            A
          </text>
          <text x="120" y="50" className="kator-asset-tx__label kator-asset-tx__label--b">
            B
          </text>
        </>
      ) : nativeId === 'slide' ? (
        <>
          <rect x="18" y="18" width="124" height="54" rx="4" className="kator-asset-tx__a" />
          <rect x="74" y="18" width="68" height="54" rx="4" className="kator-asset-tx__b" />
          <path d="M58 45 H70 M65 39 L71 45 L65 51" className="kator-asset-tx__edge" />
          <text x="42" y="50" className="kator-asset-tx__label">
            A
          </text>
          <text x="108" y="50" className="kator-asset-tx__label kator-asset-tx__label--b">
            B
          </text>
        </>
      ) : nativeId === 'push' ? (
        <>
          <rect x="18" y="18" width="58" height="54" rx="4" className="kator-asset-tx__a" />
          <rect x="84" y="18" width="58" height="54" rx="4" className="kator-asset-tx__b" />
          <path d="M84 45 H68 M73 39 L67 45 L73 51" className="kator-asset-tx__edge" />
          <text x="44" y="50" className="kator-asset-tx__label">
            A
          </text>
          <text x="114" y="50" className="kator-asset-tx__label kator-asset-tx__label--b">
            B
          </text>
        </>
      ) : nativeId === 'wipe' ? (
        <>
          <rect x="18" y="18" width="124" height="54" rx="4" className="kator-asset-tx__a" />
          <rect x="80" y="18" width="62" height="54" rx="4" className="kator-asset-tx__b" />
          <line x1="80" y1="14" x2="80" y2="76" className="kator-asset-tx__edge" />
          <text x="48" y="50" className="kator-asset-tx__label">
            A
          </text>
          <text x="111" y="50" className="kator-asset-tx__label kator-asset-tx__label--b">
            B
          </text>
        </>
      ) : nativeId === 'circle' ? (
        <>
          <rect x="18" y="18" width="124" height="54" rx="4" className="kator-asset-tx__a" />
          <circle cx="80" cy="45" r="24" className="kator-asset-tx__b" />
          <circle cx="80" cy="45" r="24" className="kator-asset-tx__ring" />
          <text x="80" y="50" className="kator-asset-tx__label kator-asset-tx__label--b">
            B
          </text>
        </>
      ) : (
        <>
          <rect x="18" y="18" width="124" height="54" rx="4" className="kator-asset-tx__a" />
          <rect x="38" y="26" width="84" height="38" rx="4" className="kator-asset-tx__ring" />
          <rect x="56" y="34" width="48" height="22" rx="3" className="kator-asset-tx__b" />
          <text x="80" y="49" className="kator-asset-tx__label kator-asset-tx__label--b">
            B
          </text>
        </>
      )}
    </svg>
  );
}

function SoundThumb({
  entry,
  variant,
}: {
  readonly entry: AssetRegistryEntry;
  readonly variant: 'card' | 'preview';
}) {
  const { t } = useI18n();
  const groupLabel = entry.group ? entry.group : null;
  return (
    <div
      className={`kator-asset-thumb__sound kator-asset-thumb__sound--${variant}`}
      data-sound-group={entry.group}
      aria-hidden="true"
    >
      <AudioWaveformIcon
        size={variant === 'preview' ? 22 : 18}
        className="kator-asset-thumb__sound-icon"
      />
      {variant === 'preview' && entry.durationSeconds !== undefined ? (
        <span className="kator-num kator-asset-thumb__sound-meta">
          {t('sounds.seconds', { count: entry.durationSeconds.toFixed(1) })}
          {groupLabel ? ` · ${groupLabel}` : ''}
        </span>
      ) : groupLabel ? (
        <span className="kator-asset-thumb__sound-group">{groupLabel}</span>
      ) : null}
    </div>
  );
}

function VoiceThumb({
  entry,
  variant,
}: {
  readonly entry: AssetRegistryEntry;
  readonly variant: 'card' | 'preview';
}) {
  const meta = voiceOfEntry(entry);
  return (
    <div
      className={`kator-asset-thumb__voice kator-asset-thumb__voice--${variant}`}
      data-voice-gender={meta?.gender}
      aria-hidden="true"
    >
      <span className="kator-asset-thumb__voice-glyph">{meta?.language === 'en' ? 'A' : 'ក'}</span>
      {meta ? (
        <span className="kator-asset-thumb__voice-meta">
          {variant === 'preview' ? meta.style : conciseVoiceTag(meta)}
        </span>
      ) : null}
    </div>
  );
}

export const AssetThumbnail = memo(function AssetThumbnail({
  entry,
  variant = 'card',
}: {
  readonly entry: AssetRegistryEntry;
  readonly variant?: 'card' | 'preview';
}) {
  return (
    <div
      className={`kator-asset-thumb kator-asset-thumb--${entry.category} kator-asset-thumb--${variant}`}
      data-asset-category={entry.category}
      aria-hidden="true"
    >
      {entry.category === 'captions' ? (
        <CaptionThumb nativeId={entry.nativeId} variant={variant} />
      ) : entry.category === 'titles' ? (
        <TitleThumb templateId={entry.nativeId as TitleTemplateId} variant={variant} />
      ) : entry.category === 'shapes' ? (
        <ShapeThumb kind={entry.nativeId as DrawnShapeKind} />
      ) : entry.category === 'transitions' ? (
        <TransitionThumb nativeId={entry.nativeId} />
      ) : entry.category === 'sounds' ? (
        <SoundThumb entry={entry} variant={variant} />
      ) : (
        <VoiceThumb entry={entry} variant={variant} />
      )}
    </div>
  );
});
