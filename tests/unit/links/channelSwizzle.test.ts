import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { activeSwizzles, channelSwizzles, patchFragmentShader, swizzleChunk, swizzleKey } from '@ui/viewport/3d/appearance/channelSwizzle';
import { surfacePlan } from '@ui/viewport/3d/appearance/surfacePlan';

describe('channelSwizzles', () => {
  it('flags only textured scalar channels that differ from three.js natives', () => {
    expect(channelSwizzles({ roughness: { texture: 't' }, metalness: { texture: 't' } })).toEqual({ roughness: 'r', metalness: 'r' });
    expect(channelSwizzles({ roughness: { texture: 't', channel: 'g' }, metalness: { texture: 't', channel: 'b' } })).toEqual({});
    expect(channelSwizzles({ transmission: { texture: 't', channel: 'a' }, coat: { texture: 't' }, roughness: { value: 0.3 } })).toEqual({
      transmission: 'a',
    });
  });

  it('keeps swizzles of loaded maps and keys them stably', () => {
    const all = { roughness: 'r', coat: 'b' } as const;
    expect(activeSwizzles(all, new Set(['coat']))).toEqual({ coat: 'b' });
    expect(activeSwizzles(all, new Set())).toEqual({});
    expect(swizzleKey(all)).toBe('coat.b,roughness.r');
  });

  it('is carried by the surface plan', () => {
    expect(surfacePlan({ roughness: { texture: 't' } }, { color: '#fff', metalness: 0, roughness: 0.5 }, new Set()).swizzles).toEqual({
      roughness: 'r',
    });
  });
});

describe('shader rewrite', () => {
  it('rewrites the real three.js chunks to sample the requested channel', () => {
    expect(swizzleChunk(THREE.ShaderChunk.roughnessmap_fragment, 'roughness', 'r')).toContain('roughnessFactor *= texelRoughness.r;');
    expect(swizzleChunk(THREE.ShaderChunk.metalnessmap_fragment, 'metalness', 'g')).toContain('metalnessFactor *= texelMetalness.g;');
    expect(swizzleChunk(THREE.ShaderChunk.transmission_fragment, 'transmission', 'a')).toContain('vTransmissionMapUv ).a');
    expect(swizzleChunk(THREE.ShaderChunk.lights_physical_fragment, 'coat', 'g')).toContain('vClearcoatMapUv ).g');
  });

  it('patches the include in a fragment shader and leaves other includes alone', () => {
    const shader = '#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>';
    const patched = patchFragmentShader(shader, { roughness: 'r' }, THREE.ShaderChunk as unknown as Record<string, string>);
    expect(patched).toContain('texelRoughness.r');
    expect(patched).toContain('#include <metalnessmap_fragment>');
    expect(patchFragmentShader(shader, {}, {})).toBe(shader);
  });
});
