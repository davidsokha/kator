import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../i18n/index.js';
import { InlineError, Select, type SelectOption } from '../ui/primitives.js';
import { InspectorSection } from './InspectorSection.js';
import { planStageChange, type PlannedEdit } from './edit-planning.js';
import type { SubmitEditOptions } from './optimistic-edit.js';
import { stageOf, type StageSize, type WorkspaceProjectView } from './workspace-store.js';

type PresetId =
  'original' | 'landscape' | 'vertical' | 'square' | 'portrait' | 'classic' | 'custom';

const PRESETS = [
  { id: 'landscape', labelKey: 'stage.preset.landscape', size: { width: 1920, height: 1080 } },
  { id: 'vertical', labelKey: 'stage.preset.vertical', size: { width: 1080, height: 1920 } },
  { id: 'square', labelKey: 'stage.preset.square', size: { width: 1080, height: 1080 } },
  { id: 'portrait', labelKey: 'stage.preset.portrait', size: { width: 1080, height: 1350 } },
  { id: 'classic', labelKey: 'stage.preset.classic', size: { width: 1440, height: 1080 } },
] as const;

const sameSize = (a: StageSize, b: StageSize) => a.width === b.width && a.height === b.height;
const sizeText = (s: StageSize) => `${String(s.width)} × ${String(s.height)}`;

export interface StageSettingsProps {
  readonly project: WorkspaceProjectView;
  /** Sends the change through the same edit path as timeline edits (a new project revision). */
  readonly onSubmitEdit?:
    ((plan: PlannedEdit, options?: SubmitEditOptions) => Promise<unknown>) | undefined;
  readonly disabled?: boolean | undefined;
}

/**
 * The project's stage (output frame) size: a preset or exact width and height. Changing it
 * saves a new revision. Footage keeps its framing and is fitted inside the stage.
 */
