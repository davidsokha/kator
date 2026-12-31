import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  FREE_TITLE_DEFAULTS,
  MAX_FREE_TITLE_CHARS,
  TITLE_PACK_DEFAULTS,
  TITLE_PACK_IDS,
  freeTitleTextProblem,
  isTitlePackId,
  templateFontCovers,
  templateMotionsFor,
  type FreeTitleProps,
  type TemplateMotion,
  type TitlePackId,
  type TitlePackTone,
  type TitleTemplateId,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import {
  Button,
  Input,
  NumberInput,
  Segmented,
  Select,
  SwitchField,
  type SelectOption,
} from '../ui/primitives.js';
import { planApplyTemplate, type EditPlan, type PlannedEdit } from './edit-planning.js';
import { FreeTitleFields } from './FreeTitleFields.js';
import { planInsertTitlePack } from './title-pack-planning.js';
import type { SubmitEditOptions } from './optimistic-edit.js';
import type { WorkspaceProjectView } from './workspace-store.js';

type ComposerStyle = TitleTemplateId | TitlePackId;

const KHMER_SCRIPT_RE = /[\u1780-\u17FF\u19E0-\u19FF]/;

function checkUnsupportedText(value: string): 'khmer' | 'other' | null {
  if (KHMER_SCRIPT_RE.test(value)) return 'khmer';
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && !templateFontCovers(cp)) return 'other';
  }
  return null;
}

export interface TemplateComposerProps {
  readonly project: WorkspaceProjectView;
  readonly initialTemplateId?: TitleTemplateId | undefined;
  readonly initialText?: string | undefined;
  readonly initialSubtitle?: string | undefined;
  readonly initialAnchor?: string | undefined;
  readonly initialMotion?: TemplateMotion | 'fade' | undefined;
  /** Props of the free-text title being changed; what is missing gets its default. */
  readonly initialStyle?: Partial<FreeTitleProps> | undefined;
  readonly initialDurationSeconds?: number | undefined;
  readonly clipId?: string | undefined;
  readonly trackId?: string | undefined;
  readonly frame: number;
  readonly submitLabel: string;
  readonly onSubmitEdit: (plan: PlannedEdit, options?: SubmitEditOptions) => Promise<unknown>;
  /** Adds the title with a soft whoosh, as one edit. Without it the choice is not offered. */
  readonly onSubmitWithWhoosh?:
    | ((plan: (project: WorkspaceProjectView) => EditPlan, frame: number) => Promise<void>)
    | undefined;
  readonly onCancel?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
}

const TEMPLATE_OPTION_DEFS: readonly {
  readonly value: TitleTemplateId;
  readonly key:
    'template.lowerThird' | 'template.editorialTitle' | 'template.callout' | 'template.freeText';
}[] = [
  { value: 'lower_third', key: 'template.lowerThird' },
  { value: 'editorial_title', key: 'template.editorialTitle' },
  { value: 'callout', key: 'template.callout' },
  { value: 'free_text', key: 'template.freeText' },
];

const ANCHOR_OPTION_DEFS: readonly {
  readonly value: string;
  readonly key:
    | 'template.anchor.top_left'
    | 'template.anchor.top_right'
    | 'template.anchor.center'
    | 'template.anchor.bottom_left'
    | 'template.anchor.bottom_right';
}[] = [
  { value: 'top_left', key: 'template.anchor.top_left' },
  { value: 'top_right', key: 'template.anchor.top_right' },
  { value: 'center', key: 'template.anchor.center' },
  { value: 'bottom_left', key: 'template.anchor.bottom_left' },
  { value: 'bottom_right', key: 'template.anchor.bottom_right' },
];

const TEXT_LIMITS: Record<TitleTemplateId, { readonly text: number; readonly subtitle: number }> = {
  editorial_title: { text: 80, subtitle: 120 },
  lower_third: { text: 60, subtitle: 80 },
  callout: { text: 60, subtitle: 80 },
  free_text: { text: MAX_FREE_TITLE_CHARS, subtitle: 0 },
};

