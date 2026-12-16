import {
  AudioWaveformIcon,
  CheckIcon,
  FilmIcon,
  PauseIcon,
  PlayIcon,
  UndoIcon,
  VolumeIcon,
  VolumeXIcon,
} from '../../ui/icons.js';
import {
  Button,
  Notice,
  Progress,
  RangeField,
  StatusBadge,
  ToggleButton,
} from '../../ui/primitives.js';
import { formatTimecode, TIMELINE_DURATION } from './data.js';
import { InspectorSection } from '../InspectorSection.js';

export type SeparationComponent = 'dialogue' | 'music';

export interface SeparationMix {
  readonly dialogue: { readonly volume: number; readonly muted: boolean; readonly solo: boolean };
  readonly music: { readonly volume: number; readonly muted: boolean; readonly solo: boolean };
}

export interface AudioInspectorProps {
  readonly separationDone: boolean;
  readonly separationApplied: boolean;
  readonly separationBusy: boolean;
  readonly separationProgress: number | null;
  readonly mix: SeparationMix;
  readonly previewComponent: SeparationComponent | null;
  readonly onSeparate: () => void;
  readonly onMixChange: (
    component: SeparationComponent,
    patch: Partial<SeparationMix[SeparationComponent]>,
  ) => void;
  readonly onPreviewComponent: (component: SeparationComponent) => void;
  readonly onAddToTimeline: () => void;
  readonly onRestoreOriginal: () => void;
  readonly clipId: string;
}

const TRACK_STEM_LABEL: Readonly<Record<SeparationComponent, string>> = {
  dialogue: 'Original dialogue',
  music: 'Music & effects',
};

export function AudioInspector({
  separationDone,
  separationApplied,
  separationBusy,
  separationProgress,
  mix,
  previewComponent,
  onSeparate,
  onMixChange,
  onPreviewComponent,
  onAddToTimeline,
  onRestoreOriginal,
  clipId,
}: AudioInspectorProps) {
  return (
    <div className="kator-la-inspector">
      <div className="kator-la-inspector__header">
        <div className="kator-la-inspector__title">
          <FilmIcon size={16} />
          <strong>episode-03.mkv</strong>
        </div>
        <div className="kator-la-inspector__badges">
          <StatusBadge tone="success" icon={<CheckIcon size={12} />} label="Ready" />
        </div>
      </div>

      <InspectorSection title="Timing">
        <dl className="kator-kv-list">
          <dt>Start</dt>
          <dd className="kator-num">{formatTimecode(0)}</dd>
          <dt>End</dt>
          <dd className="kator-num">{formatTimecode(TIMELINE_DURATION)}</dd>
          <dt>Duration</dt>
          <dd className="kator-num">{TIMELINE_DURATION.toFixed(2)} s</dd>
        </dl>
      </InspectorSection>

      <InspectorSection title="Audio">
        <div className="kator-la-separation">
          <div className="kator-la-separation__head">
            <div>
              <span className="kator-section-label">Dialogue separation</span>
              <p className="kator-la-hint">
                Isolate speech from music and effects. The original file is never changed.
              </p>
            </div>
            {separationDone ? (
              <StatusBadge tone="success" icon={<CheckIcon size={12} />} label="Separated" />
            ) : null}
          </div>

          {separationBusy ? (
            <Progress
              ariaLabel="Separating dialogue"
              label="Separating dialogue"
              value={separationProgress === null ? null : Math.round(separationProgress * 100)}
            />
          ) : null}

          {!separationDone && !separationBusy ? (
            <>
              <Notice tone="info">
                Kator keeps one part for speech and one for everything else. You can listen to each
                part before adding it to the timeline.
              </Notice>
              <Button variant="primary" size="md" onClick={onSeparate}>
                <AudioWaveformIcon size={16} />
                Separate dialogue
              </Button>
            </>
          ) : null}

          {separationDone && separationApplied ? (
            <div className="kator-la-separation__done" role="status">
              <div className="kator-la-separation__done-row">
                <StatusBadge
                  tone="success"
                  icon={<CheckIcon size={12} />}
                  label="Added to timeline"
                />
                <Button size="sm" variant="secondary" onClick={onRestoreOriginal}>
                  <UndoIcon size={14} />
                  Restore original soundtrack
                </Button>
              </div>
              <p className="kator-la-hint">
                Music &amp; effects is on A2; the original soundtrack on A1 is muted. Restoring
                removes A2 and unmutes A1.
              </p>
            </div>
          ) : null}

          {separationDone
            ? (['dialogue', 'music'] as const).map((component) => {
                const state = mix[component];
                const isPreviewing = previewComponent === component;
                return (
                  <div className="kator-la-stem" key={component} data-component={component}>
                    <div className="kator-la-stem__head">
                      <span className="kator-la-stem__name">{TRACK_STEM_LABEL[component]}</span>
                      <div className="kator-la-stem__toggles">
                        <ToggleButton
                          size="sm"
                          variant="ghost"
                          pressed={state.muted}
                          onPressedChange={(next) =>
                            onMixChange(component, { muted: next, solo: next ? false : state.solo })
                          }
                        >
                          {state.muted ? <VolumeXIcon size={14} /> : <VolumeIcon size={14} />}
                          Mute
                        </ToggleButton>
                        <ToggleButton
                          size="sm"
                          variant="ghost"
                          pressed={state.solo}
                          onPressedChange={(next) =>
                            onMixChange(component, {
                              solo: next,
                              muted: next ? false : state.muted,
                            })
                          }
                        >
                          Solo
                        </ToggleButton>
                        <Button
                          size="sm"
                          variant={isPreviewing ? 'primary' : 'secondary'}
                          onClick={() => onPreviewComponent(component)}
                        >
                          {isPreviewing ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
                          {isPreviewing ? 'Stop' : 'Preview'}
                        </Button>
                      </div>
                    </div>
                    <RangeField
                      label={component === 'dialogue' ? 'Dialogue' : 'Music'}
                      value={Math.round(state.volume * 100)}
                      min={0}
                      max={150}
                      step={1}
                      unit="%"
                      onChange={(value) => onMixChange(component, { volume: value / 100 })}
                      onCommit={(value) => onMixChange(component, { volume: value / 100 })}
                    />
                    {component === 'dialogue' && separationApplied ? (
                      <p className="kator-la-stem__note">
                        Kept for reference. Muted on the timeline while separated audio is in use.
                      </p>
                    ) : null}
                  </div>
                );
              })
            : null}

          {separationDone && !separationApplied ? (
            <div className="kator-la-separation__apply">
              <Button variant="primary" size="md" onClick={onAddToTimeline}>
                <AudioWaveformIcon size={16} />
                Add separated audio to timeline
              </Button>
              <p className="kator-la-hint">
                Adds Music &amp; effects to A2 and mutes the original soundtrack on A1.
              </p>
            </div>
          ) : null}
        </div>
      </InspectorSection>

      <InspectorSection title="Details" defaultOpen={false}>
        <dl className="kator-kv-list">
          <dt>Clip ID</dt>
          <dd>{clipId}</dd>
          <dt>Track</dt>
          <dd>V1</dd>
          <dt>Revision</dt>
          <dd className="kator-num">24</dd>
        </dl>
      </InspectorSection>
    </div>
  );
}
