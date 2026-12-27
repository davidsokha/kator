import { useState } from 'react';
import { VOLUME_MAX } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { RangeField } from '../ui/primitives.js';
import { canInsertPart, planClipsVolume, type EditPlan } from './edit-planning.js';
import { InspectorSection } from './InspectorSection.js';
import { isSheet } from './picture-layout.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

/** Whether a clip is heard itself: sound, or a video whose sound was not moved elsewhere. */
export function playsSound(project: WorkspaceProjectView, clip: TimelineClipView): boolean {
  if (isSheet(clip) || clip.caption || clip.embeddedAudio === false) return false;
  const media = project.media.find((item) => item.id === clip.mediaId);
  return media ? media.kind === 'audio' || canInsertPart(media, 'audio') : false;
}

/** One volume for every selected clip that plays sound. */
export function SharedVolumeSection({
  clips,
  disabled,
  onSend,
}: {
  readonly clips: readonly TimelineClipView[];
  readonly disabled: boolean;
  readonly onSend: (plan: EditPlan) => void;
}) {
  const { t } = useI18n();
  const volume = clips[0]?.volume ?? 100;
  const [dragged, setDragged] = useState<number | null>(null);
  const mixed = clips.some((clip) => (clip.volume ?? 100) !== volume);
  return (
    <InspectorSection title={t('inspector.sound')}>
      <RangeField
        label={t('inspector.volume')}
        value={dragged ?? volume}
        min={0}
        max={VOLUME_MAX}
        step={1}
        unit="%"
        disabled={disabled}
        onChange={setDragged}
        onCommit={(next) => {
          setDragged(null);
          onSend(planClipsVolume(clips, next));
        }}
      />
      {mixed ? <p className="kator-inspector-hint">{t('inspector.volumeMixed')}</p> : null}
    </InspectorSection>
  );
}
