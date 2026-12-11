import http from 'node:http';

// Offline model fixture for the application path. It drives native tool calls: Claude
// Messages `tool_use` blocks for Kator's MCP tools, and Codex Responses calls for Kator's
// dynamic tools (code-mode `exec` when declared, plain function calls otherwise). It calls only
// tools the outgoing request declares. Markers: KATOR_FIXTURE_FAILURE rejects,
// KATOR_FIXTURE_HOLD never answers, KATOR_FIXTURE_READ reads without staging.
const trim = {
  summary: 'Trim the synthetic clip',
  commands: [
    {
      kind: 'trim',
      clipId: 'synthetic-clip',
      sourceIn: { ticks: '0', rateNumerator: 30, rateDenominator: 1 },
      sourceOut: { ticks: '90', rateNumerator: 30, rateDenominator: 1 },
    },
  ],
};
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : (content ?? [])
        .map((part) => part.text ?? (typeof part.content === 'string' ? part.content : ''))
        .join('\n');

/** Next step for the current turn: a tool name with input, or final text. */
function plan(prompt, used, declared) {
  const want = (tool, input) =>
    declared(tool) ? { tool, input } : { text: `${tool} unavailable` };
  const testUi = /KATOR_FIXTURE_UI/.test(prompt);
  const read = testUi ? 'get_revision' : 'get_project_summary';
  if (!used.includes(read)) return want(read, {});
  if (testUi && !used.includes('ui_seek')) return want('ui_seek', { seconds: 1 });
  if (!/KATOR_FIXTURE_READ/.test(prompt) && !used.includes('propose_revision')) {
    return want('propose_revision', trim);
  }
  return { text: used.includes('propose_revision') ? 'Staged one trim.' : 'proj-live-synthetic' };
}

function claudeStep(parsed) {
  const messages = parsed.messages ?? [];
  const names = new Set((parsed.tools ?? []).map((tool) => tool.name));
  // The current turn starts at the last user message with human text.
  const start = messages.findLastIndex(
    (message) =>
      message.role === 'user' &&
      (typeof message.content === 'string' || message.content.some((part) => part.type === 'text')),
  );
  const used = messages
    .slice(start + 1)
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .filter((part) => part.type === 'tool_use')
    .map((part) => part.name.replace(/^mcp__kator__/, ''));
  return plan(textOf(messages[start]?.content), used, (tool) => names.has(`mcp__kator__${tool}`));
}

function codexStep(parsed) {
  const input = parsed.input ?? [];
  const declarations = [
    ...(parsed.tools ?? []),
    ...input.flatMap((entry) => entry.tools ?? []),
  ].flatMap((tool) => (tool.type === 'namespace' ? (tool.tools ?? []) : [tool]));
  const exec = declarations.find((tool) => tool.name === 'exec');
  const start = input.findLastIndex((entry) => entry.role === 'user');
  const used = input
    .slice(start + 1)
    .filter((entry) => entry.type === 'custom_tool_call' || entry.type === 'function_call')
    .map((entry) => entry.call_id.replace(/^call_/, ''));
  const declared = (tool) =>
    exec
      ? new RegExp(`\\b${tool}\\(`).test(exec.description ?? '')
      : declarations.some((entry) => entry.name === tool);
  return { step: plan(textOf(input[start]?.content), used, declared), codeMode: Boolean(exec) };
}

http
  .createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 4 * 1024 * 1024) return response.destroy();
    }
    const codex = request.url === '/v1/responses';
    const claude = request.url?.split('?')[0] === '/v1/messages';
    const authorized = codex
      ? request.headers.authorization === 'Bearer kator-offline-key'
      : request.headers['x-api-key'] === 'kator-offline-key';
    if (
      request.method !== 'POST' ||
      (!codex && !claude) ||
      !authorized ||
      body.includes('KATOR_FIXTURE_FAILURE')
    ) {
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          error: { type: 'invalid_request_error', message: 'Kator fixture rejection' },
        }),
      );
      return;
    }
    const hold = body.includes('KATOR_FIXTURE_HOLD');
    console.log(JSON.stringify({ request: codex ? 'codex' : 'claude', hold }));
    if (hold) return;
    const parsed = JSON.parse(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type, data) =>
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    if (codex) {
      const { step, codeMode } = codexStep(parsed);
      console.log(JSON.stringify({ codexStep: step.tool ?? step.text, codeMode }));
      const callId = step.tool ? `call_${step.tool}` : undefined;
      const item = !step.tool
        ? {
            id: 'msg_fixture',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: step.text, annotations: [] }],
          }
        : codeMode
          ? {
              id: `ctc_${step.tool}`,
              type: 'custom_tool_call',
              call_id: callId,
              name: 'exec',
              input: `const r = await tools.${step.tool}(${JSON.stringify(step.input)});\ntext(JSON.stringify(r));`,
              status: 'completed',
            }
          : {
              id: `fc_${step.tool}`,
              type: 'function_call',
              call_id: callId,
              name: step.tool,
              arguments: JSON.stringify(step.input),
              status: 'completed',
            };
      const result = {
        id: `resp_${Date.now()}`,
        object: 'response',
        model: parsed.model,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 12, output_tokens: 30, total_tokens: 42 },
      };
      send('response.created', { response: { ...result, status: 'in_progress', output: [] } });
      send('response.output_item.added', { output_index: 0, item });
      send('response.output_item.done', { output_index: 0, item });
      send('response.completed', { response: result });
    } else {
      const step = claudeStep(parsed);
      console.log(JSON.stringify({ claudeStep: step.tool ?? step.text }));
      send('message_start', {
        message: {
          id: `msg_${Date.now()}`,
          type: 'message',
          role: 'assistant',
          model: parsed.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 12, output_tokens: 1 },
        },
      });
      if (step.tool) {
        send('content_block_start', {
          index: 0,
          content_block: {
            type: 'tool_use',
            id: `toolu_${Date.now()}`,
            name: `mcp__kator__${step.tool}`,
            input: {},
          },
        });
        send('content_block_delta', {
          index: 0,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(step.input) },
        });
      } else {
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: step.text } });
      }
      send('content_block_stop', { index: 0 });
      send('message_delta', {
        delta: { stop_reason: step.tool ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 30 },
      });
      send('message_stop', {});
    }
    response.end();
  })
  .listen(3128, '0.0.0.0', () => console.log('ready'));
