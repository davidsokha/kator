import { useMemo, useState } from 'react';
import {
  AlertTriangleIcon,
  CheckIcon,
  CloseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  TranslateIcon,
  VolumeIcon,
} from '../../ui/icons.js';
import {
  Button,
  CheckField,
  DropdownMenu,
  EmptyState,
  Input,
  Section,
  Segmented,
  Select,
  StatusBadge,
  ToggleButton,
  type ContextMenuEntry,
} from '../../ui/primitives.js';
import { formatClock } from '../clock.js';
import {
  FILTER_OPTIONS,
  findVoice,
  formatShortTime,
  lineHasTimingIssue,
  lineNeedsAttention,
  VOICE_OPTIONS,
  type Character,
  type DialogueFilter,
  type DialogueLine,
  type LineStatus,
} from './data.js';

export type DialogueViewMode = 'dialogue' | 'subtitles';

interface DialogueViewProps {
  readonly lines: readonly DialogueLine[];
  readonly characters: readonly Character[];
  readonly selectedLineId: string | null;
  readonly selectedCharacterId: string | null;
  readonly previewingLineId: string | null;
  readonly playingVoiceId: string | null;
  readonly generatingLineIds: ReadonlySet<string>;
  readonly onSelectLine: (lineId: string) => void;
  readonly onPreviewLine: (lineId: string) => void;
  readonly onChangeLine: (
    lineId: string,
    patch: { readonly original?: string; readonly translated?: string },
  ) => void;
  readonly onChangeCharacterName: (characterId: string, name: string) => void;
  readonly onChangeCharacterVoice: (characterId: string, voiceId: string | null) => void;
  readonly onMergeCharacter: (sourceId: string, targetId: string) => void;
  readonly onSelectCharacter: (characterId: string) => void;
  readonly onPreviewVoice: (characterId: string) => void;
  readonly onGenerateSelected: () => void;
  readonly onGenerateMissing: () => void;
  readonly onRegenerateChanged: () => void;
  readonly onGenerateCharacter: (characterId: string) => void;
  readonly onOpenTranslation: () => void;
}

function statusBadge(status: LineStatus) {
  switch (status) {
    case 'ready':
      return <StatusBadge tone="success" icon={<CheckIcon size={12} />} label="Ready" />;
    case 'changed':
      return <StatusBadge tone="info" icon={<PencilIcon size={12} />} label="Changed" />;
    case 'too-long':
      return <StatusBadge tone="warning" icon={<AlertTriangleIcon size={12} />} label="Too long" />;
    case 'missing-voice':
      return (
        <StatusBadge tone="warning" icon={<AlertTriangleIcon size={12} />} label="Missing voice" />
      );
    case 'failed':
      return <StatusBadge tone="danger" icon={<CloseIcon size={12} />} label="Failed" />;
    case 'needs-review':
      return (
        <StatusBadge tone="warning" icon={<AlertTriangleIcon size={12} />} label="Needs review" />
      );
  }
}

function CharacterCell({
  character,
  colorIndex,
  onSelectCharacter,
}: {
  readonly character: Character | null;
  readonly colorIndex: number;
  readonly onSelectCharacter: (id: string) => void;
}) {
  if (!character) {
    return <span className="kator-muted">Unassigned</span>;
  }
  return (
    <button
      type="button"
      className="kator-la-character-cell"
      data-speaker={String((colorIndex % 6) + 1)}
      title={`Open ${character.name} in the character inspector`}
      onClick={(event) => {
        event.stopPropagation();
        onSelectCharacter(character.id);
      }}
    >
      <span className="kator-la-character-cell__dot" aria-hidden="true" />
      <span>{character.name}</span>
    </button>
  );
}

