import { useState, type FormEvent } from 'react';
import type { TemplateId } from '@kator/contracts';
import { templateFontCovers } from '@kator/core';
import { Button, Input, NumberInput, Select, type SelectOption } from '../ui/primitives.js';
import { planApplyTemplate, type PlannedEdit } from './edit-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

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
  readonly initialTemplateId?: TemplateId | undefined;
  readonly initialText?: string | undefined;
  readonly initialSubtitle?: string | undefined;
  readonly initialAnchor?: string | undefined;
  readonly initialDurationSeconds?: number | undefined;
  readonly clipId?: string | undefined;
  readonly trackId?: string | undefined;
  readonly frame: number;
  readonly submitLabel: string;
  readonly onSubmitEdit: (plan: PlannedEdit) => Promise<unknown>;
  readonly onCancel?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
}

const TEMPLATE_OPTIONS: readonly SelectOption<TemplateId>[] = [
  { value: 'lower_third', label: 'Lower third' },
  { value: 'editorial_title', label: 'Full-screen title' },
  { value: 'callout', label: 'Callout' },
];

const ANCHOR_OPTIONS: readonly SelectOption<string>[] = [
  { value: 'top_left', label: 'Top left' },
  { value: 'top_right', label: 'Top right' },
  { value: 'center', label: 'Center' },
  { value: 'bottom_left', label: 'Bottom left' },
  { value: 'bottom_right', label: 'Bottom right' },
];

const TEXT_LIMITS: Record<TemplateId, { readonly text: number; readonly subtitle: number }> = {
  editorial_title: { text: 80, subtitle: 120 },
  lower_third: { text: 60, subtitle: 80 },
  callout: { text: 60, subtitle: 80 },
};

/** Form for inserting or updating a title, subtitle/lower-third, or callout template clip. */
export function TemplateComposer({
  project,
  initialTemplateId = 'lower_third',
  initialText = '',
  initialSubtitle = '',
  initialAnchor = 'bottom_left',
  initialDurationSeconds = 3,
  clipId,
  trackId,
  frame,
  submitLabel,
  onSubmitEdit,
  onCancel,
  disabled = false,
}: TemplateComposerProps) {
  const [templateId, setTemplateId] = useState<TemplateId>(initialTemplateId);
  const [text, setText] = useState(initialText);
  const [subtitle, setSubtitle] = useState(initialSubtitle);
  const [anchor, setAnchor] = useState(initialAnchor);
  const [durationSeconds, setDurationSeconds] = useState(initialDurationSeconds);
  const [error, setError] = useState<string | null>(null);
  const limits = TEXT_LIMITS[templateId];
  const scriptWarning = checkUnsupportedText(text) ?? checkUnsupportedText(subtitle);
  const scriptNotice =
    scriptWarning === 'khmer'
      ? 'Titles cannot draw Khmer yet. Write Khmer text in the Subtitles tab.'
      : scriptWarning === 'other'
        ? 'Titles can only draw Latin letters, digits and punctuation.'
        : null;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const plan = planApplyTemplate(project, {
      clipId,
      trackId,
      templateId,
      frame,
      durationSeconds,
      text,
      subtitle,
      anchor: templateId === 'callout' ? anchor : undefined,
    });
    if (!plan.ok) {
      setError(plan.reason);
      return;
    }
    setError(null);
    void onSubmitEdit(plan).then(() => {
      onCancel?.();
    });
  }

  return (
    <form
      className="kator-template-composer"
      data-agent-confirm="Inserts or updates timeline text and subtitles"
      onSubmit={handleSubmit}
    >
      <div className="kator-template-composer__field">
        <span className="kator-section-label">Style</span>
        <Select
          ariaLabel="Title or subtitle style"
          size="sm"
          value={templateId}
          options={TEMPLATE_OPTIONS}
          onChange={setTemplateId}
          disabled={disabled}
        />
      </div>

      <label className="kator-template-composer__field">
        <div className="kator-template-composer__label-row">
          <span className="kator-section-label">Text</span>
          <span className="kator-num kator-muted">
            {text.length}/{limits.text}
          </span>
        </div>
        <Input
          ariaLabel="Title or subtitle text"
          placeholder={templateId === 'lower_third' ? 'Name or place' : 'Title text'}
          value={text}
          disabled={disabled}
          onValueChange={(v) => setText(v.slice(0, limits.text))}
        />
      </label>

      <label className="kator-template-composer__field">
        <div className="kator-template-composer__label-row">
          <span className="kator-section-label">Second line</span>
          <span className="kator-num kator-muted">
            {subtitle.length}/{limits.subtitle}
          </span>
        </div>
        <Input
          ariaLabel="Secondary subtitle line"
          placeholder="Optional"
          value={subtitle}
          disabled={disabled}
          onValueChange={(v) => setSubtitle(v.slice(0, limits.subtitle))}
        />
      </label>

      <div className="kator-template-composer__row">
        {templateId === 'callout' ? (
          <div className="kator-template-composer__field">
            <span className="kator-section-label">Anchor</span>
            <Select
              ariaLabel="Callout anchor"
              size="sm"
              value={anchor}
              options={ANCHOR_OPTIONS}
              onChange={setAnchor}
              disabled={disabled}
            />
          </div>
        ) : null}

        <div className="kator-template-composer__field">
          <span className="kator-section-label">Duration</span>
          <NumberInput
            ariaLabel="Title duration"
            value={durationSeconds}
            min={0.5}
            max={15}
            step={0.5}
            unit="s"
            readOnly={disabled}
            onValueChange={setDurationSeconds}
          />
        </div>
      </div>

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

      <div className="kator-template-composer__actions">
        {onCancel ? (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={disabled || !text.trim() || scriptWarning !== null}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
