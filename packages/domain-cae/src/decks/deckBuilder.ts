/** INP assembly (05 §5.6, FE_PIPELINE_DESIGN §5; modal `*FREQUENCY`, buckling `*BUCKLE`): model block + materials + sections + the steps of the analysis type. */

import type { FeArtifactPort, FeMeshArtifact } from '@core/model/analysis';
import { EXPORT_REMEDIATION, exportGate } from '@core/model/exportGate';
import type { CadDocument } from '@core/model/types';
import { artifactHash } from '../shared/artifactHash';
import { analysisInputHash } from '../hash/inputHash';
import { bindingMarker } from '../results/inputBinding';
import { ALL_ELEMENTS, ALL_NODES, buildDeckContext, isDeckRefusal, type DeckContext, type DeckRefusal, type DeckSections } from './context';
import type { MaterialCardWriter } from './constitutive';
import { appendAll } from '@lib/appendAll';
import { commentText, idLines, linesText, row, textLines } from './format';
import { bucklingSteps, modalStep } from './eigen';
import { spinSweepSteps } from './spinSweep';
import { mechanicalMaterialLines, staticStep } from './mechanical';
import { printedMaterialLines } from '../flightLoads/print/deck';
import { inertialUnsupported } from '../flightLoads/inertialSupport';
import { nonlinearSteps } from '../nonlinear/deck';
import { imperfectNodes } from '../nonlinear/imperfectionDeck';
import { creepSteps } from '../creep/deck';
import { amSections, amSteps } from '../process/deck';
import { buildPartsOf } from '../process/layers';
import { pretensionPlan } from '../contact/pretensionDeck';
import { deckElementType, isCompositePart, planarSectionCards } from '../shell/shellDeck';
import { PLANAR_TYPES } from '../shell/shellResults';
import { isDynamicType } from '../dynamics/quantities';

/** The discipline functions of the thermal and thermo-mechanical lanes (FE_PIPELINE_DESIGN §5 table). */
export interface DisciplineTable {
  /** Constitutive-set cards (plastic / hyperelastic / creep); absent or null result = the elastic / thermal cards below. */
  readonly materialCardWriter?: MaterialCardWriter;
  readonly heat: {
    readonly materialCards: (ctx: DeckContext, entityId: string) => DeckSections;
    readonly sections: (ctx: DeckContext) => DeckSections;
  };
  readonly thermomech: {
    readonly materialCards: (ctx: DeckContext, entityId: string) => DeckSections;
    readonly sections: (ctx: DeckContext) => DeckSections;
  };
  /** `*ORIENTATION` block + name for a part's material axes (thermo-mechanical orthotropic CTE), null when the part needs none. */
  readonly orientation?: (ctx: DeckContext, entityId: string) => { readonly name: string; readonly text: string } | DeckRefusal | null;
  readonly coupled: {
    readonly materialCards: (ctx: DeckContext, entityId: string) => DeckSections;
    readonly sections: (ctx: DeckContext) => DeckSections;
  };
  /** PHY-09 frequency_response / random_response. */
  readonly dynamics: {
    readonly materialCards: (ctx: DeckContext, entityId: string) => DeckSections;
    readonly sections: (ctx: DeckContext) => DeckSections;
  };
}

export type InpResult = { readonly text: string } | DeckRefusal;

const refuse = (code: string, message: string, ids: readonly string[] = []): DeckRefusal => ({ code, message, ids });

