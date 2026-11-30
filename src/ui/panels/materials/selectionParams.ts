// Param gathering for the selection queries: form state in, the exact params of compare_materials / material_chart_data out.

export const INDEX_CASES: ReadonlyArray<readonly [string, string]> = [
  ['tie_stiffness', 'Tie stiffness E/ρ'],
  ['tie_strength', 'Tie strength σ/ρ'],
  ['beam_stiffness', 'Beam stiffness E^½/ρ'],
  ['beam_strength', 'Beam strength σ^⅔/ρ'],
  ['panel_stiffness', 'Panel stiffness E^⅓/ρ'],
  ['panel_strength', 'Panel strength σ^½/ρ'],
  ['column_buckling', 'Euler column E^½/ρ'],
];

export const STRENGTH_PROPERTIES = ['Fty', 'Ftu', 'Fcy'] as const;
export const AXIS_PROPERTIES = ['density', 'E', 'Fty', 'Ftu', 'Fcy', 'k', 'cte', 'cp'] as const;
export const DESIGN_RULES: ReadonlyArray<readonly [string, string]> = [
  ['same_geometry', 'Same geometry'],
  ['equal_stiffness_tie', 'Equal stiffness (tie)'],
  ['equal_stiffness_beam', 'Equal stiffness (beam)'],
  ['equal_stiffness_panel', 'Equal stiffness (panel)'],
  ['equal_strength_tie', 'Equal strength (tie)'],
  ['equal_strength_beam', 'Equal strength (beam)'],
  ['equal_strength_panel', 'Equal strength (panel)'],
];

export interface ConstraintDraft {
  readonly property: string;
  readonly min: string;
  readonly max: string;
  readonly unit: string;
}

export interface SelectionForm {
  readonly candidates: readonly string[];
  readonly index: string;
  readonly strengthProperty: string;
  readonly constraints: readonly ConstraintDraft[];
  readonly pareto: boolean;
  readonly xProperty: string;
  readonly yProperty: string;
}

export const isStrengthCase = (index: string): boolean => index.endsWith('_strength');

/** The property pair an objective's Ashby guide needs (x = density, y = E or the strength property). */
export function guideAxes(form: Pick<SelectionForm, 'index' | 'strengthProperty'>): { x: string; y: string } {
  return { x: 'density', y: isStrengthCase(form.index) ? form.strengthProperty : 'E' };
}

const bound = (text: string, unit: string): { value: number; unit: string } | undefined => {
  const value = Number(text);
  return text.trim() === '' || !Number.isFinite(value) ? undefined : { value, unit };
};

export function compareParams(form: SelectionForm): Record<string, unknown> {
  const constraints = form.constraints.flatMap((draft) => {
    const min = bound(draft.min, draft.unit);
    const max = bound(draft.max, draft.unit);
    return min === undefined && max === undefined
      ? []
      : [{ property: draft.property, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }];
  });
  return {
    materials: [...form.candidates],
    objectives: [{ index: form.index, ...(isStrengthCase(form.index) ? { strengthProperty: form.strengthProperty } : {}) }],
    ...(constraints.length > 0 ? { constraints } : {}),
    ...(form.pareto ? { pareto: true } : {}),
  };
}

export function chartParams(form: SelectionForm): Record<string, unknown> {
  const guide = guideAxes(form);
  const fits = form.xProperty === guide.x && form.yProperty === guide.y;
  return {
    materials: [...form.candidates],
    x: { property: form.xProperty },
    y: { property: form.yProperty },
    ...(fits ? { guides: [form.index] } : {}),
  };
}

export function substituteParams(
  entityIds: readonly string[],
  from: string,
  to: string,
  designRule: string,
  form: Pick<SelectionForm, 'strengthProperty'>,
): Record<string, unknown> {
  return {
    entityIds: [...entityIds],
    from,
    to,
    designRule,
    ...(designRule.startsWith('equal_strength') ? { strengthProperty: form.strengthProperty } : {}),
  };
}
