// Which colour channel of an image map carries a scalar value (`ScalarChannel.channel`, default `r`) versus the channel three.js's
// MeshPhysicalMaterial reads natively: roughness G, metalness B, transmission R, clearcoat R. A map whose channel differs gets its
// shader sample rewritten (no texture copy); the rewrite is pure string work on the shader chunk, applied in `onBeforeCompile`.

import type { Appearance } from '@core/model/appearance';

export type TextureChannel = 'r' | 'g' | 'b' | 'a';
export type SwizzleTarget = 'roughness' | 'metalness' | 'transmission' | 'coat';
export type ChannelSwizzles = Readonly<Partial<Record<SwizzleTarget, TextureChannel>>>;

/** The channel three.js samples for each scalar map. */
const NATIVE_CHANNEL: Readonly<Record<SwizzleTarget, TextureChannel>> = { roughness: 'g', metalness: 'b', transmission: 'r', coat: 'r' };

const NO_SWIZZLES: ChannelSwizzles = {};

/** Targets whose appearance channel differs from the native one (only meaningful when that channel has a texture). */
export function channelSwizzles(appearance: Appearance): ChannelSwizzles {
  const sources: Record<SwizzleTarget, { texture?: string; channel?: TextureChannel } | undefined> = {
    roughness: appearance.roughness,
    metalness: appearance.metalness,
    transmission: appearance.transmission,
    coat: appearance.coat,
  };
  const out: Partial<Record<SwizzleTarget, TextureChannel>> = {};
  for (const target of Object.keys(NATIVE_CHANNEL) as SwizzleTarget[]) {
    const source = sources[target];
    if (source?.texture === undefined) continue;
    const channel = source.channel ?? 'r';
    if (channel !== NATIVE_CHANNEL[target]) out[target] = channel;
  }
  return Object.keys(out).length === 0 ? NO_SWIZZLES : out;
}

/** Keeps the swizzles of the maps that actually loaded. */
export function activeSwizzles(swizzles: ChannelSwizzles, loaded: ReadonlySet<SwizzleTarget>): ChannelSwizzles {
  const out: Partial<Record<SwizzleTarget, TextureChannel>> = {};
  for (const target of Object.keys(swizzles) as SwizzleTarget[]) {
    const channel = swizzles[target];
    if (channel !== undefined && loaded.has(target)) out[target] = channel;
  }
  return Object.keys(out).length === 0 ? NO_SWIZZLES : out;
}

export function swizzleKey(swizzles: ChannelSwizzles): string {
  return (Object.keys(swizzles) as SwizzleTarget[])
    .sort()
    .map((target) => `${target}.${swizzles[target]}`)
    .join(',');
}

/** The shader chunk that samples `target`'s map and the exact sample expression it reads. */
const SWIZZLE_SITES: Readonly<Record<SwizzleTarget, { chunk: string; sample: (channel: TextureChannel) => string }>> = {
  roughness: { chunk: 'roughnessmap_fragment', sample: (c) => `texelRoughness.${c}` },
  metalness: { chunk: 'metalnessmap_fragment', sample: (c) => `texelMetalness.${c}` },
  transmission: { chunk: 'transmission_fragment', sample: (c) => `vTransmissionMapUv ).${c}` },
  coat: { chunk: 'lights_physical_fragment', sample: (c) => `vClearcoatMapUv ).${c}` },
};

/** `chunkSource` with `target`'s sample reading `channel`; unchanged when the native sample is not found. */
export function swizzleChunk(chunkSource: string, target: SwizzleTarget, channel: TextureChannel): string {
  const native = SWIZZLE_SITES[target].sample(NATIVE_CHANNEL[target]);
  // clearcoat is written `.x` by three; treat it as `.r`
  const alias = target === 'coat' ? `vClearcoatMapUv ).x` : native;
  const wanted = SWIZZLE_SITES[target].sample(channel);
  return chunkSource.includes(native) ? chunkSource.replace(native, wanted) : chunkSource.replace(alias, wanted);
}

/** Fragment shader (chunks still as `#include`) with every swizzle applied, resolving the chunk text through `chunks`. */
export function patchFragmentShader(fragmentShader: string, swizzles: ChannelSwizzles, chunks: Readonly<Record<string, string>>): string {
  let source = fragmentShader;
  for (const target of Object.keys(swizzles) as SwizzleTarget[]) {
    const channel = swizzles[target];
    const chunk = chunks[SWIZZLE_SITES[target].chunk];
    if (channel === undefined || chunk === undefined) continue;
    source = source.replace(`#include <${SWIZZLE_SITES[target].chunk}>`, swizzleChunk(chunk, target, channel));
  }
  return source;
}
