import { expect, it, vi } from 'vitest';
import {
  correlateAppServerResponse,
  dispatchSummaryTool,
  registerSummaryTool,
} from './agent/codex-dynamic-tool-probe.js';

const scope = { threadId: 'thread-1', turnId: 'turn-1' };
const call = {
  method: 'item/tool/call',
  id: 7,
  params: {
    ...scope,
    tool: 'get_project_summary',
    arguments: {},
    callId: 'call-1',
    namespace: null,
  },
};

it('registers an eagerly loaded, read-only function in thread/start parameters', () => {
  const params = registerSummaryTool('gpt-6.2-sol');
  expect(params.dynamicTools).toEqual([
    {
      type: 'function',
      name: 'get_project_summary',
      description: expect.any(String),
      deferLoading: false,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
  ]);
  expect(params.sandbox).toBe('read-only');
  expect(params.allowProviderModelFallback).toBe(false);
});

it('distinguishes a colliding server request from a client reply and returns its RPC id', async () => {
  expect(correlateAppServerResponse(call, 7)).toBe(false);
  expect(correlateAppServerResponse({ id: 7, result: {} }, 7)).toBe(true);
  expect(correlateAppServerResponse({ id: 8, result: {} }, 7)).toBe(false);
  const read = vi.fn(async () => ({ projectId: 'synthetic' }));
  expect(await dispatchSummaryTool(call, scope, read)).toEqual({
    accepted: true,
    response: {
      id: 7,
      result: {
        success: true,
        contentItems: [{ type: 'inputText', text: '{"projectId":"synthetic"}' }],
      },
    },
  });
  expect(read).toHaveBeenCalledOnce();
});

it.each([
  { threadId: 'other' },
  { turnId: 'other' },
  { tool: 'propose_revision' },
  { arguments: { path: '/outside' } },
  { namespace: 'other' },
  { callId: null },
])('rejects out-of-scope or malformed calls without invoking Kator (%j)', async (override) => {
  const read = vi.fn();
  const result = await dispatchSummaryTool(
    { ...call, id: 'server-id', params: { ...call.params, ...override } },
    scope,
    read,
  );
  expect(result).toMatchObject({
    accepted: false,
    response: { id: 'server-id', result: { success: false } },
  });
  expect(read).not.toHaveBeenCalled();
});

it('denies unrelated server requests and leaves underlying errors out of replies', async () => {
  const read = vi.fn(async () => {
    throw new Error('private fixture path');
  });
  expect(
    await dispatchSummaryTool({ ...call, method: 'item/permissions/requestApproval' }, scope, read),
  ).toMatchObject({ accepted: false, response: { id: 7, error: { code: -32601 } } });
  expect(read).not.toHaveBeenCalled();
  const result = await dispatchSummaryTool(call, scope, read);
  expect(result).toMatchObject({
    accepted: false,
    response: { id: 7, result: { success: false } },
  });
  expect(JSON.stringify(result)).not.toContain('private fixture path');
});
