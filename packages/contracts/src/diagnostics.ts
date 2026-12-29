import type { KatorErrorCode } from './index.js';
import type { ProviderKind } from './gate3.js';
import type { LocalModelId } from './local-models.js';

export const DIAGNOSTIC_BUNDLE_SCHEMA_VERSION = 'kator.diagnostics.v1' as const;
export const DIAGNOSTIC_MAX_RETENTION_DAYS = 30 as const;
export const DIAGNOSTIC_MAX_STORAGE_BYTES = 50 * 1024 * 1024;

export const DIAGNOSTIC_EVENT_TYPES = [
  'turn.completed',
  'turn.failed',
  'turn.cancelled',
  'tool.completed',
  'tool.failed',
  'contact_sheet.served',
  'rough_cut.assembled',
  'proposal.committed',
  'export.completed',
  'export.failed',
  'export.cancelled',
  'local_ai.download.completed',
  'local_ai.download.failed',
  'local_ai.download.cancelled',
] as const;

export type DiagnosticEventType = (typeof DIAGNOSTIC_EVENT_TYPES)[number];

export const DIAGNOSTIC_AGENT_ORIGINS = ['builtin', 'mcp'] as const;

export type DiagnosticAgentOrigin = (typeof DIAGNOSTIC_AGENT_ORIGINS)[number];

export const DIAGNOSTIC_OUTCOMES = [
  'success',
  'failure',
  'cancelled',
  'staged',
  'applied',
  'rejected',
  'stale',
  'superseded',
] as const;

export type DiagnosticOutcome = (typeof DIAGNOSTIC_OUTCOMES)[number];

export type DiagnosticCostProvenance = 'provider_reported' | 'unavailable';

export const DIAGNOSTIC_ALLOWED_TOOL_NAMES = [
  'get_project_summary',
  'get_revision',
  'list_checkpoints',
  'get_capabilities',
  'get_local_tasks',
  'list_audio_tracks',
  'select_audio_track',
  'list_subtitle_streams',
  'list_transcripts',
  'list_voices',
  'get_captions',
  'get_transcript',
  'detect_silences',
  'find_beats',
  'list_assets',
  'list_sound_effects',
  'make_clip',
  'make_speech',
  'dub_clip',
  'get_clip_page',
  'sample_ocr',
  'extract_subtitles',
  'transcribe_asset',
  'ocr_subtitles',
  'translate_captions',
  'find_shots',
  'get_contact_sheet',
  'get_edit_frames',
  'listen_to_edit',
  'export_sequence',
  'propose_revision',
  'assemble_rough_cut',
  'ui_seek',
  'ui_select_clip',
  'ui_select_media',
  'ui_open_tab',
] as const;

export type DiagnosticAllowedToolName = (typeof DIAGNOSTIC_ALLOWED_TOOL_NAMES)[number];

export interface DiagnosticUsageSummary {
  readonly available: boolean;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly estimatedCostUsd: number | null;
  readonly costProvenance: DiagnosticCostProvenance;
  readonly isResumedTurn: boolean;
}

/**
 * Closed, allowlisted diagnostic record. Never stores prompts, responses,
 * media, credentials, tokens, raw exception messages, paths, or fingerprints.
 */
export interface DiagnosticRecord {
  readonly seq: number;
  readonly timestamp: string;
  readonly type: DiagnosticEventType;
  readonly provider?: ProviderKind;
  readonly agentOrigin?: DiagnosticAgentOrigin;
  readonly toolName?: DiagnosticAllowedToolName;
  readonly modelId?: LocalModelId;
  readonly outcome?: DiagnosticOutcome;
  readonly errorCode?: KatorErrorCode;
  readonly durationMs?: number;
  readonly repairAttempted?: boolean;
  readonly repairSucceeded?: boolean;
  readonly repairCount?: number;
  readonly contactSheetCount?: number;
  readonly contactSheetBytes?: number;
  readonly usage?: DiagnosticUsageSummary;
}

export interface DiagnosticMetricsSummary {
  readonly turnCount: number;
  readonly totalTurnElapsedMs: number;
  readonly toolAttempts: number;
  readonly toolSuccesses: number;
  readonly toolFailures: number;
  readonly repairAttempts: number;
  readonly repairSuccesses: number;
  readonly repairUnknownCount: number;
  /** Success rate over known repair attempts only (`repairSuccesses / repairAttempts`). */
  readonly repairSuccessRate: number | null;
  readonly proposalsStaged: number;
  readonly proposalsApplied: number;
  readonly proposalsRejected: number;
  readonly proposalsStale: number;
  readonly proposalAcceptanceRate: number | null;
  readonly contactSheetCount: number;
  readonly contactSheetBytes: number;
  readonly providerTokensAvailable: boolean;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly estimatedCostUsd: number | null;
  readonly costProvenance: DiagnosticCostProvenance;
  readonly exportsCompleted: number;
  readonly exportsFailed: number;
  readonly exportsCancelled: number;
  readonly modelDownloadsCompleted: number;
  readonly modelDownloadsFailed: number;
  readonly modelDownloadsCancelled: number;
}

export interface DiagnosticSettingsResponse {
  readonly enabled: boolean;
  readonly persisted: boolean;
}

export interface DiagnosticClearResponse {
  readonly cleared: boolean;
  readonly error?: string;
  readonly bundle: DiagnosticBundle;
}

export interface DiagnosticBundle {
  readonly schemaVersion: typeof DIAGNOSTIC_BUNDLE_SCHEMA_VERSION;
  readonly generatedAt: string;
  readonly enabled: boolean;
  readonly retentionPolicy: {
    readonly maxDays: number;
    readonly maxBytes: number;
  };
  readonly diskStorageBytes: number;
  readonly exportedBytes: number;
  readonly droppedMalformedCount: number;
  readonly droppedBackpressureCount: number;
  readonly writeErrorCount: number;
  readonly summary: DiagnosticMetricsSummary;
  readonly events: readonly DiagnosticRecord[];
}
