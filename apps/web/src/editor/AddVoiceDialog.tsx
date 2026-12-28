import { useEffect, useId, useRef, useState } from 'react';
import type { UserVoicePreset } from '@kator/contracts';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { PlayIcon, StopIcon, UploadIcon } from '../ui/icons.js';
import {
  Button,
  CheckField,
  Field,
  IconButton,
  InlineError,
  Input,
  Modal,
  Tooltip,
} from '../ui/primitives.js';
import type { DubbingClient } from './dubbing-client.js';

const ERROR_KEYS: Readonly<Record<string, MessageKey>> = {
  USER_VOICE_TOO_LARGE: 'voices.add.error.tooLarge',
  USER_VOICE_DURATION_OUT_OF_RANGE: 'voices.add.error.duration',
  USER_VOICE_TRANSCODE_FAILED: 'voices.add.error.unreadable',
  USER_VOICE_LIST_UNREADABLE: 'voices.error.listUnreadable',
};

const MAX_BYTES = 10 * 1024 * 1024;
const MIN_SECONDS = 1;
const MAX_SECONDS = 30;

/** Plays the chosen file, and measures it. A length the browser cannot tell stays undefined. */
function useRecording(file: File | null) {
  const [seconds, setSeconds] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    setSeconds(undefined);
    setPlaying(false);
    setFailed(false);
    if (!file) return undefined;
    const url = URL.createObjectURL(file);
    const audio = new Audio(url);
    player.current = audio;
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration)) setSeconds(audio.duration);
    };
    audio.onended = () => setPlaying(false);
    return () => {
      audio.onloadedmetadata = null;
      audio.onended = null;
      audio.pause();
      player.current = null;
      URL.revokeObjectURL(url);
    };
  }, [file]);
  const toggle = () => {
    const audio = player.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
      audio.currentTime = 0;
      setPlaying(false);
      return;
    }
    setPlaying(true);
    setFailed(false);
    audio.play().catch(() => {
      if (player.current !== audio) return;
      setPlaying(false);
      setFailed(true);
    });
  };
  return { seconds, playing, failed, toggle };
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('USER_VOICE_TRANSCODE_FAILED'));
    reader.readAsDataURL(file);
  });
}

/** Saves a recording as a voice on this computer. What was typed stays when saving fails. */
export function AddVoiceDialog({
  client,
  onClose,
  onAdded,
}: {
  readonly client: DubbingClient;
  readonly onClose: () => void;
  readonly onAdded?: ((voice: UserVoicePreset) => void) | undefined;
}) {
  const { t, formatBytes } = useI18n();
  const detailsId = useId();
  const [name, setName] = useState('');
  const [transcript, setTranscript] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const recording = useRecording(file);
  const { seconds } = recording;
  const fileProblem: MessageKey | null = !file
    ? null
    : file.size > MAX_BYTES
      ? 'voices.add.error.tooLarge'
      : seconds !== undefined && (seconds < MIN_SECONDS || seconds > MAX_SECONDS)
        ? 'voices.add.error.duration'
        : recording.failed
          ? 'sounds.playFailed'
          : null;
  // A file this window cannot play may still be one Kator can read.
  const unusable = fileProblem !== null && !recording.failed;
  const missing: MessageKey | null =
    !file || unusable
      ? 'voices.add.needsRecording'
      : !name.trim()
        ? 'voices.add.needsName'
        : !transcript.trim()
          ? 'voices.add.needsTranscript'
          : !authorized
            ? 'voices.add.needsConsent'
            : null;

  function choose(next: File | undefined) {
    if (!next || saving) return;
    setError(null);
    setFile(next);
  }

  async function save() {
    if (!file || missing || saving) return;
    setSaving(true);
    setError(null);
    try {
      const voice = await client.createUserVoice({
        label: name.trim(),
        referenceText: transcript.trim(),
        authorized,
        audioBase64: await readAsDataUrl(file),
      });
      onAdded?.(voice);
      onClose();
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      setError(t(ERROR_KEYS[code] ?? 'voices.add.error.failed'));
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="sm"
      title={t('voices.add.title')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Tooltip content={missing ? t(missing) : ''} disabled={missing === null}>
            <Button
              variant="primary"
              disabled={missing !== null || saving}
              focusableWhenDisabled={missing !== null}
              data-agent-confirm="Saves this recording as a voice on this computer"
              onClick={() => void save()}
            >
              {t('voices.add.save')}
            </Button>
          </Tooltip>
        </>
      }
    >
      <div className="kator-stack">
        <Field label={t('voices.add.recording')}>
          <div
            className="kator-voice-file"
            data-active={dropActive || undefined}
            data-chosen={file !== null || undefined}
            onDragEnter={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setDropActive(!saving);
            }}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onDragLeave={(event) => {
              event.stopPropagation();
              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                setDropActive(false);
            }}
            onDrop={(event) => {
              // The editor behind this dialog would import it as media.
              event.preventDefault();
              event.stopPropagation();
              setDropActive(false);
              choose(event.dataTransfer.files[0]);
            }}
          >
            {file ? (
              <IconButton
                aria-label={t(recording.playing ? 'sounds.stop' : 'sounds.play', {
                  name: file.name,
                })}
                size="md"
                onClick={recording.toggle}
              >
                {recording.playing ? <StopIcon size={16} /> : <PlayIcon size={16} />}
              </IconButton>
            ) : null}
            <label className="kator-voice-file__pick">
              <input
                type="file"
                className="kator-sr-only"
                aria-label={t('voices.add.recording')}
                aria-describedby={detailsId}
                accept="audio/*"
                disabled={saving}
                onChange={(event) => {
                  choose(event.target.files?.[0]);
                  // Choosing the same file again has to count as a choice.
                  event.target.value = '';
                }}
              />
              {file ? null : <UploadIcon size={20} />}
              <span id={detailsId} className="kator-voice-file__text">
                <span className="kator-voice-file__name">
                  {file ? file.name : t('voices.add.choose')}
                </span>
                <span className="kator-voice-file__meta">
                  {file
                    ? [
                        seconds === undefined
                          ? null
                          : t('sounds.seconds', { count: seconds.toFixed(1) }),
                        formatBytes(file.size),
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : t('voices.add.recordingHint')}
                </span>
              </span>
              {file ? (
                <span className="kator-voice-file__replace" aria-hidden="true">
                  {t('voices.add.replace')}
                </span>
              ) : null}
            </label>
          </div>
          {fileProblem ? <InlineError>{t(fileProblem)}</InlineError> : null}
        </Field>
        <Field label={t('voices.add.name')}>
          <Input
            ariaLabel={t('voices.add.name')}
            value={name}
            onValueChange={setName}
            disabled={saving}
          />
        </Field>
        <Field label={t('voices.add.transcript')} hint={t('voices.add.transcriptHint')}>
          <textarea
            className="kator-textarea"
            aria-label={t('voices.add.transcript')}
            lang="km"
            rows={3}
            value={transcript}
            onChange={(event) => setTranscript(event.target.value)}
            disabled={saving}
          />
        </Field>
        <CheckField
          label={t('voices.add.consent')}
          checked={authorized}
          disabled={saving}
          onChange={setAuthorized}
        />
        {error ? <InlineError>{error}</InlineError> : null}
      </div>
    </Modal>
  );
}
