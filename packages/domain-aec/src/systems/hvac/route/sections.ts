/** Spec sizes of a duct shape: parsing a size param, membership in the spec lists and the candidate sections sizing chooses from. */

import type { DuctSection, DuctShape, HvacSpec } from '../model';

const SAME = 1e-9;

interface SizeInput {
  readonly diameterMm?: number | undefined;
  readonly widthMm?: number | undefined;
  readonly depthMm?: number | undefined;
  readonly majorMm?: number | undefined;
  readonly minorMm?: number | undefined;
}

const positive = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value) && value > 0;

/** The section of `shape` from `size`, or why it cannot be read. */
export function sectionFromSize(shape: DuctShape, size: SizeInput): DuctSection | string {
  if (shape === 'round') return positive(size.diameterMm) ? { shape, diameterMm: size.diameterMm } : 'a round size needs diameterMm > 0';
  if (shape === 'rect')
    return positive(size.widthMm) && positive(size.depthMm)
      ? { shape, widthMm: size.widthMm, depthMm: size.depthMm }
      : 'a rect size needs widthMm and depthMm > 0';
  return positive(size.majorMm) && positive(size.minorMm) && size.majorMm > size.minorMm
    ? { shape, majorMm: size.majorMm, minorMm: size.minorMm }
    : 'a flat_oval size needs majorMm > minorMm > 0';
}

const listed = (values: readonly number[], value: number): boolean => values.some((candidate) => Math.abs(candidate - value) <= SAME);

/** Whether `section` is a size of `spec`. */
export function sectionInSpec(spec: HvacSpec, section: DuctSection): boolean {
  if (!spec.shapes.includes(section.shape)) return false;
  if (section.shape === 'round') return listed(spec.roundSizesMm, section.diameterMm);
  if (section.shape === 'rect') return listed(spec.rectWidthsMm, section.widthMm) && listed(spec.rectDepthsMm, section.depthMm);
  return spec.flatOvalSizes.some(
    (size) => Math.abs(size.majorMm - section.majorMm) <= SAME && Math.abs(size.minorMm - section.minorMm) <= SAME,
  );
}

/** Every spec section of `shape`, in list order (round ascending; rect width-major; flat oval as listed). */
export function specSections(spec: HvacSpec, shape: DuctShape): DuctSection[] {
  if (shape === 'round') return spec.roundSizesMm.map((diameterMm) => ({ shape, diameterMm }));
  if (shape === 'rect') return spec.rectWidthsMm.flatMap((widthMm) => spec.rectDepthsMm.map((depthMm) => ({ shape, widthMm, depthMm })));
  return spec.flatOvalSizes.map((size) => ({ shape, majorMm: size.majorMm, minorMm: size.minorMm }));
}