function composerStateKey(
  templateId: ComposerStyle,
  text: string,
  subtitle: string,
  anchor: string,
  motion: TemplateMotion | 'fade',
  style: FreeTitleProps,
  durationSeconds: number,
): string {
  return JSON.stringify([
    templateId,
    text,
    subtitle,
    anchor,
    motion,
    [
      style.font,
      style.weight,
      style.size,
      style.x,
      style.y,
      style.align,
      style.color,
      style.letterSpacing,
      style.lineHeight,
      style.shadow,
    ],
    durationSeconds,
  ]);
}

/** Form for inserting or updating a title, subtitle/lower-third, or callout template clip. */
export function TemplateComposer({
  project,
  initialTemplateId = 'lower_third',
  initialText = '',
  initialSubtitle = '',
  initialAnchor = 'bottom_left',
  initialMotion = 'fade',
  initialStyle,
  initialDurationSeconds = 3,
  clipId,
  trackId,
  frame,
  submitLabel,
  onSubmitEdit,
  onSubmitWithWhoosh,
  onCancel,
  disabled = false,
}: TemplateComposerProps) {
  const { t } = useI18n();
  const initialStyleState: FreeTitleProps = {
    ...FREE_TITLE_DEFAULTS,
    // Room to read over any picture, until the person decides otherwise.
    shadow: true,
    ...initialStyle,
  };
  const [templateId, setTemplateId] = useState<ComposerStyle>(initialTemplateId);
  const [text, setText] = useState(initialText);
  const [subtitle, setSubtitle] = useState(initialSubtitle);
  const [anchor, setAnchor] = useState(initialAnchor);
  const [motion, setMotion] = useState<TemplateMotion | 'fade'>(initialMotion);
  const [style, setStyle] = useState<FreeTitleProps>(initialStyleState);
  const [packPrimary, setPackPrimary] = useState('');
  const [packSecondary, setPackSecondary] = useState('');
  const [packEyebrow, setPackEyebrow] = useState('');
  const [packBadge, setPackBadge] = useState('');
  const [packFooter, setPackFooter] = useState('');
  const [packTone, setPackTone] = useState<TitlePackTone>('light_text');
  const [whoosh, setWhoosh] = useState(false);
  const [adding, setAdding] = useState(false);
  const fieldDisabled = disabled || adding;
  const submitTokenRef = useRef<object | null>(null);
  useEffect(
    () => () => {
      submitTokenRef.current = null;
    },
    [],
  );
  useEffect(() => {
    submitTokenRef.current = null;
    setAdding(false);
  }, [project.projectId]);
  const [durationSeconds, setDurationSeconds] = useState(initialDurationSeconds);
  const [error, setError] = useState<string | null>(null);
  const externalKey = clipId
    ? composerStateKey(
        initialTemplateId,
        initialText,
        initialSubtitle,
        initialAnchor,
        initialMotion,
        initialStyleState,
        initialDurationSeconds,
      )
    : null;
  const formKey = clipId
    ? composerStateKey(templateId, text, subtitle, anchor, motion, style, durationSeconds)
    : null;
  const lastExternalKeyRef = useRef<string | null>(externalKey);
  const latestExternalKeyRef = useRef<string | null>(externalKey);
  latestExternalKeyRef.current = externalKey;
  const isDirty = Boolean(clipId && formKey !== lastExternalKeyRef.current);
  const isConflicted = Boolean(
    clipId && !adding && isDirty && externalKey !== lastExternalKeyRef.current,
  );
  useEffect(() => {
    if (!clipId || externalKey === null || submitTokenRef.current !== null) return;
    if (externalKey === lastExternalKeyRef.current) return;
    // Keep dirty drafts intact when the same clip changes externally.
    if (formKey !== lastExternalKeyRef.current) return;
    lastExternalKeyRef.current = externalKey;
    setTemplateId(initialTemplateId);
    setText(initialText);
    setSubtitle(initialSubtitle);
    setAnchor(initialAnchor);
    setMotion(initialMotion);
    setStyle({ ...FREE_TITLE_DEFAULTS, shadow: true, ...initialStyle });
    setDurationSeconds(initialDurationSeconds);
    setError(null);
  }, [
    clipId,
    externalKey,
    formKey,
    initialTemplateId,
    initialText,
    initialSubtitle,
    initialAnchor,
    initialMotion,
    initialStyle,
    initialDurationSeconds,
  ]);
  const isPack = !clipId && isTitlePackId(templateId);
  const singleTemplateId: TitleTemplateId = isTitlePackId(templateId) ? 'free_text' : templateId;
  const motions = templateMotionsFor(singleTemplateId);
  // A direction the chosen style does not offer falls back to the fade, as the menu shows.
  const entrance = motion !== 'fade' && motions.includes(motion) ? motion : 'fade';
  const limits = TEXT_LIMITS[singleTemplateId];
  const free = singleTemplateId === 'free_text';
  const activePackId = isPack && isTitlePackId(templateId) ? templateId : null;
  const usesEyebrow =
    activePackId === 'broadsheet_news' ||
    activePackId === 'broadsheet_correspondent' ||
    activePackId === 'sela_opener' ||
    activePackId === 'still_water_opener' ||
    activePackId === 'still_water_interview';
  const usesBadge =
    activePackId === 'broadsheet_news' || activePackId === 'broadsheet_correspondent';
  const usesFooter = activePackId === 'sela_opener' || activePackId === 'sela_verse';
  const isNamePairPack =
    activePackId === 'still_water_interview' || activePackId === 'broadsheet_correspondent';
  const isSpeakerPack = activePackId === 'quiet_speaker';
  const primaryLabelKey =
    activePackId === 'sela_artist_credit' || isSpeakerPack
      ? 'template.pack.name'
      : isNamePairPack
        ? 'template.pack.nameKm'
        : activePackId === 'still_water_location'
          ? 'template.pack.place'
          : 'template.pack.primary';
  const primaryAriaKey =
    activePackId === 'sela_artist_credit' || isSpeakerPack
      ? 'template.pack.nameAria'
      : isNamePairPack
        ? 'template.pack.nameKmAria'
        : activePackId === 'still_water_location'
          ? 'template.pack.placeAria'
          : 'template.pack.primaryAria';
  const secondaryLabelKey =
    activePackId === 'sela_artist_credit' || isSpeakerPack
      ? 'template.pack.role'
      : isNamePairPack
        ? 'template.pack.nameEn'
        : activePackId === 'still_water_location'
          ? 'template.pack.metadata'
          : 'template.pack.secondary';
  const secondaryAriaKey =
    activePackId === 'sela_artist_credit' || isSpeakerPack
      ? 'template.pack.roleAria'
      : isNamePairPack
        ? 'template.pack.nameEnAria'
        : activePackId === 'still_water_location'
          ? 'template.pack.metadataAria'
          : 'template.pack.secondaryAria';
  const eyebrowLabelKey = isNamePairPack ? 'template.pack.role' : 'template.pack.eyebrow';
  const eyebrowAriaKey = isNamePairPack ? 'template.pack.roleAria' : 'template.pack.eyebrowAria';
  const badgeLabelKey =
    activePackId === 'broadsheet_correspondent' ? 'template.pack.place' : 'template.pack.badge';
  const badgeAriaKey =
    activePackId === 'broadsheet_correspondent'
      ? 'template.pack.placeAria'
      : 'template.pack.badgeAria';
  const badgeMaxLength = activePackId === 'broadsheet_correspondent' ? 60 : 12;
  const footerLabelKey =
    activePackId === 'sela_verse' ? 'template.pack.attribution' : 'template.pack.footer';
  const footerAriaKey =
    activePackId === 'sela_verse' ? 'template.pack.attributionAria' : 'template.pack.footerAria';
  const packHasUnsupported =
    isPack &&
    [
      packPrimary,
      packSecondary,
      usesEyebrow ? packEyebrow : '',
      usesBadge ? packBadge : '',
      usesFooter ? packFooter : '',
    ].some((value) => value.trim().length > 0 && freeTitleTextProblem(value) !== null);
  const packEmpty =
    isPack &&
    !packPrimary.trim() &&
    !packSecondary.trim() &&
    !(isNamePairPack && (packEyebrow.trim() || (usesBadge && packBadge.trim())));
  const scriptWarning = isPack
    ? packHasUnsupported
      ? 'free'
      : null
    : free
      ? freeTitleTextProblem(text)
        ? 'free'
        : null
      : (checkUnsupportedText(text) ?? checkUnsupportedText(subtitle));
  const scriptNotice =
    scriptWarning === 'khmer'
      ? t('template.khmerNotice')
      : scriptWarning === 'other'
        ? t('template.latinNotice')
        : scriptWarning === 'free'
          ? t('template.free.textNotice')
          : packEmpty
            ? t('template.pack.emptyNotice')
            : null;
  const templateOptions: SelectOption<ComposerStyle>[] = [
    ...TEMPLATE_OPTION_DEFS.map((o) => ({ value: o.value, label: t(o.key) })),
    ...(!clipId
      ? TITLE_PACK_IDS.map((id) => ({
          value: id,
          label: t(`template.pack.${id}` as const),
        }))
      : []),
  ];
  const anchorOptions: SelectOption<string>[] = ANCHOR_OPTION_DEFS.map((o) => ({
    value: o.value,
    label: t(o.key),
  }));

  function handleStyleChange(next: ComposerStyle) {
    setTemplateId(next);
    setError(null);
    if (isTitlePackId(next)) {
      const defaults = TITLE_PACK_DEFAULTS[next];
      setPackPrimary(defaults.primaryText);
      setPackSecondary(defaults.secondaryText);
      setPackEyebrow(defaults.eyebrow);
      setPackBadge(defaults.badge);
      setPackFooter(defaults.footer);
      setDurationSeconds(defaults.durationSeconds);
    }
  }

  function handleCancel() {
    submitTokenRef.current = null;
    setAdding(false);
    onCancel?.();
  }

  function reloadLatest() {
    if (!clipId || externalKey === null) return;
    lastExternalKeyRef.current = externalKey;
    setTemplateId(initialTemplateId);
    setText(initialText);
    setSubtitle(initialSubtitle);
    setAnchor(initialAnchor);
    setMotion(initialMotion);
    setStyle({ ...FREE_TITLE_DEFAULTS, shadow: true, ...initialStyle });
    setDurationSeconds(initialDurationSeconds);
    setError(null);
  }

  function submitWithAck(promise: Promise<unknown>, fallbackError?: string) {
    const op = {};
    submitTokenRef.current = op;
    setAdding(true);
    setError(null);
    promise.then(
      () => {
        if (submitTokenRef.current !== op) return;
        submitTokenRef.current = null;
        lastExternalKeyRef.current = latestExternalKeyRef.current;
        setAdding(false);
        onCancel?.();
      },
      (err: unknown) => {
        if (submitTokenRef.current !== op) return;
        submitTokenRef.current = null;
        setAdding(false);
        setError(
          fallbackError ??
            (err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err)),
        );
      },
    );
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (disabled || submitTokenRef.current !== null) return;
    if (isConflicted) {
      setError(t('template.changedExternally'));
      return;
    }
    if (isPack && isTitlePackId(templateId)) {
      const plan = planInsertTitlePack(project, {
        packId: templateId,
        frame,
        durationSeconds,
        primaryText: packPrimary,
        secondaryText: packSecondary,
        eyebrow: usesEyebrow ? packEyebrow : '',
        badge: usesBadge ? packBadge : '',
        footer: usesFooter ? packFooter : '',
        tone: packTone,
      });
      if (!plan.ok) {
        setError(plan.reason);
        return;
      }
      submitWithAck(onSubmitEdit(plan, { waitForCommit: true }));
      return;
    }
    const input = {
      clipId,
      trackId,
      templateId: singleTemplateId,
      frame,
      durationSeconds,
      text,
      subtitle,
      style: free ? style : undefined,
      anchor: singleTemplateId === 'callout' ? anchor : undefined,
      motion: entrance === 'fade' ? undefined : entrance,
    };
    const plan = planApplyTemplate(project, input);
    if (!plan.ok) {
      setError(plan.reason);
      return;
    }
    if (whoosh && entrance !== 'fade' && onSubmitWithWhoosh) {
      submitWithAck(
        onSubmitWithWhoosh((current) => planApplyTemplate(current, input), frame),
        t('template.whooshFailed'),
      );
      return;
    }
    submitWithAck(onSubmitEdit(plan, { waitForCommit: true }));
  }

  return (
    <form
      className="kator-template-composer"
      data-agent-confirm="Inserts or updates timeline text and subtitles"
      onSubmit={handleSubmit}
    >
      <div className="kator-template-composer__field">
        <span className="kator-template-composer__label">{t('template.style')}</span>
        <Select
          ariaLabel={t('template.styleAria')}
          size="sm"
          value={templateId}
          options={templateOptions}
          onChange={handleStyleChange}
          disabled={fieldDisabled}
        />
      </div>

      {isPack && isTitlePackId(templateId) ? (
        <>
          <label className="kator-template-composer__field">
            <span className="kator-template-composer__label">{t(primaryLabelKey)}</span>
            <Input
              ariaLabel={t(primaryAriaKey)}
              placeholder={t('common.optional')}
              value={packPrimary}
              disabled={fieldDisabled}
              onValueChange={(v) => setPackPrimary(v.slice(0, MAX_FREE_TITLE_CHARS))}
            />
          </label>
          <label className="kator-template-composer__field">
            <span className="kator-template-composer__label">{t(secondaryLabelKey)}</span>
            <Input
              ariaLabel={t(secondaryAriaKey)}
              placeholder={t('common.optional')}
              value={packSecondary}
              disabled={fieldDisabled}
              onValueChange={(v) => setPackSecondary(v.slice(0, MAX_FREE_TITLE_CHARS))}
            />
          </label>
          {usesBadge || usesEyebrow ? (
            <div className="kator-template-composer__row">
              {usesBadge ? (
                <label className="kator-template-composer__field kator-template-composer__field--inline">
                  <span className="kator-template-composer__label">{t(badgeLabelKey)}</span>
                  <Input
                    ariaLabel={t(badgeAriaKey)}
                    placeholder={t('common.optional')}
                    value={packBadge}
                    disabled={fieldDisabled}
                    onValueChange={(v) => setPackBadge(v.slice(0, badgeMaxLength))}
                  />
                </label>
              ) : null}
              {usesEyebrow ? (
                <label className="kator-template-composer__field">
                  <span className="kator-template-composer__label">{t(eyebrowLabelKey)}</span>
                  <Input
                    ariaLabel={t(eyebrowAriaKey)}
                    placeholder={t('common.optional')}
                    value={packEyebrow}
                    disabled={fieldDisabled}
                    onValueChange={(v) => setPackEyebrow(v.slice(0, MAX_FREE_TITLE_CHARS))}
                  />
                </label>
              ) : null}
            </div>
          ) : null}
          {usesFooter ? (
            <label className="kator-template-composer__field">
              <span className="kator-template-composer__label">{t(footerLabelKey)}</span>
              <Input
                ariaLabel={t(footerAriaKey)}
                placeholder={t('common.optional')}
                value={packFooter}
                disabled={fieldDisabled}
                onValueChange={(v) => setPackFooter(v.slice(0, 60))}
              />
            </label>
          ) : null}
          <div className="kator-template-composer__field">
            <span className="kator-template-composer__label">{t('template.pack.tone')}</span>
            <Segmented
              ariaLabel={t('template.pack.toneAria')}
              value={packTone}
              disabled={fieldDisabled}
              options={[
                { value: 'light_text', label: t('template.pack.lightText') },
                { value: 'dark_text', label: t('template.pack.darkText') },
              ]}
              onChange={setPackTone}
            />
          </div>
          <div className="kator-template-composer__row">
            <div className="kator-template-composer__field kator-template-composer__field--inline">
              <span className="kator-template-composer__label">{t('template.duration')}</span>
              <NumberInput
                ariaLabel={t('template.durationAria')}
                value={durationSeconds}
                min={0.5}
                max={15}
                step={0.5}
                unit="s"
                readOnly={fieldDisabled}
                onValueChange={setDurationSeconds}
              />
            </div>
          </div>
          <div className="kator-template-composer__notice">{t('template.pack.hint')}</div>
        </>
      ) : (
        <>
          <label className="kator-template-composer__field">
            <div className="kator-template-composer__label-row">
              <span className="kator-template-composer__label">{t('template.text')}</span>
              <span className="kator-template-composer__count kator-num">
                {text.length}/{limits.text}
              </span>
            </div>
            {free ? (
              <textarea
                className="kator-textarea"
                aria-label={t('template.textAria')}
                rows={2}
                placeholder={t('template.placeholderTitle')}
                value={text}
                disabled={fieldDisabled}
                onChange={(event) => setText(event.target.value.slice(0, limits.text))}
              />
            ) : (
              <Input
                ariaLabel={t('template.textAria')}
                placeholder={
                  singleTemplateId === 'lower_third'
                    ? t('template.placeholderLowerThird')
                    : t('template.placeholderTitle')
                }
                value={text}
                disabled={fieldDisabled}
                onValueChange={(v) => setText(v.slice(0, limits.text))}
              />
            )}
          </label>

          {free ? (
            <FreeTitleFields style={style} disabled={fieldDisabled} onChange={setStyle} />
          ) : (
            <label className="kator-template-composer__field">
              <div className="kator-template-composer__label-row">
                <span className="kator-template-composer__label">{t('template.secondLine')}</span>
                <span className="kator-template-composer__count kator-num">
                  {subtitle.length}/{limits.subtitle}
                </span>
              </div>
              <Input
                ariaLabel={t('template.secondLineAria')}
                placeholder={t('common.optional')}
                value={subtitle}
                disabled={fieldDisabled}
                onValueChange={(v) => setSubtitle(v.slice(0, limits.subtitle))}
              />
            </label>
          )}

          <div className="kator-template-composer__field">
            <span className="kator-template-composer__label">{t('template.motion')}</span>
            <Select
              ariaLabel={t('template.motionAria')}
              size="sm"
              value={entrance}
              options={[
                { value: 'fade', label: t('template.motion.fade') },
                ...motions.map((value) => ({ value, label: t(`template.motion.${value}`) })),
              ]}
              onChange={setMotion}
              disabled={fieldDisabled}
            />
          </div>

          {onSubmitWithWhoosh && entrance !== 'fade' ? (
            <SwitchField
              label={t('template.whoosh')}
              checked={whoosh}
              disabled={fieldDisabled}
              onChange={setWhoosh}
            />
          ) : null}

          <div className="kator-template-composer__row">
            {singleTemplateId === 'callout' ? (
              <div className="kator-template-composer__field">
                <span className="kator-template-composer__label">{t('template.anchor')}</span>
                <Select
                  ariaLabel={t('template.anchorAria')}
                  size="sm"
                  value={anchor}
                  options={anchorOptions}
                  onChange={setAnchor}
                  disabled={fieldDisabled}
                />
              </div>
            ) : null}

            <div className="kator-template-composer__field kator-template-composer__field--inline">
              <span className="kator-template-composer__label">{t('template.duration')}</span>
              <NumberInput
                ariaLabel={t('template.durationAria')}
                value={durationSeconds}
                min={0.5}
                max={15}
                step={0.5}
                unit="s"
                readOnly={fieldDisabled}
                onValueChange={setDurationSeconds}
              />
            </div>
          </div>
        </>
      )}

      {isConflicted ? (
        <div
          className="kator-template-composer__notice kator-template-composer__conflict"
          role="status"
        >
          <span>{t('template.changedExternally')}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={fieldDisabled}
            onClick={reloadLatest}
          >
            {t('template.loadLatest')}
          </Button>
        </div>
      ) : null}

      {scriptNotice ? (
        <div className="kator-template-composer__notice" role="status">
          {scriptNotice}
        </div>
      ) : null}

      {error ? (
        <div className="kator-template-composer__error" role="alert">
          {error}
        </div>
      ) : null}

      <div
        // Only the popover form can be cancelled, and only there does the form scroll by itself.
        className={`kator-template-composer__actions${onCancel ? ' kator-template-composer__actions--pinned' : ''}`}
      >
        {onCancel ? (
          <Button type="button" size="sm" variant="ghost" onClick={handleCancel}>
            {t('common.cancel')}
          </Button>
        ) : null}
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={
            disabled || adding || (isPack ? packEmpty : !text.trim()) || scriptWarning !== null
          }
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
