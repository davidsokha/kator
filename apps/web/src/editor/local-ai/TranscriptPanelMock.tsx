import { useState } from 'react';
import { CaptionsIcon, CheckIcon, FileTextIcon, MicrophoneIcon, PlayIcon } from '../../ui/icons.js';
import {
  Button,
  CheckField,
  Modal,
  Notice,
  Progress,
  Section,
  Segmented,
  Select,
  StatusBadge,
} from '../../ui/primitives.js';
import type { OcrRegion } from './PreviewStage.js';

export type TranscriptSource = 'burned' | 'speech' | 'file' | 'embedded';
export type SpeechProfile = 'fast' | 'accurate';
export type SampleState = 'idle' | 'running' | 'done';

export interface TranscriptPanelMockProps {
  readonly source: TranscriptSource;
  readonly onSourceChange: (source: TranscriptSource) => void;
  readonly speechProfile: SpeechProfile;
  readonly onSpeechProfileChange: (profile: SpeechProfile) => void;
  readonly identifySpeakers: boolean;
  readonly onIdentifySpeakersChange: (checked: boolean) => void;
  readonly language: string;
  readonly onLanguageChange: (language: string) => void;
  readonly sampleState: SampleState;
  readonly onTestSample: () => void;
  readonly ocrRegion: OcrRegion;
  readonly onResetOcrRegion: () => void;
  readonly busy: boolean;
  readonly busyLabel: string;
  readonly progress: number | null;
  readonly notice: string | null;
  readonly error: string | null;
  readonly fastInstalled: boolean;
  readonly accurateInstalled: boolean;
  readonly onExtract: () => void;
  readonly onReadSubtitleFile: () => void;
  readonly onOpenDialogue: () => void;
  readonly onOpenLocalAiSettings: () => void;
  readonly hasDraft: boolean;
}

const LANGUAGE_OPTIONS = [
  { value: 'auto', label: 'Automatic' },
  { value: 'zh', label: 'Chinese' },
  { value: 'en', label: 'English' },
  { value: 'ko', label: 'Korean' },
];