/** Sets are matched case-insensitively by CalculiX: two sources that sanitise to the same name would silently merge. */
function nameCollision(ctx: DeckContext): DeckRefusal | null {
  const groups: {
    readonly kind: string;
    readonly sources: readonly string[];
    readonly name: (source: string) => string;
    readonly reserved: string;
  }[] = [
    { kind: 'element set', sources: [...new Set(ctx.mesh.blocks.map((block) => block.entityId))], name: ctx.elset, reserved: ALL_ELEMENTS },
    { kind: 'node set', sources: Object.keys(ctx.mesh.nodeSets), name: ctx.nset, reserved: ALL_NODES },
  ];
  for (const { kind, sources, name, reserved } of groups) {
    const owners = new Map<string, string>([[reserved, reserved]]);
    for (const source of sources) {
      const upper = name(source).toUpperCase();
      const other = owners.get(upper);
      if (other !== undefined)
        return refuse('FEA_DECK_NAME_COLLISION', `${kind} names of '${other}' and '${source}' are both ${upper} after sanitising`, [
          source,
        ]);
      owners.set(upper, source);
    }
  }
  return null;
}

const SOLID_TETS: ReadonlySet<string> = new Set(['C3D4', 'C3D10']);
/** Static, modal and buckling decks also write shells and plane-stress elements (M6), the nonlinear one plane-stress / plane-strain (PHY-16 M3); the thermal lanes stay solid-only. */
const INP_ELEMENTS: ReadonlySet<string> = new Set([...SOLID_TETS, ...PLANAR_TYPES, 'B31', 'B32']);
/** The nonlinear lane writes solids and plane-stress / plane-strain parts, never shells (PHY-16 M3). */
const NONLINEAR_ELEMENTS: ReadonlySet<string> = new Set([...SOLID_TETS, ...[...PLANAR_TYPES].filter((type) => type.startsWith('CP'))]);
const STRUCTURAL_2D: ReadonlySet<string> = new Set(['static', 'modal', 'buckling', 'nonlinear_static']);

/** Refusals shared by every deck writer (export gate, stale mesh, units, parts, materials, name collisions, constraints); `writable` = element types the writer handles. */
export function precheck(
  doc: CadDocument,
  analysisId: string,
  mesh: FeMeshArtifact,
  ctx: DeckContext,
  writable: ReadonlySet<string> = SOLID_TETS,
): DeckRefusal | null {
  const { analysis } = ctx;
  const gate = exportGate(doc, 'deck');
  if (gate.controlled)
    return refuse(
      'MAT_EXPORT_CONTROLLED',
      `the document uses ${gate.marking.regime}-marked material(s) ${gate.ids.join(', ')}; no deck was written (${EXPORT_REMEDIATION.MAT_EXPORT_CONTROLLED})`,
      gate.ids,
    );
  if (mesh.kind !== 'fe_mesh') return refuse('FEA_ARTIFACT_NOT_FOUND', 'the mesh artifact is not an fe_mesh', [analysisId]);
  if (mesh.inputHash !== analysisInputHash(doc, analysisId, 'mesh'))
    return refuse('FEA_MESH_STALE', `the mesh was built for other inputs than the current analysis '${analysisId}'`, [analysisId]);
  if (mesh.unitSystem !== analysis.unitSystem)
    return refuse('FEA_UNITS_MISMATCH', `mesh unit system ${mesh.unitSystem} differs from the analysis ${analysis.unitSystem}`, [
      analysisId,
    ]);
  const blockEntities = new Set<string>();
  for (const block of mesh.blocks) {
    if (!writable.has(block.type))
      return refuse(
        'FEA_PART_INVALID',
        `element type ${block.type} of '${block.entityId}' is not written (${[...writable].join(', ')} only)`,
        [block.entityId],
      );
    if (!Object.hasOwn(analysis.parts, block.entityId))
      return refuse('FEA_PART_INVALID', `the mesh has elements of '${block.entityId}', which is not a part of the analysis`, [
        block.entityId,
      ]);
    const kind = analysis.parts[block.entityId]?.kind;
    const expected =
      kind === 'shell' ? 'S' : kind === 'beam' ? 'B' : kind === 'plane_stress' ? 'CPS' : kind === 'plane_strain' ? 'CPE' : 'C3D';
    if (!block.type.startsWith(expected) || (expected === 'S' && block.type.startsWith('C')))
      return refuse(
        'FEA_PART_INVALID',
        `element type ${block.type} does not fit the ${kind ?? 'solid'} idealization of '${block.entityId}'`,
        [block.entityId],
      );
    blockEntities.add(block.entityId);
  }
  for (const entityId of Object.keys(analysis.parts)) {
    if (!blockEntities.has(entityId)) return refuse('FEA_PART_INVALID', `part '${entityId}' has no elements in the mesh`, [entityId]);
    if (isCompositePart(ctx, entityId)) continue;
    const material = ctx.materialOf(entityId);
    if (material === null) return refuse('FEA_MATERIAL_MISSING', `part '${entityId}' has no material`, [entityId]);
    if (material.record?.unresolved !== undefined)
      return refuse(
        'MAT_LIBRARY_UNRESOLVED',
        `part '${entityId}': material '${material.name}' comes from private library '${material.record.libraryRef?.libraryId ?? '?'}', not resolved on this machine (${material.record.unresolved.reason}); run resolve_material_libraries`,
        [entityId, material.record.id],
      );
  }
  const collision = nameCollision(ctx);
  if (collision !== null) return collision;
  const structural = analysis.type !== 'heat_steady' && analysis.type !== 'heat_transient' && analysis.type !== 'modal';
  if (structural && analysis.constraintOrder.length === 0)
    return refuse('FEA_NO_CONSTRAINTS', `analysis '${analysisId}' has no constraint: the stiffness matrix would be singular`, [analysisId]);
  return null;
}

