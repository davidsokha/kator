import http from 'node:http';

const proposal = JSON.stringify({
  summary: 'Trim the synthetic clip',
  commands: [
    {
      kind: 'trim',
      clipId: 'synthetic-clip',
      sourceIn: { ticks: '0', rateNumerator: 30, rateDenominator: 1 },
      sourceOut: { ticks: '90', rateNumerator: 30, rateDenominator: 1 },
    },
  ],
});
const message = {
  id: 'msg_fixture',
  type: 'message',
  role: 'assistant',
  content: [],
  stop_reason: null,
  stop_sequence: null,
  usage: { input_tokens: 12, output_tokens: 1 },
};

http
  .createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 1024 * 1024) return response.destroy();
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
    console.log(
      JSON.stringify({
        request: codex ? 'codex' : 'claude',
        hold: body.includes('KATOR_FIXTURE_HOLD'),
      }),
    );
    if (body.includes('KATOR_FIXTURE_HOLD')) return;
    const { model } = JSON.parse(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type, data) =>
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    if (codex) {
      const item = {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: proposal, annotations: [] }],
      };
      const result = {
        id: 'resp_fixture',
        object: 'response',
        model,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 12, output_tokens: 30, total_tokens: 42 },
      };
      send('response.created', { response: { ...result, status: 'in_progress', output: [] } });
      send('response.output_item.added', { output_index: 0, item: { ...item, content: [] } });
      send('response.output_text.delta', {
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: proposal,
      });
      send('response.output_item.done', { output_index: 0, item });
      send('response.completed', { response: result });
    } else {
      send('message_start', { message: { ...message, model } });
      send('content_block_start', {
        index: 0,
        content_block: {
          type: 'tool_use',
          id: 'toolu_fixture',
          name: 'StructuredOutput',
          input: {},
        },
      });
      send('content_block_delta', {
        index: 0,
        delta: { type: 'input_json_delta', partial_json: proposal },
      });
      send('content_block_stop', { index: 0 });
      send('message_delta', {
        delta: { stop_reason: 'tool_use', stop_sequence: null },
        usage: { output_tokens: 30 },
      });
      send('message_stop', {});
    }
    response.end();
  })
  .listen(3128, '0.0.0.0', () => console.log('ready'));
