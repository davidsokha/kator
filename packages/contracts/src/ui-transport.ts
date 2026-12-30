/**
 * Transient agent-to-workspace UI commands (Gate 4, ADR-G4-02).
 *
 * An agent may change what one editor window shows: the playhead, the selection and the open
 * panel tab. These commands never touch the project: they create no revision, no proposal and
 * no persisted record, and they carry no editing authority.
 */

/** The only UI commands an agent can send. Anything else is refused before delivery. */
export type UiCommand =
  | { readonly tool: 'seek'; readonly seconds: number }
  | { readonly tool: 'select_clip'; readonly clipId: string | null }
  | { readonly tool: 'select_media'; readonly mediaId: string | null }
  | { readonly tool: 'open_tab'; readonly tab: UiPanelTab };

export type UiPanelTab = 'inspector' | 'captions' | 'transcript' | 'voice' | 'review' | 'agent';

export const UI_PANEL_TABS: readonly UiPanelTab[] = [
  'inspector',
  'captions',
  'transcript',
  'voice',
  'review',
  'agent',
];

/** Agent-facing tool names, mapped one-to-one to {@link UiCommand} variants. */
export const UI_AGENT_TOOL_NAMES = {
  ui_seek: 'seek',
  ui_select_clip: 'select_clip',
  ui_select_media: 'select_media',
  ui_open_tab: 'open_tab',
} as const satisfies Record<string, UiCommand['tool']>;

export type UiAgentToolName = keyof typeof UI_AGENT_TOOL_NAMES;

/**
 * Tells a window that an outside agent staged an edit (ADR-P1-MCP). Kator's server sends it; no
 * agent can. It carries no authority: the window applies the user's edit mode and, where that
 * allows it, accepts the edit through the same checked route as the Accept button.
 */
export interface ProposalStagedNotice {
  readonly tool: 'proposal_staged';
  readonly proposalId: string;
}

/**
 * Asks the window of a chat (or an outside MCP agent in Full access) to export the saved project,
 * once the user or Full access allowed it. It names no file or folder: the window uses the user's
 * own export folder.
 */
export interface StartExportRequest {
  readonly tool: 'start_export';
  readonly source: 'chat' | 'outside';
}

/** One command addressed by the server to exactly one registered window. */
export interface UiCommandEnvelope {
  readonly commandId: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly command: UiCommand | ProposalStagedNotice | StartExportRequest;
  /** ISO time after which the window must not run the command. */
  readonly expiresAt: string;
}

export type UiCommandErrorCode = 'UNAVAILABLE' | 'NOT_FOUND' | 'INVALID_COMMAND';

export type UiCommandResult =
  | { readonly ok: true; readonly state: Readonly<Record<string, unknown>> }
  | {
      readonly ok: false;
      readonly error: { readonly code: UiCommandErrorCode; readonly message: string };
    };

export interface UiClientRegistration {
  readonly clientId: string;
  readonly projectId: string;
  /** How long the server holds a command poll open before answering with no commands. */
  readonly pollTimeoutMs: number;
}

/** Window identity: random per page load, letters, digits, `-` and `_`, 8–80 characters. */
export const UI_CLIENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/;
