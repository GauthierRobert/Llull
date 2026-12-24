// The everyday materials a study offers with one click: nominal handbook values, recorded with basis "typical" (so the checks keep
// flagging them as unverified until the user replaces them with a sourced allowable). Pure: builds the command actions.

import type { CadDocument, EntityId } from '@core/model/types';

interface NominalProperties {
  /** Young's modulus, GPa. */
  readonly E: number;
  readonly nu: number;
  /** g/cm³. */
  readonly density: number;
  /** Yield (or 0.2 % proof) and tensile strength, MPa. */
  readonly Fty: number;
  readonly Ftu: number;
  /** Conductivity W/(m*K), specific heat J/(kg*K), thermal expansion 1e-6/K. */
  readonly k: number;
  readonly cp: number;
  readonly cte: number;
}

export interface StudyMaterial {
  /** Record id, also the material name in the document. */
  readonly id: string;
  readonly label: string;
  readonly group: 'Metal' | 'Plastic';
  readonly color: string;
  readonly nominal: NominalProperties;
}

export const STUDY_MATERIALS: readonly StudyMaterial[] = [
  {
    id: 'steel_s235',
    label: 'Structural steel (S235)',
    group: 'Metal',
    color: '#8d99a8',
    nominal: { E: 210, nu: 0.3, density: 7.85, Fty: 235, Ftu: 360, k: 50, cp: 490, cte: 12 },
  },
  {
    id: 'steel_s355',
    label: 'Structural steel (S355)',
    group: 'Metal',
    color: '#7f8b9a',
    nominal: { E: 210, nu: 0.3, density: 7.85, Fty: 355, Ftu: 470, k: 50, cp: 490, cte: 12 },
  },
  {
    id: 'stainless_304',
    label: 'Stainless steel (304)',
    group: 'Metal',
    color: '#b4bcc6',
    nominal: { E: 193, nu: 0.29, density: 8, Fty: 205, Ftu: 515, k: 16.2, cp: 500, cte: 17.3 },
  },
  {
    id: 'aluminium_6061_t6',
    label: 'Aluminium (6061-T6)',
    group: 'Metal',
    color: '#c3cad2',
    nominal: { E: 68.9, nu: 0.33, density: 2.7, Fty: 276, Ftu: 310, k: 167, cp: 896, cte: 23.6 },
  },
  {
    id: 'titanium_6al4v',
    label: 'Titanium (Ti-6Al-4V)',
    group: 'Metal',
    color: '#9aa3ad',
    nominal: { E: 113.8, nu: 0.342, density: 4.43, Fty: 880, Ftu: 950, k: 6.7, cp: 526, cte: 8.6 },
  },
  {
    id: 'abs',
    label: 'ABS',
    group: 'Plastic',
    color: '#e2ddd0',
    nominal: { E: 2.3, nu: 0.35, density: 1.04, Fty: 40, Ftu: 42, k: 0.17, cp: 1400, cte: 90 },
  },
  {
    id: 'pla',
    label: 'PLA (3D print)',
    group: 'Plastic',
    color: '#d8e0ea',
    nominal: { E: 3.5, nu: 0.36, density: 1.24, Fty: 50, Ftu: 55, k: 0.13, cp: 1800, cte: 68 },
  },
  {
    id: 'pa6',
    label: 'Nylon (PA 6)',
    group: 'Plastic',
    color: '#e9e6db',
    nominal: { E: 2.8, nu: 0.39, density: 1.13, Fty: 70, Ftu: 78, k: 0.25, cp: 1700, cte: 80 },
  },
];

const SOURCE = { citation: 'Nominal handbook value (llull study presets), not a design allowable' };

export interface CommandAction {
  readonly command: string;
  readonly as?: string;
  readonly params: Record<string, unknown>;
}

function propertyActions(material: StudyMaterial, isNeeded: (property: string) => boolean): CommandAction[] {
  const { nominal } = material;
  const rows: readonly (readonly [string, number, string])[] = [
    ['E', nominal.E, 'GPa'],
    ['nu', nominal.nu, '1'],
    ['density', nominal.density, 'g/cm^3'],
    ['Fty', nominal.Fty, 'MPa'],
    ['Ftu', nominal.Ftu, 'MPa'],
    ['k', nominal.k, 'W/(m*K)'],
    ['cp', nominal.cp, 'J/(kg*K)'],
    ['cte', nominal.cte * 1e-6, '1/K'],
  ];
  return rows
    .filter(([property]) => isNeeded(property))
    .map(([property, value, unit]) => ({
      command: 'set_material_property',
      params: { material: material.id, property, value, unit, basis: 'typical', source: SOURCE, preferred: true },
    }));
}

/** Defines the preset, or completes a material already in the document under its name (its own values are kept), and assigns it to the parts, if any. */
export function materialActions(
  doc: Pick<CadDocument, 'materials'>,
  material: StudyMaterial,
  entityIds: readonly EntityId[],
): CommandAction[] {
  const existing = doc.materials[material.id];
  const lacks = (property: string): boolean =>
    property !== 'density' && // every material has one
    existing?.propertyModels?.some((model) => model.property === property) !== true &&
    // a constitutive law already carries the stiffness
    !((property === 'E' || property === 'nu') && (existing?.constitutiveSets?.length ?? 0) > 0);
  const define: CommandAction[] =
    existing !== undefined
      ? propertyActions(material, lacks)
      : [
          {
            command: 'define_material_record',
            params: {
              id: material.id,
              designation: material.label,
              specs: [],
              licence: 'open-data',
              exportMarking: { regime: 'none' },
              color: material.color,
            },
          },
          ...propertyActions(material, () => true),
        ];
  if (entityIds.length === 0) return define;
  return [...define, { command: 'assign_material', params: { materialName: material.id, entityIds: [...entityIds] } }];
}

export type NeededProperty = 'E' | 'k';

/** The material can feed a stress run (E) or a heat run (k). */
export function hasProperty(doc: Pick<CadDocument, 'materials'>, materialName: string | undefined, property: NeededProperty): boolean {
  if (materialName === undefined) return false;
  const material = doc.materials[materialName];
  if (material === undefined) return false;
  if (material.propertyModels?.some((model) => model.property === property) === true) return true;
  // A constitutive law carries the stiffness without a property model.
  return property === 'E' && (material.constitutiveSets?.length ?? 0) > 0;
}
