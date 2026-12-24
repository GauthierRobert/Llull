// Colours of the 3D handles per theme (canvas colours cannot read CSS variables). Axis colours are the view cube's.

import { type Theme, useThemeStore } from '@ui/store';
import { useViewportPalette } from '@ui/viewport/viewportPalette';

export interface HandlePalette {
  /** X, Y, Z (the viewport's axis colours). */
  readonly axes: readonly [string, string, string];
  /** Hovered or dragged handle. */
  readonly active: string;
  /** Centre handle and neutral grips. */
  readonly neutral: string;
  /** Contrast rim drawn behind every glyph: the background colour, never black. */
  readonly halo: string;
  /** Feature / face drag arrows: adding material, removing it. */
  readonly add: string;
  readonly cut: string;
}

const PALETTES: Readonly<Record<Theme, Omit<HandlePalette, 'axes'>>> = {
  light: { active: '#f08c00', neutral: '#343a46', halo: '#ffffff', add: '#2f6fe4', cut: '#e0453c' },
  dark: { active: '#ffc53d', neutral: '#e9ecf2', halo: '#14161b', add: '#5b9bff', cut: '#ff6b62' },
};

export function useHandlePalette(): HandlePalette {
  const axes = useViewportPalette().axisColors;
  const theme = useThemeStore((s) => s.theme);
  return { ...PALETTES[theme], axes };
}
