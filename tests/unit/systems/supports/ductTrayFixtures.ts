/** Containment spec of the duct / tray trapeze scenes (ladder, 150 / 300 mm). */
export const TRAY_SPEC = {
  id: 'LADDER',
  widthsMm: [150, 300],
  loadingDepthMm: 100,
  horizontalBendRadiusMm: 300,
  verticalBendRadiusMm: 300,
  status: 'approved',
  types: ['ladder'],
  fittings: ['bend', 'tee', 'cross'],
} as const;
