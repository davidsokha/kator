import { useEffect, useState } from 'react';
import {
  CheckIcon,
  CpuIcon,
  DotsThreeIcon,
  DownloadIcon,
  SlidersIcon,
  TerminalIcon,
} from '../../ui/icons.js';
import {
  Button,
  DropdownMenu,
  Modal,
  Notice,
  NumberField,
  SearchField,
  Segmented,
  Section,
  StatusBadge,
  type ContextMenuEntry,
} from '../../ui/primitives.js';
import {
  HARDWARE_OPTIONS,
  MODEL_INVENTORY_NOTE,
  type HardwarePreference,
  type LocalModel,
} from './data.js';
import { InstallDialog } from './InstallDialog.js';

type SettingsSection = 'general' | 'agents' | 'local';

const SECTIONS: readonly {
  readonly id: SettingsSection;
  readonly label: string;
  readonly terms: string;
}[] = [
  { id: 'general', label: 'General', terms: 'appearance theme system light dark' },
  {
    id: 'agents',
    label: 'Agents',
    terms: 'server connection url project id capability token provider model',
  },
  {
    id: 'local',
    label: 'Local AI',
    terms:
      'local ai offline model download install remove hardware cpu gpu threads storage diagnostics ocr speech separation voice',
  },
];

export interface LocalAiSettingsProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly models: readonly LocalModel[];
  readonly hardware: HardwarePreference;
  readonly onHardwareChange: (preference: HardwarePreference) => void;
  readonly threadLimit: number;
  readonly onThreadLimitChange: (limit: number) => void;
  readonly activeModelIds: ReadonlySet<string>;
  readonly onDownloadModel: (modelId: string) => void;
  readonly onImportModel: (modelId: string) => void;
  readonly onRemoveModel: (modelId: string) => void;
}

