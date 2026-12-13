import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/tokens.css';
import './ui/shell.css';
import './ui/primitives.css';
import './editor/editor.css';
import './editor/reel.css';
import { App } from './App.js';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root mount element');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