/** Nodes (the mesh nodes, or the imperfect ones of a nonlinear case), elements, the all-element set and the target node sets. */
function modelBlock(ctx: DeckContext, nodes: FeMeshArtifact['nodes']): string[] {
  const { mesh } = ctx;
  const plan = pretensionPlan(ctx);
  const bolts = 'code' in plan ? null : plan;
  const lines = [`*NODE, NSET=${ALL_NODES}`, ...nodes.map(([id, x, y, z]) => row(id, x, y, z))];
  // a duplicate sits where its original does (the imperfect position in a nonlinear case with an imperfection)
  const at = new Map(nodes.map(([id, x, y, z]) => [id, [x, y, z] as const]));
  const originals = new Map(bolts?.bolts.flatMap((planned) => [...planned.duplicates].map(([node, copy]) => [copy, node] as const)) ?? []);
  const duplicateRows = (bolts?.duplicateNodes ?? []).map(
    ([copy, x, y, z]) => [copy, ...(at.get(originals.get(copy) ?? copy) ?? [x, y, z])] as const,
  );
  if (duplicateRows.length > 0) {
    lines.push('*NODE');
    appendAll(
      lines,
      duplicateRows.map((node) => row(...node)),
    );
  }
  for (const block of mesh.blocks) {
    lines.push(`*ELEMENT, TYPE=${deckElementType(ctx, block.type, block.entityId)}, ELSET=${ctx.elset(block.entityId)}`);
    appendAll(
      lines,
      block.elements.map((element) => row(...(bolts === null ? element : bolts.substitute(element)))),
    );
  }
  const elsets = [...new Set(mesh.blocks.map((block) => ctx.elset(block.entityId)))];
  lines.push(`*ELSET, ELSET=${ALL_ELEMENTS}`);
  for (let i = 0; i < elsets.length; i += 8) lines.push(elsets.slice(i, i + 8).join(', '));
  for (const key of Object.keys(mesh.nodeSets).sort()) {
    const ids = mesh.nodeSets[key] ?? [];
    if (ids.length > 0) {
      lines.push(`*NSET, NSET=${ctx.nset(key)}`);
      appendAll(lines, idLines(ids));
    }
  }
  return lines;
}

