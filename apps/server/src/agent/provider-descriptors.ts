import path from 'node:path';
import type { ProviderKind } from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';
import type { ProviderRuntimePolicy } from './provider-adapter.js';

export type LiveProviderKind = Exclude<ProviderKind, 'mock'>;

export interface LiveProviderDescriptor {
  readonly kind: LiveProviderKind;
  readonly apiKeyEnvVar: string;
  readonly configDirEnvVar: string;
  readonly binaryOverrideEnvVar: string;
  readonly sandboxProfileTarget: string;
  readonly sandboxConfigFileTarget?: string;
  readonly staticEnv: Readonly<Record<string, string>>;
  readonly allowedScrubbedEnvKeys: readonly string[];
  readonly defaultModel: string;
  readonly windowsShimSearchRoots: (shimDir: string) => readonly string[];
  readonly getPolicyExecutablePath: (policy: ProviderRuntimePolicy) => string | undefined;
  readonly getPolicyReasoningEffort: (policy: ProviderRuntimePolicy) => string | undefined;
}

export const LIVE_PROVIDER_DESCRIPTORS: Readonly<Record<LiveProviderKind, LiveProviderDescriptor>> =
  {
    codex: {
      kind: 'codex',
      apiKeyEnvVar: 'OPENAI_API_KEY',
      configDirEnvVar: 'CODEX_HOME',
      binaryOverrideEnvVar: 'KATOR_CODEX_BINARY',
      sandboxProfileTarget: '/sandbox/home/.codex',
      staticEnv: {},
      allowedScrubbedEnvKeys: ['OPENAI_API_KEY', 'CODEX_HOME'],
      defaultModel: 'gpt-5.4',
      windowsShimSearchRoots: (shimDir) => [
        path.join(
          shimDir,
          'node_modules',
          '@openai',
          'codex',
          'node_modules',
          '@openai',
          'codex-win32-x64',
          'vendor',
        ),
        path.join(shimDir, 'node_modules', '@openai', 'codex-win32-x64', 'vendor'),
        path.join(
          shimDir,
          '..',
          '@openai',
          'codex',
          'node_modules',
          '@openai',
          'codex-win32-x64',
          'vendor',
        ),
        path.join(shimDir, '..', 'node_modules', '@openai', 'codex', 'vendor'),
        path.join(shimDir, '..', '@openai', 'codex-win32-x64', 'vendor'),
      ],
      getPolicyExecutablePath: (policy) => policy.codexExecutablePath,
      getPolicyReasoningEffort: (policy) => policy.codexReasoningEffort,
    },
    claude: {
      kind: 'claude',
      apiKeyEnvVar: 'ANTHROPIC_API_KEY',
      configDirEnvVar: 'CLAUDE_CONFIG_DIR',
      binaryOverrideEnvVar: 'KATOR_CLAUDE_BINARY',
      sandboxProfileTarget: '/sandbox/home/.claude',
      sandboxConfigFileTarget: '/sandbox/home/.claude.json',
      staticEnv: {
        // Kator's MCP tools must be listed up front, and no optional traffic is sent.
        ENABLE_TOOL_SEARCH: 'false',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      allowedScrubbedEnvKeys: [
        'ANTHROPIC_API_KEY',
        'CLAUDE_CONFIG_DIR',
        'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
      ],
      defaultModel: 'claude-sonnet-4-6',
      windowsShimSearchRoots: (shimDir) => [
        path.join(shimDir, 'node_modules', '@anthropic-ai', 'claude-code'),
        path.join(shimDir, '..', '@anthropic-ai', 'claude-code'),
        path.join(shimDir, '..', 'node_modules', '@anthropic-ai', 'claude-code'),
      ],
      getPolicyExecutablePath: (policy) => policy.claudeExecutablePath,
      getPolicyReasoningEffort: (policy) => policy.claudeReasoningEffort,
    },
    opencode: {
      kind: 'opencode',
      apiKeyEnvVar: 'OPENCODE_API_KEY',
      configDirEnvVar: 'OPENCODE_CONFIG',
      binaryOverrideEnvVar: 'KATOR_OPENCODE_BINARY',
      sandboxProfileTarget: '/sandbox/home/.opencode',
      staticEnv: {},
      allowedScrubbedEnvKeys: ['OPENCODE_API_KEY', 'OPENCODE_CONFIG'],
      defaultModel: 'opencode/big-pickle',
      windowsShimSearchRoots: (shimDir) => [
        path.join(shimDir, '..', 'install', 'global', 'node_modules', '@opencode', 'cli', 'bin'),
        path.join(shimDir, 'node_modules', '@opencode', 'cli', 'bin'),
      ],
      getPolicyExecutablePath: (policy) => policy.opencodeExecutablePath,
      getPolicyReasoningEffort: () => undefined,
    },
    antigravity: {
      kind: 'antigravity',
      apiKeyEnvVar: 'GEMINI_API_KEY',
      configDirEnvVar: 'ANTIGRAVITY_CONFIG_DIR',
      binaryOverrideEnvVar: 'KATOR_ANTIGRAVITY_BINARY',
      sandboxProfileTarget: '/sandbox/home/.antigravity',
      staticEnv: {},
      allowedScrubbedEnvKeys: ['GEMINI_API_KEY', 'ANTIGRAVITY_CONFIG_DIR'],
      defaultModel: 'gemini-4-neon-medium',
      windowsShimSearchRoots: () => [],
      getPolicyExecutablePath: (policy) => policy.antigravityExecutablePath,
      getPolicyReasoningEffort: () => undefined,
    },
  };

export function getLiveProviderDescriptor(provider: LiveProviderKind): LiveProviderDescriptor {
  const descriptor = LIVE_PROVIDER_DESCRIPTORS[provider];
  if (!descriptor) {
    throw new ServerOperationError(
      'PROVIDER_UNAVAILABLE',
      `Unsupported live provider "${String(provider)}"`,
      400,
    );
  }
  return descriptor;
}
