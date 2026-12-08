/** Narrow App Server 0.174.0 protocol helpers for the Gate 3 feasibility test. */
export const summaryTool = {
  type: 'function',
  name: 'get_project_summary',
  description: 'Read the current synthetic Kator project summary and its projectId.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  deferLoading: false,
} as const;

export function registerSummaryTool(model: string) {
  return {
    model,
    cwd: '/work',
    sandbox: 'read-only',
    approvalPolicy: 'never',
    allowProviderModelFallback: false,
    dynamicTools: [summaryTool],
  } as const;
}

type Envelope = Record<string, unknown>;
const record = (value: unknown): value is Envelope =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function correlateAppServerResponse(message: Envelope, id: number): boolean {
  return message['id'] === id && !Object.hasOwn(message, 'method');
}

export async function dispatchSummaryTool(
  message: Envelope,
  scope: { threadId: string; turnId: string },
  readSummary: () => Promise<unknown>,
): Promise<{ response: Envelope; accepted: boolean }> {
  const id = message['id'];
  if (typeof id !== 'number' && typeof id !== 'string') {
    throw new Error('App Server request has no valid ID');
  }
  const reject = (errorMessage: string) => ({
    response: { id, result: { success: false, errorMessage } },
    accepted: false,
  });
  if (message['method'] !== 'item/tool/call') {
    return {
      response: { id, error: { code: -32601, message: 'Request denied by test policy' } },
      accepted: false,
    };
  }
  const params = message['params'];
  if (
    !record(params) ||
    params['tool'] !== summaryTool.name ||
    params['threadId'] !== scope.threadId ||
    params['turnId'] !== scope.turnId ||
    typeof params['callId'] !== 'string' ||
    (params['namespace'] !== undefined && params['namespace'] !== null) ||
    !record(params['arguments']) ||
    Object.keys(params['arguments']).length
  ) {
    return reject('Tool unavailable for this turn or arguments');
  }
  try {
    const text = JSON.stringify(await readSummary());
    if (text === undefined || Buffer.byteLength(text) > 16_384) {
      return reject('Kator summary exceeds the response limit');
    }
    return {
      response: { id, result: { success: true, contentItems: [{ type: 'inputText', text }] } },
      accepted: true,
    };
  } catch {
    return reject('Kator could not read the project summary');
  }
}
