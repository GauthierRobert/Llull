/**
 * Duct cross-sections (TR-HVC-02): area, perimeter, hydraulic diameter Dh = 4 A / P (friction, with the real velocity Q / A) and the equivalent round diameter
 * De (size equivalence): Huebscher De = 1.30 (a b)^0.625 / (a + b)^0.25 for rectangles, Heyt-Diaz De = 1.55 A^0.625 / P^0.25 for flat ovals [H1-H3].
 * @invariant pure; mm in, mm / mm2 out
 */

import { pow } from '@lib/pow';
import type { DuctSection } from '../model';

export function sectionArea(section: DuctSection): number {
  switch (section.shape) {
    case 'round':
      return (Math.PI * section.diameterMm * section.diameterMm) / 4;
    case 'rect':
      return section.widthMm * section.depthMm;
    case 'flat_oval':
      return (Math.PI * section.minorMm * section.minorMm) / 4 + section.minorMm * (section.majorMm - section.minorMm);
  }
}

export function sectionPerimeter(section: DuctSection): number {
  switch (section.shape) {
    case 'round':
      return Math.PI * section.diameterMm;
    case 'rect':
      return 2 * (section.widthMm + section.depthMm);
    case 'flat_oval':
      return Math.PI * section.minorMm + 2 * (section.majorMm - section.minorMm);
  }
}

export const hydraulicDiameter = (section: DuctSection): number => (4 * sectionArea(section)) / sectionPerimeter(section);

/** Huebscher equivalent diameter of an a x b rectangle. */
export const huebscher = (a: number, b: number): number => (1.3 * pow(a * b, 0.625)) / pow(a + b, 0.25);

export function equivalentDiameter(section: DuctSection): number {
  switch (section.shape) {
    case 'round':
      return section.diameterMm;
    case 'rect':
      return huebscher(section.widthMm, section.depthMm);
    case 'flat_oval':
      return (1.55 * pow(sectionArea(section), 0.625)) / pow(sectionPerimeter(section), 0.25);
  }
}

/** Largest dimension of the section (gauge selection, display). */
export function largestDimension(section: DuctSection): number {
  if (section.shape === 'round') return section.diameterMm;
  return section.shape === 'rect' ? Math.max(section.widthMm, section.depthMm) : section.majorMm;
}

/** [horizontal across, vertical] overall size of the section, mm (display and clash bodies). */
export function sectionSize(section: DuctSection): [number, number] {
  if (section.shape === 'round') return [section.diameterMm, section.diameterMm];
  return section.shape === 'rect' ? [section.widthMm, section.depthMm] : [section.majorMm, section.minorMm];
}

/** Aspect ratio >= 1 of a rectangle or flat oval (1 for round). */
export function aspectRatio(section: DuctSection): number {
  const [a, b] = sectionSize(section);
  return Math.max(a, b) / Math.min(a, b);
}

/** `Ø450`, `600x300`, `600x250 FO`. */
export function sectionLabel(section: DuctSection): string {
  if (section.shape === 'round') return `Ø${+section.diameterMm.toFixed(3)}`;
  return section.shape === 'rect'
    ? `${+section.widthMm.toFixed(3)}x${+section.depthMm.toFixed(3)}`
    : `${+section.majorMm.toFixed(3)}x${+section.minorMm.toFixed(3)} FO`;
}
