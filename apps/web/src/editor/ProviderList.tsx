import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import type {
  ProviderAccount,
  ProviderAccountsResponse,
  ProviderInstall,
  ProviderKind,
  ProviderSignInErrorCode,
} from '@kator/contracts';
import { isDesktopShell } from '../desktop-native.js';
import { formatLocalizedDateTime, useI18n, type MessageKey } from '../i18n/index.js';
import { ChevronDownIcon, ProviderIcon, RefreshIcon } from '../ui/icons.js';
import {
  Button,
  IconButton,
  InlineError,
  LinkButton,
  SwitchField,
  Input,
  type SelectOption,
} from '../ui/primitives.js';
import { PROVIDER_SUMMARY_KEYS } from './provider-guidance.js';

/** Server-backed provider versions, accounts and sign-in. */
export interface ProviderAccountsApi {
  /** What is installed, at once; accounts not read yet have the status `checking`. */
  readonly preview: () => Promise<ProviderAccountsResponse>;
  readonly list: (refresh: boolean) => Promise<ProviderAccountsResponse>;
  /** Detects providers and their models again, then reads every account. */
  readonly checkAgain: () => Promise<ProviderAccountsResponse>;
  readonly signIn: (provider: ProviderKind) => Promise<ProviderAccountsResponse>;
  readonly submitCode: (provider: ProviderKind, code: string) => Promise<ProviderAccountsResponse>;
  /** Opens the waiting sign-in page in the default browser. */
  readonly openPage: (provider: ProviderKind) => Promise<ProviderAccountsResponse>;
  readonly cancel: (provider: ProviderKind) => Promise<ProviderAccountsResponse>;
  readonly signOut: (provider: ProviderKind) => Promise<ProviderAccountsResponse>;
  /** Runs the vendor's own installer. */
  readonly install: (provider: ProviderKind) => Promise<ProviderAccountsResponse>;
  readonly cancelInstall: (provider: ProviderKind) => Promise<ProviderAccountsResponse>;
  /** Accounts were read for the first time or changed, so the providers on offer may have too. */
  readonly onChanged: () => void;
}

const POLL_MS = 1000;
const OPENCODE_SIGN_IN = 'opencode auth login';
/** Who makes each provider, so an unfamiliar name such as Antigravity can be placed. */
const VENDORS: Partial<Record<ProviderKind, string>> = {
  codex: 'OpenAI',
  claude: 'Anthropic',
  opencode: 'Anomaly',
  antigravity: 'Google',
};
const SIGN_IN_ERRORS: Record<ProviderSignInErrorCode, MessageKey> = {
  start_failed: 'settings.account.error.start',
  rejected: 'settings.account.error.rejected',
  expired: 'settings.account.error.expired',
};

interface KnownAccounts {
  readonly accounts: readonly ProviderAccount[];
  readonly checkedAt: number | null;
}

/** The last answer per connection. Settings unmounts when it closes, and must reopen unchanged. */
const known = new WeakMap<ProviderAccountsApi, KnownAccounts>();

/** Learns which providers are installed, so the page does not rearrange itself after it opens. */
export async function prepareProviderAccounts(api: ProviderAccountsApi): Promise<void> {
  if (known.has(api)) return;
  try {
    const { accounts } = await api.preview();
    if (!known.has(api)) known.set(api, { accounts, checkedAt: null });
  } catch {
    // The page reads the accounts itself when it opens.
  }
}