export function LocalAiSettings({
  open,
  onClose,
  models,
  hardware,
  onHardwareChange,
  threadLimit,
  onThreadLimitChange,
  activeModelIds,
  onDownloadModel,
  onImportModel,
  onRemoveModel,
}: LocalAiSettingsProps) {
  const [section, setSection] = useState<SettingsSection>('local');
  const [search, setSearch] = useState('');
  const [installTargetId, setInstallTargetId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [removeTargetId, setRemoveTargetId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSection('local');
    setSearch('');
    setInstallTargetId(null);
    setImportOpen(false);
    setRemoveTargetId(null);
    setNotice(null);
  }, [open]);

  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visibleSections = SECTIONS.filter((entry) =>
    words.every((word) => `${entry.id} ${entry.terms}`.includes(word)),
  );

  const installTarget = installTargetId
    ? (models.find((model) => model.id === installTargetId) ?? null)
    : null;
  const removeTarget = removeTargetId
    ? (models.find((model) => model.id === removeTargetId) ?? null)
    : null;
  const importTarget = models.find((model) => model.id === 'asr-fast') ?? null;
  const selectedHardware =
    HARDWARE_OPTIONS.find((option) => option.value === hardware) ?? HARDWARE_OPTIONS[0]!;

  function selectSection(next: SettingsSection) {
    setSection(next);
    setSearch('');
    setNotice(null);
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="Settings"
        hideTitle
        size="lg"
        className="kator-settings-dialog kator-la-settings-dialog"
      >
        <div className="kator-settings">
          <aside className="kator-settings__sidebar" aria-label="Settings sections">
            <form
              className="kator-settings__search"
              role="search"
              aria-label="Settings"
              onSubmit={(event) => {
                event.preventDefault();
                if (visibleSections.length === 1) selectSection(visibleSections[0]!.id);
              }}
            >
              <SearchField
                size="lg"
                ariaLabel="Search settings"
                placeholder="Search"
                value={search}
                onValueChange={setSearch}
              />
            </form>
            <nav className="kator-settings__nav" aria-label="Preferences">
              <p className="kator-settings__nav-label" aria-hidden="true">
                Preferences
              </p>
              <div className="kator-settings__nav-items">
                {visibleSections.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className="kator-settings__nav-item"
                    aria-current={section === entry.id ? 'page' : undefined}
                    onClick={() => selectSection(entry.id)}
                  >
                    {entry.id === 'general' ? (
                      <SlidersIcon size={16} />
                    ) : entry.id === 'agents' ? (
                      <TerminalIcon size={16} />
                    ) : (
                      <CpuIcon size={16} />
                    )}
                    {entry.label}
                  </button>
                ))}
                {visibleSections.length === 0 ? (
                  <p className="kator-settings__hint" role="status">
                    No settings match.
                  </p>
                ) : null}
              </div>
            </nav>
            <nav className="kator-settings__nav kator-settings__links" aria-label="Resources">
              <p className="kator-settings__nav-label" aria-hidden="true">
                Resources
              </p>
              <a
                className="kator-settings__link"
                href="https://github.com/davidsokha/kator"
                target="_blank"
                rel="noreferrer"
              >
                GitHub
              </a>
            </nav>
          </aside>

          <div className="kator-settings__content">
            {section === 'local' ? (
              <section
                className="kator-settings__section kator-la-local-settings"
                aria-labelledby="kator-settings-local-ai"
              >
                <div className="kator-settings__section-header">
                  <h3 id="kator-settings-local-ai" className="kator-settings__section-title">
                    Local AI
                  </h3>
                  <StatusBadge tone="neutral" label="On this computer" />
                </div>
                <p className="kator-la-local-settings__lead">
                  Models are downloaded once and then used offline. Your media and dialogue stay on
                  this computer unless you choose to send them to an agent provider.
                </p>
                {notice ? <Notice tone="info">{notice}</Notice> : null}

                <div className="kator-settings__group">
                  <div className="kator-la-local-settings__group-head">
                    <h4 className="kator-settings__group-title">Models</h4>
                    <Button size="sm" variant="secondary" onClick={() => setImportOpen(true)}>
                      <DownloadIcon size={14} />
                      Import archive…
                    </Button>
                  </div>
                  <ul className="kator-la-model-list" aria-label="Local AI models">
                    {models.map((model) => {
                      const active = activeModelIds.has(model.id);
                      const removeItems: readonly ContextMenuEntry[] = [
                        {
                          id: `remove-${model.id}`,
                          label: 'Remove model…',
                          onSelect: () => setRemoveTargetId(model.id),
                        },
                      ];
                      return (
                        <li key={model.id} className="kator-la-model" data-model-id={model.id}>
                          <div className="kator-la-model__copy">
                            <span className="kator-la-model__capability">{model.capability}</span>
                            <span className="kator-la-model__name">{model.model}</span>
                            <span className="kator-la-model__meta">
                              {model.sizeLabel} · {model.license}
                            </span>
                            {model.stateNote ? (
                              <span className="kator-la-model__note">{model.stateNote}</span>
                            ) : null}
                          </div>
                          <div className="kator-la-model__state">
                            {active ? (
                              <StatusBadge tone="info" label="Installing…" />
                            ) : model.state === 'installed' ? (
                              <StatusBadge
                                tone="success"
                                icon={<CheckIcon size={12} />}
                                label="Installed"
                              />
                            ) : model.state === 'available' ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => setInstallTargetId(model.id)}
                              >
                                <DownloadIcon size={14} />
                                Download
                              </Button>
                            ) : model.state === 'experimental' && model.installed ? (
                              <StatusBadge tone="warning" label="Experimental" />
                            ) : model.state === 'experimental' ? (
                              <>
                                <StatusBadge tone="warning" label="Experimental" />
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled
                                  title={model.stateNote ?? 'Experimental model'}
                                >
                                  Unavailable
                                </Button>
                              </>
                            ) : (
                              <StatusBadge tone="warning" label="Rights review" />
                            )}
                            {model.installed && !active ? (
                              <DropdownMenu
                                triggerLabel={<DotsThreeIcon size={16} />}
                                ariaLabel={`Actions for ${model.model}`}
                                title={`Actions for ${model.model}`}
                                size="sm"
                                variant="ghost"
                                align="end"
                                items={removeItems}
                              />
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="kator-settings__hint">{MODEL_INVENTORY_NOTE}</p>
                  <Notice tone="warning">
                    Models with unresolved redistribution rights stay unavailable for bundled or
                    hosted distribution until cleared. VoxCPM2 stays experimental until its quality
                    and performance requirements are accepted.
                  </Notice>
                </div>

                <div className="kator-settings__group">
                  <h4 className="kator-settings__group-title">Hardware</h4>
                  <div className="kator-la-hardware">
                    <Segmented
                      ariaLabel="Hardware preference"
                      size="sm"
                      fit="stretch"
                      value={hardware}
                      options={HARDWARE_OPTIONS.map((option) => ({
                        value: option.value,
                        label: option.label,
                      }))}
                      onChange={onHardwareChange}
                    />
                    <p className="kator-settings__hint">{selectedHardware.detail}</p>
                  </div>
                  <Section title="Advanced" defaultOpen={false}>
                    <div className="kator-la-advanced">
                      <div className="kator-settings__row">
                        <div className="kator-settings__row-copy">
                          <span className="kator-settings__row-label">CPU thread limit</span>
                          <span className="kator-muted">
                            Caps local CPU work so editing stays responsive.
                          </span>
                        </div>
                        <NumberField
                          label="Threads"
                          ariaLabel="CPU thread limit"
                          value={threadLimit}
                          min={1}
                          max={32}
                          step={1}
                          onCommit={onThreadLimitChange}
                        />
                      </div>
                      <div className="kator-settings__row">
                        <div className="kator-settings__row-copy">
                          <span className="kator-settings__row-label">Storage location</span>
                          <span className="kator-muted">
                            Model files live in Kator’s app data folder, outside your projects.
                          </span>
                          <span className="kator-la-storage-path">App data / Kator / models</span>
                        </div>
                      </div>
                      <p className="kator-settings__hint">
                        Local diagnostics are stored separately from projects and are only shared
                        when you export them yourself.
                      </p>
                    </div>
                  </Section>
                </div>
              </section>
            ) : null}

            {section === 'general' ? (
              <section className="kator-settings__section" aria-labelledby="kator-la-general-note">
                <h3 id="kator-la-general-note" className="kator-settings__section-title">
                  General
                </h3>
                <p className="kator-settings__hint">
                  Appearance, theme and workspace preferences stay in their usual place. The
                  prototype focuses on the Local AI section added beside them.
                </p>
              </section>
            ) : null}

            {section === 'agents' ? (
              <section className="kator-settings__section" aria-labelledby="kator-la-agents-note">
                <h3 id="kator-la-agents-note" className="kator-settings__section-title">
                  Agents
                </h3>
                <p className="kator-settings__hint">
                  Codex and Claude connections stay unchanged. Translation through an agent still
                  requires explicit consent for the dialogue you choose to send.
                </p>
              </section>
            ) : null}
          </div>
        </div>
      </Modal>

      <InstallDialog
        model={installTarget}
        onClose={() => setInstallTargetId(null)}
        onDownload={(modelId) => {
          setInstallTargetId(null);
          onDownloadModel(modelId);
        }}
      />

      {importOpen && importTarget ? (
        <Modal
          open
          onClose={() => setImportOpen(false)}
          title="Import a model archive"
          description="Choose a verified archive you already have on this computer. Kator checks its SHA-256 before use."
          size="md"
          footer={
            <>
              <Button variant="ghost" onClick={() => setImportOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setImportOpen(false);
                  setNotice('Import started. Verified files appear here when the check finishes.');
                  onImportModel(importTarget.id);
                }}
              >
                Verify and import
              </Button>
            </>
          }
        >
          <div className="kator-la-file-choice">
            <DownloadIcon size={16} />
            <span>
              {importTarget.model} archive · {importTarget.sizeLabel} · matches verified SHA-256
            </span>
          </div>
          <p className="kator-settings__hint">
            Files are copied into App data / Kator / models. The archive you chose is never changed
            or deleted.
          </p>
        </Modal>
      ) : null}

      {removeTarget ? (
        <Modal
          open
          onClose={() => setRemoveTargetId(null)}
          title={`Remove ${removeTarget.model}?`}
          description="Its local model files will be removed from this computer. Your projects, originals and generated drafts are not touched."
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setRemoveTargetId(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const targetId = removeTarget.id;
                  setRemoveTargetId(null);
                  onRemoveModel(targetId);
                  setNotice(`${removeTarget.model} was removed from this computer.`);
                }}
              >
                Remove model
              </Button>
            </>
          }
        >
          <p className="kator-settings__hint">
            You can download it again later. Models with unresolved rights need their own review
            before they can be bundled or hosted.
          </p>
        </Modal>
      ) : null}
    </>
  );
}
