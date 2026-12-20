import { useState } from 'react';
import { DownloadIcon, FilmIcon } from '../../icons.js';
import { Button, EmptyState, Modal, Notice, Popover, Progress, Select } from '../../primitives.js';

const SELECT_OPTIONS = [
  { value: 'fit', label: 'Fit' },
  { value: '100%', label: '100% · ទំហំដើម' },
  { value: '200%', label: '200%' },
] as const;

export function OverlaysPage() {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [selectValue, setSelectValue] = useState<'fit' | '100%' | '200%'>('fit');
  const [emptyVisible, setEmptyVisible] = useState(true);
  const [progressValue, setProgressValue] = useState(64);

  return (
    <div className="kator-gallery__grid">
      <section className="kator-gallery__card" aria-label="Overlay controls">
        <h3 className="kator-gallery__card-title">Popover &amp; Modal</h3>
        <div className="kator-gallery__row">
          <Popover
            open={popoverOpen}
            onOpenChange={setPopoverOpen}
            triggerLabel="Open Popover"
            triggerVariant="secondary"
            ariaLabel="Gallery popover"
          >
            <div className="kator-gallery__col">
              <strong>Anchored Popover</strong>
              <Select
                ariaLabel="Nested popover select"
                size="sm"
                value={selectValue}
                options={SELECT_OPTIONS}
                onChange={setSelectValue}
              />
              <Button size="sm" variant="primary" onClick={() => setPopoverOpen(false)}>
                Done
              </Button>
            </div>
          </Popover>
          <Button variant="secondary" size="sm" onClick={() => setModalOpen(true)}>
            Open Modal
          </Button>
        </div>
        <Modal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          title="Sample Dialog · ផ្ទាំងសាកល្បង"
          description="Verifies footer actions, focus trap, Escape, and Khmer legibility."
          size="sm"
          footer={
            <>
              <Button size="md" variant="ghost" onClick={() => setModalOpen(false)}>
                Cancel
              </Button>
              <Button size="md" variant="primary" onClick={() => setModalOpen(false)}>
                Confirm
              </Button>
            </>
          }
        >
          <p className="kator-muted">Modal body content with Khmer script: សួស្តី កាត់តវីដេអូ.</p>
        </Modal>
      </section>

      <section className="kator-gallery__card" aria-label="Feedback states">
        <h3 className="kator-gallery__card-title">Notices, Progress &amp; Empty State</h3>
        <div className="kator-gallery__row">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setProgressValue((value) => (value >= 100 ? 0 : value + 12))}
          >
            <DownloadIcon size={16} />
            Advance progress
          </Button>
          <span className="kator-gallery__note">Current: {String(progressValue)}%</span>
        </div>
        <Progress ariaLabel="Export progress" label="Rendering · កំពុងនាំចេញ" value={progressValue} />
        <Progress ariaLabel="Connecting progress" label="Indeterminate probe" value={null} />
        <Notice tone="warning">Warning notice: Lock conflict on track V1.</Notice>
        <Notice tone="info">Info notice: Preview is showing the staged proposal.</Notice>
        {emptyVisible ? (
          <EmptyState
            title="No matching media · គ្មានមេឌៀត្រូវគ្នា"
            description="Try clearing the search query or import footage."
            action={
              <Button size="sm" variant="secondary" onClick={() => setEmptyVisible(false)}>
                <FilmIcon size={16} />
                Reset filter
              </Button>
            }
          />
        ) : (
          <p className="kator-gallery__note">Empty state cleared for this demo.</p>
        )}
      </section>
    </div>
  );
}
