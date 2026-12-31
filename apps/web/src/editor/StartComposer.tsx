import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { ProjectCover } from '../agent-client.js';
import { useI18n } from '../i18n/index.js';
import { ChevronDownIcon, CloseIcon, FilmIcon, PaperclipIcon, PlayIcon } from '../ui/icons.js';
import { Button, DropdownMenu, IconButton, Notice } from '../ui/primitives.js';
import { ModelPicker } from './AgentChatPanel.js';
import { EditModeMenu } from './EditModePicker.js';
import type { AgentSettingsConfig } from './SettingsDialog.js';
import { PROMPT_SHAPES, type ProjectShape } from './project-shapes.js';

/** A file chosen for the prompt: a path in the desktop app, its contents in a browser. */
export interface StartAttachment {
  readonly key: string;
  readonly name: string;
  readonly path?: string;
  readonly file?: File;
}

const MAX_HEIGHT_PX = 160;
/** More than this many files are folded behind a count, so the page keeps its shape. */
const SHOWN_ATTACHMENTS = 4;

/** Square thumbnail preview for an attached file in the Home composer. */
function AttachmentThumb({
  item,
  loadThumb,
}: {
  readonly item: StartAttachment;
  readonly loadThumb?: ((path: string) => Promise<ProjectCover>) | undefined;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [isServerImage, setIsServerImage] = useState(false);
  const lower = item.name.toLowerCase();
  const isImage = /\.(png|jpe?g|webp|gif|svg|avif)$/.test(lower);
  const isVideo = /\.(mp4|webm|mov|mkv|m4v)$/.test(lower);

  const fetchThumb = useEffectEvent((path: string) => loadThumb?.(path));
  const hasLoadThumb = Boolean(loadThumb);

  useEffect(() => {
    if (item.file && (isImage || isVideo)) {
      const next = URL.createObjectURL(item.file);
      setIsServerImage(false);
      setUrl(next);
      return () => URL.revokeObjectURL(next);
    }
    if (item.path && hasLoadThumb && (isImage || isVideo)) {
      let current = true;
      fetchThumb(item.path)?.then(
        (res) => {
          if (current && res.image) {
            setIsServerImage(true);
            setUrl(res.image);
          }
        },
        () => {},
      );
      return () => {
        current = false;
      };
    }
    setUrl(null);
  }, [item.file, item.path, hasLoadThumb, isImage, isVideo]);

  if (url && (isImage || isServerImage)) {
    return (
      <>
        <img className="kator-start__attach-media" src={url} alt="" draggable={false} />
        {isVideo ? (
          <span className="kator-start__attach-play" aria-hidden="true">
            <PlayIcon size={16} />
          </span>
        ) : null}
      </>
    );
  }
  if (url && isVideo) {
    return (
      <>
        <video
          className="kator-start__attach-media"
          src={url}
          muted
          playsInline
          preload="metadata"
        />
        <span className="kator-start__attach-play" aria-hidden="true">
          <PlayIcon size={16} />
        </span>
      </>
    );
  }
  return (
    <span className="kator-start__attach-fallback" aria-hidden="true">
      {isVideo ? <PlayIcon size={16} /> : <FilmIcon size={16} />}
      <span className="kator-start__attach-label">{item.name}</span>
    </span>
  );
}

/** Proportional frame outline for each video orientation/ratio. */
function ShapeGlyph({ shape }: { readonly shape: ProjectShape }) {
  const max = 12;
  const width = shape.width >= shape.height ? max : Math.round((max * shape.width) / shape.height);
  const height = shape.height >= shape.width ? max : Math.round((max * shape.height) / shape.width);
  return (
    <span className="kator-start__shape-glyph" aria-hidden="true">
      <span style={{ width: `${String(width)}px`, height: `${String(height)}px` }} />
    </span>
  );
}

/** The prompt on Home: what the video is about, its media, its shape and the agent that makes it. */
export function StartComposer({
  prompt,
  onPromptChange,
  attachments,
  loadThumb,
  onAttach,
  onRemoveAttachment,
  shape,
  onShapeChange,
  agent,
  agentKnown,
  onOpenAgentSettings,
  busy,
  onCreate,
}: {
  readonly prompt: string;
  readonly onPromptChange: (prompt: string) => void;
  readonly attachments: readonly StartAttachment[];
  readonly loadThumb?: ((path: string) => Promise<ProjectCover>) | undefined;
  readonly onAttach: () => void;
  readonly onRemoveAttachment: (key: string) => void;
  readonly shape: ProjectShape;
  readonly onShapeChange: (shape: ProjectShape) => void;
  readonly agent: AgentSettingsConfig | undefined;
  /** False until the server said which providers there are, so none is not claimed too early. */
  readonly agentKnown: boolean;
  readonly onOpenAgentSettings: (() => void) | undefined;
  readonly busy: boolean;
  readonly onCreate: () => void;
}) {
  const { t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [showAll, setShowAll] = useState(false);
  const provider = agent?.provider ?? null;
  const canCreate = !busy && provider !== null && prompt.trim() !== '';
  const shown = showAll ? attachments : attachments.slice(0, SHOWN_ATTACHMENTS);
  const hidden = attachments.length - shown.length;

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${String(Math.min(el.scrollHeight, MAX_HEIGHT_PX))}px`;
  }, [prompt]);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canCreate && !event.repeat) onCreate();
  }

  return (
    <div className="kator-start__composer">
      <div className="kator-chat-input">
        {attachments.length > 0 ? (
          <ul
            className="kator-chat-attachments kator-start__attachments"
            aria-label={t('agent.attach.listAria')}
          >
            {shown.map((item) => (
              <li key={item.key} className="kator-start__attach-tile" title={item.name}>
                <AttachmentThumb item={item} loadThumb={loadThumb} />
                <IconButton
                  aria-label={t('agent.attach.removeItem', { name: item.name })}
                  title={t('common.remove')}
                  variant="ghost"
                  className="kator-start__attach-remove"
                  disabled={busy}
                  onClick={() => {
                    onRemoveAttachment(item.key);
                    // The button is gone, and with it the focus.
                    textareaRef.current?.focus();
                  }}
                >
                  <CloseIcon size={12} />
                </IconButton>
              </li>
            ))}
            {hidden > 0 ? (
              <li>
                <Button
                  variant="ghost"
                  aria-label={t('start.prompt.moreAria', { count: hidden })}
                  onClick={() => {
                    setShowAll(true);
                    textareaRef.current?.focus();
                  }}
                >
                  {t('start.prompt.more', { count: hidden })}
                </Button>
              </li>
            ) : null}
          </ul>
        ) : null}
        <textarea
          ref={textareaRef}
          className="kator-chat-textarea"
          rows={2}
          aria-label={t('start.prompt.aria')}
          placeholder={t('start.prompt.placeholder')}
          value={prompt}
          readOnly={busy}
          onChange={(event) => onPromptChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="kator-chat-input__footer kator-start__composer-footer">
          <IconButton
            aria-label={t('start.prompt.attach')}
            title={t('start.prompt.attach')}
            variant="ghost"
            className="kator-chat-attach"
            disabled={busy}
            onClick={onAttach}
          >
            <PaperclipIcon size={16} />
          </IconButton>
          <DropdownMenu
            variant="ghost"
            size="sm"
            ariaLabel={t('start.prompt.shapeAria')}
            disabled={busy}
            triggerLabel={
              <>
                <ShapeGlyph shape={shape} />
                <span>
                  {shape.id === 'wide'
                    ? t('start.orientation.landscape')
                    : shape.id === 'reel'
                      ? t('start.orientation.portrait')
                      : t(shape.labelKey)}
                </span>
                <ChevronDownIcon size={12} />
              </>
            }
            items={PROMPT_SHAPES.map((item) => ({
              id: item.id,
              label:
                item.id === 'wide'
                  ? t('start.orientation.landscape')
                  : item.id === 'reel'
                    ? t('start.orientation.portrait')
                    : t(item.labelKey),
              shortcut: item.ratio,
              icon: <ShapeGlyph shape={item} />,
              onSelect: () => onShapeChange(item),
            }))}
          />
          <div className="kator-start__composer-send">
            {agent && provider ? (
              <ModelPicker
                provider={provider}
                isRunning={busy}
                providerOptions={agent.providerOptions}
                model={agent.model}
                modelOptions={agent.modelOptions}
                reasoningEffort={agent.reasoningEffort}
                onProviderChange={(next) => agent.onProviderChange?.(next)}
                onModelChange={(next) => agent.onModelChange?.(next)}
                onReasoningChange={agent.onReasoningChange}
                footer={
                  agent.onEditModeChange ? (
                    <EditModeMenu
                      mode={agent.editMode ?? 'propose'}
                      onChange={agent.onEditModeChange}
                      disabled={busy}
                    />
                  ) : null
                }
              />
            ) : null}
            <Button
              size="md"
              variant="primary"
              disabled={!canCreate}
              data-agent-confirm="Creates a new project folder on disk and starts an AI session"
              onClick={onCreate}
            >
              {t('start.prompt.create')}
            </Button>
          </div>
        </div>
      </div>
      {agentKnown && !provider ? (
        <Notice tone="neutral" className="kator-start__provider-notice">
          <div className="kator-start__composer-notice">
            <span>
              {t(
                (agent?.installedProviders?.length ?? 0) > 0
                  ? 'agent.allProvidersOff'
                  : 'start.prompt.noProvider',
              )}
            </span>
            {onOpenAgentSettings ? (
              <Button variant="secondary" onClick={onOpenAgentSettings}>
                {t('agent.providerSettings')}
              </Button>
            ) : null}
          </div>
        </Notice>
      ) : null}
    </div>
  );
}
