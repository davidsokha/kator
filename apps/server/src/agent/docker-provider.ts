import { execFileSync } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { ServerOperationError } from '../project/project-manager.js';

/** Trusted acceptance-runner configuration. Never populate from session requests. */
export interface ProviderDockerRuntime {
  readonly networkId: string;
  readonly gatewayIpv4: string;
  readonly imageId: string;
  readonly offlineFixture?: boolean;
  /**
   * Docker volumes holding each provider's own sign-in profile (`claude auth login` or
   * `codex login`). The provider owns the credentials in it; Kator mounts it only. A provider
   * with a profile volume needs no API key and none is forwarded.
   */
  readonly profileVolumes?: { readonly codex?: string; readonly claude?: string };
}

/** Codex profiles are created by the Gate 3 harness login, which runs as this uid. */
export const CODEX_PROFILE_UID = 10001;

export const dockerCommand = '/usr/bin/docker';
export const dockerEnv = { PATH: '/usr/bin:/bin', DOCKER_HOST: 'unix:///var/run/docker.sock' };

export function assertProviderDockerRuntime(runtime: ProviderDockerRuntime): void {
  if (
    !/^[0-9a-f]{64}$/.test(runtime.networkId) ||
    !/^sha256:[0-9a-f]{64}$/.test(runtime.imageId) ||
    !isIPv4(runtime.gatewayIpv4) ||
    !process.getuid?.() ||
    !process.getgid?.()
  ) {
    throw new ServerOperationError('PERMISSION_DENIED', 'Invalid provider Docker runtime', 403);
  }
  for (const volumeName of Object.values(runtime.profileVolumes ?? {})) {
    if (runtime.offlineFixture || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(volumeName)) {
      throw new ServerOperationError('PERMISSION_DENIED', 'Invalid provider profile volume', 403);
    }
    const volume = JSON.parse(
      execFileSync(dockerCommand, ['volume', 'inspect', volumeName], {
        env: dockerEnv,
        encoding: 'utf8',
        timeout: 5000,
      }),
    )[0];
    if (volume?.Driver !== 'local' || Object.keys(volume.Options ?? {}).length) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'Provider profile volume must be a plain local volume',
        403,
      );
    }
  }
  const network = JSON.parse(
    execFileSync(dockerCommand, ['network', 'inspect', runtime.networkId], {
      env: dockerEnv,
      encoding: 'utf8',
      timeout: 5000,
    }),
  )[0];
  const gatewayId = Object.entries(network?.Containers ?? {}).find(
    ([, attachment]) =>
      (attachment as { IPv4Address?: string }).IPv4Address?.split('/')[0] === runtime.gatewayIpv4,
  )?.[0];
  if (
    network?.Id !== runtime.networkId ||
    network.Internal !== true ||
    network.Driver !== 'bridge' ||
    network.EnableIPv6 !== false ||
    !gatewayId
  ) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Provider gateway must be on the selected internal IPv4 bridge',
      403,
    );
  }
  const gateway = JSON.parse(
    execFileSync(dockerCommand, ['container', 'inspect', gatewayId], {
      env: dockerEnv,
      encoding: 'utf8',
      timeout: 5000,
    }),
  )[0];
  const attached = Object.values(gateway?.NetworkSettings?.Networks ?? {});
  const expectedEntrypoint = runtime.offlineFixture
    ? '/opt/kator-gate3-harness/provider-fixture.mjs'
    : '/opt/kator-gate3-harness/gateway-entrypoint.sh';
  if (
    !gateway?.State?.Running ||
    gateway.Image !== runtime.imageId ||
    gateway.HostConfig?.Privileged ||
    !gateway.HostConfig?.ReadonlyRootfs ||
    gateway.Mounts?.length !== 0 ||
    Object.keys(gateway.HostConfig?.PortBindings ?? {}).length ||
    ![...(gateway.Config.Entrypoint ?? []), ...(gateway.Config.Cmd ?? [])].includes(
      expectedEntrypoint,
    ) ||
    attached.length !== (runtime.offlineFixture ? 1 : 2)
  ) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Unexpected provider gateway container',
      403,
    );
  }
}
