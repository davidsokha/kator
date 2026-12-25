/** The reply to ACP `session/request_permission`; the agent rejects any other shape. */
export interface AcpPermissionResult {
  readonly outcome:
    { readonly outcome: 'selected'; readonly optionId: string } | { readonly outcome: 'cancelled' };
}

export interface AcpPermissionDecision {
  readonly approved: boolean;
  /** The tool's name when it is a plain identifier; never a command or a path with spaces. */
  readonly toolName: string | null;
  readonly result: AcpPermissionResult;
}

type Fields = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Fields =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Whole names only: a command or a file can carry a Kator tool's name as part of its title. */
function isKatorToolName(name: string, tool: string): boolean {
  return [
    `mcp__kator__${tool}`,
    `mcp_kator_${tool}`,
    `kator__${tool}`,
    `kator_${tool}`,
    `kator/${tool}`,
    `mcp(kator/${tool})`,
    `${tool} (kator MCP Server)`,
  ].includes(name);
}

/** Antigravity can call an MCP tool through this one, which names the server and the tool. */
function isWrappedKatorTool(rawInput: Fields, tools: ReadonlySet<string>): boolean {
  const first = (...keys: string[]) => keys.map((key) => text(rawInput[key])).find(Boolean) ?? '';
  return (
    first('ServerName', 'serverName', 'server_name', 'server') === 'kator' &&
    tools.has(first('ToolName', 'toolName', 'tool_name', 'tool'))
  );
}

/**
 * Decides an ACP `session/request_permission` call. Only Kator's own tools are approved, once.
 * These CLIs run under the user's account, so a shell or file tool would reach everything they
 * can; anything not recognised is refused.
 *
 * `known` is what earlier `session/update` messages said about the call: a request may carry
 * only its ID.
 */
export function evaluateAcpPermissionRequest(
  params: unknown,
  katorTools: ReadonlySet<string>,
  known: Fields = {},
): AcpPermissionDecision {
  const toolCall: Fields = { ...known, ...definedFields(fields(params)['toolCall']) };
  const programmatic = text(toolCall['name']);
  // A title is written for people, so it only counts when there is no name and no command.
  const name = programmatic || (toolCall['kind'] === 'execute' ? '' : text(toolCall['title']));
  const isKatorTool =
    name === 'call_mcp_tool'
      ? isWrappedKatorTool(fields(toolCall['rawInput']), katorTools)
      : [...katorTools].some((tool) => isKatorToolName(name, tool));

  const options = fields(params)['options'];
  const optionId = (kind: string) =>
    (Array.isArray(options) ? options : [])
      .map(fields)
      .filter((option) => option['kind'] === kind)
      .map((option) => option['optionId'])
      .find((id): id is string => typeof id === 'string');
  const chosen = optionId(isKatorTool ? 'allow_once' : 'reject_once');
  return {
    approved: isKatorTool && chosen !== undefined,
    toolName: /^[\w./:()-]{1,80}$/.test(name) ? name : null,
    result: {
      outcome:
        chosen === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: chosen },
    },
  };
}

/** A tool call's own values; in an update, a missing or null one leaves the earlier value. */
export function definedFields(value: unknown): Fields {
  return Object.fromEntries(
    Object.entries(fields(value)).filter(([, entry]) => entry !== undefined && entry !== null),
  );
}
