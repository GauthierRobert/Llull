/** Input hash of an analysis (05 TR-FEA-06): equal hashes <=> the same set-up on the same geometry and materials. */

import type { AnalysisCase, NonlinearSettings, ThermalSetup } from '@core/model/analysis';
import type { BoltPretension } from '@core/model/contact';
import type { CadDocument, Entity, Material } from '@core/model/types';
import { geometryKey } from '@core/geometry/shapeRecipe';
import { canonicalJson } from '@lib/canonicalJson';
import { sha256Hex } from '@lib/sha256';
import { caseOf } from '../shared/access';
import { measuredCouponRecords } from '../flightLoads/print/measured';
import { keyedTargets } from './targets';
import { laminateOf } from '../shell/laminate';
import { sheetMetalPartOf } from '../shell/sheetMetalMid';

const geometryHashes = new WeakMap<Entity, string>();

/** sha256 of the entity's geometry definition (presentation fields excluded); memoized per entity object. */
function geometryHash(entity: Entity): string {
  let hash = geometryHashes.get(entity);
  if (hash === undefined) {
    hash = sha256Hex(geometryKey(entity));
    geometryHashes.set(entity, hash);
  }
  return hash;
}

const meshInputs = (doc: CadDocument, analysisCase: AnalysisCase): Record<string, unknown> => ({
  unitSystem: analysisCase.unitSystem,
  parts: Object.fromEntries(
    Object.entries(analysisCase.parts).map(([entityId, idealization]) => {
      const entity = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId] : undefined;
      return [
        entityId,
        { idealization, geometry: entity === undefined ? null : geometryHash(entity), materialId: entity?.materialId ?? null },
      ];
    }),
  ),
  documentUnit: doc.units,
  controls: analysisCase.mesh,
  targets: keyedTargets(analysisCase),
  ...(analysisCase.defeature !== undefined ? { defeature: analysisCase.defeature } : {}),
  ...sheetMetalInputs(doc, analysisCase),
});

/** Sheet-metal parts meshed as shells read their midsurface from `CadDocument.sheetMetal` (not from the solid's geometry key). */
function sheetMetalInputs(doc: CadDocument, analysisCase: AnalysisCase): Record<string, unknown> {
  const shells = Object.entries(analysisCase.parts).flatMap(([entityId, idealization]) => {
    const part = idealization.kind === 'shell' ? sheetMetalPartOf(doc, entityId) : undefined;
    return part === undefined ? [] : [[entityId, { part, rule: doc.sheetMetal?.rules[part.rule] ?? null }]];
  });
  return shells.length === 0 ? {} : { sheetMetal: Object.fromEntries(shells) };
}

/** Composite shells: the laminate (plies, lamina materials, rosettes) is what the deck writes instead of the part material. */
function laminateInputs(doc: CadDocument, analysisCase: AnalysisCase): Record<string, unknown> {
  const laminates = Object.entries(analysisCase.parts).flatMap(([entityId, idealization]) =>
    idealization.kind === 'shell' && idealization.laminate !== undefined
      ? [[entityId, laminateOf(doc, idealization.laminate.compositePartId, entityId, idealization.laminate.sectionId)]]
      : [],
  );
  return laminates.length === 0 ? {} : { laminates: Object.fromEntries(laminates) };
}

/** The physical part of a material: what a solve reads. Name, colour, PBR values and finish are presentation and never part of a hash. */
function physicalMaterial(material: Material | null | undefined): Record<string, unknown> | null {
  if (material === null || material === undefined) return null;
  return {
    density: material.density,
    ...(material.propertyModels !== undefined ? { propertyModels: material.propertyModels } : {}),
    ...(material.materialModels !== undefined ? { materialModels: material.materialModels } : {}),
    ...(material.constitutiveSets !== undefined ? { constitutiveSets: material.constitutiveSets } : {}),
    ...(material.defaultConstitutiveSet !== undefined ? { defaultConstitutiveSet: material.defaultConstitutiveSet } : {}),
  };
}

function materialsUsed(doc: CadDocument, analysisCase: AnalysisCase): Record<string, Record<string, unknown> | null> {
  const used: Record<string, Record<string, unknown> | null> = {};
  for (const entityId of Object.keys(analysisCase.parts)) {
    const materialId = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId]?.materialId : undefined;
    if (materialId !== undefined)
      used[materialId] = Object.hasOwn(doc.materials, materialId) ? physicalMaterial(doc.materials[materialId]) : null;
  }
  return used;
}

/**
 * Results hash and current input hash of the thermal case a thermo-mechanical field reads: a re-solved OR an edited thermal case makes
 * this one stale (PHY-04 VC-TMC-50). The source is a heat case (no field of its own), so this never recurses; a self-reference is ignored.
 */
function sourceResultsHash(doc: CadDocument, analysisCase: AnalysisCase): string | null {
  const field = analysisCase.thermomech?.field;
  if (field?.kind !== 'thermal_result' || field.analysisId === analysisCase.id) return null;
  const source = caseOf(doc, field.analysisId);
  if (source === undefined) return null;
  return `${source.results?.resultsHash ?? ''}:${source.thermomech === undefined ? analysisInputHash(doc, source.id, 'full') : ''}`;
}

/** A recorded human disposition does not change the solution: it must not make the results stale. */
function withoutDispositions(thermal: ThermalSetup | undefined): Omit<ThermalSetup, 'dispositions'> | null {
  if (thermal === undefined) return null;
  const { dispositions, ...rest } = thermal;
  void dispositions;
  return rest;
}