/** One material block per distinct material name (first owner part), appended to `lines`; the first refusal, or null. */
function materialBlocks(ctx: DeckContext, disciplines: DisciplineTable, heat: boolean, lines: string[]): DeckRefusal | null {
  const { analysis } = ctx;
  const materialOwners = new Map<string, string>();
  for (const entityId of Object.keys(analysis.parts))
    if (!isCompositePart(ctx, entityId) && !materialOwners.has(ctx.materialName(entityId)))
      materialOwners.set(ctx.materialName(entityId), entityId);
  for (const [name, entityId] of materialOwners) {
    const constitutive = heat ? null : (disciplines.materialCardWriter?.(ctx, entityId) ?? null);
    if (constitutive !== null && 'code' in constitutive) return constitutive;
    if (constitutive !== null && Object.hasOwn(analysis.printed ?? {}, entityId))
      return refuse(
        'FLL_PRINT_CONSTITUTIVE',
        `part '${entityId}' is printed (orthotropic elastic) and its material has a plastic / hyperelastic / creep set: the two cannot be combined`,
        [entityId],
      );
    const cards = heat
      ? [disciplines.heat.materialCards(ctx, entityId)]
      : [
          ...(constitutive === null ? [printedMaterialLines(ctx, entityId) ?? mechanicalMaterialLines(ctx, entityId)] : []),
          ...(analysis.type === 'thermo_static' ? [disciplines.thermomech.materialCards(ctx, entityId)] : []),
          ...(analysis.type === 'coupled_temperature_displacement' ? [disciplines.coupled.materialCards(ctx, entityId)] : []),
          ...(isDynamicType(analysis.type) ? [disciplines.dynamics.materialCards(ctx, entityId)] : []),
        ];
    lines.push(`** material ${name} = '${commentText(ctx.materialId(entityId) ?? '', 80)}'`);
    if (constitutive === null) lines.push(`*MATERIAL, NAME=${name}`);
    else appendAll(lines, [...constitutive.comments, ...constitutive.lines]);
    for (const card of cards) {
      if (isDeckRefusal(card)) return card;
      appendAll(lines, textLines(card.text));
    }
  }
  return null;
}

/** `*ORIENTATION` blocks of the parts that need one, appended to `lines`; entity id -> orientation name, or the first refusal. */
function orientationBlocks(ctx: DeckContext, disciplines: DisciplineTable, lines: string[]): Map<string, string> | DeckRefusal {
  const orientations = new Map<string, string>();
  for (const entityId of Object.keys(ctx.analysis.parts)) {
    const block = disciplines.orientation?.(ctx, entityId) ?? null;
    if (block === null) continue;
    if ('code' in block) return block;
    appendAll(lines, textLines(block.text));
    orientations.set(entityId, block.name);
  }
  return orientations;
}

/** Section cards of every part (am_build_distortion: one per layer for the build parts), appended to `lines`; the first refusal, or null. */
function sectionBlocks(ctx: DeckContext, orientations: ReadonlyMap<string, string>, lines: string[]): DeckRefusal | null {
  const { analysis } = ctx;
  // am_build_distortion: the build parts get one section per layer from `amSections`
  const built = new Set(analysis.type === 'am_build_distortion' && analysis.am !== undefined ? buildPartsOf(analysis, analysis.am) : []);
  for (const entityId of Object.keys(analysis.parts)) {
    if (built.has(entityId)) continue;
    const planar = planarSectionCards(ctx, entityId);
    if (planar !== null) {
      if (isDeckRefusal(planar)) return planar;
      appendAll(lines, textLines(planar.text));
      continue;
    }
    const orientation = orientations.get(entityId);
    lines.push(
      `*SOLID SECTION, ELSET=${ctx.elset(entityId)}, MATERIAL=${ctx.materialName(entityId)}${orientation === undefined ? '' : `, ORIENTATION=${orientation}`}`,
    );
  }
  if (analysis.type === 'am_build_distortion') {
    const layers = amSections(ctx);
    if (isDeckRefusal(layers)) return layers;
    appendAll(
      lines,
      layers.text.split('\n').filter((line) => line !== ''),
    );
  }
  return null;
}

