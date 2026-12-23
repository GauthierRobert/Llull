/**
 * Which GPU draws the app (Electron-free so it is unit-tested). On a laptop with two GPUs, Windows gives Chromium the integrated one, and
 * Chromium on Windows ignores WebGL's `powerPreference: 'high-performance'` (its dual-GPU feature is off there): only a launch switch moves
 * the viewport to the discrete GPU. The native jobs (`llull-compute`) choose their own adapter and already prefer the discrete one.
 */

const HIGH_PERFORMANCE_SWITCH = 'force_high_performance_gpu';
/** Chromium's own opposite switch: a user who launches llull with it (battery life) keeps the integrated GPU. */
const LOW_POWER_SWITCH = 'force_low_power_gpu';

interface CommandLine {
  hasSwitch(name: string): boolean;
  appendSwitch(name: string): void;
}

/** Ask for the discrete GPU. Call before Electron's `ready` event: the GPU process reads its switches when it starts. */
export function preferDiscreteGpu(commandLine: CommandLine): void {
  if (!lowPowerRequested(commandLine)) commandLine.appendSwitch(HIGH_PERFORMANCE_SWITCH);
}

/** True when the user launched llull for the integrated GPU. */
export function lowPowerRequested(commandLine: Pick<CommandLine, 'hasSwitch'>): boolean {
  return commandLine.hasSwitch(LOW_POWER_SWITCH);
}

/** Run in the app window: the GPU name a WebGL context gets when asked for the way the viewport asks; null without WebGL. */
export const WEBGL_RENDERER_PROBE = `(() => {
  const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
  if (gl === null) return null;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info === null ? gl.RENDERER : info.UNMASKED_RENDERER_WEBGL));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
})()`;

const NVIDIA_VENDOR_ID = 0x10de;
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|basic render/i;

/** True when Chromium's `app.getGPUInfo('basic')` lists an NVIDIA GPU. */
function hasNvidiaGpu(gpuInfo: unknown): boolean {
  const devices = (gpuInfo as { gpuDevice?: unknown } | null | undefined)?.gpuDevice;
  return Array.isArray(devices) && devices.some((device) => (device as { vendorId?: unknown } | null)?.vendorId === NVIDIA_VENDOR_ID);
}

interface GraphicsReport {
  readonly type: 'info' | 'warning';
  readonly message: string;
  readonly detail: string;
}

/** The text of Help > Graphics: the GPU that draws the viewport, and what to do when it is not the one the user expects. */
export function graphicsReport(
  renderer: string | null,
  gpuInfo: unknown,
  host: { readonly platform: NodeJS.Platform; readonly lowPowerRequested: boolean },
): GraphicsReport {
  if (renderer === null)
    return {
      type: 'warning',
      message: 'WebGL is not available.',
      detail: 'The viewport cannot draw. Update the graphics driver and restart llull.',
    };
  if (SOFTWARE_RENDERER.test(renderer))
    return {
      type: 'warning',
      message: 'The viewport is drawn by the CPU, not by a GPU.',
      detail: `${renderer}\n\nInstall or update the graphics driver, then restart llull.`,
    };
  if (hasNvidiaGpu(gpuInfo) && !/nvidia/i.test(renderer) && !host.lowPowerRequested)
    return {
      type: 'warning',
      message: 'The viewport is not drawn by the NVIDIA GPU of this computer.',
      detail: `${renderer}\n\n${
        host.platform === 'win32'
          ? 'Settings > System > Display > Graphics: add llull, choose High performance, then restart llull.'
          : 'Start llull on the NVIDIA GPU with the driver tools (Linux: prime-run llull).'
      }`,
    };
  return { type: 'info', message: 'The viewport is drawn by the GPU.', detail: renderer };
}
