import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/tokens.css';
import './ui/primitives.css';
import './editor/editor.css';
import './editor/reel.css';
import { App } from './App.js';
import { I18nProvider, useLocalePreference } from './i18n/index.js';
import { isDevGalleryRequested } from './ui/gallery/route.js';

const DevGallery = import.meta.env.DEV
  ? lazy(async () => {
      const mod = await import('./ui/gallery/ComponentGallery.js');
      return { default: mod.ComponentGallery };
    })
  : null;

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root mount element');
}

const showGallery =
  DevGallery !== null &&
  typeof window !== 'undefined' &&
  isDevGalleryRequested(window.location.search, import.meta.env.DEV);

function Root() {
  const { preference, resolvedLocale, setPreference } = useLocalePreference();
  return (
    <I18nProvider locale={resolvedLocale} preference={preference} setPreference={setPreference}>
      {showGallery && DevGallery ? (
        <Suspense fallback={null}>
          <DevGallery />
        </Suspense>
      ) : (
        <App />
      )}
    </I18nProvider>
  );
}

createRoot(rootElement).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