export function TranscriptPanelMock({
  source,
  onSourceChange,
  speechProfile,
  onSpeechProfileChange,
  identifySpeakers,
  onIdentifySpeakersChange,
  language,
  onLanguageChange,
  sampleState,
  onTestSample,
  ocrRegion,
  onResetOcrRegion,
  busy,
  busyLabel,
  progress,
  notice,
  error,
  fastInstalled,
  accurateInstalled,
  onExtract,
  onReadSubtitleFile,
  onOpenDialogue,
  onOpenLocalAiSettings,
  hasDraft,
}: TranscriptPanelMockProps) {
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const selectedProfileInstalled = speechProfile === 'fast' ? fastInstalled : accurateInstalled;

  function chooseSource(next: TranscriptSource) {
    if (next === 'embedded') return;
    onSourceChange(next);
  }

  return (
    <div className="kator-la-transcript">
      <div className="kator-la-transcript__intro">
        <h2 className="kator-la-transcript__title">Create transcript</h2>
        <p className="kator-la-transcript__lead">
          Kator recommends the best available source for this video. You can also choose another
          source below.
        </p>
      </div>

      <div className="kator-la-transcript__video">
        <span className="kator-section-label">For this video</span>
        <select className="kator-input kator-input--sm" defaultValue="episode-03.mkv">
          <option value="episode-03.mkv">episode-03.mkv</option>
        </select>
      </div>

      <fieldset className="kator-la-source-list" disabled={busy}>
        <legend className="kator-section-label">Where the text comes from</legend>
        <label className="kator-la-source" data-selected={source === 'burned' ? 'true' : undefined}>
          <input
            type="radio"
            name="transcript-source"
            checked={source === 'burned'}
            onChange={() => chooseSource('burned')}
          />
          <span className="kator-la-source__icon" aria-hidden="true">
            <CaptionsIcon size={16} />
          </span>
          <span className="kator-la-source__copy">
            <span className="kator-la-source__title-row">
              <span className="kator-la-source__title">Burned-in subtitles</span>
              <StatusBadge tone="info" label="Recommended" />
            </span>
            <span className="kator-la-source__desc">
              Text is already visible in the picture. Choose the subtitle area on the preview.
            </span>
          </span>
        </label>

        <label className="kator-la-source" data-selected={source === 'speech' ? 'true' : undefined}>
          <input
            type="radio"
            name="transcript-source"
            checked={source === 'speech'}
            onChange={() => chooseSource('speech')}
          />
          <span className="kator-la-source__icon" aria-hidden="true">
            <MicrophoneIcon size={16} />
          </span>
          <span className="kator-la-source__copy">
            <span className="kator-la-source__title-row">
              <span className="kator-la-source__title">Speech recognition</span>
              <StatusBadge tone="warning" label="Draft timing" />
            </span>
            <span className="kator-la-source__desc">
              Generate a draft from the soundtrack. Timing needs review.
            </span>
          </span>
        </label>

        <label className="kator-la-source" data-selected={source === 'file' ? 'true' : undefined}>
          <input
            type="radio"
            name="transcript-source"
            checked={source === 'file'}
            onChange={() => chooseSource('file')}
          />
          <span className="kator-la-source__icon" aria-hidden="true">
            <FileTextIcon size={16} />
          </span>
          <span className="kator-la-source__copy">
            <span className="kator-la-source__title">Subtitle file</span>
            <span className="kator-la-source__desc">
              Import an existing .srt, .vtt or .ass file.
            </span>
          </span>
        </label>

        <label className="kator-la-source kator-la-source--disabled" aria-disabled="true">
          <input
            type="radio"
            name="transcript-source"
            checked={source === 'embedded'}
            disabled
            onChange={() => chooseSource('embedded')}
          />
          <span className="kator-la-source__icon" aria-hidden="true">
            <CaptionsIcon size={16} />
          </span>
          <span className="kator-la-source__copy">
            <span className="kator-la-source__title">Embedded subtitles</span>
            <span className="kator-la-source__desc">This video has no text subtitle track.</span>
          </span>
        </label>
      </fieldset>

      {source === 'burned' ? (
        <div className="kator-la-transcript__options">
          <div className="kator-la-ocr-box">
            <div className="kator-la-ocr-box__head">
              <div>
                <span className="kator-section-label">Subtitle area</span>
                <p className="kator-la-hint">
                  Drag the box on the preview to frame the subtitle text. Keep it tight around the
                  line.
                </p>
              </div>
              <StatusBadge
                tone="neutral"
                label={`${String(Math.round(ocrRegion.w))}% × ${String(Math.round(ocrRegion.h))}%`}
              />
            </div>
            <div className="kator-la-ocr-box__actions">
              <Button
                size="sm"
                variant="secondary"
                disabled={sampleState === 'running'}
                onClick={onTestSample}
              >
                <PlayIcon size={14} />
                {sampleState === 'running' ? 'Testing…' : 'Test sample'}
              </Button>
              <Button size="sm" variant="ghost" onClick={onResetOcrRegion}>
                Reset area
              </Button>
            </div>
            {sampleState === 'running' ? (
              <Progress ariaLabel="Testing subtitle sample" label="Reading a short sample…" />
            ) : null}
            {sampleState === 'done' ? (
              <div className="kator-la-sample" role="status">
                <div className="kator-la-sample__crop" lang="zh">
                  你去哪儿？
                </div>
                <div className="kator-la-sample__copy">
                  <span className="kator-la-sample__title">
                    <CheckIcon size={14} /> Text recognized
                  </span>
                  <span className="kator-la-sample__meta">
                    “你去哪儿？” · 94% confidence · 0.2 s sample
                  </span>
                </div>
              </div>
            ) : null}
            <p className="kator-la-hint">
              Text timing follows when subtitles appear on screen, not when words are spoken. Check
              timing before dubbing.
            </p>
          </div>
          <Button variant="primary" size="md" disabled={busy} onClick={onExtract}>
            <CaptionsIcon size={16} />
            {busy ? busyLabel : 'Extract subtitles'}
          </Button>
        </div>
      ) : null}

      {source === 'speech' ? (
        <div className="kator-la-transcript__options">
          <div className="kator-la-speech-options">
            <span className="kator-section-label">Speed</span>
            <Segmented
              ariaLabel="Transcription speed"
              size="sm"
              fit="stretch"
              value={speechProfile}
              options={[
                { value: 'fast', label: 'Fast · CPU' },
                { value: 'accurate', label: 'Accurate · GPU' },
              ]}
              onChange={onSpeechProfileChange}
            />
            <p className="kator-la-hint">
              {speechProfile === 'fast'
                ? 'Quick draft. Best for a first pass or a computer without a graphics card.'
                : 'Uses the graphics card when available. Falls back to CPU with a visible notice.'}
            </p>
            <CheckField
              label="Identify speakers"
              checked={identifySpeakers}
              onChange={onIdentifySpeakersChange}
            />
            <div className="kator-la-transcript__field">
              <span className="kator-section-label">Language</span>
              <Select
                ariaLabel="Spoken language"
                size="sm"
                value={language}
                options={LANGUAGE_OPTIONS}
                onChange={onLanguageChange}
              />
            </div>
          </div>
          <Notice tone="warning">
            Speech recognition marks cue times approximately. Audio-only lines keep a timing-review
            warning until you correct them.
          </Notice>
          {!selectedProfileInstalled ? (
            <p className="kator-la-hint">
              This option needs a local model (
              {speechProfile === 'fast' ? '228.45 MiB' : '547.45 MiB'}) . Kator will ask before
              downloading it.
            </p>
          ) : null}
          <Button variant="primary" size="md" disabled={busy} onClick={onExtract}>
            <MicrophoneIcon size={16} />
            {busy ? busyLabel : 'Create draft transcript'}
          </Button>
        </div>
      ) : null}

      {source === 'file' ? (
        <div className="kator-la-transcript__options">
          <div className="kator-la-file-choice">
            <FileTextIcon size={16} />
            <span>Use an existing subtitle file already on this computer.</span>
          </div>
          <Button
            variant="primary"
            size="md"
            disabled={busy}
            onClick={() => setFilePickerOpen(true)}
          >
            <FileTextIcon size={16} />
            Choose subtitle file…
          </Button>
        </div>
      ) : null}

      {busy ? (
        <Progress
          ariaLabel={busyLabel}
          label={busyLabel}
          value={progress === null ? null : Math.round(progress * 100)}
        />
      ) : null}
      {notice ? (
        <Notice tone="success">
          {notice}
          {hasDraft ? (
            <>
              {' '}
              <Button size="sm" variant="ghost" onClick={onOpenDialogue}>
                Open dialogue
              </Button>
            </>
          ) : null}
        </Notice>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}

      {hasDraft ? (
        <div className="kator-la-transcript__draft">
          <span className="kator-section-label">Current transcript</span>
          <div className="kator-la-transcript__draft-row">
            <div>
              <span className="kator-la-transcript__draft-title">Burned-in subtitles</span>
              <span className="kator-la-transcript__draft-meta kator-muted">
                episode-03.mkv · 8 lines · draft
              </span>
            </div>
            <Button size="sm" variant="secondary" onClick={onOpenDialogue}>
              Review dialogue
            </Button>
          </div>
        </div>
      ) : null}

      <Section title="Details" defaultOpen={false}>
        <dl className="kator-kv-list">
          <dt>Subtitle recognition</dt>
          <dd>PP-OCRv6 Small · 29.69 MiB · Apache-2.0 · on this computer</dd>
          <dt>Fast transcription</dt>
          <dd>SenseVoiceSmall INT8 · 228.45 MiB · {fastInstalled ? 'installed' : 'available'}</dd>
          <dt>Accurate transcription</dt>
          <dd>
            Whisper Large v3 Turbo · 547.45 MiB · {accurateInstalled ? 'installed' : 'available'}
          </dd>
          <dt>Speaker identification</dt>
          <dd>Pyannote 3 + CAM++ · 28.44 MiB · on this computer</dd>
        </dl>
        <Button size="sm" variant="ghost" onClick={onOpenLocalAiSettings}>
          Manage local models in Settings…
        </Button>
      </Section>

      <Modal
        open={filePickerOpen}
        onClose={() => setFilePickerOpen(false)}
        title="Choose a subtitle file"
        description="Kator reads the file and never changes it. The video’s own picture is not touched."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setFilePickerOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setFilePickerOpen(false);
                onReadSubtitleFile();
              }}
            >
              Read subtitles
            </Button>
          </>
        }
      >
        <ul className="kator-la-file-list" aria-label="Subtitle files">
          <li>
            <label className="kator-la-file-row">
              <input type="radio" name="subtitle-file" defaultChecked />
              <span>
                <span className="kator-la-file-name">episode-03.zh.srt</span>
                <span className="kator-muted">Chinese · 42 KB · UTF-8</span>
              </span>
            </label>
          </li>
        </ul>
      </Modal>
    </div>
  );
}