/** Display names of steps and curve probes, and the judgement thresholds, are not solution inputs: changing them never makes results stale. */
function withoutNames(
  nonlinear: NonlinearSettings,
): Omit<NonlinearSettings, 'steps' | 'probes'> & { readonly steps: Record<string, unknown>; readonly probes: Record<string, unknown> } {
  const strip = <T extends { readonly name: string }>(bag: Readonly<Record<string, T>>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(bag).map(([id, entry]) => {
        const { name, ...rest } = entry;
        void name;
        return [id, rest];
      }),
    );
  // thresholds are judgement limits read by check_nonlinear: they never change the solution
  const { thresholds, ...solved } = nonlinear;
  void thresholds;
  return { ...solved, steps: strip(nonlinear.steps), probes: strip(nonlinear.probes) };
}

/** A bolt's display name is presentation (like pair names): it never changes the solution. */
function withoutBoltName(bolt: BoltPretension | undefined): unknown {
  if (bolt === undefined) return null;
  const { name, ...rest } = bolt;
  void name;
  return rest;
}

const fullInputs = (doc: CadDocument, analysisCase: AnalysisCase): Record<string, unknown> => ({
  ...meshInputs(doc, analysisCase),
  type: analysisCase.type,
  solver: analysisCase.solver,
  modes: analysisCase.modes ?? null,
  ...(analysisCase.frequencyRangeHz !== undefined ? { frequencyRangeHz: analysisCase.frequencyRangeHz } : {}),
  ...(analysisCase.preloadLoadCase !== undefined ? { preloadLoadCase: analysisCase.preloadLoadCase } : {}),
  // the rotor id is provenance (where axis and point were read from): it never changes the solution
  ...(analysisCase.spinSweep !== undefined
    ? {
        spinSweep: {
          axis: analysisCase.spinSweep.axis,
          point: analysisCase.spinSweep.point,
          rpm: analysisCase.spinSweep.rpm,
          ...(analysisCase.spinSweep.gyroscopic === true ? { gyroscopic: true } : {}),
        },
      }
    : {}),
  factors: analysisCase.factors,
  materials: materialsUsed(doc, analysisCase),
  constraints: analysisCase.constraintOrder.map((id) => analysisCase.constraints[id]),
  loads: analysisCase.loadOrder.map((id) => analysisCase.loads[id]),
  probes: analysisCase.probes,
  thermal: withoutDispositions(analysisCase.thermal),
  thermomech:
    analysisCase.thermomech === undefined
      ? null
      : { ...analysisCase.thermomech, thermal: withoutDispositions(analysisCase.thermomech.thermal) },
  sourceResultsHash: sourceResultsHash(doc, analysisCase),
  ...(analysisCase.nonlinear !== undefined ? { nonlinear: withoutNames(analysisCase.nonlinear) } : {}),
  ...(analysisCase.creep !== undefined ? { creep: analysisCase.creep } : {}),
  ...(analysisCase.am !== undefined ? { am: analysisCase.am } : {}),
  ...(analysisCase.contact !== undefined
    ? {
        contact: {
          formulation: analysisCase.contact.formulation,
          pairs: analysisCase.contact.pairOrder.map((id) => {
            // the name is presentation and noSlipRequired a check judgement (like penetrationTolerance): neither changes the solution
            const { name, noSlipRequired, ...rest } = analysisCase.contact?.pairs[id] ?? { name: '' };
            void name;
            void noSlipRequired;
            return rest;
          }),
        },
      }
    : {}),
  ...(analysisCase.pretension !== undefined
    ? { pretension: analysisCase.pretension.order.map((id) => withoutBoltName(analysisCase.pretension?.bolts[id])) }
    : {}),
  ...laminateInputs(doc, analysisCase),
  ...(analysisCase.printed !== undefined
    ? { printed: analysisCase.printed, printedCoupons: measuredCouponRecords(doc, analysisCase.printed) }
    : {}),
  ...(analysisCase.dynamics !== undefined ? { dynamics: analysisCase.dynamics, spectrum: baseSpectrum(doc, analysisCase) } : {}),
});

/** PHY-09: the spectrum a random case is driven by (its levels change the post-processed results, TR-DYN-70). */
function baseSpectrum(doc: CadDocument, analysisCase: AnalysisCase): unknown {
  const name = analysisCase.dynamics?.base?.spectrum;
  const spectra = doc.analysis?.vibration?.spectra;
  return name === undefined || spectra === undefined || !Object.hasOwn(spectra, name) ? null : spectra[name];
}

/**
 * Hash of what an artifact depends on. `mesh`: part geometry + idealization, mesh controls and the targets (a mesh holds their node/face
 * sets). `full`: also type, solver, factors, constraints, loads, probes, thermal, thermo-mechanical and nonlinear set-ups (only when present: a linear case hashes as before), the materials of the parts
 * (physical part only: density, property / material models, constitutive sets; and the material id of each part) and the document length unit and, for a thermal-result field, the results hash of the source case. Names of the case, results
 * and mesh summaries are never part of it.
 * @failure unknown analysisId -> '' (never equal to an artifact's inputHash, so it reads as stale)
 */
export function analysisInputHash(doc: CadDocument, analysisId: string, scope: 'mesh' | 'full'): string {
  const analysisCase = caseOf(doc, analysisId);
  if (analysisCase === undefined) return '';
  return sha256Hex(canonicalJson({ scope, ...(scope === 'mesh' ? meshInputs(doc, analysisCase) : fullInputs(doc, analysisCase)) }));
}
