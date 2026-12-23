/** The GPU choice at launch and the Help > Graphics text. */

import { describe, expect, it } from 'vitest';
import { forceDiscreteGpu, graphicsReport } from '../src/graphics';

describe('forceDiscreteGpu', () => {
  it('asks for the discrete GPU, ignores the driver blocklist and drops a low-power launch option', () => {
    const switches = new Set(['force_low_power_gpu']);
    forceDiscreteGpu({ appendSwitch: (name) => void switches.add(name), removeSwitch: (name) => void switches.delete(name) });
    expect([...switches]).toEqual(['force_high_performance_gpu', 'ignore-gpu-blocklist']);
  });
});

describe('graphicsReport', () => {
  const hybridLaptop = { gpuDevice: [{ vendorId: 0x8086 }, { vendorId: 0x10de }] };
  const windows = 'win32';
  const nvidia = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 Laptop GPU Direct3D11 vs_5_0 ps_5_0, D3D11)';
  const intel = 'ANGLE (Intel, Intel(R) Arc(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)';

  it('names the GPU in use', () => {
    expect(graphicsReport(nvidia, hybridLaptop, windows)).toEqual({
      type: 'info',
      message: 'The viewport is drawn by the GPU.',
      detail: nvidia,
    });
    expect(graphicsReport(intel, { gpuDevice: [{ vendorId: 0x8086 }] }, windows).type).toBe('info');
  });

  it('warns when an NVIDIA GPU is present but another one draws', () => {
    const report = graphicsReport(intel, hybridLaptop, windows);
    expect(report.type).toBe('warning');
    expect(report.message).toMatch(/not drawn by the NVIDIA GPU/);
    expect(report.detail).toContain(intel);
    expect(report.detail).toMatch(/Settings > System > Display/);
    expect(graphicsReport(intel, hybridLaptop, 'linux').detail).toMatch(/prime-run/);
  });

  it('warns about software rendering and missing WebGL, whatever the GPU list looks like', () => {
    expect(
      graphicsReport('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', null, windows).message,
    ).toMatch(/by the CPU/);
    expect(graphicsReport(null, undefined, windows).message).toMatch(/WebGL is not available/);
  });
});
