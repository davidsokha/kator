// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderAccount, ProviderKind } from '@kator/contracts';
import {
  ProviderCheck,
  ProviderList,
  prepareProviderAccounts,
  useProviderAccounts,
  type ProviderAccountsApi,
} from './ProviderList.js';

const CLAUDE: ProviderAccount = {
  provider: 'claude',
  version: '2.1.357',
  status: 'signed_in',
  email: 'old@example.com',
  plan: 'Pro',
  services: [],
  canSignIn: true,
  canSignOut: true,
  signIn: null,
  install: null,
};
const OPENCODE: ProviderAccount = {
  ...CLAUDE,
  provider: 'opencode',
  version: null,
  email: null,
  plan: null,
  services: ['OpenCode Go'],
  canSignIn: false,
  canSignOut: false,
};
const SIGNED_OUT: ProviderAccount = {
  ...CLAUDE,
  status: 'signed_out',
  email: null,
  plan: null,
  canSignOut: false,
};
const WAITING: ProviderAccount = {
  ...SIGNED_OUT,
  signIn: { phase: 'waiting', url: 'https://claude.ai/oauth', needsCode: true, error: null },
};

function setup(first: ProviderAccount, locked = false) {
  const reply = (account: ProviderAccount) => async () => ({ accounts: [account] });
  const api = {
    preview: vi.fn(reply(first)),
    list: vi.fn(reply(first)),
    install: vi.fn(reply(CLAUDE)),
    cancelInstall: vi.fn(reply(first)),
    checkAgain: vi.fn(reply(first)),
    signIn: vi.fn(reply(WAITING)),
    submitCode: vi.fn(reply({ ...CLAUDE, email: 'new@example.com' })),
    openPage: vi.fn(reply(WAITING)),
    cancel: vi.fn(reply(first)),
    signOut: vi.fn(reply(SIGNED_OUT)),
    onChanged: vi.fn(),
  } satisfies ProviderAccountsApi;
  const providers: { value: ProviderKind; label: string }[] = [
    { value: first.provider, label: first.provider === 'claude' ? 'Claude Code' : 'OpenCode' },
  ];
  function Harness() {
    const state = useProviderAccounts(api, true);
    return (
      <>
        <ProviderCheck state={state} />
        <ProviderList
          label="Installed"
          providers={providers}
          state={state}
          disabledProviders={[]}
          locked={locked}
          onEnabledChange={() => {}}
        />
      </>
    );
  }
  render(<Harness />);
  return Object.assign(api, { Harness });
}

const button = (name: string) => screen.findByRole('button', { name });

