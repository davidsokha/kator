import { useState } from 'react';
import { CheckIcon, DownloadIcon, PlusIcon } from '../../icons.js';
import { Button, IconButton, LinkButton, ToggleButton } from '../../primitives.js';

export function ActionsPage() {
  const [togglePressed, setTogglePressed] = useState(true);

  return (
    <div className="kator-gallery__grid">
      <section className="kator-gallery__card" aria-label="Buttons">
        <h3 className="kator-gallery__card-title">Buttons (28 / 32 / 40 px)</h3>
        <div className="kator-gallery__row">
          <Button variant="primary" size="sm">
            Primary sm
          </Button>
          <Button variant="secondary" size="md">
            Secondary md
          </Button>
          <Button variant="ghost" size="md">
            Ghost md
          </Button>
          <Button variant="danger" size="md">
            Danger
          </Button>
          <Button variant="export" size="md">
            <DownloadIcon size={16} />
            Export
          </Button>
        </div>
        <div className="kator-gallery__row">
          <Button variant="primary" size="lg">
            Prominent lg (40px)
          </Button>
          <Button variant="primary" size="sm" disabled>
            Disabled primary
          </Button>
          <Button variant="export" size="sm" disabled>
            Disabled export
          </Button>
        </div>
        <div className="kator-gallery__row">
          <LinkButton variant="secondary" size="md" href="#gallery-link-example">
            Link button md
          </LinkButton>
          <LinkButton variant="ghost" size="sm" href="#gallery-link-example-sm">
            Link button sm
          </LinkButton>
        </div>
      </section>

      <section className="kator-gallery__card" aria-label="Icon and toggle actions">
        <h3 className="kator-gallery__card-title">Icon &amp; Toggle Actions</h3>
        <div className="kator-gallery__row">
          <IconButton size="sm" aria-label="Add sm" title="Add sm">
            <PlusIcon size={16} />
          </IconButton>
          <IconButton size="md" aria-label="Add md" title="Add md">
            <PlusIcon size={16} />
          </IconButton>
          <IconButton size="lg" aria-label="Add lg" title="Add lg">
            <PlusIcon size={20} />
          </IconButton>
          <ToggleButton
            size="sm"
            pressed={togglePressed}
            onPressedChange={setTogglePressed}
            aria-label="Toggle sample"
          >
            <CheckIcon size={16} />
            {togglePressed ? 'Active toggle' : 'Inactive toggle'}
          </ToggleButton>
        </div>
      </section>
    </div>
  );
}
