#!/usr/bin/env node
/**
 * Fail-closed regression suite for the Gate 2 Docker host orchestrator.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateHostGate2Result,
  sanitizeHostPaths,
  verifyContainerSecurity,
} from './run-docker-gate2.mjs';

function makeValidInspect() {
  return [
    {
      HostConfig: {
        NetworkMode: 'none',
        ReadonlyRootfs: true,
        Privileged: false,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges:true'],
      },
      Config: {
        User: '1000:1000',
      },
      Mounts: [
        { Destination: '/work/originals', RW: false, Source: '/tmp/originals' },
        { Destination: '/work/exports', RW: true, Source: '/tmp/exports' },
      ],
    },
  ];
}

function makeValidEvidence() {
  return {
    executedAt: '2026-12-08T05:30:00.000Z',
    checks: {
      containment: {
        nonRoot: true,
        originalsReadOnly: true,
        rootReadOnly: true,
        sensitiveEnvVars: [],
      },
      networkControls: { passed: true },
      chromiumAndSandbox: { openfilmSandboxedLaunch: { ok: true } },
      filmHtmlRoundTrip: {
        passed: true,
        fractionalTrimRegression: { passed: true },
      },
      frameDeterminism: { passed: true },
      openfilmLook: { passed: true },
      showcaseRender: { passed: true },
      ntsc2997Render: { passed: true },
      vfrHandling: {
        passed: true,
        outcome: 'rendered',
        frameMapping: { passed: true },
      },
      avSyncRender: { passed: true },
      missingAssetRefusal: { passed: true },
      outOfBoundsTrimRefusal: { passed: true },
      relinkAndFingerprint: { passed: true },
      cancellation: { passed: true },
      sourceIntegrity: { passed: true },
    },
    verdict: 'GO',
  };
}

test('passes only when exit code, hardened inspect, full evidence, and host verification succeed', () => {
  const res = evaluateHostGate2Result({
    containerExitCode: 0,
    inspectData: makeValidInspect(),
    evidenceRaw: JSON.stringify(makeValidEvidence()),
    verifyMedia: () => {},
  });
  assert.equal(res.passed, true);
  assert.equal(res.exitCode, 0);
  assert.equal(res.hostVerdict, 'GO');
  assert.equal(res.hostVerifyPassed, true);
  assert.deepEqual(res.failureReasons, []);
});

test('fails closed when evidence is missing even if container exits 0', () => {
  const res = evaluateHostGate2Result({
    containerExitCode: 0,
    inspectData: makeValidInspect(),
    evidenceRaw: null,
    verifyMedia: () => {},
  });
  assert.equal(res.passed, false);
  assert.equal(res.exitCode, 1);
  assert.equal(res.hostVerdict, 'NO_GO');
  assert.ok(res.failureReasons.includes('EVIDENCE_MISSING'));
});

test('fails closed when evidence JSON is corrupted', () => {
  const res = evaluateHostGate2Result({
    containerExitCode: 0,
    inspectData: makeValidInspect(),
    evidenceRaw: '{invalid json',
    verifyMedia: () => {},
  });
  assert.equal(res.passed, false);
  assert.equal(res.exitCode, 1);
  assert.equal(res.hostVerdict, 'NO_GO');
  assert.ok(res.failureReasons.includes('EVIDENCE_INVALID_JSON'));
});

test('fails closed when inner verdict is NO_GO or a required check fails despite exit 0', () => {
  const ev = makeValidEvidence();
  ev.verdict = 'NO_GO';
  const noGoRes = evaluateHostGate2Result({
    containerExitCode: 0,
    inspectData: makeValidInspect(),
    evidenceRaw: JSON.stringify(ev),
    verifyMedia: () => {},
  });
  assert.equal(noGoRes.exitCode, 1);
  assert.ok(noGoRes.failureReasons.some((r) => r.startsWith('INNER_VERDICT_NOT_GO')));

  const partialGo = makeValidEvidence();
  partialGo.checks.vfrHandling.frameMapping.passed = false;
  const skippedRes = evaluateHostGate2Result({
    containerExitCode: 0,
    inspectData: makeValidInspect(),
    evidenceRaw: JSON.stringify(partialGo),
    verifyMedia: () => {},
  });
  assert.equal(skippedRes.exitCode, 1);
  assert.ok(skippedRes.failureReasons.includes('CHECK_FAILED(vfrFrameMapping)'));

  const missingRelink = makeValidEvidence();
  delete missingRelink.checks.relinkAndFingerprint;
  const relinkRes = evaluateHostGate2Result({
    containerExitCode: 0,
    inspectData: makeValidInspect(),
    evidenceRaw: JSON.stringify(missingRelink),
    verifyMedia: () => {},
  });
  assert.equal(relinkRes.exitCode, 1);
  assert.ok(relinkRes.failureReasons.includes('CHECK_FAILED(relinkAndFingerprint)'));
});

test('fails closed when independent host media verification throws despite GO inner verdict', () => {
  const res = evaluateHostGate2Result({
    containerExitCode: 0,
    inspectData: makeValidInspect(),
    evidenceRaw: JSON.stringify(makeValidEvidence()),
    verifyMedia: () => {
      throw new Error('sync marker drifted by 45 ms');
    },
  });
  assert.equal(res.passed, false);
  assert.equal(res.exitCode, 1);
  assert.equal(res.hostVerdict, 'NO_GO');
  assert.equal(res.hostVerifyPassed, false);
  assert.ok(res.failureReasons.some((r) => r.startsWith('HOST_VERIFY_FAILED(')));
});

test('fails closed when container security posture violates isolation invariants', () => {
  const weakInspect = makeValidInspect();
  weakInspect[0].HostConfig.NetworkMode = 'bridge';
  weakInspect[0].Mounts[0].RW = true;
  const sec = verifyContainerSecurity(weakInspect);
  assert.equal(sec.ok, false);
  assert.ok(sec.issues.includes('CONTAINER_NETWORK_NOT_NONE'));
  assert.ok(sec.issues.includes('ORIGINALS_MOUNT_NOT_READONLY'));

  const res = evaluateHostGate2Result({
    containerExitCode: 0,
    inspectData: weakInspect,
    evidenceRaw: JSON.stringify(makeValidEvidence()),
    verifyMedia: () => {},
  });
  assert.equal(res.exitCode, 1);
  assert.equal(res.containerSecurityOk, false);
});

test('sanitizes workstation repo root paths while preserving relative structure', () => {
  const cleaned = sanitizeHostPaths(
    '/home/alice/src/kator/tests/gate-2-harness/.out/x',
    '/home/alice/src/kator',
  );
  assert.equal(cleaned, '<repo>/tests/gate-2-harness/.out/x');
});
