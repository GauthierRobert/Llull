/** 05 §7.1 / PHY-03 / PHY-04 remediation texts for the codes the set-up commands emit. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  FEA_ANALYSIS_NOT_FOUND: 'list the analyses with describe_analysis (no analysisId), or create one with create_analysis',
  FEA_ANALYSIS_TYPE_UNSUPPORTED:
    'use static, modal, buckling, heat_steady, heat_transient, thermo_static, coupled_temperature_displacement or nonlinear_static',
  FEA_ANALYSIS_IN_USE: 'delete or re-point the analyses that read this one first',
  FEA_PARAM_NOT_APPLICABLE: 'drop the parameter or choose an analysisType that uses it',
  FEA_PARAM_INVALID: 'correct the value to the range given in the parameter description',
  DYN_BASIS_MISSING: 'pass modes (1-100, e.g. enough to pass 1.5 x the top of the excitation band) or fMaxHz',
  DYN_PROBE_QUANTITY:
    'random_response probes read a_x/y/z, u_x/y/z_rel, s_xx/yy/zz; frequency_response probes u_x/y/z, s_xx/yy/zz; other cases no dynamic quantity',
  FEA_UNITS_MISMATCH: 'drop unitSystem (it follows the document unit) or fix the quantity unit',
  FEA_FACTOR_INVALID: 'every factor must be >= 1 and every extra factor needs a non-empty justification',
  FEA_PART_NOT_IN_ANALYSIS: 'add the entity first with set_part_idealization',
  FEA_PART_INVALID: 'pass the id of an existing 3D solid with idealization solid, shell, plane_stress, plane_strain or beam',
  FEA_BEAM_NOT_PRISM:
    'a beam is a box (axis along a side) or a cylinder: keep other solids as solid parts, or model the member as a box / cylinder',
  FEA_BEAM_AXIS_AMBIGUOUS: 'pass beamAxis, the world direction of the beam axis (a side of the box)',
  FEA_BEAM_AXIS_INVALID:
    'beamAxis must run along a side of the box (or the axis of the cylinder) within 1 degree; after moving or rotating the part, set the idealization again',
  FEA_BEAM_ORIENTATION_INVALID:
    'beamOrientation must be normal to the beam axis and, for a section read from a box, run along a cross side; give beamSection to choose another',
  FEA_BEAM_SECTION_INVALID:
    'give the dimensions of the kind only: rect width + height, circ diameter, pipe outerDiameter + wallThickness (> 0, wall < outer radius)',
  FEA_BEAM_NOT_SLENDER: 'the length is under 2 section depths: keep the part solid',
  FEA_BEAM_MIXED_UNSUPPORTED: 'an analysis holds beam parts only or no beam: analyse the beams in their own analysis',
  FEA_BEAM_STRUCTURE_FLOATING:
    'the supports of a group of joined beam parts leave a rigid-body motion free (rank below 6): add or extend a support on it, or join it to the supported frame (ends within the joint tolerance, or inside the other member section outline, are joined)',
  FEA_BEAM_LAP_UNSUPPORTED:
    'a beam end lies inside a collinear beam part (an overlap would count the stiffness twice): trim the members to meet end to end',
  FEA_BEAM_JOINT_NEAR_MISS:
    'a beam end lies within one section depth of another part without touching it: move the end onto the other member (or inside its section outline), or separate the members by more than a section depth',
  FEA_BEAM_RESULTS_UNMAPPED:
    'the CalculiX expansion nodes of a beam node were not found in the .frd: check the part did not move since fea_mesh, then re-run fea_mesh and fea_solve',
  FEA_BEAM_FORCES_UNAVAILABLE:
    'section forces need a solved static analysis with rect / circ beam parts solved by this version (pipe parts have none): run fea_mesh and fea_solve again, or read displacements and stress with analysis_report / fea_result_field',
  FEA_KERNEL_OCC_REQUIRED: 'start the host with the exact OCC kernel (--kernel occt-native); boxes and sheet-metal parts need none',
  FEA_MIDSURFACE_NOT_THIN: 'raise maxThickness to the wall thickness, or keep the solid idealization',
  FEA_MIDSURFACE_NOT_A_PLATE: 'a shell needs one thin side: keep the solid idealization for bars and blocks',
  FEA_MIDSURFACE_NO_PAIRS: 'check maxThickness against the wall thickness, or keep the solid idealization',
  FEA_MIDSURFACE_COVERAGE: 'fix the geometry, raise maxThickness, lower midsurfaceMinCoverage with care, or keep the solid idealization',
  FEA_MIDSURFACE_THICKNESS_VARIES: 'give thickness explicitly (one section per part), or split the part',
  FEA_MIDSURFACE_FAILED: 'check the sheet-metal part (rule thickness, bends joining two flats) or keep the solid idealization',
  FEA_PLANE_STRESS_NOT_XY: 'model the section on the plane z = 0 and point sourceFacesNear at that face',
  FEA_COMPOSITE_INVALID: 'name a composite part laid up on this entity, with plies, lamina materials and rosettes (06 CMP commands)',
  FEA_COMPOSITE_ZONES_UNSUPPORTED: 'create_laminate_sections and pass laminateSectionId (one uniform section per analysed part)',
  FEA_COMPOSITE_CORE_UNSUPPORTED: 'sandwich cores are not written: analyse the skins, or keep the solid idealization',
  FEA_TARGET_UNRESOLVED:
    'give an existing 3D entityId and at least one point in facesNear / edgesNear / pointsNear on the intended topology',
  FEA_TARGET_PLANE_UNSUPPORTED:
    'intersectPlane resolves on an exact STEP part meshed on its own: use the OCC kernel (not an STL / midsurface part, no conformal bonding), or target by facesNear / edgesNear / pointsNear',
  FEA_CONSTRAINT_NOT_FOUND: 'list constraints with describe_analysis',
  FEA_CONSTRAINT_INVALID: 'fixed / pinned / symmetry need a target; displacement also needs dofs with finite values',
  FEA_ITEM_NOT_FOUND: 'list the constraints, loads, probes and thermal / explicit records with describe_analysis (or analysis_report)',
  FEA_LOAD_NOT_FOUND: 'list loads with describe_analysis',
  FEA_LOAD_INVALID: 'force needs target + vector, pressure needs target + magnitude, gravity needs vector and no target',
  FEA_MESH_CONTROLS_INVALID: 'order must be 1 or 2, sizes > 0, minSize <= globalSize, refinement size <= globalSize',
  FEA_PROBE_NOT_FOUND: 'list probes with describe_analysis',
  FEA_PROBE_INVALID: 'give a finite point [x, y, z] in document units and a supported quantity',
  TMC_REFERENCE_TEMPERATURE_MISSING: 'pass referenceTemperature { value, unit } (the stress-free temperature; there is no default)',
  FLL_SPIN_BAND:
    'a spin sweep needs the lowest modes at every speed: drop the minimum of frequencyRangeHz (create_analysis frequencyRangeHz { max } only), or clear the sweep (set_modal_spin_sweep clear true)',
  FLL_SPIN_GYRO_BAND:
    'a gyroscopic sweep needs the plain mode count of both steps: create the analysis without frequencyRangeHz, or set the sweep without gyroscopic',
  FLL_SPIN_GYRO_SHAPES:
    'the whirl sense is read from the spun mode shapes, which exceed the size budget: sweep fewer speeds or extract fewer modes (create_analysis modes), or set the sweep without gyroscopic',
  FLL_SPIN_DISPLACEMENT:
    'a spin sweep preloads the structure by the centrifugal load only: remove the non-zero prescribed displacement (delete_analysis_item) or set it to 0, or clear the sweep',
  THM_UNITS_MISMATCH: 'give { value, unit } with a temperature unit (degC, K, degF)',
};

/** Remediation registered for `code` in the shared table. */
export const codeRemediation = (code: string): string => REMEDIATION[code] ?? 'see the command description';

/** `codedRejection` with the remediation registered for `code`. */
export const refuseCode = tableRejection(REMEDIATION);