describe('ProviderList', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  async function advancePoll() {
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
  }

  it('shows the version and account, and signs out only after a confirmation', async () => {
    const api = setup(CLAUDE);
    await screen.findByText('old@example.com · Pro');
    expect(screen.getByText('2.1.357')).toBeTruthy();
    expect(api.list).toHaveBeenCalledWith(true);

    fireEvent.click(await button('Account settings for Claude Code'));
    fireEvent.click(await button('Sign out'));
    expect(api.signOut).not.toHaveBeenCalled();
    expect(screen.getByText(/not only in Kator/)).toBeTruthy();
    const confirm = await button('Sign out');
    expect(confirm.getAttribute('data-agent-confirm')).toContain('Claude Code');
    fireEvent.click(confirm);
    await screen.findByText('Not signed in');
    // Once for the first answer, once for the change.
    expect(api.onChanged).toHaveBeenCalledTimes(2);
    // A signed-out provider offers sign-in instead of a switch.
    expect(screen.queryByRole('switch')).toBeNull();
    await button('Sign in to Claude Code');
  });

  it('signs in with a pasted code and reports the new account', async () => {
    const api = setup(SIGNED_OUT);
    fireEvent.click(await button('Sign in to Claude Code'));
    const link = await screen.findByRole('link', { name: 'Open browser' });
    expect(link.getAttribute('href')).toBe('https://claude.ai/oauth');
    fireEvent.input(screen.getByRole('textbox', { name: 'Sign-in code' }), {
      target: { value: ' the-code ' },
    });
    const submit = await button('Continue');
    await vi.waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);
    await screen.findByText('new@example.com · Pro');
    expect(api.submitCode).toHaveBeenCalledWith('claude', 'the-code');
    // Once for the first answer, once for the change.
    expect(api.onChanged).toHaveBeenCalledTimes(2);
  });

  it('explains a failed sign-in, and can cancel', async () => {
    const api = setup({
      ...SIGNED_OUT,
      signIn: { phase: 'failed', url: null, needsCode: true, error: 'rejected' },
    });
    expect((await screen.findByRole('alert')).textContent).toContain('not completed');
    fireEvent.click(await button('Try again'));
    await screen.findByRole('link', { name: 'Open browser' });
    fireEvent.click(await button('Cancel'));
    await vi.waitFor(() => expect(api.cancel).toHaveBeenCalledWith('claude'));
  });

  it('shows the terminal command for OpenCode', async () => {
    setup(OPENCODE);
    await screen.findByText('OpenCode Go');
    fireEvent.click(await button('Account settings for OpenCode'));
    expect(screen.getByText('opencode auth login')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('opens with its final rows, and reopens with the last answer', async () => {
    const { Harness, ...api } = setup(CLAUDE);
    await screen.findByText('old@example.com · Pro');
    cleanup();
    // Reopened: the account shows on the first frame, before the new check answers.
    render(<Harness />);
    expect(screen.getByText('old@example.com · Pro')).toBeTruthy();
    expect(screen.getByText(/^Checked at /)).toBeTruthy();
    await screen.findByRole('button', { name: 'Check again' });
    cleanup();

    const fresh = {
      ...api,
      preview: async () => ({
        accounts: [{ ...SIGNED_OUT, status: 'checking' as const, version: null, canSignIn: false }],
      }),
      list: () => new Promise<never>(() => {}),
    };
    await prepareProviderAccounts(fresh);
    function First() {
      const state = useProviderAccounts(fresh, true);
      return (
        <ProviderList
          label="Installed"
          providers={[{ value: 'claude', label: 'Claude Code' }]}
          state={state}
          disabledProviders={[]}
          locked={false}
          onEnabledChange={() => {}}
        />
      );
    }
    render(<First />);
    expect(screen.getByText('Checking…')).toBeTruthy();
    expect(screen.getByRole('switch')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('checks providers again and says when, or that it failed', async () => {
    const api = setup(CLAUDE);
    const again = await button('Check again');
    expect(screen.getByText(/^Checked at /)).toBeTruthy();

    let answer = (_: { accounts: ProviderAccount[] }) => {};
    api.checkAgain.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    fireEvent.click(again);
    const checking = await button('Checking…');
    expect(checking.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(checking);
    expect(api.checkAgain).toHaveBeenCalledOnce();
    answer({ accounts: [{ ...CLAUDE, version: '2.2.0' }] });
    await screen.findByText('2.2.0');
    // Same account, but its models may be new.
    expect(api.onChanged).toHaveBeenCalledTimes(2);

    api.checkAgain.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(await button('Check again'));
    await screen.findByText('Could not check providers');
    expect(screen.getByText('2.2.0')).toBeTruthy();
  });

  it('installs a missing provider only after showing the command', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const command = 'curl -fsSL https://claude.ai/install.sh | bash';
    const missing: ProviderAccount = {
      ...SIGNED_OUT,
      status: 'not_installed',
      version: null,
      canSignIn: false,
      install: { command, phase: 'idle' },
    };
    const api = setup(missing);
    const running = { ...missing, install: { command, phase: 'running' as const } };
    api.install.mockImplementationOnce(async () => ({ accounts: [running] }));
    fireEvent.click(await button('Install Claude Code'));
    expect(api.install).not.toHaveBeenCalled();
    expect(screen.getByText(command)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    const confirm = await button('Install');
    expect(confirm.getAttribute('data-agent-confirm')).toContain('Anthropic');
    api.list.mockImplementation(async () => ({ accounts: [SIGNED_OUT] }));
    fireEvent.click(confirm);
    await screen.findByText(/^Installing Claude Code/);
    expect(api.install).toHaveBeenCalledWith('claude');
    // Polling finds the finished install, and the next step is signing in.
    await advancePoll();
    await screen.findByRole('button', { name: 'Sign in to Claude Code' });
  });

  it('keeps the switch for a signed-out provider that works without an account', async () => {
    setup({ ...OPENCODE, status: 'signed_out', services: [] });
    await screen.findByText('Not signed in');
    expect(screen.getByRole('switch')).toBeTruthy();
  });

  it('keeps a failed action on screen while polling continues', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const api = setup(WAITING);
    api.submitCode.mockRejectedValueOnce(new Error('PROVIDER_UNAVAILABLE: Not a valid code'));
    fireEvent.input(await screen.findByRole('textbox', { name: 'Sign-in code' }), {
      target: { value: 'x' },
    });
    const submit = await button('Continue');
    await vi.waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);
    await screen.findByText('Not a valid code');
    const polls = api.list.mock.calls.length;
    await advancePoll();
    await vi.waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(polls));
    await advancePoll();
    await vi.waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(polls + 1));
    expect(screen.getByText('Not a valid code')).toBeTruthy();
  });

  it('keeps keyboard focus in the row when the pressed button goes away', async () => {
    setup(SIGNED_OUT);
    const signIn = await button('Sign in to Claude Code');
    signIn.focus();
    fireEvent.click(signIn);
    await screen.findByRole('link', { name: 'Open browser' });
    expect(document.activeElement).toBe(screen.getByRole('listitem'));
  });

  it('blocks account changes while Kator is busy', async () => {
    setup(SIGNED_OUT, true);
    expect((await button('Sign in to Claude Code')).hasAttribute('disabled')).toBe(true);
  });
});
