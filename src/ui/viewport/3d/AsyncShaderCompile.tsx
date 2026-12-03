// Installs the asynchronous shader compile gate on this canvas's renderer: new material variants link off the main thread and their
// objects appear one repaint later instead of freezing the frame that first draws them (`shaderCompileGate.ts`); the environment
// prefilter's programs start linking with the canvas (`prewarmEnvironmentShaders.ts`; `environment={false}` for a canvas without one, the
// 2D view, which is a new canvas, so a new WebGL context, on every switch).

import { useLayoutEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { installAsyncShaderCompile } from './shaderCompileGate';
import { prewarmEnvironmentShaders } from './prewarmEnvironmentShaders';

export function AsyncShaderCompile({ environment = true }: { readonly environment?: boolean }): null {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const invalidate = useThree((state) => state.invalidate);
  useLayoutEffect(() => installAsyncShaderCompile(gl, scene, () => invalidate()), [gl, scene, invalidate]);
  useLayoutEffect(() => (environment ? prewarmEnvironmentShaders(gl) : undefined), [gl, environment]);
  return null;
}
