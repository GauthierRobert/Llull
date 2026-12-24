/**
 * The native kernel proxy end to end through its worker, with a scripted stand-in for `llull-kernel` (fixtures/fakeKernel.cjs), so it
 * runs without a Rust build: native ops answered by the sidecar, what it lacks refused, the selection and its Manifold fallback.
 */

import { chmodSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { getGeometryKernel, setGeometryKernel } from '@core/geometry/kernel';
import type { IsolatedKernel } from '../src/kernel/isolatedKernel';
import { getActiveKernelName, installGeometryKernel } from '../src/kernel/geometryKernel';
import { createNativeKernel, startNativeKernel } from '../src/kernel/nativeKernel';
import { box, leaf, meshOf } from './kernelTestSupport';

const FAKE = path.join(__dirname, 'fixtures', 'fakeKernel.cjs');
chmodSync(FAKE, 0o755);

const kernels: IsolatedKernel[] = [];
afterAll(() => kernels.forEach((kernel) => kernel.dispose()));
afterEach(() => {
  delete process.env['LLULL_KERNEL'];
  delete process.env['LLULL_KERNEL_BIN'];
  setGeometryKernel(null);
  vi.restoreAllMocks();
});

const cube = leaf(box([0, 0, 0], [2, 2, 2]));

describe.skipIf(process.platform === 'win32')('native kernel proxy (scripted sidecar)', () => {
  it('answers native ops through the sidecar and refuses the rest, also after a worker crash', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const kernel = createNativeKernel(FAKE, { testHooks: true });
    kernels.push(kernel);
    expect(kernel.start()).toBe(true);
    expect(meshOf(kernel, cube)?.indices).toHaveLength(36);

    expect(kernel.evaluate({ op: 'fillet', source: cube, edges: [0], size: 0.2 }), 'the scripted sidecar only builds boxes').toBeNull();
    const handle = kernel.evaluate(cube);
    expect(kernel.topology(handle!), 'an op the sidecar lacks').toBeNull();

    const info = kernel.info?.();
    expect(info?.occtVersion).toBe('7.9.2');
    expect(info?.build).toBe('llull-kernel@fake (OCCT 7.9.2, native)');
    expect(info?.capabilities).toContain('exportStep');

    kernel.forceFailure('__abort');
    expect(kernel.crashCount()).toBe(1);
    expect(kernel.tessellate(handle!)?.indices).toHaveLength(36); // key-only, not cached by the new sidecar: resent with its recipe
  }, 120_000);

  it('reports a sidecar that does not speak the protocol', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const started = startNativeKernel({ startTimeoutMs: 20_000 }, { LLULL_KERNEL_BIN: '/usr/bin/false' });
    expect(started).toEqual({ reason: expect.stringContaining('did not start') });
  }, 60_000);
});

describe('LLULL_KERNEL=occt-native', () => {
  it('refuses a missing binary with NATIVE_TOOL_MISSING and the install hint', () => {
    const started = startNativeKernel({}, { LLULL_KERNEL_BIN: path.join(__dirname, 'no-such-llull-kernel') });
    expect(started).toEqual({ reason: expect.stringMatching(/^NATIVE_TOOL_MISSING: llull-kernel not found: .*LLULL_KERNEL_BIN/) });
  });

  it.skipIf(process.platform === 'win32')(
    'installs the sidecar and reports it isolated in its own process',
    async () => {
      process.env['LLULL_KERNEL'] = 'occt-native';
      process.env['LLULL_KERNEL_BIN'] = FAKE;
      expect(await installGeometryKernel()).toBe(true);
      expect(getActiveKernelName()).toBe('occt');
      expect(getGeometryKernel()?.info?.()).toMatchObject({ occtVersion: '7.9.2', isolation: 'process' });
    },
    120_000,
  );

  it('falls back to Manifold and says why in kernel_info', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    process.env['LLULL_KERNEL'] = 'occt-native';
    process.env['LLULL_KERNEL_BIN'] = path.join(__dirname, 'no-such-llull-kernel');
    expect(await installGeometryKernel()).toBe(true);
    expect(getActiveKernelName()).toBe('manifold');
    expect(getGeometryKernel()?.info?.().fallbackReason).toMatch(/^NATIVE_TOOL_MISSING/);
  }, 120_000);

  it('the retired LLULL_KERNEL=occt (WASM) value selects the native kernel like any other value but manifold', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const startNative = vi.fn(() => ({ reason: 'asked' }));
    expect(await installGeometryKernel({ env: { LLULL_KERNEL: 'occt' }, startNative })).toBe(true);
    expect(startNative).toHaveBeenCalledTimes(1);
    expect(getActiveKernelName()).toBe('manifold');
  });
});

describe('LLULL_KERNEL unset: the native kernel is the default (LC1 step 1, KI7)', () => {
  const missing = path.join(__dirname, 'no-such-llull-kernel');

  it.skipIf(process.platform === 'win32')(
    'installs the sidecar when the binary is found (injected discovery)',
    async () => {
      const env = { LLULL_KERNEL_BIN: FAKE };
      expect(await installGeometryKernel({ env, startNative: (options) => startNativeKernel(options, env) })).toBe(true);
      expect(getActiveKernelName()).toBe('occt');
      expect(getGeometryKernel()?.info?.()).toMatchObject({ occtVersion: '7.9.2', isolation: 'process' });
      expect(getGeometryKernel()?.info?.().fallbackReason).toBeUndefined();
    },
    120_000,
  );

  it('falls back to Manifold with one visible warning and kernel_info.fallbackReason when it is not found', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const env = { LLULL_KERNEL_BIN: missing };
    expect(await installGeometryKernel({ env, startNative: (options) => startNativeKernel(options, env) })).toBe(true);
    expect(getActiveKernelName()).toBe('manifold');
    expect(getGeometryKernel()?.info?.()).toMatchObject({
      isolation: 'in-process',
      fallbackReason: expect.stringMatching(/^NATIVE_TOOL_MISSING/),
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('using Manifold');
  });

  it('LLULL_KERNEL=manifold is a diagnostic override: no discovery, no warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const startNative = vi.fn(() => ({ reason: 'must not be asked' }));
    expect(await installGeometryKernel({ env: { LLULL_KERNEL: ' Manifold ' }, startNative })).toBe(true);
    expect(getActiveKernelName()).toBe('manifold');
    expect(startNative).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(getGeometryKernel()?.info?.().fallbackReason).toBeUndefined();
  });
});
