import { DownloadIcon } from '../../ui/icons.js';
import { Button, Modal } from '../../ui/primitives.js';
import type { LocalModel } from './data.js';

export interface InstallDialogProps {
  readonly model: LocalModel | null;
  readonly onClose: () => void;
  readonly onDownload: (modelId: string) => void;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly confirmLabel?: string | undefined;
}

export function installDialogTitle(model: LocalModel): string {
  return `Install ${model.capability.toLowerCase()}?`;
}

export function InstallDialog({
  model,
  onClose,
  onDownload,
  title,
  description,
  confirmLabel = 'Download and continue',
}: InstallDialogProps) {
  if (!model) return null;
  return (
    <Modal
      open
      onClose={onClose}
      title={title ?? installDialogTitle(model)}
      description={
        description ??
        `Kator needs a local model to ${model.installDescription}. Once installed, it works offline.`
      }
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onDownload(model.id);
            }}
          >
            <DownloadIcon size={16} />
            {confirmLabel}
          </Button>
        </>
      }
    >
      <dl className="kator-kv-list kator-la-install-details">
        <dt>Model</dt>
        <dd>{model.model}</dd>
        <dt>Download size</dt>
        <dd className="kator-num">{model.sizeLabel}</dd>
        <dt>Disk space</dt>
        <dd>42.1 GiB available</dd>
        <dt>License</dt>
        <dd>
          {model.license}
          {model.licenseNote ? (
            <span className="kator-la-install-note">{model.licenseNote}</span>
          ) : null}
        </dd>
        <dt>Storage</dt>
        <dd>App data / Kator / models</dd>
        <dt>Verification</dt>
        <dd>SHA-256 matched before the model is used</dd>
      </dl>
    </Modal>
  );
}
