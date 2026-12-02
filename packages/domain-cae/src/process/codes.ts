/** PHY-16 PRC §7.1 stable codes of the additive-build lane and their remediation texts. */

import { tableRejection } from '@core/commands/noop';
import { codeRemediation } from '../shared/codes';

const REMEDIATION: Readonly<Record<string, string>> = {
  PRC_CASE_TYPE: 'create_analysis analysisType=am_build_distortion, then am_build_setup on that case',
  PRC_SOLVER_UNSUPPORTED: 'use solver calculix (the only solver with *MODEL CHANGE layer activation)',
  PRC_BUILD_SETUP_INVALID:
    'buildDirection a unit vector, layerHeight > 0, the plate and supports parts of the case (set_part_idealization), at least one part left to build',
  PRC_BUILD_SETUP_MISSING: 'am_build_setup on the case first (build direction, plate, layer height have no default)',
  PRC_INHERENT_STRAIN_SOURCE_MISSING: 'cite where the inherent strain comes from (a calibration run, a paper, owner data) in `source`',
  PRC_INHERENT_STRAIN_INVALID: 'exx, eyy, ezz must be finite dimensionless strains with |value| < 0.1',
  PRC_INHERENT_STRAIN_MISSING:
    'set_inherent_strain on the case first (there is no default: it depends on machine, material and scan strategy)',
  PRC_INHERENT_STRAIN_UNCALIBRATED:
    'calibrate the strain against a measured coupon of the same machine / material / strategy, then set_inherent_strain with calibrated true',
  PRC_RELEASE_UNSUPPORTED:
    'give three non-collinear points of the remaining part: a statically determinate 3-2-1 support (six independent rigid-body constraints) so the released part is not singular',
  PRC_RELEASE_INVALID:
    'name the release step uniquely and list plate and / or supports to remove; supports needs supportEntityIds in am_build_setup',
  PRC_LAYER_MESH_MISMATCH: 'refine the mesh along the build direction or raise layerHeight so every layer holds an element',
  PRC_LAYERS_TOO_MANY: 'raise layerHeight: a deck holds at most 500 lumped layers (two CalculiX steps and one material per layer)',
  PRC_LOADS_UNSUPPORTED: 'delete the loads of the case: the build is driven by the inherent strain and the constraints only',
  PRC_PROBE_ON_BUILT_NODE:
    'move the probe to a node that exists from the start (the plate surface, the plate-part interface) or clamp the plate: a node added with a layer reads its displacement since its activation',
  PRC_LARGE_DEFLECTION:
    'reduce the inherent strain / part size or accept a drift: the layer activation is validated for displacements below 1 % of the part size',
  PRC_PART_NOT_BUILT: 'the case has no part besides the plate and the supports: add the part that is built layer by layer',
  PRC_MATERIAL_INPUT_MISSING:
    'give E and the yield each as { value, unit, source } (a positive stress with a non-blank source) or a material record { recordId, yieldProperty } whose property models hold E and that yield strength',
  PRC_POISSON_MISSING: 'give nu as { value, source } with value in (-1, 0.5), or a record with a nu model, for stressState plane_strain',
  PRC_TANGENT_MODULUS_INVALID:
    'tangentModulus { value, unit, source } (or the record tangentProperty) must be a stress with 0 <= E_t < E, given once: E_t = E is a fully elastic sheet, E_t > E is not hardening; omit it for the elastic-perfectly plastic model',
  PRC_UNIT_INVALID: "use a stress unit such as 'MPa', 'GPa', 'Pa' or 'psi' for E and the yield",
  PRC_GEOMETRY_INVALID: 'thickness_mm and insideRadius_mm must be positive and angle_deg in (0, 180] (millimetres and degrees)',
  PRC_NO_BENDS: 'give the id of a sheet-metal part with at least one bend (add_sheet_metal_base, add_flange), or explicit targets',
  PRC_SHEET_METAL_UNAVAILABLE: 'install the sheet-metal plugin (it provides flat_pattern), or give explicit targets',
  PRC_BEND_OUTSIDE_MODEL:
    'hems and sharp (zero-radius) bends are not pure bends: size them with the FE route or a shop value; the other bends of the part are still computed',
  PRC_TARGET_UNREACHABLE:
    'the target formed radius is below the search floor (1e-6 T) or the bisection did not converge: check the target radius and thickness units',
  PRC_RELAY_FAILED: 'run check_sheet_metal on the part to see why the 07 radius rules could not be evaluated (for example a missing rule)',
  PRC_OVERHANG_INPUT_INVALID:
    'id of a 3D solid; buildDirection a non-zero finite vector; bandsDeg strictly increasing from 0 to 90; threshold { downskinDeg in (0, 90], source non-blank }',
  PRC_OVERHANG_THRESHOLD_UNSET:
    'give threshold { downskinDeg, source } from the machine / material rule (for example a vendor manual); llull has no default because the rule is machine specific',
  PRC_OVERHANG_BELOW_THRESHOLD:
    'add supports under the listed faces, re-orient the part (buildDirection) or redesign them; faces resting on the build plate itself also count when they are the lowest faces',
  PRC_REPORT_PARAMS_INVALID:
    'curvature.probeIds: at least three distinct probes of this case that read one displacement component, with distinct positions along curvature.axis, all u_x / u_y / u_z; overhang bandsDeg 0..90 increasing and threshold { downskinDeg in (0, 90], source }',
  PRC_FE_SPRINGBACK_INPUT_INVALID:
    'formStep and releaseStep: two step ids of the nonlinear_static case, the release after the form step, load control with every load-case multiplier 0 at its end (the drive is dropped), no rotation / displacement drive between them, and no contact pair of the driven part (the punch) active in the release step (activeSteps); fibre { from, to, tolerance } selecting at least 5 mesh nodes (tolerance > 0, from != to); planeNormal non-zero unless the form step is a rotation step (a punch stroke needs it)',
  PRC_FE_SPRINGBACK_FIT_FAILED:
    'the fibre nodes of the formed (or released) state lie on a straight line or do not fit a circle: check the fibre segment, the form step (angleDeg) and that the solve converged',
  PRC_FE_SPRINGBACK_FIT_RESIDUAL:
    'the fibre is not a circular arc (root-mean-square residual above 1 % of the radius): the bend is not pure bending (end force, shear, chord path); split the form into more rotation steps or rotate about the centre of curvature',
  PRC_FE_SPRINGBACK_NLGEOM_OFF:
    'set_nonlinear_controls nlgeom true: with small-displacement kinematics the rotated end does not describe a bend and the fitted radius is not meaningful',
  PRC_FE_SPRINGBACK_RELEASED_STRAIGHT:
    'the released fibre has no curvature (the bend sprang fully back): the result is radius null, angle 0; this is the elastic limit, not an error',
  PRC_FE_SPRINGBACK_CONTACT_KEPT:
    'a contact pair stays active in the release step (for example the die): the released shape rests on it; remove it in the release (update_contact_pair activeSteps without the release step) to read the free springback',
  PRC_FE_SPRINGBACK_STATE_MISMATCH:
    'give closedForm.stressState plane_strain for plane_strain parts and uniaxial for solid / plane_stress parts, or justify the difference',
  PRC_FE_SPRINGBACK_AIR_BEND_INPUT_INVALID:
    'closedForm.airBend { punchToSupport_mm > 0, fibreStartFromPunch_mm >= 0 }: the distance of the support (die contact) from the punch line along the strip and of the first fibre node from the punch line; the whole fibre (start + its length) must lie within the punch-to-support distance',
  PRC_FE_SPRINGBACK_AIR_BEND_UNREACHABLE:
    'the formed fibre is tighter than the beam can bend under the linear 3-point moment (the report still carries the FE fits and the local closedForm; closedFormAirBend has released null): elastic-perfectly plastic (no tangent modulus) -> the point-load beam cannot concentrate curvature, give closedForm.tangentModulus (a measured hardening) or use the local form; with hardening -> the punch-line radius would be below T/2 (beam theory not valid)',
  PRC_FE_SPRINGBACK_AIR_BEND_NEAR_ELASTIC:
    'the closed-form released curvature is below 5 % of the loaded one (nearly full springback): radiusDifference is not meaningful, read closedFormAirBend.curvatureDifference',
  PRC_FE_SPRINGBACK_AIR_BEND_ELASTIC:
    'the fitted formed radius of the fibre is above the radius at which the beam first yields under the linear moment: the air-bend closed form has no plastic bend to release (result null); this is the elastic limit, not an error',
  PRC_CALIBRATION_INPUT_INVALID:
    "measured { probe: a u_x / u_y / u_z / u_mag probe of the case, value: finite and non-zero, unit: a length unit, source: non-blank }; bounds { min < max } keeping |scale x ratio| < 0.1; ratios finite and not all zero; tolerance in (0, 0.5]; phase 'build' or a release step; at most 6 finite trials with distinct non-zero scales",
  PRC_CALIBRATION_UNDERDETERMINED:
    'orthotropic_xy has two unknowns and one measurement: use fit scalar with ratios { exx, eyy, ezz } of a known direction, or calibrate exx and eyy on two coupons built along different axes',
  PRC_CALIBRATION_OUT_OF_BOUNDS:
    'the measured value is beyond what the bounds can produce: check the unit and the probe, widen the bounds only if physical, or the model (layer height, mesh, material) does not reproduce the coupon',
  PRC_CALIBRATION_NO_SENSITIVITY:
    'the probe reads (almost) nothing whatever the strain: move it to where the coupon distorts (a node that exists from the start), check the phase and that the case builds a part',
  PRC_CALIBRATION_NOT_CONVERGED:
    'the response is not near-linear in the strain scale (large deflection, PRC_LARGE_DEFLECTION): use a smaller coupon or a stiffer plate, or raise the tolerance knowingly',
  PRC_CALIBRATION_INTERNAL:
    'a contract break between the calibration loop and am_calibration_step (not your input): report it with the summary',
  PRC_RESULTS_MISSING: 'run fea_mesh then fea_solve on this case first',
};

/** Remediation of an AM code (falls back to the 05 table). */
export const prcRemediation = (code: string): string => REMEDIATION[code] ?? codeRemediation(code);

/** Coded rejection with the remediation registered for `code`. */
export const refusePrc = tableRejection(REMEDIATION, codeRemediation);
