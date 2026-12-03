/** Stable FRC_* refusal codes of the fracture / damage-tolerance commands (TECHNICAL_SPEC §7.1) with their one-line remediation. */

import { tableRejection } from '@core/commands/noop';

export interface Refusal {
  readonly code: string;
  readonly message: string;
}

const REMEDIATION: Readonly<Record<string, string>> = {
  FRC_CRACK_INVALID:
    'give lengths > 0 in a length unit with a < W/2 (centre), a < b (edge), a < t, 0.2 <= a/c <= 2 and c/b < 0.5 (surface, corner)',
  FRC_CRACK_NOT_FOUND: 'define the crack with define_crack',
  FRC_CRACK_IN_USE: 'delete the crack-growth case that uses it first',
  FRC_CASE_NOT_FOUND: 'create the case with create_crack_growth_case',
  FRC_CASE_INVALID: 'check histories (stress kind), aInitial (> 0, < the K-solution limit) and the optional sizes',
  FRC_K_SOLUTION_OUT_OF_RANGE: 'the crack size is outside the validity of the K solution: use another geometry or an FE K',
  FRC_K_SOLUTION_UNCONFIRMED:
    'surface / corner-crack K (Newman-Raju; tension, bending H, corner) is indicative only until OQ-FRC-01 is closed by a human check against the paper',
  FRC_RETARDATION_INVALID:
    'retardation needs { kind: wheeler, exponent > 0, source (non-empty), plasticZone } or { kind: willenborg, source, plasticZone, shutOffRatio? > 1 }, a Fty on the material record, cycle_by_cycle sequence and a through crack',
  FRC_SURFACE_INTERVAL_UNSUPPORTED:
    'a surface crack has no single detectable size: use compute_crack_growth from a given (aInitial, cInitial)',
  FRC_MODEL_MISSING:
    'add a growth model (da_dn_paris, da_dn_walker, da_dn_forman, da_dn_nasgro, da_dn_table) and a fracture_toughness model with add_material_model',
  FRC_UNITS_MISMATCH: "use 'm/cycle|MPa*m^0.5' or 'in/cycle|ksi*in^0.5' and K quantities in a stress-intensity unit",
  FRC_SCATTER_FACTOR_UNSET:
    'set_damage_tolerance_factors scatterThreshold / scatterInterval = {value >= 1, source} (ask the owner; no default)',
  FRC_DETECTABLE_SIZE_UNSET: 'give growth.aDetectable (the NDE detectable size, with its source) in create_crack_growth_case',
  FRC_FACTOR_INVALID: 'factors need value >= 1 and a non-empty source; marginalBand >= 0',
  FRC_ANALYSIS_NOT_FOUND: 'create the analysis with create_analysis, mesh and solve it (fea_mesh, fea_solve)',
  FRC_RESULTS_STALE: 'the analysis inputs changed after the solve: re-run fea_mesh and fea_solve',
  FRC_RESULTS_MISSING: 'solve the analysis on this machine (fea_solve) so the verified results and a DISP field exist',
  FRC_MESH_UNSUPPORTED:
    'the interaction integral needs a 2D mesh (CPS3, CPS4, CPS6, CPS8 plane stress or CPE3, CPE4, CPE6, CPE8 plane strain, not mixed) with valid, non-inverted elements',
  FRC_TIP_NOT_FOUND: 'the crack tip must coincide with a mesh node: give its exact coordinates in document units',
  FRC_NO_CRACK_SEAM: 'mesh the crack with duplicated nodes on its two faces (no element across the crack line behind the tip)',
  FRC_MULTI_MATERIAL_DOMAIN: 'reduce rings so the integration domain lies in one material',
  FRC_RING_OUTSIDE_MESH: 'reduce rings or enlarge the mesh around the tip so every ring stays inside the mesh (crack faces excepted)',
  FRC_ANALYSIS_TYPE_UNSUPPORTED: 'solve a linear static (static, thermo_static, or nonlinear_static without plasticity / nlgeom) analysis',
  FRC_LOAD_IN_DOMAIN: 'use fewer rings or enlarge the mesh so loads, supports and imposed values stay outside rings 2..n',
  FRC_THERMAL_IN_DOMAIN:
    'use a stiffness that is constant over the field (isotropic E, nu; or an elastic_orthotropic set with literal constants), a CTE with a stated basis and a temperature field the analysis can evaluate at the mesh nodes (uniform, expression, table, thermal result), or a uniform field at the reference temperature',
  FRC_THICKNESS_VARIES: 'reduce rings so the integration domain lies in parts of one thickness (the integral assumes a constant thickness)',
  FRC_SYMMETRY_UNSUPPORTED:
    'a half-model needs a symmetry support (kind symmetry, or a displacement support fixing only the normal dof) on every node of the free edge ahead of the tip, an axis-aligned crack line (mode I only: K_II = 0), and for an orthotropic material the material axes along the crack axes; otherwise mesh the full plate with both crack faces',
  FRC_CONTOUR_SPREAD: 'refine the mesh at the crack tip (smaller elements, quadratic elements) or raise maxSpreadPct knowingly',
  FRC_PARAMS_INVALID: 'follow the command description',
  FRC_NO_STRESS: 'the history has no tensile cycle (max stress > 0 needed)',
};

export const refuseFracture = tableRejection(REMEDIATION);