/** Account state while Settings → Providers is open; polls only during a sign-in or install. */
export function useProviderAccounts(api: ProviderAccountsApi | undefined, open: boolean) {
  const [accounts, setAccounts] = useState<readonly ProviderAccount[] | null>(
    () => (api && known.get(api)?.accounts) ?? null,
  );
  const [error, setError] = useState<{ provider: ProviderKind | null; message: string } | null>(
    null,
  );
  const [pending, setPending] = useState<ProviderKind | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(
    () => (api && known.get(api)?.checkedAt) ?? null,
  );
  const identities = useRef<string | null>(null);
  const latest = useRef(0);

  const run = useCallback(
    async (
      call: (api: ProviderAccountsApi) => Promise<ProviderAccountsResponse>,
      provider: ProviderKind | null = null,
    ) => {
      if (!api) return;
      const request = ++latest.current;
      // Polling passes no provider, and must not wipe a row's error before it can be read.
      if (provider) {
        setError(null);
        setPending(provider);
      }
      try {
        const next = (await call(api)).accounts;
        // An older answer must not replace a newer one.
        if (request !== latest.current) return;
        setAccounts(next);
        known.set(api, { accounts: next, checkedAt: known.get(api)?.checkedAt ?? null });
        setError((shown) => (shown?.provider ? shown : null));
        const key = JSON.stringify(next.map((item) => [item.provider, item.status, item.email]));
        // The first answer counts too: a sign-in may have finished while Settings was closed.
        if (identities.current !== key) api.onChanged();
        identities.current = key;
      } catch (err) {
        const message = err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : '';
        if (request === latest.current) setError({ provider, message });
      } finally {
        if (provider) setPending(null);
      }
    },
    [api],
  );

  const check = useCallback(
    async (call: (api: ProviderAccountsApi) => Promise<ProviderAccountsResponse>) => {
      if (!api) return;
      setChecking(true);
      setError(null);
      await run(async (server) => {
        const response = await call(server);
        const now = Date.now();
        setCheckedAt(now);
        known.set(server, { accounts: response.accounts, checkedAt: now });
        // Models may have changed even when the accounts did not.
        identities.current = null;
        return response;
      });
      setChecking(false);
    },
    [api, run],
  );
  const checkAgain = useCallback(() => void check((server) => server.checkAgain()), [check]);

  useEffect(() => {
    if (!open || !api) return;
    void prepareProviderAccounts(api).then(() =>
      setAccounts((shown) => shown ?? known.get(api)?.accounts ?? null),
    );
    void check((server) => server.list(true));
  }, [open, api, check]);

  const working = accounts?.some(
    (item) => (item.signIn && item.signIn.phase !== 'failed') || item.install?.phase === 'running',
  );
  useEffect(() => {
    if (!working || pending || checking) return;
    const timer = window.setInterval(() => void run((server) => server.list(false)), POLL_MS);
    return () => window.clearInterval(timer);
  }, [working, pending, checking, run]);

  return { accounts, error, pending, run, checking, checkedAt, checkAgain };
}

/** Header action of a settings page: when it was last read, and reading it again. */
export function ProviderCheck({
  state,
}: {
  readonly state: Pick<
    ReturnType<typeof useProviderAccounts>,
    'checking' | 'checkedAt' | 'checkAgain'
  > & { readonly error: { readonly provider: ProviderKind | null } | null };
}) {
  const { t, locale } = useI18n();
  const { checking, checkedAt, checkAgain } = state;
  const failed = state.error !== null && state.error.provider === null;
  return (
    <div className="kator-provider-check">
      <span className="kator-provider-check__status" role="status">
        {!checking && failed
          ? t('settings.providers.checkFailed')
          : checkedAt !== null
            ? t('settings.providers.checkedAt', {
                time: formatLocalizedDateTime(locale, checkedAt, { timeStyle: 'short' }),
              })
            : null}
      </span>
      {/* Not `disabled` while checking, which would drop keyboard focus. */}
      <Button
        size="sm"
        variant="ghost"
        aria-disabled={checking || undefined}
        aria-busy={checking || undefined}
        aria-label={t(checking ? 'settings.providers.checking' : 'settings.providers.checkAgain')}
        onClick={() => {
          if (!checking) checkAgain();
        }}
      >
        <RefreshIcon
          size={16}
          className={checking ? 'kator-provider-check__icon--busy' : undefined}
        />
        {/* Both labels take up space, so the button keeps its width. */}
        <span className="kator-provider-check__label">
          <span aria-hidden={checking || undefined}>{t('settings.providers.checkAgain')}</span>
          <span aria-hidden={!checking || undefined}>{t('settings.providers.checking')}</span>
        </span>
      </Button>
    </div>
  );
}

export interface ProviderListProps {
  readonly label: string;
  readonly providers: readonly SelectOption<ProviderKind>[];
  readonly state: ReturnType<typeof useProviderAccounts>;
  readonly disabledProviders: readonly ProviderKind[];
  readonly locked: boolean;
  readonly onEnabledChange?: ((provider: ProviderKind, enabled: boolean) => void) | undefined;
}

