import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  KATOR_MCP_RELAY_SOURCE,
  MAX_MCP_LINE_BYTES,
  handleMcpMessage,
  startKatorMcpSocket,
  type KatorMcpTool,
} from './claude-mcp-socket.js';

const tools: KatorMcpTool[] = [
  {
    name: 'get_project_summary',
    description: 'Read the project summary.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

it('keeps the harness relay identical to the relay Kator writes for each turn', () => {
  const harnessRelay = fs.readFileSync(
    new URL('../../../../tests/gate-3-harness/kator-mcp-relay.mjs', import.meta.url),
    'utf8',
  );
  expect(harnessRelay).toBe(KATOR_MCP_RELAY_SOURCE);
});

describe('handleMcpMessage', () => {
  it('answers initialize and lists only Kator tools', async () => {
    const call = vi.fn();
    const init = await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      tools,
      call,
    );
    expect(init).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18' } });
    const list = await handleMcpMessage(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      tools,
      call,
    );
    expect(list).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: {
        tools: tools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      },
    });
    expect(call).not.toHaveBeenCalled();
  });

  it('dispatches a declared tool and correlates the reply id', async () => {
    const call = vi.fn(async () => ({ isError: false, text: '{"projectId":"p"}' }));
    const reply = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 'call-7',
        method: 'tools/call',
        params: { name: 'get_project_summary', arguments: {} },
      },
      tools,
      call,
    );
    expect(call).toHaveBeenCalledWith('get_project_summary', {});
    expect(reply).toEqual({
      jsonrpc: '2.0',
      id: 'call-7',
      result: { isError: false, content: [{ type: 'text', text: '{"projectId":"p"}' }] },
    });
  });

  it('rejects undeclared tools and malformed arguments without dispatch', async () => {
    const call = vi.fn();
    for (const params of [
      { name: 'Bash', arguments: { command: 'id' } },
      { name: 'get_project_summary', arguments: [] },
      { arguments: {} },
    ]) {
      const reply = await handleMcpMessage(
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params },
        tools,
        call,
      );
      expect(reply).toMatchObject({ id: 3, result: { isError: true } });
    }
    expect(call).not.toHaveBeenCalled();
  });

  it('answers a rejected tool call with an error result for the same id', async () => {
    const call = vi.fn(async () => {
      throw new Error('private detail /home/user/project');
    });
    const reply = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'get_project_summary', arguments: {} },
      },
      tools,
      call,
    );
    expect(reply).toEqual({
      jsonrpc: '2.0',
      id: 8,
      result: { isError: true, content: [{ type: 'text', text: 'Tool failed' }] },
    });
  });

  it('ignores notifications and rejects unknown methods and invalid envelopes', async () => {
    const call = vi.fn();
    expect(
      await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools, call),
    ).toBeNull();
    expect(
      await handleMcpMessage({ jsonrpc: '2.0', id: 4, method: 'resources/read' }, tools, call),
    ).toMatchObject({ id: 4, error: { code: -32601 } });
    expect(await handleMcpMessage({ id: 5, method: 'tools/list' }, tools, call)).toMatchObject({
      error: { code: -32600 },
    });
    expect(
      await handleMcpMessage({ jsonrpc: '2.0', id: { bad: true }, method: 'ping' }, tools, call),
    ).toMatchObject({ error: { code: -32600 } });
  });
});

describe('startKatorMcpSocket', () => {
  async function withSocket(
    run: (socketPath: string) => Promise<void>,
    call = vi.fn(async () => ({ isError: false, text: 'ok' })),
  ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-mcp-'));
    const isWindows = process.platform === 'win32';
    // Windows uses a named pipe, as the Claude adapter does; it has no file mode to check.
    const socketPath = isWindows
      ? `\\\\.\\pipe\\kator-mcp-test-${randomUUID()}`
      : path.join(dir, 'kator-mcp.sock');
    const server = await startKatorMcpSocket(socketPath, tools, call);
    try {
      if (!isWindows) expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600);
      await run(socketPath);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it('answers newline-delimited requests in order and reports parse errors', async () => {
    await withSocket(async (socketPath) => {
      const client = net.connect(socketPath);
      const replies: unknown[] = [];
      let buffered = '';
      client.setEncoding('utf8');
      client.on('data', (chunk: string) => {
        buffered += chunk;
        const parts = buffered.split('\n');
        buffered = parts.pop()!;
        for (const part of parts) replies.push(JSON.parse(part));
      });
      client.write(
        [
          '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_project_summary","arguments":{}}}',
          '{"jsonrpc":"2.0","method":"notifications/initialized"}',
          'not json',
          '{"jsonrpc":"2.0","id":2,"method":"ping"}',
        ].join('\n') + '\n',
      );
      await vi.waitFor(() => expect(replies).toHaveLength(3));
      expect(replies).toEqual([
        {
          jsonrpc: '2.0',
          id: 1,
          result: { isError: false, content: [{ type: 'text', text: 'ok' }] },
        },
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
        { jsonrpc: '2.0', id: 2, result: {} },
      ]);
      client.destroy();
    });
  });

  it('closes a connection that sends an oversized unterminated line', async () => {
    await withSocket(async (socketPath) => {
      const client = net.connect(socketPath);
      client.on('error', () => {});
      const closed = new Promise((resolve) => client.on('close', resolve));
      client.write('x'.repeat(MAX_MCP_LINE_BYTES + 1));
      await closed;
    });
  });

  it('closes a connection that sends an oversized terminated message without dispatch', async () => {
    const call = vi.fn(async () => ({ isError: false, text: 'ok' }));
    await withSocket(async (socketPath) => {
      const client = net.connect(socketPath);
      client.on('error', () => {});
      const replies: string[] = [];
      client.on('data', (chunk) => replies.push(chunk.toString()));
      const closed = new Promise((resolve) => client.on('close', resolve));
      const padding = 'x'.repeat(MAX_MCP_LINE_BYTES);
      client.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_project_summary', arguments: { padding } },
        }) + '\n',
      );
      await closed;
      expect(replies).toEqual([]);
    }, call);
    expect(call).not.toHaveBeenCalled();
  });
});
