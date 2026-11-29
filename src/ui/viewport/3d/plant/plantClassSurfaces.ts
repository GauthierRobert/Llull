// Surfaces of the plant buckets: a plan material class key is `matclass:<id>` (an assigned display class: its metalness and roughness),
// `rule:<id>` (an appearance rule: its colour, metalness and roughness) or a document material id (its PBR, colour too). Pure; the namespace makes a `materialId` equal to a class id a different bucket.

import { findMaterialClass, materialClassIdOfPlanKey } from '@core/geometry/materialClasses';
import type { AppearanceRule } from '@core/model/appearance';
import type { DisplayModel } from '@core/model/display';
import { ruleIdOfPlanKey } from '@core/geometry/renderPlan';
import type { Material } from '@core/model/types';

export interface PlantSurface {
  readonly roughness: number;
  readonly metalness: number;
  /** A document material's diffuse colour (a class colour comes through the tints). */
  readonly color?: string;
}

/** Plan key -> surface of every assigned class among `planKeys` (classes that no longer exist are left out). */
export function planClassSurfaces(planKeys: readonly string[], display: DisplayModel | undefined): ReadonlyMap<string, PlantSurface> {
  const surfaces = new Map<string, PlantSurface>();
  for (const key of planKeys) {
    const id = materialClassIdOfPlanKey(key);
    const found = id === undefined ? undefined : findMaterialClass(display, id);
    if (found !== undefined) surfaces.set(key, { metalness: found.metalness, roughness: found.roughness });
  }
  return surfaces;
}

/** Content key of the class surfaces: equal while the used classes keep their metalness and roughness, whatever else changes in `display`. */
export function classSurfacesKey(surfaces: ReadonlyMap<string, PlantSurface>): string {
  return [...surfaces].map(([key, surface]) => `${key}=${surface.metalness},${surface.roughness}`).join(';');
}

/** Defaults of a rule appearance without a channel: the renderers' (metalness 0, roughness 0.5). */
function ruleSurface(rule: AppearanceRule): PlantSurface {
  const { baseColor, metalness, roughness } = rule.appearance;
  return {
    metalness: metalness?.value ?? 0,
    roughness: roughness?.value ?? 0.5,
    ...(baseColor?.value !== undefined ? { color: baseColor.value } : {}),
  };
}

/** The surface of a bucket's material class key: its class's, its appearance rule's, else the document material of that id, else none. */
export function bucketSurface(
  planKey: string,
  materials: Readonly<Record<string, Material>>,
  classes: ReadonlyMap<string, PlantSurface>,
  rules: readonly AppearanceRule[] = [],
): PlantSurface | undefined {
  if (materialClassIdOfPlanKey(planKey) !== undefined) return classes.get(planKey);
  const ruleId = ruleIdOfPlanKey(planKey);
  if (ruleId !== undefined) {
    const rule = rules.find((candidate) => candidate.id === ruleId);
    return rule === undefined ? undefined : ruleSurface(rule);
  }
  return Object.hasOwn(materials, planKey) ? materials[planKey] : undefined;
}
