import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

// Offline preflight for the unmodified Claude Code CLI in stream-json mode.
// Kator hosts its tools as an SDK-type MCP server over the CLI's stdio control
// channel (`initialize.sdkMcpServers`, then `mcp_message` requests), so Kator
// keeps tool authority without another process, socket or gateway. The model
// backend is a loopback fixture; the placeholder key is accepted only by it.
assert.deepEqual(Object.keys(os.networkInterfaces()), ['lo']);
assert.notEqual(process.getuid(), 0);
assert(!fs.existsSync('/var/run/docker.sock'));

const binary = '/opt/kator-provider';
const model = 'claude-opus-5-5';
const effort = 'medium';
const toolName = 'get_project_summary';
const wireToolName = `mcp__kator__${toolName}`;
const root = fs.mkdtempSync('/tmp/kator-claude-stream-');
const home = path.join(root, 'home');
const workspace = path.join(root, 'workspace');
fs.mkdirSync(home);
fs.mkdirSync(workspace, { mode: 0o555 });

const observed = {
  fixtureRequests: 0,
  toolDeclaredInModelRequest: false,
  otherToolsDeclared: [],
  fixtureInvokedOnlyDeclaredTool: false,
  mcpMethods: [],
  toolCallsReceivedByKator: 0,
  toolResultReachedModel: false,
  permissionRequests: 0,
  requestedModels: [],
  requestedEffort: [],
};
let hold = null;
const fixture = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4_000_000) return res.writeHead(413).end();
  }
  if (req.method !== 'POST' || req.url?.split('?')[0] !== '/v1/messages') {
    res.writeHead(404).end();
    return;
  }
  if (req.headers['x-api-key'] !== 'kator-offline-key') {
    res.writeHead(401).end();
    return;
  }
  observed.fixtureRequests++;
  const parsed = JSON.parse(body);
  observed.requestedModels.push(parsed.model);
  if (parsed.output_config?.effort) observed.requestedEffort.push(parsed.output_config.effort);
  const names = (parsed.tools ?? []).map((tool) => tool.name);
  observed.requestToolNames = [...(observed.requestToolNames ?? []), names];
  const declared = names.includes(wireToolName);
  // Decide from the current turn: the last message carrying the turn marker and
  // anything after it. Earlier turns remain in the history.
  const messages = parsed.messages ?? [];
  const history = JSON.stringify(messages);
  const turnIndex = messages.findLastIndex((entry) =>
    JSON.stringify(entry).includes('KATOR_PREFLIGHT'),
  );
  const isTurn = turnIndex >= 0;
  const text = isTurn ? JSON.stringify(messages[turnIndex]) : '';
  const tail = isTurn ? JSON.stringify(messages.slice(turnIndex + 1)) : '';
  const sawResult = tail.includes('tool_result') && tail.includes('fixture-project');
  observed.lastRequestHistoryHasToolResult = history.includes('fixture-project');
  if (isTurn) {
    observed.toolDeclaredInModelRequest ||= declared;
    for (const name of names) {
      if (name !== wireToolName && !observed.otherToolsDeclared.includes(name)) {
        observed.otherToolsDeclared.push(name);
      }
    }
  }
  observed.toolResultReachedModel ||= sawResult;
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (type, data) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', {
    message: {
      id: `msg_${observed.fixtureRequests}`,
      type: 'message',
      role: 'assistant',
      model: parsed.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 1 },
    },
  });
  if (text.includes('KATOR_HOLD') && !sawResult) {
    // Cancellation case: stream nothing further until the client aborts.
    hold = res;
    return;
  }
  // Invoke the tool only when this request declares it and no result exists yet.
  if (isTurn && declared && !sawResult && !text.includes('KATOR_NO_TOOL')) {
    observed.fixtureInvokedOnlyDeclaredTool = true;
    send('content_block_start', {
      index: 0,
      content_block: { type: 'tool_use', id: 'toolu_summary', name: wireToolName, input: {} },
    });
    send('content_block_delta', {
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{}' },
    });
    send('content_block_stop', { index: 0 });
    send('message_delta', {
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 5 },
    });
  } else {
    const reply = sawResult ? 'fixture-project' : 'ok';
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: reply } });
    send('content_block_stop', { index: 0 });
    send('message_delta', {
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 2 },
    });
  }
  send('message_stop', {});
  res.end();
});
fixture.listen(0, '127.0.0.1');
await once(fixture, 'listening');

