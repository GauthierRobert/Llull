/** Bounds of the per-class insulation exclusion rules of a line (S3P-M11, S3P-PIP-15), shared by create_pipeline / update_pipeline and the load validation: one source, so a loaded line passes exactly what the command accepts. */

/** Component classes an exclusion rule addresses (a routed part kind maps to exactly one). */
export const INSULATION_CLASSES = ['pipe', 'elbow', 'branch', 'reducer', 'flange', 'valve', 'instrument', 'cap'] as const;
export type InsulationClass = (typeof INSULATION_CLASSES)[number];

/** Most rules on one line (one per class). */
export const MAX_INSULATION_EXCLUSIONS = INSULATION_CLASSES.length;
/** Largest thickness of a rule, mm (0 = bare). */
export const MAX_EXCLUSION_THICKNESS_MM = 1000;

/** One insulation rule of a component class of a line: its thickness in mm, 0 = left bare. */
export interface InsulationExclusion {
  readonly class: InsulationClass;
  readonly thicknessMm: number;
}

/** The problem of a rule list (more than one rule for a class, too many rules, a thickness outside 0..max), or null. */
export function exclusionProblem(exclusions: readonly InsulationExclusion[] | undefined): string | null {
  if (exclusions === undefined) return null;
  if (exclusions.length > MAX_INSULATION_EXCLUSIONS) return `at most ${MAX_INSULATION_EXCLUSIONS} exclusion rules (one per class)`;
  const seen = new Set<string>();
  for (const rule of exclusions) {
    if (seen.has(rule.class)) return `class "${rule.class}" has more than one rule`;
    seen.add(rule.class);
    if (!(rule.thicknessMm >= 0 && rule.thicknessMm <= MAX_EXCLUSION_THICKNESS_MM))
      return `class "${rule.class}": thickness ${rule.thicknessMm} mm must be 0 (bare) to ${MAX_EXCLUSION_THICKNESS_MM} mm`;
  }
  return null;
}
