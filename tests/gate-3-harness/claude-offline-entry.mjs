import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';

// Offline container entry for the Claude acceptance test: a loopback Messages
// API fixture plus the unmodified Claude Code CLI with the caller's arguments.
// The fixture calls a Kator tool only when the outgoing request declares it.
// No network, no real credential: the placeholder key is accepted only here.
const SUMMARY = 'mcp__kator__get_project_summary';
const PROPOSE = 'mcp__kator__propose_revision';
const trim = {
  summary: 'Trim the synthetic clip to its first three seconds',
  commands: [
    {
      kind: 'trim',
      clipId: 'synthetic-clip',
      sourceIn: { ticks: '0', rateNumerator: 30, rateDenominator: 1 },
      sourceOut: { ticks: '90', rateNumerator: 30, rateDenominator: 1 },
    },
  ],
};
let held = null;

const textOf = (message) =>
  typeof message?.content === 'string'
    ? message.content
    : (message?.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n');

function plan(parsed) {
  const messages = parsed.messages ?? [];
  const declared = new Set((parsed.tools ?? []).map((tool) => tool.name));
  // The current turn starts at the last user message carrying human text.
  const turn = messages.findLastIndex(
    (message) => message.role === 'user' && /KATOR_TURN/.test(textOf(message)),
  );
  if (turn < 0) return { text: 'ok' };
  const prompt = textOf(messages[turn]);
  const used = messages
    .slice(turn + 1)
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .filter((block) => block.type === 'tool_use')
    .map((block) => block.name);
  const want = (name, input) =>
    declared.has(name) ? { tool: name, input } : { text: `${name} is not declared` };
  if (/KATOR_TURN cancel/.test(prompt)) return { hold: true };
  if (!used.includes(SUMMARY)) return want(SUMMARY, {});
  if (/KATOR_TURN stage/.test(prompt) && !used.includes(PROPOSE)) return want(PROPOSE, trim);
  return {
    text: /KATOR_TURN stage/.test(prompt) ? 'Staged one trim proposal.' : 'proj-live-synthetic',
  };
}

const fixture = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8_000_000) return res.writeHead(413).end();
  }
  if (
    req.method !== 'POST' ||
    req.url?.split('?')[0] !== '/v1/messages' ||
    req.headers['x-api-key'] !== 'kator-offline-key'
  ) {
    res.writeHead(400).end();
    return;
  }
  const parsed = JSON.parse(body);
  const step = plan(parsed);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (type, data) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', {
    message: {
      id: `msg_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      model: parsed.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 20, output_tokens: 1 },
    },
  });
  if (step.hold) {
    held = res;
    return;
  }
  if (step.tool) {
    send('content_block_start', {
      index: 0,
      content_block: { type: 'tool_use', id: `toolu_${Date.now()}`, name: step.tool, input: {} },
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
    usage: { output_tokens: 8 },
  });
  send('message_stop', {});
  res.end();
});
fixture.listen(0, '127.0.0.1');
await once(fixture, 'listening');

fs.mkdirSync('/tmp/provider-home', { recursive: true, mode: 0o700 });
const child = spawn('/opt/kator-provider', process.argv.slice(2), {
  cwd: '/work',
  stdio: 'inherit',
  env: {
    HOME: '/tmp/provider-home',
    CLAUDE_CONFIG_DIR: '/var/lib/kator-claude',
    PATH: '/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${fixture.address().port}`,
    ANTHROPIC_API_KEY: 'kator-offline-key',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ENABLE_TOOL_SEARCH: 'false',
  },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
const [code, signal] = await once(child, 'exit');
held?.destroy();
fixture.closeAllConnections();
fixture.close();
process.exit(code ?? (signal ? 1 : 0));