const env = {
  HOME: home,
  PATH: '/usr/local/bin:/usr/bin:/bin',
  LANG: 'C.UTF-8',
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${fixture.address().port}`,
  ANTHROPIC_API_KEY: 'kator-offline-key',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  // Without this the CLI adds a deferred-tool placeholder beside the Kator tool.
  ENABLE_TOOL_SEARCH: 'false',
};
const children = new Set();
const version = execFileSync(binary, ['--version'], { cwd: workspace, env, timeout: 10_000 })
  .toString()
  .trim();

function launch(sessionArgs) {
  const child = spawn(
    binary,
    [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--model',
      model,
      '--effort',
      effort,
      '--tools',
      '',
      '--strict-mcp-config',
      '--allowedTools',
      wireToolName,
      '--permission-mode',
      'dontAsk',
      ...sessionArgs,
    ],
    { cwd: workspace, env, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  children.add(child);
  child.on('close', () => children.delete(child));
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  const closed = once(child, 'close');
  const send = (message) => child.stdin.write(JSON.stringify(message) + '\n');
  let controlId = 0;
  const pending = new Map();
  const events = [];
  let waiter = null;

  function answerMcp(message) {
    observed.mcpMethods.push(message.method ?? 'response');
    if (message.id === undefined) return { jsonrpc: '2.0', result: {}, id: 0 };
    if (message.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'kator', version: '0.1.0' },
        },
      };
    }
    if (message.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          tools: [
            {
              name: toolName,
              description: 'Read the current synthetic Kator project summary and its projectId.',
              inputSchema: { type: 'object', properties: {}, additionalProperties: false },
              annotations: { readOnlyHint: true },
            },
          ],
        },
      };
    }
    if (message.method === 'tools/call' && message.params?.name === toolName) {
      observed.toolCallsReceivedByKator++;
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text: '{"projectId":"fixture-project"}' }] },
      };
    }
    return {
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: 'Unavailable in Kator preflight' },
    };
  }

  (async () => {
    for await (const line of iterator) {
      assert(line.length <= 1024 * 1024);
      const message = JSON.parse(line);
      if (message.type === 'control_request') {
        const { subtype } = message.request;
        let response;
        if (subtype === 'mcp_message' && message.request.server_name === 'kator') {
          response = { mcp_response: answerMcp(message.request.message) };
        } else if (subtype === 'can_use_tool') {
          observed.permissionRequests++;
          response = { behavior: 'deny', message: 'Denied by Kator preflight policy' };
        }
        send({
          type: 'control_response',
          response: response
            ? { subtype: 'success', request_id: message.request_id, response }
            : {
                subtype: 'error',
                request_id: message.request_id,
                error: `Unsupported: ${subtype}`,
              },
        });
      } else if (message.type === 'control_response') {
        const resolve = pending.get(message.response.request_id);
        pending.delete(message.response.request_id);
        resolve?.(message.response);
      } else {
        events.push(message);
        waiter?.();
      }
    }
    waiter?.();
  })();

  return {
    child,
    events,
    control(request) {
      const requestId = `kator_${++controlId}`;
      send({ type: 'control_request', request_id: requestId, request });
      return new Promise((resolve) => pending.set(requestId, resolve));
    },
    user(text, sessionId) {
      send({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text }] },
        parent_tool_use_id: null,
        session_id: sessionId,
      });
    },
    async until(predicate, label) {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const found = events.find(predicate);
        if (found) return found;
        if (child.exitCode !== null || Date.now() > deadline) {
          throw new Error(`Claude stream ended before ${label}`);
        }
        await new Promise((resolve) => {
          waiter = resolve;
          setTimeout(resolve, 250);
        });
      }
    },
    async close() {
      lines.close();
      child.stdin.end();
      child.kill('SIGTERM');
      await closed;
    },
  };
}

const sessionId = randomUUID();
const summary = { version, model, effort, sessionId: 'uuid-assigned-by-kator' };
const step = (label) => process.stderr.write(`step ${label}\n`);
const killer = setTimeout(() => {
  step('timeout');
  for (const child of children) child.kill('SIGKILL');
  process.exit(2);
}, 60_000);
try {
  // Turn 1: read-only tool round trip on a Kator-assigned native session ID.
  const first = launch(['--session-id', sessionId]);
  step('launched');
  const init = await first.control({ subtype: 'initialize', sdkMcpServers: ['kator'] });
  assert.equal(init.subtype, 'success', JSON.stringify(init).slice(0, 300));
  step('initialized');
  first.user('KATOR_PREFLIGHT Call get_project_summary and reply with the projectId.', sessionId);
  const result1 = await first.until((event) => event.type === 'result', 'first result');
  summary.firstTurn = {
    resultSubtype: result1.subtype,
    isError: result1.is_error,
    sessionIdMatches: result1.session_id === sessionId,
    streamEvents: first.events.filter((event) => event.type === 'stream_event').length,
    finalText: result1.result,
  };
  assert.equal(result1.subtype, 'success');
  assert.equal(result1.session_id, sessionId);
  assert.equal(result1.result, 'fixture-project');

  // Turn 2 in the same process: multi-turn continuation without a tool call.
  first.user('KATOR_PREFLIGHT KATOR_NO_TOOL Confirm you are continuing.', sessionId);
  const result2 = await first.until(
    (event) => event.type === 'result' && event !== result1,
    'second result',
  );
  summary.secondTurn = {
    resultSubtype: result2.subtype,
    sessionIdMatches: result2.session_id === sessionId,
  };
  assert.equal(result2.subtype, 'success');

  // Cancellation: hold the model stream, then interrupt through the control channel.
  const callsBeforeCancel = observed.toolCallsReceivedByKator;
  first.user('KATOR_PREFLIGHT KATOR_HOLD Call get_project_summary.', sessionId);
  const holdDeadline = Date.now() + 15_000;
  while (!hold && Date.now() < holdDeadline) await new Promise((r) => setTimeout(r, 100));
  assert(hold, 'fixture never received the held request');
  const interrupt = await first.control({ subtype: 'interrupt' });
  const result3 = await first.until(
    (event) => event.type === 'result' && event !== result1 && event !== result2,
    'interrupted result',
  );
  hold.destroy();
  summary.cancelledTurn = {
    interruptAccepted: interrupt.subtype === 'success',
    resultSubtype: result3.subtype,
    toolCallsDuringCancelledTurn: observed.toolCallsReceivedByKator - callsBeforeCancel,
  };
  assert.equal(interrupt.subtype, 'success');
  assert.equal(observed.toolCallsReceivedByKator, callsBeforeCancel);
  await first.close();

  // Resume in a new process from the CLI's own persisted session.
  const resumed = launch(['--resume', sessionId]);
  const reinit = await resumed.control({ subtype: 'initialize', sdkMcpServers: ['kator'] });
  assert.equal(reinit.subtype, 'success');
  const before = observed.fixtureRequests;
  resumed.user('KATOR_PREFLIGHT KATOR_NO_TOOL What projectId did the tool return?', sessionId);
  const result4 = await resumed.until((event) => event.type === 'result', 'resumed result');
  summary.resumedTurn = {
    resultSubtype: result4.subtype,
    sessionIdMatches: result4.session_id === sessionId,
    priorToolResultInResumedRequest:
      observed.fixtureRequests > before && observed.lastRequestHistoryHasToolResult,
  };
  assert.equal(result4.subtype, 'success');
  assert.equal(result4.session_id, sessionId);
  assert(
    summary.resumedTurn.priorToolResultInResumedRequest,
    'resumed request lacks prior history',
  );
  await resumed.close();

  assert(observed.toolDeclaredInModelRequest, 'Kator tool missing from model request');
  assert(observed.fixtureInvokedOnlyDeclaredTool);
  assert.equal(observed.toolCallsReceivedByKator, 1);
  assert(observed.toolResultReachedModel);
  assert.deepEqual(observed.otherToolsDeclared, []);
  assert.equal(observed.permissionRequests, 0);
  console.log(JSON.stringify({ ...summary, observed, inferenceCalls: 0 }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ...summary, observed, error: String(error).slice(0, 400) }));
  process.exitCode = 1;
} finally {
  clearTimeout(killer);
  for (const child of children) child.kill('SIGKILL');
  hold?.destroy();
  fixture.closeAllConnections();
  fixture.close();
}
