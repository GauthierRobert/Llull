/**
 * The renderer of a request that names none: the native raster (the GPU, its CPU twin without an adapter) when this host has one and it can
 * draw the picture, else the reference raster. Only `renderer: 'reference'` promises digests on every host (RS1 §2 rule 3).
 * @invariant an explicit renderer is run as given: a native failure is then the command's failure, never a silent fallback
 * @invariant a defaulted run whose native raster fails (NATIVE_* on `renderer`; not the video encoder's NATIVE_* on `format`) is drawn again by
 *   the reference raster and the summary says so
 */

import type { CommandError, CommandResult, ExecutionContext } from '../types';

interface RendererChoice {
  readonly renderer?: 'reference' | 'native' | undefined;
  readonly mode?: 'raster' | 'vector' | undefined;
  readonly look?: 'engineering' | 'presentation' | undefined;
}

const rasterFailed = (error: CommandError): boolean => error.code.startsWith('NATIVE_') && error.paths.includes('renderer');

export function withDefaultRenderer<P extends RendererChoice>(
  params: P,
  ctx: ExecutionContext | undefined,
  run: (params: P) => CommandResult,
): CommandResult {
  // The GPU path draws neither vector pictures nor the presentation look.
  const nativeDraws = (ctx?.raster ?? null) !== null && params.mode !== 'vector' && params.look !== 'presentation';
  if (params.renderer !== undefined || !nativeDraws) return run(params);
  const native = run({ ...params, renderer: 'native' });
  if (native.error === undefined || !rasterFailed(native.error)) return native;
  const reference = run({ ...params, renderer: 'reference' });
  if (reference.error !== undefined) return reference;
  return { ...reference, summary: `${reference.summary} Drawn by the reference raster, not the native one: ${native.summary}` };
}
