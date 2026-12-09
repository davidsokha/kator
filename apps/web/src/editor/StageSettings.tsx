import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { Select, type SelectOption } from '../ui/primitives.js';
import { planStageChange, type PlannedEdit } from './edit-planning.js';
import { stageOf, type StageSize, type WorkspaceProjectView } from './workspace-store.js';

type PresetId =
  'original' | 'landscape' | 'vertical' | 'square' | 'portrait' | 'classic' | 'custom';

const PRESETS: readonly {
  id: Exclude<PresetId, 'original' | 'custom'>;
  label: string;
  size: StageSize;
}[] = [
  { id: 'landscape', label: 'Landscape 16:9', size: { width: 1920, height: 1080 } },
  { id: 'vertical', label: 'Vertical 9:16', size: { width: 1080, height: 1920 } },
  { id: 'square', label: 'Square 1:1', size: { width: 1080, height: 1080 } },
  { id: 'portrait', label: 'Portrait 4:5', size: { width: 1080, height: 1350 } },
  { id: 'classic', label: 'Classic 4:3', size: { width: 1440, height: 1080 } },
];

const sameSize = (a: StageSize, b: StageSize) => a.width === b.width && a.height === b.height;
const sizeText = (s: StageSize) => `${String(s.width)} × ${String(s.height)}`;

export interface StageSettingsProps {
  readonly project: WorkspaceProjectView;
  /** Sends the change through the same edit path as timeline edits (a new project revision). */
  readonly onSubmitEdit?: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
  readonly disabled?: boolean | undefined;
}

/**
 * The project's stage (output frame) size: a preset or exact width and height. Changing it
 * saves a new revision. Footage keeps its framing and is fitted inside the stage.
 */
export function StageSettings({ project, onSubmitEdit, disabled = false }: StageSettingsProps) {
  const stage = stageOf(project);
  const original = project.originalStage ?? null;
  const [width, setWidth] = useState(String(stage.width));
  const [height, setHeight] = useState(String(stage.height));
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const readOnly = disabled || !onSubmitEdit;

  // Follow the committed size (an undo, an agent edit, another window).
  useEffect(() => {
    setWidth(String(stage.width));
    setHeight(String(stage.height));
  }, [stage.width, stage.height]);

  const presetId: PresetId =
    original && sameSize(stage, original)
      ? 'original'
      : (PRESETS.find((p) => sameSize(p.size, stage))?.id ?? 'custom');

  const options: SelectOption<PresetId>[] = [
    ...(original
      ? [{ value: 'original' as const, label: `Original · ${sizeText(original)}` }]
      : []),
    ...PRESETS.map((p) => ({ value: p.id, label: `${p.label} · ${sizeText(p.size)}` })),
    ...(presetId === 'custom'
      ? [{ value: 'custom' as const, label: `Custom · ${sizeText(stage)}` }]
      : []),
  ];

  function submit(next: StageSize) {
    if (!onSubmitEdit) return;
    const plan = planStageChange(project, next.width, next.height);
    if (!plan.ok) {
      if (!sameSize(next, stage)) setError(plan.reason);
      setWidth(String(stage.width));
      setHeight(String(stage.height));
      return;
    }
    setError(null);
    void onSubmitEdit(plan);
  }

  function commitFields() {
    const next = { width: Number(width.trim()), height: Number(height.trim()) };
    if (sameSize(next, stage)) {
      setError(null);
      return;
    }
    submit(next);
  }

  function onFieldKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitFields();
    } else if (event.key === 'Escape') {
      setWidth(String(stage.width));
      setHeight(String(stage.height));
      setError(null);
    }
  }

  function onPresetChange(id: PresetId) {
    if (id === 'custom') return;
    const size = id === 'original' ? original : PRESETS.find((p) => p.id === id)?.size;
    if (size) submit(size);
  }

  return (
    <div className="kator-inspector-section kator-stage-settings">
      <span className="kator-section-label">Stage</span>
      <Select
        ariaLabel="Stage size"
        value={presetId}
        options={options}
        onChange={onPresetChange}
        disabled={readOnly}
        size="sm"
      />
      <div className="kator-stage-settings__fields">
        <label className="kator-stage-field">
          <span className="kator-stage-field__axis">W</span>
          <input
            className="kator-input kator-mono kator-stage-field__input"
            inputMode="numeric"
            aria-label="Stage width in pixels"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            value={width}
            disabled={readOnly}
            onChange={(event) => setWidth(event.target.value)}
            onBlur={commitFields}
            onKeyDown={onFieldKeyDown}
          />
          <span className="kator-stage-field__unit">px</span>
        </label>
        <label className="kator-stage-field">
          <span className="kator-stage-field__axis">H</span>
          <input
            className="kator-input kator-mono kator-stage-field__input"
            inputMode="numeric"
            aria-label="Stage height in pixels"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            value={height}
            disabled={readOnly}
            onChange={(event) => setHeight(event.target.value)}
            onBlur={commitFields}
            onKeyDown={onFieldKeyDown}
          />
          <span className="kator-stage-field__unit">px</span>
        </label>
      </div>
      {error ? (
        <p id={errorId} className="kator-stage-settings__error" role="alert">
          {error}
        </p>
      ) : (
        <p className="kator-stage-settings__note">
          Footage keeps its framing and is fitted inside the stage.
        </p>
      )}
    </div>
  );
}
