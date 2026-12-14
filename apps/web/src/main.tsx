import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/tokens.css';
import './ui/shell.css';
import './ui/primitives.css';
import './editor/editor.css';
import './editor/reel.css';
import { App } from './App.js';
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

createRoot(rootElement).render(
  <StrictMode>
    {showGallery && DevGallery ? (
      <Suspense fallback={null}>
        <DevGallery />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
