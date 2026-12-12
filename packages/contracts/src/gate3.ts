import type { KatorErrorCode, PHASE_0_PROJECT_SCHEMA_VERSION, RationalTime } from './index.js';

export type ProviderKind = 'mock' | 'codex' | 'claude';

export type EditActor = 'human' | 'agent';

export type ProposalStatus = 'draft' | 'invalid' | 'reviewable' | 'applied' | 'rejected' | 'stale';

export type AgentSessionStatus =
  'idle' | 'running' | 'awaiting_permission' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export type SessionContinuityMode = 'event_replay' | 'provider_resumed';

export type TemplateId = 'editorial_title' | 'lower_third' | 'callout';

export type SafeScalar = string | number | boolean;

export type EditCommand =
  | {
      readonly kind: 'insertClip';
      readonly clipId: string;
      readonly mediaId: string;
      readonly trackId: string;
      readonly at: RationalTime;
      readonly sourceIn: RationalTime;
      readonly sourceOut: RationalTime;
    }
  | { readonly kind: 'removeClip'; readonly clipId: string }
  | {
      readonly kind: 'trim';
      readonly clipId: string;
      readonly sourceIn: RationalTime;
      readonly sourceOut: RationalTime;
    }
  | {
      readonly kind: 'split';
      readonly clipId: string;
      readonly at: RationalTime;
      readonly newClipId: string;
    }
  | {
      /**
       * Rejoins two continuous pieces of one clip (the exact reverse of `split`). The second clip
       * must directly follow the first on the same track, in time and in source, with identical
       * attributes; it is removed and the first clip takes over its source range.
       */
      readonly kind: 'join';
      readonly clipId: string;
      readonly nextClipId: string;
    }
  | {
      readonly kind: 'move';
      readonly clipId: string;
      readonly trackId: string;
      readonly at: RationalTime;
    }
  | {
      readonly kind: 'applyTemplate';
      readonly clipId: string;
      readonly trackId: string;
      readonly at: RationalTime;
      readonly duration: RationalTime;
      readonly templateId: TemplateId;
      readonly version: number;
      readonly props: Readonly<Record<string, SafeScalar>>;
    }
  | {
      /**
       * Sets the composition's stage (output frame) size in pixels. Footage is not reframed:
       * clips keep their own size and are fitted inside the new frame.
       */
      readonly kind: 'setStage';
      readonly width: number;
      readonly height: number;
    }
  | {
      /**
       * Changes a track's state. `locked` blocks clip edits on the track (people only; an agent
       * can never change a lock). `muted` silences the track and `hidden` removes its picture.
       * Omitted flags keep their current value.
       */
      readonly kind: 'setTrack';
      readonly trackId: string;
      readonly locked?: boolean;
      readonly muted?: boolean;
      readonly hidden?: boolean;
    }
  | {
      readonly kind: 'setOverride';
      readonly clipId: string;
      readonly elementId: string;
      readonly property: string;
      readonly value: SafeScalar;
    };

export interface EditRequest {
  readonly projectId: string;
  readonly baseRevision: string;
  readonly requestId: string;
  readonly actor: EditActor;
  readonly commands: readonly EditCommand[];
}

export interface PropertyLock {
  readonly clipId: string;
  readonly elementId?: string;
  readonly property: string;
}

export interface MediaAssetRecord {
  readonly assetId: string;
  readonly aliasPath: string;
  readonly locator: string;
  readonly sha256: string;
  readonly duration: RationalTime;
  readonly codec: string;
  readonly width: number;
  readonly height: number;
  readonly readOnly: true;
}

export interface ProjectMetadata {
  readonly schemaVersion: typeof PHASE_0_PROJECT_SCHEMA_VERSION;
  readonly projectId: string;
  readonly name: string;
  readonly defaultTimebase: {
    readonly rateNumerator: number;
    readonly rateDenominator: number;
  };
  readonly activeRevision: string;
  readonly locks: readonly PropertyLock[];
  readonly assets: readonly MediaAssetRecord[];
}

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface DiagnosticEntry {
  readonly code: KatorErrorCode;
  readonly message: string;
  readonly clipId?: string;
  readonly severity?: DiagnosticSeverity;
}

export interface ProposalDiffSummary {
  readonly baseRevision: string;
  readonly affectedClipIds: readonly string[];
  readonly beforeDuration: RationalTime;
  readonly afterDuration: RationalTime;
  readonly deltaSeconds: number;
  readonly diagnostics: readonly DiagnosticEntry[];
}

export interface ProposalRecord {
  readonly proposalId: string;
  readonly sessionId: string | null;
  readonly projectId: string;
  readonly requestId: string;
  readonly baseRevision: string;
  readonly proposalHash: string;
  readonly status: ProposalStatus;
  readonly summary: string;
  readonly commands: readonly EditCommand[];
  readonly diff: ProposalDiffSummary;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly rejectionReason?: string;
}

export interface AgentUsageMetrics {
  readonly available: boolean;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly estimatedCostUsd: number | null;
  readonly latencyMs: number | null;
}

export interface AgentSessionRecord {
  readonly sessionId: string;
  readonly projectId: string;
  readonly provider: ProviderKind;
  readonly model: string;
  readonly threadId: string;
  readonly baseRevision: string;
  readonly status: AgentSessionStatus;
  readonly consentGranted: boolean;
  readonly providerResumable: boolean;
  readonly providerSessionRef: string | null;
  readonly lastSeq: number;
  readonly errorCode?: KatorErrorCode;
  readonly errorMessage?: string;
  readonly usage: AgentUsageMetrics;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type AgentEventType =
  | 'session.started'
  | 'assistant.delta'
  | 'tool.called'
  | 'permission.requested'
  | 'permission.resolved'
  | 'proposal.staged'
  | 'session.completed'
  | 'session.failed'
  | 'session.cancelled'
  | 'session.interrupted'
  | 'session.resumed'
  | 'usage.recorded';

export interface AgentEventRecord {
  readonly seq: number;
  readonly sessionId: string;
  readonly type: AgentEventType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly timestamp: string;
}

export type PermissionStatus = 'pending' | 'approved' | 'denied';

export interface PermissionRequestRecord {
  readonly permissionId: string;
  readonly sessionId: string;
  readonly projectId: string;
  readonly toolName: string;
  readonly summary: string;
  readonly scope: 'read' | 'propose' | 'write_blocked';
  readonly status: PermissionStatus;
  readonly resolvedBy?: string;
  readonly createdAt: string;
  readonly resolvedAt?: string;
}

export interface CheckpointRecord {
  readonly checkpointId: string;
  readonly revisionId: string;
  readonly parentRevisionId: string | null;
  readonly gitCommitSha: string;
  readonly authorKind: EditActor | 'restore';
  readonly sourceId: string;
  readonly summary: string;
  readonly createdAt: string;
}

export type RecoveryJournalState =
  'pending_staging' | 'pending_git' | 'committed' | 'rolled_back' | 'unreconciled';

export interface RecoveryJournalRecord {
  readonly journalId: string;
  readonly projectId: string;
  readonly operationType: 'command' | 'proposal_apply' | 'checkpoint_restore';
  readonly requestId: string;
  readonly fromRevision: string;
  readonly targetRevision: string;
  readonly state: RecoveryJournalState;
  readonly errorMessage?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}
