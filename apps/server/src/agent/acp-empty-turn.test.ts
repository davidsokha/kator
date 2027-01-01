import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectLibrary } from '../project-library.js';
import type { ProjectManager } from '../project/project-manager.js';
import { AcpCliAdapter, readAcpTokens } from './acp-provider.js';
import { SessionManager } from './session-manager.js';

/** What the fake agent does for each prompt it gets, in order, across processes. */
interface Step {
  readonly text?: string;
  readonly stopReason?: string;
  /** Asks to run a shell command first, and stops the turn if the answer is not valid ACP. */
  readonly runsCommand?: boolean;
  readonly usage?: Record<string, number>;
  readonly cost?: number;
}

let root: string;
let manager: ProjectManager;
let sessions: SessionManager;
const log = () =>
  fs
    .readFileSync(path.join(root, 'log'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { method: string; prompt?: string });
const prompts = () => log().flatMap(({ prompt }) => prompt ?? []);

function script(steps: readonly Step[], options: { readonly resume?: 'refused' } = {}): void {
  fs.writeFileSync(path.join(root, 'steps.json'), JSON.stringify(steps));
  fs.writeFileSync(path.join(root, 'options.json'), JSON.stringify(options));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-acp-empty-'));
  const executable = path.join(root, 'agy');
  fs.writeFileSync(
    executable,
    `#!${process.execPath}
const fs = require('node:fs');
const file = (name) => ${JSON.stringify(root)} + '/' + name;
const read = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (id === 'ask') {
    fs.writeFileSync(file('decision.json'), JSON.stringify(result));
    return finish(typeof result.outcome === 'object' ? pending.step : { stopReason: 'cancelled' });
  }
  const prompt = params?.prompt?.[0].text;
  fs.appendFileSync(file('log'), JSON.stringify({ method, prompt }) + '\\n');
  if (method === 'session/resume' && read('options.json').resume === 'refused')
    return send({ id, error: { code: -32602, message: 'unknown session' } });
  if (method !== 'session/prompt') return send({ id, result: { sessionId: 'agy-1' } });
  const [step, ...rest] = read('steps.json');
  fs.writeFileSync(file('steps.json'), JSON.stringify(rest));
  pending = { id, step };
  if (step.runsCommand) return send({ id: 'ask', method: 'session/request_permission', params: {
    toolCall: { toolCallId: 'c1', name: 'run_command', title: 'Get-ChildItem -Force -Recurse', kind: 'execute' },
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
  } });
  finish(step);
});
let pending;
function finish(step) {
  if (step.text) send({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.text } } } });
  if (step.cost !== undefined) send({ method: 'session/update', params: { update: { sessionUpdate: 'usage_update', used: 1, size: 2, cost: { amount: step.cost, currency: 'USD' } } } });
  send({ id: pending.id, result: { stopReason: step.stopReason ?? 'end_turn', usage: step.usage } });
}
`,
    { mode: 0o755 },
  );
  const library = new ProjectLibrary({
    stateDir: path.join(root, 'state'),
    projectsDir: path.join(root, 'projects'),
    roots: [root],
  });
  ({ manager } = library.create({ name: 'Empty turn', width: 1080, height: 1920 }));
  sessions = new SessionManager(manager, {
    adapters: [new AcpCliAdapter('antigravity')],
    policy: { allowLiveExecution: true, antigravityExecutablePath: executable },
  });
});
afterEach(() => {
  sessions.close();
  manager.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function settled(sessionId: string) {
  await expect
    .poll(() => sessions.getSessionSnapshot(sessionId).session.status, { timeout: 10_000 })
    .not.toBe('running');
  return sessions.getSessionSnapshot(sessionId);
}

async function start(prompt: string) {
  const { sessionId } = sessions.startSession({
    provider: 'antigravity',
    model: 'gemini-helium',
    prompt,
    consentGranted: true,
  });
  return settled(sessionId);
}

async function followUp(sessionId: string, prompt: string) {
  sessions.resumeSession(sessionId, { prompt, consentGranted: true });
  return settled(sessionId);
}

const reply = (detail: Awaited<ReturnType<typeof settled>>) =>
  detail.events.filter(({ type }) => type === 'session.completed').at(-1)?.payload['message'];

// The fake CLI is a script with a shebang, which Windows cannot start directly.
describe.skipIf(process.platform === 'win32')('a provider that ends a turn without a reply', () => {
  it('reports its tokens, and its cost only when that is known for the turn', async () => {
    const usage = {
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 1035,
      thoughtTokens: 10,
      cachedReadTokens: 900,
      cachedWriteTokens: 5,
    };
    script([
      { text: 'One.', usage, cost: 0.02 },
      { text: 'Two.', usage, cost: 0.05 },
    ]);
    const tokens = { available: true, inputTokens: 1005, cachedInputTokens: 900, outputTokens: 30 };
    const first = await start('make a video about coffee');
    expect(first.session.usage).toMatchObject({ ...tokens, estimatedCostUsd: 0.02 });
    // The second cost is that of both turns.
    const second = await followUp(first.session.sessionId, 'thanks');
    expect(second.session.usage).toMatchObject({ ...tokens, estimatedCostUsd: null });

    // A subscription reports no money, and some agents report nothing.
    script([{ text: 'Three.', usage, cost: 0 }, { text: 'Four.' }]);
    expect((await start('x')).session.usage).toMatchObject({ ...tokens, estimatedCostUsd: null });
    expect((await start('y')).session.usage).toMatchObject({ available: false, inputTokens: null });
  });

  it('does not count cached tokens twice when the agent includes them', () => {
    expect(
      readAcpTokens({
        inputTokens: 1000,
        outputTokens: 50,
        totalTokens: 1050,
        cachedReadTokens: 900,
        thoughtTokens: 30,
      }),
    ).toEqual({ input: 1000, cached: 900, output: 50 });
  });

  it('may run longer when it makes a film from an empty timeline', async () => {
    script([{ text: 'Made it.' }, { text: 'Changed it.' }]);
    const runTurn = vi.spyOn(AcpCliAdapter.prototype, 'runTurn');
    const resumeTurn = vi.spyOn(AcpCliAdapter.prototype, 'resumeTurn');
    try {
      const { session } = await start('make a video about coffee');
      await followUp(session.sessionId, 'thanks');
      expect(runTurn.mock.calls[0]?.[0].policy.executionTimeoutMs).toBe(30 * 60_000);
      expect(resumeTurn).toHaveBeenCalledOnce();
      expect(resumeTurn.mock.calls[0]?.[0].policy.executionTimeoutMs).toBeUndefined();
    } finally {
      runTurn.mockRestore();
      resumeTurn.mockRestore();
    }
  });

  it('is asked once more in the same conversation', async () => {
    script([{ text: 'Fixed the cues.' }, {}, { text: 'Fixed cue 4.' }]);
    const first = await start('fix bad subtitle transcribed');
    expect(first.continuity.canResumeProvider).toBe(true);
    const second = await followUp(first.session.sessionId, 'the subtitle is still bad, fix it');
    expect(second.session.status).toBe('completed');
    expect(reply(second)).toBe('Fixed cue 4.');
    expect(prompts()).toHaveLength(3);
    // The agent knows Kator's tools and rules in every turn, like Codex and Claude.
    expect(prompts()[0]).toMatch(/^You are editing a Kator video project\./);
    expect(prompts()[1]).toMatch(/^You are editing a Kator[^]*the subtitle is still bad, fix it$/);
    expect(prompts()[2]).toMatch(/ended without a reply/);
  });

  it('gets the earlier messages of a chat it has not seen, and the event says how many', async () => {
    script([{ text: 'Fixed cue 4.' }]);
    const { sessionId } = sessions.startSession({
      provider: 'antigravity',
      model: 'gemini-helium',
      prompt: 'the subtitle is still bad, fix it',
      handoff: {
        messages: [
          { role: 'user', text: 'fix bad subtitle transcribed' },
          { role: 'assistant', text: 'Fixed the cues.', tools: ['propose_revision'] },
        ],
        omitted: 1,
      },
      consentGranted: true,
    });
    const detail = await settled(sessionId);
    expect(prompts()).toHaveLength(1);
    expect(prompts()[0]).toMatch(
      /^You are editing a Kator[^]*Earlier messages[^]*Fixed the cues\.[^]*the subtitle is still bad, fix it$/,
    );
    expect(detail.events.find(({ type }) => type === 'session.started')?.payload).toMatchObject({
      handoff: { included: 2, omitted: 1 },
    });
  });

  it('fails when it stays silent, and the next message starts a new conversation', async () => {
    script([{ text: 'Fixed the cues.' }, {}, { text: ' \n' }]);
    const first = await start('fix bad subtitle transcribed');
    const second = await followUp(first.session.sessionId, 'the subtitle is still bad, fix it');
    expect(second.session.status).toBe('failed');
    expect(second.session.errorMessage).toMatch(/without a reply/);
    expect(second.continuity.canResumeProvider).toBe(false);
    expect(prompts()).toHaveLength(3);
  });

  it('starts over when the provider no longer knows the conversation', async () => {
    script([{ text: 'Fixed the cues.' }], { resume: 'refused' });
    const first = await start('fix bad subtitle transcribed');
    const second = await followUp(first.session.sessionId, 'the subtitle is still bad, fix it');
    expect(second.session.status).toBe('failed');
    expect(second.session.errorMessage).toMatch(/could not continue[^]*unknown session/);
    expect(second.continuity.canResumeProvider).toBe(false);
  });

  it.each([
    ['refusal', /declined/],
    ['max_tokens', /reached its limit/],
    ['max_turn_requests', /reached its limit/],
    ['cancelled', /stopped before/],
  ])('explains %s and does not ask again', async (stopReason, message) => {
    script([{ stopReason }]);
    const detail = await start('fix bad subtitle transcribed');
    expect(detail.session.status).toBe('failed');
    expect(detail.session.errorMessage).toMatch(message);
    expect(prompts()).toHaveLength(1);
  });

  it('refuses a shell command in a form the agent can read, so the turn goes on', async () => {
    script([{ runsCommand: true, text: 'Fixed cue 4.' }]);
    const detail = await start('the subtitle is still bad, fix it');
    expect(detail.session.status).toBe('completed');
    expect(reply(detail)).toBe('Fixed cue 4.');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'decision.json'), 'utf8'))).toEqual({
      outcome: { outcome: 'selected', optionId: 'deny' },
    });
  });

  it('says which tool was refused when the agent then gives up', async () => {
    script([{ runsCommand: true, stopReason: 'cancelled' }]);
    const detail = await start('the subtitle is still bad, fix it');
    expect(detail.session.status).toBe('failed');
    expect(detail.session.errorMessage).toMatch(/asked to use run_command, but Kator only allows/);
  });

  it('keeps a reply that stopped early', async () => {
    script([{ text: 'Cue 1 is', stopReason: 'max_tokens' }]);
    expect(reply(await start('explain'))).toBe('Cue 1 is');
  });
});
