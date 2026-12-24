// Which result fields / load cases / times an analysis case offers, and the render_fea_results parameters the panel and the 3D overlay share.

import type { AnalysisCase } from '@core/model/analysis';

const STRUCTURAL_FIELDS = ['von_mises', 'u_mag', 'u_x', 'u_y', 'u_z', 's_xx', 's_yy', 's_zz'] as const;
const THERMAL_FIELDS = ['temperature', 'heat_flux'] as const;
const EIGEN_FIELDS = ['mode'] as const;

/** Result field ids in words (legend and field list). */
export const FIELD_TITLES: Readonly<Record<string, string>> = {
  von_mises: 'von Mises stress',
  u_mag: 'Displacement',
  u_x: 'Displacement X',
  u_y: 'Displacement Y',
  u_z: 'Displacement Z',
  s_xx: 'Stress XX',
  s_yy: 'Stress YY',
  s_zz: 'Stress ZZ',
  temperature: 'Temperature',
  heat_flux: 'Heat flux',
  mode: 'Mode shape',
  cstatus: 'Contact status',
  cpress: 'Contact pressure',
  cslip: 'Contact slip',
};

export const isEigen = (analysisCase: AnalysisCase): boolean => analysisCase.type === 'modal' || analysisCase.type === 'buckling';
export const isHeat = (analysisCase: AnalysisCase): boolean =>
  analysisCase.type === 'heat_steady' || analysisCase.type === 'heat_transient';

/** Contact overlay fields of a nonlinear case with contact pairs (contact_field): status (categorical), pressure, slip. */
export const CONTACT_FIELDS = ['cstatus', 'cpress', 'cslip'] as const;

export const isContactField = (field: string): boolean => (CONTACT_FIELDS as readonly string[]).includes(field);

const hasContactPairs = (analysisCase: AnalysisCase): boolean =>
  analysisCase.type === 'nonlinear_static' && (analysisCase.contact?.pairOrder.length ?? 0) > 0;

/** Why the contact fields are not offered for a case that has contact pairs; null when they are available or the case has no pairs. */
export function contactFieldsReason(analysisCase: AnalysisCase): string | null {
  return hasContactPairs(analysisCase) && analysisCase.results === undefined ? 'Not solved yet: no contact results' : null;
}

export function fieldsOf(analysisCase: AnalysisCase): readonly string[] {
  if (isHeat(analysisCase)) return THERMAL_FIELDS;
  if (isEigen(analysisCase)) return EIGEN_FIELDS;
  return hasContactPairs(analysisCase) && analysisCase.results !== undefined
    ? [...STRUCTURAL_FIELDS, ...CONTACT_FIELDS]
    : STRUCTURAL_FIELDS;
}

export const loadCasesOf = (analysisCase: AnalysisCase): string[] => [
  ...new Set(Object.values(analysisCase.loads).map((load) => load.loadCase)),
];

export const timesOf = (analysisCase: AnalysisCase): readonly number[] =>
  analysisCase.type === 'heat_transient' ? (analysisCase.results?.thermal?.times ?? []) : [];

/** What the user picked for the plotted result; empty strings / null mean "the command's default". */
export interface ResultChoice {
  readonly field: string | null;
  readonly loadCase: string;
  readonly time: string;
  readonly scale: string;
  readonly mode: number;
}

export function resolvedField(analysisCase: AnalysisCase, choice: ResultChoice): string {
  const fields = fieldsOf(analysisCase);
  return choice.field !== null && fields.includes(choice.field) ? choice.field : (fields[0] ?? 'von_mises');
}

/** contact_field parameters of a contact field (the overlay legend and surface). */
export const contactFieldParams = (analysisCase: AnalysisCase, field: string): Record<string, unknown> => ({
  analysisId: analysisCase.id,
  field,
});

/** render_fea_results parameters of the chosen result (view / mesh-edge options are added by the caller). */
export function resultParams(analysisCase: AnalysisCase, choice: ResultChoice): Record<string, unknown> {
  const scaleValue = choice.scale.trim() === '' ? Number.NaN : Number(choice.scale);
  const heat = isHeat(analysisCase);
  const eigen = isEigen(analysisCase);
  return {
    analysisId: analysisCase.id,
    field: resolvedField(analysisCase, choice),
    ...(eigen && Number.isInteger(choice.mode) && choice.mode >= 1 ? { mode: choice.mode } : {}),
    ...(choice.time !== '' && heat ? { time: Number(choice.time) } : {}),
    ...(choice.loadCase !== '' && !heat && !eigen ? { loadCase: choice.loadCase } : {}),
    ...(Number.isFinite(scaleValue) && scaleValue >= 0 && !heat && !eigen ? { deformationScale: scaleValue } : {}),
  };
}

const RECORDED_FIELDS: readonly string[] = [...STRUCTURAL_FIELDS, ...EIGEN_FIELDS];

/** set_result_view parameters of the chosen result; null for the thermal fields, which that command does not accept. */
export function resultViewParams(analysisCase: AnalysisCase, choice: ResultChoice): Record<string, unknown> | null {
  const field = resolvedField(analysisCase, choice);
  if (!RECORDED_FIELDS.includes(field)) return null;
  const scaleValue = choice.scale.trim() === '' ? Number.NaN : Number(choice.scale);
  const modal = field === 'mode';
  return {
    analysisId: analysisCase.id,
    field,
    ...(modal ? { mode: Number.isInteger(choice.mode) && choice.mode >= 1 ? choice.mode : 1 } : {}),
    ...(choice.loadCase !== '' && !modal ? { loadCase: choice.loadCase } : {}),
    ...(Number.isFinite(scaleValue) && scaleValue >= 0 && !modal ? { deformationScale: scaleValue } : {}),
  };
}
