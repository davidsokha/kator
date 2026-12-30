// @vitest-environment jsdom
import { createAgent } from '@ui-sdk/react/agent';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/index.js';
import { ProjectStart, projectNameFromPrompt, type ProjectStartProps } from './ProjectStart.js';
import type { AgentSettingsConfig } from './SettingsDialog.js';

beforeAll(() => {
  Element.prototype.getAnimations ??= () => [];
});
afterEach(cleanup);

const AGENT: AgentSettingsConfig = {
  serverUrl: '',
  editMode: 'propose',
  onEditModeChange: vi.fn(),
  provider: 'codex',
  model: '',
  providerOptions: [{ value: 'codex', label: 'Codex' }],
  installedProviders: [{ value: 'codex', label: 'Codex' }],
  connected: false,
  serverReachable: true,
  busyReason: null,
};
const NO_AGENT = { ...AGENT, provider: null, providerOptions: [], installedProviders: [] };
const LIBRARY = { projectId: null, projectPath: null, projectsDir: '/p', projects: [] };

function show(overrides: Partial<ProjectStartProps> = {}) {
  const props = {
    library: LIBRARY,
    agent: AGENT,
    listFolder: vi.fn(),
    onCreate: vi.fn(async () => {}),
    onCreateWithMedia: vi.fn(async () => {}),
    onCreateFromPrompt: vi.fn(async () => {}),
    onOpenAgentSettings: vi.fn(),
    onOpen: vi.fn(async () => {}),
    ...overrides,
  };
  return { props, ...render(<ProjectStart {...props} />) };
}
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Describe your video' });
const create = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Create video' });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const file = (name: string) => new File(['x'], name, { lastModified: 1 });
const drop = (container: HTMLElement, files: File[]) =>
  fireEvent.drop(container.querySelector('.kator-start')!, {
    dataTransfer: { types: ['Files'], files },
  });

it('sends on Enter, but not on Shift+Enter, while composing or with nothing written', async () => {
  const { props } = show();
  expect(create().disabled).toBe(true);
  fireEvent.keyDown(box(), { key: 'Enter' });
  type('  A trip to Kep  ');
  fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(box(), { key: 'Enter', isComposing: true });
  expect(props.onCreateFromPrompt).not.toHaveBeenCalled();
  fireEvent.keyDown(box(), { key: 'Enter' });
  fireEvent.keyDown(box(), { key: 'Enter' });
  await waitFor(() => expect(box().value).toBe(''));
  expect(props.onCreateFromPrompt).toHaveBeenCalledExactlyOnceWith(
    { name: 'A trip to Kep', width: 1920, height: 1080 },
    'A trip to Kep',
    undefined,
  );
});

it('keeps the prompt and its files when the project could not be made', async () => {
  const onCreateFromPrompt = vi.fn(async () => {
    throw new Error('Disk is full');
  });
  const { container } = show({ onCreateFromPrompt });
  type('A trip');
  drop(container, [file('a.mp4')]);
  fireEvent.click(create());
  expect((await screen.findByRole('alert')).textContent).toContain('Disk is full');
  expect(box().value).toBe('A trip');
  expect(screen.getByRole('button', { name: 'Remove a.mp4' })).toBeTruthy();
  await waitFor(() => expect(create().disabled).toBe(false));
});

it('attaches dropped files to a prompt, folds the rest behind a count and lets each go', async () => {
  const { props, container } = show();
  type('A trip');
  const files = [1, 2, 3, 4, 5, 6].map((n) => file(`${String(n)}.mp4`));
  drop(container, [...files, file('notes.txt')]);
  drop(container, [files[0]!]);
  expect(props.onCreateWithMedia).not.toHaveBeenCalled();
  expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(4);
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 more attached files' }));
  expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(6);
  fireEvent.click(screen.getByRole('button', { name: 'Remove 6.mp4' }));
  expect(document.activeElement).toBe(box());
  fireEvent.click(create());
  await waitFor(() =>
    expect(props.onCreateFromPrompt).toHaveBeenCalledWith(expect.anything(), 'A trip', {
      kind: 'files',
      files: files.slice(0, 5),
    }),
  );
});

it('attaches dropped files to the composer instead of creating a project immediately', async () => {
  const { props, container } = show();
  drop(container, [file('a.mp4')]);
  expect(await screen.findByRole('button', { name: 'Remove a.mp4' })).toBeTruthy();
  expect(props.onCreateWithMedia).not.toHaveBeenCalled();
  expect(props.onCreateFromPrompt).not.toHaveBeenCalled();
});

it('says when there is no provider, keeps the prompt and leads to Settings', () => {
  const { props, rerender } = show({ agent: NO_AGENT });
  type('A trip');
  expect(create().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Provider settings' }));
  expect(props.onOpenAgentSettings).toHaveBeenCalledOnce();
  rerender(<ProjectStart {...props} agent={AGENT} />);
  expect(box().value).toBe('A trip');
  expect(create().disabled).toBe(false);
  cleanup();
  // Not claimed before the server answered.
  show({ agent: NO_AGENT, library: null });
  expect(screen.queryByRole('button', { name: 'Provider settings' })).toBeNull();
});

it('replaces the AI task and keeps the other ways to start', () => {
  show();
  expect(screen.queryByText('Ask AI for a rough cut')).toBeNull();
  for (const name of [/Add subtitles/, /Add a voiceover/, 'Add videos or photos'])
    expect(screen.getByRole('button', { name })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Choose a blank video shape' })).toBeTruthy();
});

it('is in Khmer', () => {
  render(
    <I18nProvider locale="km">
      <ProjectStart
        library={LIBRARY}
        agent={AGENT}
        listFolder={vi.fn()}
        onCreate={vi.fn()}
        onCreateWithMedia={vi.fn()}
        onCreateFromPrompt={vi.fn()}
        onOpen={vi.fn()}
      />
    </I18nProvider>,
  );
  expect(screen.getByRole('button', { name: 'បង្កើតវីដេអូ' })).toBeTruthy();
});

it('names a project after the first words, without splitting a word or a Khmer character', () => {
  expect(projectNameFromPrompt('A trip\nto  Kep')).toBe('A trip to Kep');
  expect(projectNameFromPrompt('Make a short film about rice fields at sunrise')).toBe(
    'Make a short film about rice fields at',
  );
  expect(projectNameFromPrompt(`${'ក'.repeat(39)}ខ្ញុំ`)).toBe('ក'.repeat(39));
  expect(projectNameFromPrompt('  ')).toBe('');
});

it('names every control for an agent and refuses to create without the user', async () => {
  const { props } = show();
  type('A trip');
  const agent = createAgent({ allow: (step) => !step.confirm });
  const found = agent.snapshot().find((entry) => entry.label === 'Create video');
  expect(found?.confirm).toBe('Creates a new project folder on disk and starts an AI session');
  const result = await agent.act({ steps: [{ ref: 'Create video', action: 'press' }] });
  expect(result.ok).toBe(false);
  expect(props.onCreateFromPrompt).not.toHaveBeenCalled();
});
