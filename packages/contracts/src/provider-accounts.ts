import type { ProviderKind } from './gate3.js';

export type ProviderSignInErrorCode =
  /** The CLI did not start, or stopped before it offered a sign-in page. */
  | 'start_failed'
  /** The provider or the person refused, or the pasted code was wrong. */
  | 'rejected'
  | 'expired';

/** A sign-in the provider's own CLI is running. Never carries a credential. */
export interface ProviderSignInFlow {
  readonly phase: 'starting' | 'waiting' | 'verifying' | 'failed';
  /** The provider's sign-in page, once its CLI has reported it. */
  readonly url: string | null;
  /** The page shows a one-time code to paste back into Kator. */
  readonly needsCode: boolean;
  readonly error: ProviderSignInErrorCode | null;
}

/** How to install a provider that is missing, with the vendor's own installer. */
export interface ProviderInstall {
  /** The exact command Kator runs, so a person can read it first or run it themselves. */
  readonly command: string;
  readonly phase: 'idle' | 'running' | 'failed';
}

/** A provider CLI this computer has or can install, and the account it reports. */
export interface ProviderAccount {
  readonly provider: ProviderKind;
  /** Null when the CLI did not report one. */
  readonly version: string | null;
  /** `checking`: installed, but its CLI has not answered yet. */
  readonly status: 'signed_in' | 'signed_out' | 'unknown' | 'not_installed' | 'checking';
  /** Email of the account, when the CLI reports it. */
  readonly email: string | null;
  /** Plan or billing type, such as "Pro" or "API key". */
  readonly plan: string | null;
  /** Services connected inside the CLI, for one that uses several accounts. */
  readonly services: readonly string[];
  readonly canSignIn: boolean;
  readonly canSignOut: boolean;
  readonly signIn: ProviderSignInFlow | null;
  /** Set only while the provider is not installed. */
  readonly install: ProviderInstall | null;
}

export interface ProviderAccountsResponse {
  readonly accounts: readonly ProviderAccount[];
}
