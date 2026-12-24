import type { MediaBeats } from '@kator/contracts';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { Button, Field, InlineError, Modal, Notice, Progress, Select } from '../ui/primitives.js';
import {
  beatFrames,
  beatMarkersIn,
  clipBeatsUrl,
  loadBeats,
  markerRoom,
  planBeatMarkers,
  planRemoveBeatMarkers,
  type BeatSpacing,
} from './beat-markers.js';
import type { EditPlan } from './edit-planning.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

export interface BeatMarkersDialogProps {
  readonly project: WorkspaceProjectView;
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onSubmit: (plan: EditPlan) => void;
  readonly onClose: () => void;
}

/** Finds the beats of one clip's sound and marks them on the timeline. */
export function BeatMarkersDialog({
  project,
  clip,
  disabled,
  onSubmit,
  onClose,
}: BeatMarkersDialogProps) {
  const { t, tPlural } = useI18n();
  const [found, setFound] = useState<MediaBeats | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [spacing, setSpacing] = useState<BeatSpacing>('1');
  const [first, setFirst] = useState(0);
  // The address is renewed now and then; the sound it leads to is still the same.
  const [url] = useState(() => clipBeatsUrl(project, clip));

  useEffect(() => {
    if (!url) {
      setFailure('MEDIA_UNAVAILABLE');
      return;
    }
    const aborter = new AbortController();
    setFailure(null);
    loadBeats(url, aborter.signal).then(setFound, (error: unknown) => {
      if (!aborter.signal.aborted) {
        setFailure(error instanceof Error ? error.message : 'BEATS_UNAVAILABLE');
      }
    });
    return () => aborter.abort();
  }, [url, attempt]);

  const every = spacing === '2' || spacing === '4' ? Number(spacing) : 1;
  const frames = found ? beatFrames(project, clip, found.beats, spacing, first) : [];
  const earlier = beatMarkersIn(project, clip).length;
  const room = markerRoom(project, clip);
  const tooMany = frames.length > room;
  const submit = (plan: EditPlan) => {
    onSubmit(plan);
    onClose();
  };

  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title={t('beats.title')}
      description={clip.label}
      footer={
        <>
          {earlier > 0 ? (
            <Button
              variant="ghost"
              disabled={disabled}
              data-agent-confirm="Remove this clip's beat markers from the timeline"
              onClick={() => submit(planRemoveBeatMarkers(project, clip))}
            >
              {tPlural('beats.remove', earlier)}
            </Button>
          ) : null}
          <Button
            variant="primary"
            disabled={disabled || !frames.length || tooMany}
            data-agent-confirm="Add beat markers to the timeline"
            onClick={() => submit(planBeatMarkers(project, clip, frames))}
          >
            {t('beats.add')}
          </Button>
        </>
      }
    >
      {failure ? (
        <>
          <InlineError>
            {t(failure === 'AUDIO_TOO_LONG' ? 'beats.tooLong' : 'beats.failed')}
          </InlineError>
          {failure !== 'AUDIO_TOO_LONG' && url ? (
            <Button onClick={() => setAttempt((n) => n + 1)}>{t('common.retry')}</Button>
          ) : null}
        </>
      ) : !found ? (
        <Progress ariaLabel={t('beats.finding')} label={t('beats.finding')} />
      ) : !found.beats.length ? (
        <Notice tone="warning">{t('beats.nothing')}</Notice>
      ) : (
        <div className="kator-beats">
          {found.certainty === 'clear' ? null : (
            <Notice tone="warning">
              {t(found.certainty === 'none' ? 'beats.none' : 'beats.unsure')}
            </Notice>
          )}
          <Field label={t('beats.spacing')}>
            <Select<BeatSpacing>
              ariaLabel={t('beats.spacing')}
              value={spacing}
              options={[
                { value: 'half', label: t('beats.spacing.half') },
                { value: '1', label: t('beats.spacing.1') },
                { value: '2', label: t('beats.spacing.2') },
                { value: '4', label: t('beats.spacing.4') },
              ]}
              onChange={(value) => {
                setSpacing(value);
                setFirst(0);
              }}
            />
          </Field>
          {every > 1 ? (
            <Field label={t('beats.first')}>
              <Select
                ariaLabel={t('beats.first')}
                value={String(first)}
                options={Array.from({ length: every }, (_, i) => ({
                  value: String(i),
                  label: t('beats.first.item', { num: i + 1 }),
                }))}
                onChange={(value) => setFirst(Number(value))}
              />
            </Field>
          ) : null}
          <p className="kator-muted" role="status">
            {[
              found.bpm === null ? '' : t('beats.tempo', { bpm: Math.round(found.bpm) }),
              tPlural('beats.count', frames.length),
              earlier ? tPlural('beats.replaces', earlier) : '',
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
          {tooMany ? <InlineError>{t('beats.tooMany', { count: room })}</InlineError> : null}
        </div>
      )}
    </Modal>
  );
}