export function DialogueView({
  lines,
  characters,
  selectedLineId,
  selectedCharacterId,
  previewingLineId,
  playingVoiceId,
  generatingLineIds,
  onSelectLine,
  onPreviewLine,
  onChangeLine,
  onChangeCharacterName,
  onChangeCharacterVoice,
  onMergeCharacter,
  onSelectCharacter,
  onPreviewVoice,
  onGenerateSelected,
  onGenerateMissing,
  onRegenerateChanged,
  onGenerateCharacter,
  onOpenTranslation,
}: DialogueViewProps) {
  const [viewMode, setViewMode] = useState<DialogueViewMode>('dialogue');
  const [lineFilter, setLineFilter] = useState<DialogueFilter>('all');
  const [characterFilter, setCharacterFilter] = useState('all');

  const characterById = useMemo(
    () => new Map(characters.map((character) => [character.id, character])),
    [characters],
  );
  const colorIndex = (characterId: string | null) =>
    characters.findIndex((character) => character.id === characterId);

  const filteredLines = useMemo(
    () =>
      lines.filter((line) => {
        if (characterFilter !== 'all' && line.characterId !== characterFilter) return false;
        if (lineFilter === 'all') return true;
        if (lineFilter === 'untranslated') return line.translated.trim() === '';
        if (lineFilter === 'timing') return lineHasTimingIssue(line);
        return lineNeedsAttention(line);
      }),
    [lines, lineFilter, characterFilter],
  );

  const filterCounts = useMemo(
    () => ({
      all: lines.length,
      untranslated: lines.filter((line) => line.translated.trim() === '').length,
      timing: lines.filter(lineHasTimingIssue).length,
      attention: lines.filter(lineNeedsAttention).length,
    }),
    [lines],
  );

  const selectedLine = lines.find((line) => line.id === selectedLineId) ?? null;
  const hasAssignedVoice = (line: DialogueLine) =>
    Boolean(line.characterId && characterById.get(line.characterId)?.voiceId);
  const missingCount = lines.filter(
    (line) =>
      line.generated === null &&
      line.status !== 'missing-voice' &&
      line.translated.trim() !== '' &&
      hasAssignedVoice(line),
  ).length;
  const changedCount = lines.filter(
    (line) => line.generated !== null && line.status === 'changed' && hasAssignedVoice(line),
  ).length;
  const selectedCharacter = selectedCharacterId
    ? (characterById.get(selectedCharacterId) ?? null)
    : null;
  const selectedLineVoice = selectedLine
    ? findVoice(
        selectedLine.characterId
          ? (characterById.get(selectedLine.characterId)?.voiceId ?? null)
          : null,
      )
    : null;
  const selectedLineCanGenerate = Boolean(
    selectedLine &&
    selectedLine.translated.trim() !== '' &&
    selectedLine.characterId &&
    characterById.get(selectedLine.characterId)?.voiceId,
  );
  const selectedCharacterLines = selectedCharacter
    ? lines.filter((line) => line.characterId === selectedCharacter.id)
    : [];
  const selectedCharacterVoice = selectedCharacter ? findVoice(selectedCharacter.voiceId) : null;
  const selectedCharacterNeedsGeneration = selectedCharacter
    ? selectedCharacterLines.filter(
        (line) => line.status !== 'ready' && line.translated.trim() !== '',
      ).length
    : 0;

  const mergeItems: readonly ContextMenuEntry[] = selectedCharacter
    ? characters
        .filter((character) => character.id !== selectedCharacter.id)
        .map((character) => ({
          id: `merge-${character.id}`,
          label: `Merge into ${character.name}`,
          onSelect: () => onMergeCharacter(selectedCharacter.id, character.id),
        }))
    : [];

  return (
    <div className="kator-la-dialogue" data-view={viewMode}>
      <div className="kator-la-dialogue__toolbar">
        <Segmented
          ariaLabel="Subtitle view"
          size="sm"
          fit="content"
          value={viewMode}
          options={[
            { value: 'dialogue', label: 'Dialogue' },
            { value: 'subtitles', label: 'Subtitles' },
          ]}
          onChange={setViewMode}
        />
        <div className="kator-la-dialogue__filters" role="group" aria-label="Filter lines">
          {FILTER_OPTIONS.map((option) => (
            <ToggleButton
              key={option.value}
              size="sm"
              variant="ghost"
              pressed={lineFilter === option.value}
              onPressedChange={() => setLineFilter(option.value)}
            >
              <span>
                {option.label}{' '}
                <span className="kator-num kator-muted">{filterCounts[option.value]}</span>
              </span>
            </ToggleButton>
          ))}
        </div>
        <div className="kator-la-dialogue__character-filter">
          <span className="kator-sr-only">Filter by character</span>
          <Select
            ariaLabel="Filter by character"
            size="sm"
            value={characterFilter}
            options={[
              { value: 'all', label: 'All characters' },
              ...characters.map((character) => ({
                value: character.id,
                label: character.name,
              })),
            ]}
            onChange={setCharacterFilter}
          />
        </div>
        <Button size="sm" variant="secondary" onClick={onOpenTranslation}>
          <TranslateIcon size={14} />
          Translate…
        </Button>
      </div>

      <div className="kator-la-dialogue__body">
        <div className="kator-la-dialogue__table-wrap">
          {viewMode === 'dialogue' ? (
            <table className="kator-la-table kator-la-table--dialogue">
              <caption className="kator-sr-only">
                Bilingual dialogue lines with character, voice and generation state
              </caption>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Character</th>
                  <th scope="col">Original</th>
                  <th scope="col">Khmer</th>
                  <th scope="col">Voice</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredLines.map((line) => {
                  const character = line.characterId
                    ? (characterById.get(line.characterId) ?? null)
                    : null;
                  const voice = findVoice(character?.voiceId ?? null);
                  const selected = line.id === selectedLineId;
                  const generating = generatingLineIds.has(line.id);
                  const previewing = previewingLineId === line.id;
                  return (
                    <tr
                      key={line.id}
                      className="kator-la-table__row"
                      data-selected={selected ? 'true' : undefined}
                      data-line-id={line.id}
                      onClick={() => onSelectLine(line.id)}
                    >
                      <td className="kator-la-table__time">
                        <button
                          type="button"
                          className="kator-la-play-line"
                          aria-label={
                            previewing
                              ? `Stop previewing line at ${formatShortTime(line.start)}`
                              : `Play line at ${formatShortTime(line.start)}`
                          }
                          title={previewing ? 'Stop line preview' : 'Play this line'}
                          aria-pressed={previewing}
                          onClick={(event) => {
                            event.stopPropagation();
                            onPreviewLine(line.id);
                          }}
                        >
                          <PlayIcon size={12} />
                        </button>
                        <span className="kator-num">{formatClock(line.start, 2)}</span>
                        <span className="kator-la-table__duration kator-num kator-muted">
                          {(line.end - line.start).toFixed(1)}s
                        </span>
                      </td>
                      <td className="kator-la-table__character">
                        <CharacterCell
                          character={character}
                          colorIndex={colorIndex(line.characterId)}
                          onSelectCharacter={(id) => {
                            onSelectLine(line.id);
                            onSelectCharacter(id);
                          }}
                        />
                      </td>
                      <td>
                        <textarea
                          className="kator-la-cell-input kator-la-cell-input--original"
                          aria-label={`Original text at ${formatShortTime(line.start)}`}
                          lang="zh"
                          rows={1}
                          value={line.original}
                          onFocus={() => onSelectLine(line.id)}
                          onChange={(event) =>
                            onChangeLine(line.id, { original: event.target.value })
                          }
                        />
                      </td>
                      <td>
                        <textarea
                          className="kator-la-cell-input kator-la-cell-input--khmer"
                          aria-label={`Khmer text at ${formatShortTime(line.start)}`}
                          lang="km"
                          rows={1}
                          value={line.translated}
                          placeholder="Add Khmer text…"
                          onFocus={() => onSelectLine(line.id)}
                          onChange={(event) =>
                            onChangeLine(line.id, { translated: event.target.value })
                          }
                        />
                      </td>
                      <td className="kator-la-table__voice">
                        {voice ? (
                          <span>{voice.name}</span>
                        ) : (
                          <span className="kator-muted">Unassigned</span>
                        )}
                      </td>
                      <td className="kator-la-table__status">
                        {generating ? (
                          <StatusBadge tone="info" label="Generating…" />
                        ) : (
                          statusBadge(line.status)
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredLines.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="kator-la-table__empty">
                      No lines match this filter.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          ) : (
            <table className="kator-la-table kator-la-table--subtitles">
              <caption className="kator-sr-only">Standard subtitle table with Khmer lines</caption>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Character</th>
                  <th scope="col">Khmer subtitle</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredLines.map((line) => {
                  const character = line.characterId
                    ? (characterById.get(line.characterId) ?? null)
                    : null;
                  const selected = line.id === selectedLineId;
                  return (
                    <tr
                      key={line.id}
                      className="kator-la-table__row"
                      data-selected={selected ? 'true' : undefined}
                      onClick={() => onSelectLine(line.id)}
                    >
                      <td className="kator-la-table__time">
                        <span className="kator-num">{formatClock(line.start, 2)}</span>
                        <span className="kator-la-table__duration kator-num kator-muted">
                          {(line.end - line.start).toFixed(1)}s
                        </span>
                      </td>
                      <td>
                        <CharacterCell
                          character={character}
                          colorIndex={colorIndex(line.characterId)}
                          onSelectCharacter={(id) => {
                            onSelectLine(line.id);
                            onSelectCharacter(id);
                          }}
                        />
                      </td>
                      <td>
                        <textarea
                          className="kator-la-cell-input kator-la-cell-input--khmer"
                          aria-label={`Subtitle text at ${formatShortTime(line.start)}`}
                          lang="km"
                          rows={1}
                          value={line.translated}
                          placeholder="Add Khmer text…"
                          onFocus={() => onSelectLine(line.id)}
                          onChange={(event) =>
                            onChangeLine(line.id, { translated: event.target.value })
                          }
                        />
                      </td>
                      <td className="kator-la-table__status">{statusBadge(line.status)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {viewMode === 'dialogue' ? (
          <aside className="kator-la-character" aria-label="Character inspector">
            {selectedCharacter ? (
              <>
                <div className="kator-la-character__head">
                  <span className="kator-section-label">Character</span>
                  <h3 className="kator-la-character__name">{selectedCharacter.name}</h3>
                </div>
                <label className="kator-la-character__field">
                  <span className="kator-section-label">Display name</span>
                  <Input
                    ariaLabel="Display name"
                    size="md"
                    value={selectedCharacter.name}
                    onValueChange={(value) => onChangeCharacterName(selectedCharacter.id, value)}
                  />
                </label>
                <dl className="kator-kv-list kator-la-character__facts">
                  <dt>Dialogue lines</dt>
                  <dd className="kator-num">{selectedCharacterLines.length}</dd>
                  <dt>Assigned voice</dt>
                  <dd>{selectedCharacterVoice?.name ?? 'Unassigned'}</dd>
                  <dt>Language</dt>
                  <dd>Khmer</dd>
                </dl>
                <div className="kator-la-character__reference">
                  <span className="kator-section-label">Reference audio</span>
                  {selectedCharacter.reference ? (
                    <span className="kator-la-reference">
                      <span>
                        {selectedCharacter.reference.name} ·{' '}
                        {selectedCharacter.reference.seconds.toFixed(1)} s
                      </span>
                      <StatusBadge
                        tone={selectedCharacter.reference.authorized ? 'success' : 'warning'}
                        icon={<CheckIcon size={12} />}
                        label={
                          selectedCharacter.reference.authorized ? 'Authorized' : 'Needs consent'
                        }
                      />
                    </span>
                  ) : (
                    <span className="kator-muted">None · built-in voice</span>
                  )}
                </div>
                <div className="kator-la-character__field">
                  <span className="kator-section-label">Voice</span>
                  <Select
                    ariaLabel={`Voice for ${selectedCharacter.name}`}
                    size="md"
                    value={selectedCharacter.voiceId ?? 'none'}
                    options={VOICE_OPTIONS}
                    onChange={(value) =>
                      onChangeCharacterVoice(selectedCharacter.id, value === 'none' ? null : value)
                    }
                  />
                </div>
                <div className="kator-la-character__actions">
                  <Button
                    size="sm"
                    variant={playingVoiceId === selectedCharacter.id ? 'primary' : 'secondary'}
                    disabled={!selectedCharacter.voiceId}
                    onClick={() => onPreviewVoice(selectedCharacter.id)}
                  >
                    <VolumeIcon size={14} />
                    {playingVoiceId === selectedCharacter.id ? 'Playing sample…' : 'Preview voice'}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!selectedCharacter.voiceId || selectedCharacterNeedsGeneration === 0}
                    title={
                      !selectedCharacter.voiceId
                        ? 'Assign a voice first.'
                        : selectedCharacterNeedsGeneration === 0
                          ? 'All lines for this character are ready.'
                          : 'Generate lines that need audio for this character'
                    }
                    onClick={() => onGenerateCharacter(selectedCharacter.id)}
                  >
                    <PlayIcon size={14} />
                    Generate lines
                  </Button>
                  <DropdownMenu
                    triggerLabel="Merge…"
                    ariaLabel="Merge character"
                    title="Move this character's lines into another character"
                    size="sm"
                    variant="secondary"
                    items={mergeItems}
                    disabled={mergeItems.length === 0}
                  />
                </div>
                <p className="kator-la-character__hint">
                  References stay in this project. Speaker detection never establishes a real
                  identity or authorizes a voice on its own.
                </p>
                <Section title="Advanced voice" defaultOpen={false}>
                  <CheckField
                    label="VoxCPM2 (experimental)"
                    checked={false}
                    disabled
                    onChange={() => {}}
                  />
                  <p className="kator-la-character__hint">
                    Higher-quality Khmer speech stays experimental until quality and speed
                    acceptance is complete.
                  </p>
                </Section>
              </>
            ) : (
              <EmptyState
                title="Select a character"
                description="Pick a character in the table to assign a voice, preview a sample or merge lines."
              />
            )}
          </aside>
        ) : null}
      </div>

      {viewMode === 'dialogue' ? (
        <div className="kator-la-dialogue__actions">
          <div className="kator-la-dialogue__selection">
            {selectedLine ? (
              <>
                <span className="kator-la-dialogue__selection-title">
                  {selectedLine.characterId
                    ? (characterById.get(selectedLine.characterId)?.name ?? 'Unassigned')
                    : 'Unassigned'}{' '}
                  · {formatShortTime(selectedLine.start)}
                </span>
                <span className="kator-muted">
                  {selectedLine.translated.trim()
                    ? statusBadge(selectedLine.status)
                    : statusBadge('needs-review')}
                  {selectedLine.characterId && !selectedLineVoice ? ' · Needs a voice' : ''}
                </span>
              </>
            ) : (
              <span className="kator-muted">Select a line to generate its dialogue.</span>
            )}
          </div>
          <div className="kator-la-dialogue__generate" role="group" aria-label="Generate dialogue">
            <Button
              size="sm"
              variant="primary"
              disabled={!selectedLineCanGenerate || generatingLineIds.size > 0}
              title={
                selectedLine && !selectedLineCanGenerate
                  ? 'Give this line a translation and an assigned voice first.'
                  : 'Generate speech for the selected line'
              }
              onClick={onGenerateSelected}
            >
              Generate selected
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={missingCount === 0 || generatingLineIds.size > 0}
              title={
                missingCount === 0
                  ? 'Every line with a voice has audio.'
                  : 'Generate lines that do not have current audio'
              }
              onClick={onGenerateMissing}
            >
              <PlusIcon size={14} />
              Generate missing ({missingCount})
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={changedCount === 0 || generatingLineIds.size > 0}
              title="Regenerate lines whose text or voice changed"
              onClick={onRegenerateChanged}
            >
              Regenerate changed ({changedCount})
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
