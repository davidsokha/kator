import { useState } from 'react';
import { Chip, ChipButton, StatusBadge } from '../../primitives.js';

const TONES = ['success', 'danger', 'warning', 'info'] as const;
const NEUTRAL_TONES = ['neutral', 'gray', 'soft'] as const;

export function ChipsPage() {
  const [chipFilter, setChipFilter] = useState<'all' | 'video' | 'audio'>('all');

  return (
    <div className="kator-gallery__grid">
      <section className="kator-gallery__card" aria-label="Chips">
        <h3 className="kator-gallery__card-title">Chip variants &amp; interactions</h3>
        <div className="kator-gallery__row">
          {TONES.map((tone) => (
            <Chip key={`bold-${tone}`} variant="bold" tone={tone}>
              {
                { success: 'Active', danger: 'Blocked', warning: 'Review', info: 'Previewing' }[
                  tone
                ]
              }
            </Chip>
          ))}
          {NEUTRAL_TONES.map((tone) => (
            <Chip key={`bold-${tone}`} variant="bold" tone={tone}>
              {{ neutral: 'Neutral', gray: 'Gray', soft: 'Soft' }[tone]}
            </Chip>
          ))}
        </div>
        <div className="kator-gallery__row">
          <Chip variant="subtle" tone="success">
            4.0s
          </Chip>
          <Chip variant="subtle" tone="danger">
            1.5s
          </Chip>
          <Chip variant="subtle" tone="warning">
            30 fps
          </Chip>
          <Chip variant="subtle" tone="info">
            1080p
          </Chip>
          <Chip variant="subtle" tone="neutral">
            3 clips
          </Chip>
          <Chip variant="subtle" tone="gray">
            2 tracks
          </Chip>
          <Chip variant="subtle" tone="soft">
            50%
          </Chip>
        </div>
        <div className="kator-gallery__row">
          <Chip variant="caption" tone="success">
            អក្សររត់ · Subtitles
          </Chip>
          <Chip variant="caption" tone="danger">
            Needs re-cut
          </Chip>
          <Chip variant="caption" tone="warning">
            Draft timing
          </Chip>
          <Chip variant="caption" tone="info">
            Voiceover
          </Chip>
          <Chip variant="caption" tone="neutral">
            B-roll
          </Chip>
          <Chip variant="caption" tone="gray">
            Template
          </Chip>
          <Chip variant="caption" tone="soft">
            Interview
          </Chip>
        </div>
        <div className="kator-gallery__row">
          <ChipButton
            tone="soft"
            pressed={chipFilter === 'all'}
            onPressedChange={() => setChipFilter('all')}
          >
            All 5
          </ChipButton>
          <ChipButton
            tone="soft"
            pressed={chipFilter === 'video'}
            onPressedChange={() => setChipFilter('video')}
          >
            Video 3
          </ChipButton>
          <ChipButton
            tone="soft"
            pressed={chipFilter === 'audio'}
            onPressedChange={() => setChipFilter('audio')}
          >
            Audio 1
          </ChipButton>
        </div>
        <div className="kator-gallery__plate">
          <Chip variant="caption" tone="overlay">
            Stage overlay chip
          </Chip>
        </div>
      </section>

      <section className="kator-gallery__card" aria-label="Status badges">
        <h3 className="kator-gallery__card-title">Status Badges</h3>
        <div className="kator-gallery__row">
          <StatusBadge tone="neutral" label="Neutral" />
          <StatusBadge tone="success" label="Saved" />
          <StatusBadge tone="warning" label="Needs attention" />
          <StatusBadge tone="danger" label="Failed" />
          <StatusBadge tone="info" label="Previewing" />
        </div>
        <p className="kator-gallery__note">
          StatusBadge composes the compact bold Chip, so badges, chips and filter chips share one
          radius, type scale and semantic palette. Use labels and icons alongside colour.
        </p>
      </section>
    </div>
  );
}