export function ProviderList({ label, providers, state, ...rest }: ProviderListProps) {
  return (
    <ul className="kator-provider-list" aria-label={label}>
      {providers.map((option) => {
        const account = state.accounts?.find((item) => item.provider === option.value);
        return account?.install ? (
          <InstallRow key={option.value} option={option} install={account.install} state={state} />
        ) : (
          <ProviderRow
            key={option.value}
            option={option}
            account={account}
            state={state}
            {...rest}
          />
        );
      })}
    </ul>
  );
}

/** Keeps keyboard focus in a row when a step removes the focused button. */
export function useRowFocus(rowRef: RefObject<HTMLLIElement | null>, step: string | null) {
  const shownStep = useRef<string | null>(null);
  useEffect(() => {
    const row = rowRef.current;
    const changed = shownStep.current !== null && shownStep.current !== step;
    shownStep.current = step;
    // Focus that was lost sits on the page or the dialog, which contain this row.
    if (changed && row && document.activeElement !== row && document.activeElement?.contains(row)) {
      row.focus();
    }
  }, [rowRef, step]);
}

/** A provider Kator supports that is not on this computer yet. */
function InstallRow({
  option,
  install,
  state,
}: Pick<ProviderListProps, 'state'> & {
  readonly option: SelectOption<ProviderKind>;
  readonly install: ProviderInstall;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const provider = option.value;
  const name = option.label;
  const vendor = VENDORS[provider] ?? name;
  const { phase, command } = install;
  const failure = state.error?.provider === provider ? state.error.message : null;
  const shown = open || phase !== 'idle';
  const rowRef = useRef<HTMLLIElement>(null);
  useRowFocus(rowRef, `${phase},${open},${failure !== null}`);
  const close = () => {
    setOpen(false);
    if (phase !== 'idle') void state.run((api) => api.cancelInstall(provider), provider);
  };

  return (
    <li ref={rowRef} tabIndex={-1} className="kator-provider-item">
      <div className="kator-provider-row">
        <span className="kator-provider-row__icon" aria-hidden="true">
          <ProviderIcon provider={provider} size={18} />
        </span>
        <div className="kator-provider-row__copy">
          <span className="kator-settings__row-label">{name}</span>
          <span className="kator-provider-row__summary">
            {t('settings.install.from', { vendor })}
          </span>
        </div>
        {shown ? null : (
          <Button
            size="sm"
            variant="secondary"
            aria-label={t('settings.install.actionAria', { provider: name })}
            onClick={() => setOpen(true)}
          >
            {t('settings.install.action')}
          </Button>
        )}
      </div>
      {shown ? (
        <div className="kator-provider-panel">
          {phase === 'failed' ? (
            <InlineError>{t('settings.install.failed')}</InlineError>
          ) : (
            <p className="kator-provider-panel__text" role="status">
              {phase === 'running'
                ? t('settings.install.running', { provider: name })
                : t('settings.install.explain', { vendor })}
            </p>
          )}
          {phase === 'running' ? null : (
            <div className="kator-provider-panel__actions">
              <code className="kator-provider-panel__code">{command}</code>
              <CopyButton text={command} />
            </div>
          )}
          <div className="kator-provider-panel__actions">
            {phase === 'running' ? null : (
              <Button
                size="sm"
                variant="primary"
                disabled={state.pending !== null}
                data-agent-confirm={`Downloads and runs the ${name} installer from ${vendor} on this computer`}
                onClick={() => void state.run((api) => api.install(provider), provider)}
              >
                {t(phase === 'failed' ? 'settings.account.retry' : 'settings.install.action')}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={close}>
              {t('settings.account.cancel')}
            </Button>
          </div>
          {failure !== null ? (
            <InlineError>{failure || t('settings.install.failed')}</InlineError>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function ProviderRow({
  option,
  account,
  state,
  disabledProviders,
  locked,
  onEnabledChange,
}: Omit<ProviderListProps, 'label' | 'providers'> & {
  readonly option: SelectOption<ProviderKind>;
  readonly account: ProviderAccount | undefined;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const provider = option.value;
  const name = option.label;
  const enabled = !disabledProviders.includes(provider);
  const signIn = account?.signIn ?? null;
  const signedOut = account?.status === 'signed_out';
  const busy = locked || state.pending !== null;
  const failure = state.error?.provider === provider ? state.error.message : null;
  const detailsId = `kator-provider-${provider}`;
  const mustSignIn = signedOut && account.canSignIn;

  // Not confirmed is normal for Antigravity before its first sign-in, so offer that up front.
  const offerSignIn = !signIn && account?.canSignIn === true && account.status !== 'signed_in';
  const hasDetails =
    account !== undefined &&
    !signIn &&
    account.status !== 'checking' &&
    (provider === 'opencode' || account.status === 'signed_in' || account.canSignOut);

  const rowRef = useRef<HTMLLIElement>(null);
  const step = account
    ? [account.status, signIn?.phase, confirmSignOut, failure !== null].join()
    : null;
  useRowFocus(rowRef, step);
  const summary = !account
    ? t(PROVIDER_SUMMARY_KEYS[provider])
    : account.status === 'checking'
      ? t('settings.providers.checking')
      : signedOut
        ? t('settings.account.signedOut')
        : account.status === 'unknown'
          ? t('settings.account.unknown')
          : account.services.length > 0
            ? account.services.join(', ')
            : [account.email, account.plan].filter(Boolean).join(' · ') ||
              t('settings.account.signedIn');
  const startSignIn = () => void state.run((api) => api.signIn(provider), provider);

  return (
    <li
      ref={rowRef}
      tabIndex={-1}
      className="kator-provider-item"
      data-disabled={enabled ? undefined : 'true'}
    >
      <div className="kator-provider-row">
        <span className="kator-provider-row__icon" aria-hidden="true">
          <ProviderIcon provider={provider} size={18} />
        </span>
        <div className="kator-provider-row__copy">
          <span className="kator-settings__row-label">
            {name}
            {account?.version ? (
              <span className="kator-provider-row__version">{` ${account.version}`}</span>
            ) : null}
          </span>
          <span className="kator-provider-row__summary">{summary}</span>
        </div>
        {offerSignIn ? (
          <Button
            size="sm"
            variant="secondary"
            aria-label={t('settings.account.signInTo', { provider: name })}
            data-agent-confirm={`Starts signing in to ${name}`}
            disabled={busy}
            onClick={startSignIn}
          >
            {t('settings.account.signIn')}
          </Button>
        ) : null}
        {!mustSignIn && onEnabledChange ? (
          <SwitchField
            hideLabel
            label={t('settings.providers.enableAria', { provider: name })}
            checked={enabled}
            disabled={locked}
            onChange={(next) => onEnabledChange(provider, next)}
          />
        ) : null}
        {hasDetails ? (
          <IconButton
            size="sm"
            aria-label={t('settings.account.details', { provider: name })}
            title={t('settings.account.details', { provider: name })}
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            onClick={() => {
              setExpanded(!expanded);
              setConfirmSignOut(false);
            }}
          >
            <ChevronDownIcon
              size={16}
              className={expanded ? 'kator-provider-row__chevron--open' : undefined}
            />
          </IconButton>
        ) : mustSignIn ? null : (
          // Keeps the switches in one column, also before the account is known.
          <span className="kator-provider-row__no-details" aria-hidden="true" />
        )}
      </div>

      {signIn ? (
        <SignInPanel
          provider={provider}
          name={name}
          signIn={signIn}
          busy={busy}
          run={state.run}
          onRetry={startSignIn}
        />
      ) : null}
      {failure !== null ? (
        <div className="kator-provider-panel">
          <InlineError>{failure || t('settings.account.error.start')}</InlineError>
        </div>
      ) : null}

      {expanded && hasDetails ? (
        <div className="kator-provider-panel" id={detailsId}>
          {provider === 'opencode' ? (
            <>
              <p className="kator-provider-panel__text">{t('settings.account.opencode')}</p>
              <div className="kator-provider-panel__actions">
                <code className="kator-provider-panel__code">{OPENCODE_SIGN_IN}</code>
                <CopyButton text={OPENCODE_SIGN_IN} variant="secondary" />
              </div>
              <p className="kator-provider-panel__text">{t('settings.account.opencodeWarning')}</p>
            </>
          ) : confirmSignOut ? (
            <>
              <p className="kator-provider-panel__text">
                {t('settings.account.signOutConfirm', { provider: name })}
              </p>
              <div className="kator-provider-panel__actions">
                <Button size="sm" variant="ghost" onClick={() => setConfirmSignOut(false)}>
                  {t('settings.account.cancel')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  data-agent-confirm={`Signs out of ${name} on this computer`}
                  onClick={() => {
                    setConfirmSignOut(false);
                    void state.run((api) => api.signOut(provider), provider);
                  }}
                >
                  {t('settings.account.signOut')}
                </Button>
              </div>
            </>
          ) : (
            <div className="kator-provider-panel__actions">
              {account.canSignIn && account.status === 'signed_in' ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  data-agent-confirm={`Starts signing in to ${name} with another account`}
                  onClick={startSignIn}
                >
                  {t('settings.account.change')}
                </Button>
              ) : null}
              {account.canSignOut ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setConfirmSignOut(true)}
                >
                  {t('settings.account.signOut')}
                </Button>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </li>
  );
}

function SignInPanel({
  provider,
  name,
  signIn,
  busy,
  run,
  onRetry,
}: {
  readonly provider: ProviderKind;
  readonly name: string;
  readonly signIn: NonNullable<ProviderAccount['signIn']>;
  readonly busy: boolean;
  readonly run: ReturnType<typeof useProviderAccounts>['run'];
  readonly onRetry: () => void;
}) {
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const { phase, url } = signIn;
  const waiting = phase === 'waiting' && url !== null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = code.trim();
    if (!value) return;
    setCode('');
    void run((api) => api.submitCode(provider, value), provider);
  }

  return (
    <div className="kator-provider-panel">
      {phase === 'failed' ? (
        <InlineError>{t(SIGN_IN_ERRORS[signIn.error ?? 'start_failed'])}</InlineError>
      ) : (
        <p className="kator-provider-panel__text" role="status">
          {phase === 'starting'
            ? t('settings.account.starting')
            : phase === 'verifying'
              ? t('settings.account.verifying')
              : t(
                  signIn.needsCode ? 'settings.account.openThenPaste' : 'settings.account.openPage',
                )}
        </p>
      )}
      <div className="kator-provider-panel__actions">
        {waiting ? (
          <>
            {isDesktopShell() ? (
              <Button
                size="sm"
                variant="primary"
                data-agent-confirm={`Opens the ${name} sign-in page in your browser`}
                onClick={() => void run((api) => api.openPage(provider), provider)}
              >
                {t('settings.account.openBrowser')}
              </Button>
            ) : (
              <LinkButton
                size="sm"
                variant="primary"
                href={url}
                target="_blank"
                rel="noreferrer"
                data-agent-confirm={`Opens the ${name} sign-in page in your browser`}
              >
                {t('settings.account.openBrowser')}
              </LinkButton>
            )}
            <CopyButton text={url} label={t('settings.account.copyLink')} />
          </>
        ) : null}
        {phase === 'failed' ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={onRetry}>
            {t('settings.account.retry')}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void run((api) => api.cancel(provider), provider)}
        >
          {t('settings.account.cancel')}
        </Button>
      </div>
      {waiting && signIn.needsCode ? (
        <form className="kator-provider-panel__form" onSubmit={submit}>
          <Input
            ariaLabel={t('settings.account.code')}
            placeholder={t('settings.account.code')}
            value={code}
            onValueChange={setCode}
          />
          <Button size="sm" variant="secondary" type="submit" disabled={busy || !code.trim()}>
            {t('settings.account.continue')}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

export function CopyButton({
  text,
  label,
  variant = 'ghost',
}: {
  readonly text: string;
  readonly label?: string;
  readonly variant?: 'ghost' | 'secondary';
}) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <Button
      size="sm"
      variant={variant}
      onClick={() => {
        Promise.resolve()
          .then(() => navigator.clipboard.writeText(text))
          .then(
            () => setState('copied'),
            () => setState('failed'),
          );
      }}
    >
      {state === 'copied'
        ? t('settings.account.copied')
        : state === 'failed'
          ? t('settings.account.copyFailed')
          : (label ?? t('settings.account.copy'))}
    </Button>
  );
}
