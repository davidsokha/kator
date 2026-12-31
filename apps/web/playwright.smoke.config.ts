import { defineConfig } from '@playwright/test';
import base from './playwright.config.js';

// Keep screenshot specs out of this configuration even when a caller overrides --grep.
export default defineConfig({
  ...base,
  metadata: { interactionSmoke: true },
  testMatch: [
    '**/interaction.e2e.ts',
    '**/transcript.e2e.ts',
    '**/dubbing.e2e.ts',
    '**/create-video.e2e.ts',
  ],
  grep: [
    /one-shot create a video/,
    /drag-move commits exactly one revision/,
    /trimming an edge commits exactly one revision/,
    /Escape during a drag cancels it/,
    /split, nudge, undo and redo from the keyboard/,
    /compact Khmer edit mode/,
    /a message sent while the agent starts waits for its turn/,
    /edit mode settings and chat/,
    /auto edit applies only new turns/,
    /accepts a staged edit directly/,
    /agent chat keeps long bilingual replies/,
    /editing shortcuts do not fire while typing/,
    /Tab moves a visible focus/,
    /a locked track refuses edits/,
    /Delete leaves a gap/,
    /media drag and keyboard insertion/,
    /reads, reviews, resolves an overlap/,
    /mounts Khmer Dubbing workspace/,
  ],
});
