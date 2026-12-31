import type { ComponentType } from 'react';
import {
  CpuIcon,
  FilmIcon,
  LayoutGridIcon,
  LightningIcon,
  PlayIcon,
  ShapesIcon,
  type IconProps,
} from '../ui/icons.js';
import type { ProjectShape } from './project-shapes.js';

export type StarterTone = 'video' | 'overlay' | 'audio' | 'captions' | 'warning';

export interface VideoStarter {
  readonly id: string;
  readonly title: string;
  readonly ratio: string;
  readonly tone: StarterTone;
  readonly icon: ComponentType<IconProps>;
  readonly shapeId: ProjectShape['id'];
  readonly prompt: string;
}

export const VIDEO_STARTERS: readonly VideoStarter[] = [
  {
    id: 'chaotic-vlog',
    title: 'Chaotic vlog',
    ratio: '9:16',
    tone: 'captions',
    icon: LightningIcon,
    shapeId: 'reel',
    prompt:
      'Make a fast-paced 30-second vlog with punchy jump cuts, bold animated location captions, and energetic transitions.',
  },
  {
    id: 'logo-reveal',
    title: 'Logo reveal',
    ratio: '16:9',
    tone: 'overlay',
    icon: ShapesIcon,
    shapeId: 'wide',
    prompt:
      'Create a clean 6-second minimal logo reveal with smooth kinetic typography, subtle light sweep, and a crisp hold on the tagline.',
  },
  {
    id: 'walkthrough',
    title: 'Walkthrough',
    ratio: '16:9',
    tone: 'audio',
    icon: PlayIcon,
    shapeId: 'wide',
    prompt:
      'Build a calm 45-second walkthrough with smooth cross-dissolves, lower-third chapter labels, and gentle pacing.',
  },
  {
    id: 'science-concept',
    title: 'Science concept',
    ratio: '16:9',
    tone: 'video',
    icon: CpuIcon,
    shapeId: 'wide',
    prompt:
      'Explain a science concept in 45 seconds using clean animated diagrams, clear headline callouts, and structured scene transitions.',
  },
  {
    id: 'product-showcase',
    title: 'Product showcase',
    ratio: '1:1',
    tone: 'warning',
    icon: LayoutGridIcon,
    shapeId: 'square',
    prompt:
      'Create a crisp 20-second product showcase highlighting three key features with bold typography cards and tight cuts.',
  },
  {
    id: 'montage',
    title: 'Montage',
    ratio: '9:16',
    tone: 'overlay',
    icon: FilmIcon,
    shapeId: 'reel',
    prompt:
      'Cut a 30-second travel montage with beat-synced cuts, warm framing, and a clean opening title card.',
  },
];

export function StartStarters({
  disabled,
  selectedPrompt,
  onSelect,
}: {
  readonly disabled: boolean;
  readonly selectedPrompt?: string | undefined;
  readonly onSelect: (starter: VideoStarter) => void;
}) {
  return (
    <div className="kator-start__starters" role="group" aria-label="Video starters">
      {VIDEO_STARTERS.map((starter) => {
        const Icon = starter.icon;
        const selected = selectedPrompt?.trim() === starter.prompt;
        return (
          <button
            key={starter.id}
            type="button"
            className="kator-start__starter-pill"
            data-tone={starter.tone}
            data-selected={selected || undefined}
            aria-pressed={selected}
            title={starter.prompt}
            disabled={disabled}
            onClick={() => onSelect(starter)}
          >
            <span className="kator-start__starter-icon" aria-hidden="true">
              <Icon size={16} />
            </span>
            <span className="kator-start__starter-title">{starter.title}</span>
          </button>
        );
      })}
    </div>
  );
}
