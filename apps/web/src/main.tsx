import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/tokens.css';
import './ui/primitives.css';
import './editor/editor.css';
import './editor/reel.css';
import { App } from './App.js';
import { ErrorBoundary, ErrorNotices } from './ErrorSurface.js';
import { I18nProvider, useLocalePreference } from './i18n/index.js';
import { isDevGalleryRequested } from './ui/gallery/route.js';
import {
  isDevLocalAiPrototypeRequested,
  prototypeSceneFromSearch,
} from './editor/local-ai/route.js';

const DevGallery = import.meta.env.DEV
  ? lazy(async () => {
      const mod = await import('./ui/gallery/ComponentGallery.js');
      return { default: mod.ComponentGallery };
    })
  : null;

const DevLocalAiPrototype = import.meta.env.DEV
  ? lazy(async () => {
      const mod = await import('./editor/local-ai/LocalAiPrototype.js');
      return { default: mod.LocalAiPrototype };
    })
  : null;

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root mount element');
}

const search = typeof window !== 'undefined' ? window.location.search : '';
const showGallery = DevGallery !== null && isDevGalleryRequested(search, import.meta.env.DEV);
const showLocalAi =
  DevLocalAiPrototype !== null && isDevLocalAiPrototypeRequested(search, import.meta.env.DEV);

function Root() {
  const { preference, resolvedLocale, setPreference } = useLocalePreference();
  return (
    <I18nProvider locale={resolvedLocale} preference={preference} setPreference={setPreference}>
      <ErrorNotices />
      <ErrorBoundary>
        {showLocalAi && DevLocalAiPrototype ? (
          <Suspense fallback={null}>
            <DevLocalAiPrototype initialScene={prototypeSceneFromSearch(search)} />
          </Suspense>
        ) : showGallery && DevGallery ? (
          <Suspense fallback={null}>
            <DevGallery />
          </Suspense>
        ) : (
          <App />
        )}
      </ErrorBoundary>
    </I18nProvider>
  );
}

createRoot(rootElement).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
