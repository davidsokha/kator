import { useState } from 'react';
import { DarkThemeIcon, KatorMark, LightThemeIcon } from '../icons.js';
import { Button, Segmented } from '../primitives.js';
import { useThemePreference } from '../theme.js';
import {
  EDITOR_INVENTORY,
  GALLERY_PAGES,
  ICON_INVENTORY,
  PRIMITIVE_INVENTORY,
  galleryPageFromSearch,
  type GalleryPageId,
} from './inventory.js';
import { ActionsPage } from './pages/ActionsPage.js';
import { ChipsPage } from './pages/ChipsPage.js';
import { EditorInventoryPage } from './pages/EditorInventoryPage.js';
import { FormsPage } from './pages/FormsPage.js';
import { FoundationsPage } from './pages/FoundationsPage.js';
import { IconsPage } from './pages/IconsPage.js';
import { NavigationPage } from './pages/NavigationPage.js';
import { OverlaysPage } from './pages/OverlaysPage.js';
import './gallery.css';

function initialPage(): GalleryPageId {
  if (typeof window === 'undefined') return 'foundations';
  return galleryPageFromSearch(window.location.search) ?? 'foundations';
}

/**
 * Development-only component gallery rendered via ?gallery=1 without launching a server project.
 * Each page isolates one component family; ?page=<id> deep-links to it.
 */
export function ComponentGallery() {
  const { preference: theme, setPreference: setTheme } = useThemePreference();
  const [pageId, setPageId] = useState<GalleryPageId>(initialPage);

  const selectPage = (next: GalleryPageId) => {
    setPageId(next);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('page', next);
      window.history.replaceState(null, '', url);
    }
  };

  const page = GALLERY_PAGES.find((item) => item.id === pageId) ?? GALLERY_PAGES[0];

  return (
    <div className="kator-gallery">
      <div className="kator-gallery__shell">
        <header className="kator-gallery__header">
          <div className="kator-gallery__brand">
            <KatorMark size={24} />
            <div>
              <h1 className="kator-gallery__title">Kator Design System Gallery (Dev)</h1>
              <p className="kator-gallery__subtitle">
                {GALLERY_PAGES.length} pages · {PRIMITIVE_INVENTORY.length} shared primitives ·{' '}
                {ICON_INVENTORY.length} icon wrappers · {EDITOR_INVENTORY.length} editor components
              </p>
            </div>
          </div>
          <div className="kator-gallery__controls">
            <div className="kator-gallery__stage-mark" title="KatorMark on #000000 stage canvas">
              <KatorMark size={20} />
              <span className="kator-num">Stage #000000</span>
            </div>
            <Segmented
              ariaLabel="Gallery theme"
              size="sm"
              fit="content"
              value={theme}
              options={[
                { value: 'dark', label: 'Dark', icon: <DarkThemeIcon size={12} /> },
                { value: 'light', label: 'Light', icon: <LightThemeIcon size={12} /> },
                { value: 'system', label: 'System' },
              ]}
              onChange={setTheme}
            />
          </div>
        </header>

        <nav className="kator-gallery__pages" aria-label="Gallery pages">
          {GALLERY_PAGES.map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={item.id === pageId ? 'secondary' : 'ghost'}
              aria-current={item.id === pageId ? 'page' : undefined}
              onClick={() => selectPage(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </nav>

        <div className="kator-gallery__page">
          <header className="kator-gallery__page-head">
            <h2 className="kator-gallery__page-title">{page.title}</h2>
            <p className="kator-gallery__page-description">{page.description}</p>
          </header>

          {pageId === 'foundations' ? <FoundationsPage /> : null}
          {pageId === 'actions' ? <ActionsPage /> : null}
          {pageId === 'forms' ? <FormsPage /> : null}
          {pageId === 'chips' ? <ChipsPage /> : null}
          {pageId === 'navigation' ? <NavigationPage /> : null}
          {pageId === 'overlays' ? <OverlaysPage /> : null}
          {pageId === 'icons' ? <IconsPage /> : null}
          {pageId === 'editor' ? <EditorInventoryPage /> : null}
        </div>
      </div>
    </div>
  );
}
