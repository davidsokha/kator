/** An earlier chat message shared with a provider that has not seen it. */
export interface ChatHandoffMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  /** Names of the tools the turn used; never their arguments or results. */
  readonly tools?: readonly string[];
  /** The turn failed and `text` is its error. */
  readonly failed?: true;
}

export interface ChatHandoff {
  /** Oldest first, each one whole. */
  readonly messages: readonly ChatHandoffMessage[];
  /** Earlier messages that did not fit. */
  readonly omitted: number;
}

/** What the provider was given, as recorded in the `session.started` event. */
export interface ChatHandoffReceipt {
  readonly included: number;
  readonly omitted: number;
}

/** About 8,000 tokens of English. Scripts such as Khmer use more bytes for each character. */
export const CHAT_HANDOFF_MAX_BYTES = 32_000;
export const CHAT_HANDOFF_MAX_TOOLS = 20;
export const CHAT_HANDOFF_TOOL_RE = /^[\w.:/-]{1,80}$/;

/** The message as the provider reads it: one line of JSON, so its text cannot pose as another. */
export function chatHandoffLine(message: ChatHandoffMessage): string {
  return JSON.stringify({
    role: message.role,
    ...(message.failed ? { failed: true } : {}),
    ...(message.tools?.length ? { tools: message.tools } : {}),
    text: message.text,
  });
}

/** UTF-8 size of a message's line and its line break. */
export function chatHandoffBytes(message: ChatHandoffMessage): number {
  let bytes = 1;
  for (const char of chatHandoffLine(message)) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}
