/** Orthotropic elastic constants of a document material for the interaction integral: the default constitutive set's elastic_orthotropic / elastic_transversely_isotropic law. */

import { findSet, setMembers } from '@core/model/materialLaws/combination';
import { orthotropicReport, type OrthotropicConstants } from '@core/model/materialLaws/elastic';
import { constantValue } from '@core/model/materialLaws/issues';
import { isLawFailure, newTrace, type ResolveEnv } from '@core/model/materialLaws/resolve';
import { resolveOrthotropicConstants } from '@core/model/materialLaws/elasticResolve';
import type { LawOf, LawParameter } from '@core/model/materialModel';
import type { Material } from '@core/model/types';

export interface OrthotropicElastic {
  /** Engineering constants in MPa (material axis 3 = the out-of-plane axis). */
  readonly constants: OrthotropicConstants;
  /** True when every parameter of the law is a literal quantity (no property-model reference): the constants cannot depend on temperature. */
  readonly constant: boolean;
  readonly unverifiedReasons: readonly string[];
}

export interface OrthotropicRefusal {
  readonly message: string;
}

/** Relative tolerance under which an orthotropic set is the isotropic one (E, nu equal on every axis, G = E / 2 (1 + nu)). */
const ISOTROPY_TOLERANCE = 1e-9;

/** The constants are isotropic to `ISOTROPY_TOLERANCE`: the fields are then the isotropic Williams fields (the anisotropic ones are singular at mu1 = mu2). */
export function isIsotropic(c: OrthotropicConstants): boolean {
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= ISOTROPY_TOLERANCE * Math.max(Math.abs(a), Math.abs(b));
  const shear = c.E1 / (2 * (1 + c.nu12));
  return (
    near(c.E1, c.E2) &&
    near(c.E1, c.E3) &&
    near(c.nu12, c.nu13) &&
    near(c.nu12, c.nu23) &&
    near(c.G12, shear) &&
    near(c.G13, shear) &&
    near(c.G23, shear)
  );
}

type OrthotropicLaw = LawOf<'elastic_orthotropic' | 'elastic_transversely_isotropic'>;

/** Every parameter of the law with its dimension. */
function parametersOf(law: OrthotropicLaw): readonly (readonly [LawParameter, 'stress' | 'dimensionless'])[] {
  if (law.kind === 'elastic_orthotropic')
    return [
      [law.E1, 'stress'],
      [law.E2, 'stress'],
      [law.E3, 'stress'],
      [law.nu12, 'dimensionless'],
      [law.nu13, 'dimensionless'],
      [law.nu23, 'dimensionless'],
      [law.G12, 'stress'],
      [law.G13, 'stress'],
      [law.G23, 'stress'],
    ];
  return [
    [law.Ep, 'stress'],
    [law.Et, 'stress'],
    [law.nuP, 'dimensionless'],
    [law.nuPT, 'dimensionless'],
    [law.Gt, 'stress'],
  ];
}

/**
 * Orthotropic constants of the default constitutive set (else the first set with an elastic member) at `temperatureK`, or null when that set is not orthotropic
 * (elastic_isotropic, property models, other laws: the isotropic path reads those).
 * @failure a law that does not resolve, a stiffness that is not positive definite -> a refusal naming it
 */
export function orthotropicElasticOf(
  material: Material,
  name: string,
  temperatureK: number,
): OrthotropicElastic | OrthotropicRefusal | null {
  const sets = material.constitutiveSets;
  const set = findSet(sets, material.defaultConstitutiveSet) ?? sets?.find((candidate) => candidate.elastic !== undefined);
  const law = set === undefined ? undefined : setMembers(set, material.materialModels ?? []).elastic;
  if (set === undefined || law === undefined) return null;
  const model = law.model;
  if (model.kind !== 'elastic_orthotropic' && model.kind !== 'elastic_transversely_isotropic') return null;
  const trace = newTrace();
  const env: ResolveEnv = {
    record: { name, ...(material.propertyModels !== undefined ? { propertyModels: material.propertyModels } : {}) },
    at: { T: { value: temperatureK, unit: 'K' } },
    trace,
  };
  const constants = resolveOrthotropicConstants(model, env, `models.${law.id}`);
  if (isLawFailure(constants)) return { message: `material '${name}': ${constants.message}` };
  if (!orthotropicReport(constants).positiveDefinite)
    return { message: `material '${name}': the orthotropic stiffness of set '${set.id}' is not positive definite` };
  const constant = parametersOf(model).every(([parameter, dimension]) => constantValue(parameter, dimension) !== null);
  return { constants, constant, unverifiedReasons: [...trace.unverifiedReasons] };
}