export function StageSettings({ project, onSubmitEdit, disabled = false }: StageSettingsProps) {
  const { t } = useI18n();
  const stage = stageOf(project);
  const stageWidth = String(stage.width);
  const stageHeight = String(stage.height);
  const original = project.originalStage ?? null;
  const [width, setWidth] = useState(stageWidth);
  const [height, setHeight] = useState(stageHeight);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submitTokenRef = useRef<object | null>(null);
  const baseRef = useRef({ width: stageWidth, height: stageHeight });
  const errorId = useId();
  const readOnly = disabled || !onSubmitEdit;
  const fieldDisabled = readOnly || saving;

  useEffect(
    () => () => {
      submitTokenRef.current = null;
    },
    [],
  );

  const widthDirty = width !== baseRef.current.width;
  const heightDirty = height !== baseRef.current.height;
  const conflicted =
    (widthDirty && stageWidth !== baseRef.current.width) ||
    (heightDirty && stageHeight !== baseRef.current.height);
  const showConflict = !saving && conflicted;
  const shownError = showConflict ? t('stage.changedExternally') : error;

  // Follow each committed dimension independently without overwriting a dirty draft.
  useEffect(() => {
    if (!widthDirty && stageWidth !== baseRef.current.width) {
      baseRef.current = { ...baseRef.current, width: stageWidth };
      setWidth(stageWidth);
    }
    if (!heightDirty && stageHeight !== baseRef.current.height) {
      baseRef.current = { ...baseRef.current, height: stageHeight };
      setHeight(stageHeight);
    }
  }, [stageWidth, stageHeight, widthDirty, heightDirty]);

  const presetId: PresetId =
    original && sameSize(stage, original)
      ? 'original'
      : (PRESETS.find((p) => sameSize(p.size, stage))?.id ?? 'custom');

  const options: SelectOption<PresetId>[] = [
    ...(original
      ? [
          {
            value: 'original' as const,
            label: t('stage.preset.original', { size: sizeText(original) }),
          },
        ]
      : []),
    ...PRESETS.map((p) => ({
      value: p.id,
      label: `${t(p.labelKey)} · ${sizeText(p.size)}`,
    })),
    ...(presetId === 'custom'
      ? [{ value: 'custom' as const, label: t('stage.preset.custom', { size: sizeText(stage) }) }]
      : []),
  ];

  function reloadLatest(clearError = true) {
    baseRef.current = { width: stageWidth, height: stageHeight };
    setWidth(stageWidth);
    setHeight(stageHeight);
    if (clearError) setError(null);
  }

  function submit(next: StageSize) {
    if (!onSubmitEdit || readOnly || saving || submitTokenRef.current !== null) return;
    const plan = planStageChange(project, next.width, next.height);
    if (!plan.ok) {
      if (!sameSize(next, stage)) setError(plan.reason);
      reloadLatest(false);
      return;
    }
    const nextWidth = String(next.width);
    const nextHeight = String(next.height);
    const op = {};
    submitTokenRef.current = op;
    setSaving(true);
    setError(null);
    onSubmitEdit(plan, { waitForCommit: true }).then(
      () => {
        if (submitTokenRef.current !== op) return;
        submitTokenRef.current = null;
        setSaving(false);
        baseRef.current = { width: nextWidth, height: nextHeight };
        setWidth(nextWidth);
        setHeight(nextHeight);
      },
      (err: unknown) => {
        if (submitTokenRef.current !== op) return;
        submitTokenRef.current = null;
        setSaving(false);
        setError(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
      },
    );
  }

  function commitFields() {
    if (fieldDisabled || conflicted) return;
    const effectiveWidth = widthDirty ? width : stageWidth;
    const effectiveHeight = heightDirty ? height : stageHeight;
    const next = { width: Number(effectiveWidth.trim()), height: Number(effectiveHeight.trim()) };
    if (sameSize(next, stage)) {
      setError(null);
      return;
    }
    submit(next);
  }

  function onFieldKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (fieldDisabled) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      commitFields();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      reloadLatest();
    }
  }

  function onPresetChange(id: PresetId) {
    if (fieldDisabled || conflicted || id === 'custom') return;
    const size = id === 'original' ? original : PRESETS.find((p) => p.id === id)?.size;
    if (size) submit(size);
  }

  return (
    <InspectorSection title={t('stage.title')}>
      <Select
        ariaLabel={t('stage.sizeAria')}
        value={presetId}
        options={options}
        onChange={onPresetChange}
        disabled={fieldDisabled}
        size="sm"
      />
      <div className="kator-field-pair">
        <label className="kator-field-box">
          <span className="kator-field-box__note">{t('stage.widthLabel')}</span>
          <input
            className="kator-num"
            inputMode="numeric"
            aria-label={t('stage.widthAria')}
            aria-invalid={shownError ? true : undefined}
            aria-describedby={shownError ? errorId : undefined}
            value={width}
            disabled={fieldDisabled}
            onChange={(event) => setWidth(event.target.value)}
            onBlur={commitFields}
            onKeyDown={onFieldKeyDown}
          />
          <span className="kator-field-box__note">{t('stage.unitPx')}</span>
        </label>
        <label className="kator-field-box">
          <span className="kator-field-box__note">{t('stage.heightLabel')}</span>
          <input
            className="kator-num"
            inputMode="numeric"
            aria-label={t('stage.heightAria')}
            aria-invalid={shownError ? true : undefined}
            aria-describedby={shownError ? errorId : undefined}
            value={height}
            disabled={fieldDisabled}
            onChange={(event) => setHeight(event.target.value)}
            onBlur={commitFields}
            onKeyDown={onFieldKeyDown}
          />
          <span className="kator-field-box__note">{t('stage.unitPx')}</span>
        </label>
      </div>
      {shownError ? <InlineError id={errorId}>{shownError}</InlineError> : null}
    </InspectorSection>
  );
}
