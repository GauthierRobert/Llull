/** Bounds of a mitred turn shared by route_pipe, the derivation and the load validation (S3P-M11, FR-S3P-20): one source, so a loaded run passes exactly what the command accepts. */

/** Fewest cuts of a mitred bend (one cut = two segments). */
export const MIN_MITRE_JOINTS = 1;
/** Most cuts of a mitred bend. */
export const MAX_MITRE_JOINTS = 20;
/** Largest effective radius accepted, mm. */
export const MAX_MITRE_RADIUS_MM = 100000;
/** Largest deflection of one cut, degrees: a single cut of a mitred bend over 45 degrees is not a bend a shop makes (ASME B31.3 mitre limits are code-specific; the reviewer decides within this bound). */
export const MAX_MITRE_DEFLECTION_DEG = 45;