/** The step block of the analysis type. */
function stepsOf(ctx: DeckContext, disciplines: DisciplineTable, heat: boolean): DeckSections {
  const { analysis } = ctx;
  return heat
    ? disciplines.heat.sections(ctx)
    : isDynamicType(analysis.type)
      ? disciplines.dynamics.sections(ctx)
      : analysis.type === 'static'
        ? staticStep(ctx)
        : analysis.type === 'nonlinear_static'
          ? nonlinearSteps(ctx)
          : analysis.type === 'creep'
            ? creepSteps(ctx)
            : analysis.type === 'am_build_distortion'
              ? amSteps(ctx)
              : analysis.type === 'modal'
                ? analysis.spinSweep === undefined
                  ? modalStep(ctx)
                  : spinSweepSteps(ctx)
                : analysis.type === 'buckling'
                  ? bucklingSteps(ctx)
                  : analysis.type === 'coupled_temperature_displacement'
                    ? disciplines.coupled.sections(ctx)
                    : disciplines.thermomech.sections(ctx);
}

/**
 * Deterministic CalculiX deck of `analysisId` over `mesh`, with the discipline functions in `disciplines`.
 * @invariant byte-identical for identical inputs; header `** llull analysis <name> units <us> inputHash <h> meshHash <m>`
 * @failure the document uses ITAR / EAR material records -> MAT_EXPORT_CONTROLLED (a deck leaves the machine; no confirmation path here)
 * @failure unknown analysis / -> FEA_ANALYSIS_NOT_FOUND; mesh of other inputs -> FEA_MESH_STALE;
 *   part without elements or with non-tet elements -> FEA_PART_INVALID; no material -> FEA_MATERIAL_MISSING; static / thermo_static / coupled / buckling without a
 *   constraint -> FEA_NO_CONSTRAINTS; an inertial load in a non-static analysis -> FLL_INERTIAL_UNSUPPORTED; plus every refusal of the mechanical and discipline functions
 */
export function buildInp(
  doc: CadDocument,
  analysisId: string,
  mesh: FeMeshArtifact,
  artifacts: FeArtifactPort | null,
  disciplines: DisciplineTable,
): InpResult {
  const ctx = buildDeckContext(doc, analysisId, mesh, artifacts);
  if (ctx === null) return refuse('FEA_ANALYSIS_NOT_FOUND', `no analysis '${analysisId}'`, [analysisId]);
  const problem = precheck(
    doc,
    analysisId,
    mesh,
    ctx,
    ctx.analysis.type === 'nonlinear_static' ? NONLINEAR_ELEMENTS : STRUCTURAL_2D.has(ctx.analysis.type) ? INP_ELEMENTS : SOLID_TETS,
  );
  if (problem !== null) return problem;
  const inertial = inertialUnsupported(ctx.analysis);
  if (inertial !== null) return inertial;
  const { analysis } = ctx;
  const heat = analysis.type === 'heat_steady' || analysis.type === 'heat_transient';
  const geometry = analysis.type === 'nonlinear_static' ? imperfectNodes(ctx) : { nodes: mesh.nodes, comments: [] };
  if ('code' in geometry) return geometry;
  const lines = [
    `** llull analysis ${commentText(analysis.name)} units ${analysis.unitSystem} inputHash ${analysisInputHash(doc, analysisId, 'full')} meshHash ${artifactHash(mesh)}`,
    '*HEADING',
    bindingMarker(analysisInputHash(doc, analysisId, 'full')),
    ...geometry.comments,
    ...modelBlock(ctx, geometry.nodes),
  ];
  const materials = materialBlocks(ctx, disciplines, heat, lines);
  if (materials !== null) return materials;
  const orientations = orientationBlocks(ctx, disciplines, lines);
  if (!(orientations instanceof Map)) return orientations;
  const sections = sectionBlocks(ctx, orientations, lines);
  if (sections !== null) return sections;
  const steps = stepsOf(ctx, disciplines, heat);
  if (isDeckRefusal(steps)) return steps;
  return { text: `${linesText(lines)}${steps.text === '' || steps.text.endsWith('\n') ? steps.text : `${steps.text}\n`}` };
}
