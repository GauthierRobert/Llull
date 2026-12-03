/**
 * One valid seed document per plugin that owns a document slice (tests/unit/contract/pluginSliceFuzz.test.ts). A new plugin with a
 * `document` extension MUST add its row here: the fuzz test fails naming a plugin without one. Seeds are built through real commands (golden /
 * oracle plans and unit fixtures).
 */

import { type CadDocument, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { setSignaturePort } from '@core/commands/signaturePort';
import type { ExecutionContext } from '@core/commands/types';
import { scene as interferenceScene } from '../unit/systems/interference/fixtures';
import { cableParams as electricalCableParams, portRunDoc as electricalPortRunDoc } from '../unit/systems/electrical/fixtures';
import { drawingsDoc } from '../unit/systems/drawings/seedDocs';
import { coordinatesDoc, spacesDoc } from '../unit/systems/spaces/seedDocs';
import { constructionSeedDocument } from '../unit/systems/construction/fixtures';
import { fireproofingDoc, steelConnectionsDoc } from '../unit/plant/structures/seedDocs';
import { penetrationsSeedDocument } from '../unit/systems/penetrations/fixtures';
import { GALV_SPEC, ahuDoc, mainDoc as hvacMainDoc, onlyRun as hvacOnlyRun } from '../unit/systems/hvac/fixtures';
import { assemblyDoc, foundedPumpDoc, placementDoc } from '../unit/plant/equipment/s3pFixtures';
import { HANGERS, supportScene } from '../unit/systems/supports/fixtures';
import { STRUT_CATALOG } from '../unit/systems/supports/trapezeFixtures';
import { TRAY_SPEC } from '../unit/systems/supports/ductTrayFixtures';
import { FEED_PUMP, runSteps } from '../unit/plant/pid/authoringFixtures';
import { runPlan } from '../golden/runPlan';
import { plans, type GoldenAction } from '../golden/plans';
import { plmPlans } from '../golden/plmPlans';
import { implicitPlans } from '../golden/implicitPlans';
import { blindRunSteps } from '../golden/pipingPlansBlind';
import { cappedRunSteps } from '../golden/pipingPlansCap';
import { routedPumpToVessel, routedPumpToVesselWithTee, rteJson } from '../unit/plant/piping/rteFixtures';
import { recordedModel } from '../unit/plant/stress/m3Fixtures';
import { scene as nozzleScene } from '../unit/plant/stress/nozzleFixtures';
import { addEquipment, assignPump, libraryDocument } from '../unit/plant/data/dataFixtures';
import { fixturePcf } from '../unit/plant/fabrication/fabricationFixtures';
import { caseParams } from '../unit/aero/cfd/fixtures';
import { recordedGridStudy } from '../unit/aero/cfd/studyFixtures';
import { docWith, sampleCatalogFile } from '../unit/aero/fasteners/fixtures';
import type { SliceMutation } from './sliceMutations';
import { bracket, RULE } from '../unit/aero/sheetmetal/helpers';
import { durabilityRetardationDoc } from '../unit/cae/fracture/support';
import { mbbModel } from '../unit/cae/topology/support';
import { contextOf, meshStudyModel } from '../unit/cae/topology/meshSupport';
import { blocks, must, pairParams } from '../unit/cae/contact/support';
import { creepCube, holdFrd, solveCube } from '../unit/cae/creep/support';
import { amBar } from '../unit/cae/process/support';
import { barModel } from '../unit/cae/explicit/support';
import { barDocument, lineLoadedBar } from '../unit/cae/beamFixtures';
import { dropVehicle, levelDrop } from '../unit/cae/explicit/dropCaseFixture';
import { implicitAnalysis } from '../unit/cae/fieldMeshFixtures';
import { BAR_PRINT, measuredPrintedBar, printedBar, recordCoupon } from '../unit/cae/printFixtures';
import { dtStudyBar, orderStudyBar, recordKind } from '../unit/cae/vnv/kindFixtures';
import { recordedStudy, studyBar } from '../unit/cae/vnv/studyFixtures';
import { fixturePort, KEY_A } from '../unit/scan/fixturePort';
import { vibroacousticsDocument } from '../unit/vibroacoustics/seed';
import { missionDocument } from '../unit/environment/fixtures';
import { corrosionDocument } from '../unit/corrosion/seed';
import { electroOpticalDocument } from '../unit/electroOptical/seed';
import { quadDrone, rotorParams } from '../unit/flight/flightFixture';
import { rMinusS } from '../unit/cae/reliability/support';
import { signingContext } from './signedPlantDoc';
import { acceptancePayload } from '@cae/reliability/acceptance';
import type { HumanSignaturePort } from '@core/model/analysis';
import { SOURCE_TEXT, imperfectBar } from '../unit/cae/nonlinear/imperfectionFixtures';
import { rotatedBar } from '../unit/cae/nonlinear/rotationFixture';
import {
  bemNozzles,
  bemParams,
  pumpParams,
  separatorNozzles,
  separatorParams,
  tankParams,
} from '../unit/plant/equipment/equipmentFixtures';

/** A command run on the loaded document: `params` may depend on the document (a missing id is a refusal, never a finding). */
interface SeedCommand {
  readonly name: string;
  readonly params: (doc: CadDocument) => Record<string, unknown>;
}

export interface PluginSliceSeed {
  /** Dotted top-level paths of the slice the plugin owns (mutations are drawn inside them). */
  readonly roots: readonly string[];
  /** A document holding a populated, valid slice. */
  readonly build: () => CadDocument;
  /** Context for the post-load commands (kernel-free: a command that needs one is refused, which is fine). */
  readonly ctx?: () => ExecutionContext | undefined;
  /** A cheap read-only command of the plugin (absent when the plugin has none). */
  readonly query?: SeedCommand;
  /** A command of the plugin that changes the document (absent when the plugin has none). */
  readonly mutate?: SeedCommand;
  /** Targeted mutations run on top of the sampled ones (a field relation the random draw rarely hits). */
  readonly extraMutations?: readonly SliceMutation[];
  /** Also run the boundary edits (every number to 1e-9 and 1e12, every string to an unknown value) of the slice. */
  readonly boundary?: boolean;
}

/** The explicit bar case plus a thin plate meshed as shells, a bar -> plate contact, a shell-part history (fibre extremes) and a contact history. */
function shellContactHistories(doc: CadDocument, bar: ReturnType<typeof barModel>): CadDocument {
  const common = { analysisId: bar.analysisId };
  const plate = must(doc, 'add_box', { size: [50, 50, 2], position: [-20, -20, -10], anchor: 'min' });
  const plateId = plate.affected[0] ?? '';
  let next = must(plate.doc, 'assign_material', { materialName: 'steel_like', entityIds: [plateId] }).doc;
  next = must(next, 'set_part_idealization', { ...common, entityId: plateId }).doc;
  const contact = must(next, 'add_contact', { ...common, name: 'impact', kind: 'nodes_to_surface', a: [bar.barId], b: [plateId] });
  next = must(contact.doc, 'set_explicit_shell', { ...common, entityId: plateId, shell: true }).doc;
  next = must(next, 'add_time_history', {
    ...common,
    name: 'plate',
    kind: 'part',
    partId: plateId,
    quantities: ['von_mises_max', 'bending_moment_max'],
  }).doc;
  return must(next, 'add_time_history', {
    ...common,
    name: 'impact_force',
    kind: 'contact',
    contactId: contact.affected[1] ?? '',
    quantities: ['normal_force', 'energy'],
  }).doc;
}

/** A radialStair winder whose stored inputs are edited relative to its plates (a count that leaves no straight tread for the second flight). */
function hvacSharesMutation(variant: string, edit: (shares: Record<string, unknown>) => Record<string, unknown>): SliceMutation {
  return {
    kind: 'dangling-reference',
    path: 'systems.hvac.requirements.<id>.shares',
    label: `targeted:${variant} @ systems.hvac.requirements.<id>.shares`,
    apply: (raw) => {
      const copy = structuredClone(raw);
      const hvac = ((copy['systems'] as Record<string, unknown> | undefined)?.['hvac'] ?? {}) as {
        requirements?: Record<string, Record<string, unknown>>;
      };
      for (const requirement of Object.values(hvac.requirements ?? {}))
        requirement['shares'] = edit((requirement['shares'] ?? {}) as Record<string, unknown>);
      return copy;
    },
  };
}

/** Clones the first fireproofing record under a new key (and id) with the same host: a double self-weight the loader must refuse. */
const fireproofingCloneMutation: SliceMutation = {
  kind: 'duplicate-id',
  path: 'plant.fireproofing.records.<clone>',
  label: 'targeted:clones a record under a new key with the same hostId @ plant.fireproofing.records',
  apply: (raw) => {
    const copy = structuredClone(raw);
    const slice = ((copy['plant'] as Record<string, unknown> | undefined)?.['fireproofing'] ?? {}) as {
      records?: Record<string, Record<string, unknown>>;
      order?: string[];
    };
    const [first] = Object.values(slice.records ?? {});
    if (first !== undefined && slice.records !== undefined && slice.order !== undefined) {
      slice.records['fp-clone'] = { ...first, id: 'fp-clone' };
      slice.order.push('fp-clone');
    }
    return copy;
  },
};
/** A mutation of the placement slice of the seed: `edit` receives its constraints (a deep copy). */
function placementMutation(
  variant: string,
  edit: (constraints: Record<string, Record<string, unknown>>, order: string[]) => void,
): SliceMutation {
  return {
    kind: 'dangling-reference',
    path: 'systems.placement.constraints',
    label: `targeted:${variant} @ systems.placement.constraints`,
    apply: (raw) => {
      const copy = structuredClone(raw);
      const slice = (copy['systems'] as Record<string, Record<string, unknown>> | undefined)?.['placement'];
      if (slice !== undefined) edit(slice['constraints'] as Record<string, Record<string, unknown>>, slice['constraintOrder'] as string[]);
      return copy;
    },
  };
}

/** Deletes the spec-pinning marker while a draft newer than the approved revision exists: the legacy slice must load (with its warning) and answer every command. */
const legacyPinningMutation: SliceMutation = {
  kind: 'duplicate-id',
  path: 'plant.piping.specPinning',
  label: 'targeted:deletes the spec-pinning marker of a slice with a newer draft @ plant.piping.specPinning',
  apply: (raw) => {
    const copy = structuredClone(raw);
    const piping = (copy['plant'] as Record<string, unknown> | undefined)?.['piping'] as Record<string, unknown> | undefined;
    if (piping !== undefined) delete piping['specPinning'];
    return copy;
  },
};

/** Adds an unknown key to an insulation exclusion rule of a line: the loader must refuse it. */
const insulationRuleKeyMutation: SliceMutation = {
  kind: 'duplicate-id',
  path: 'plant.piping.lines.<line>.insulation.exclusions',
  label: 'targeted:adds an unknown key to an insulation exclusion rule @ plant.piping.lines.insulation.exclusions',
  apply: (raw) => {
    const copy = structuredClone(raw);
    const lines = (((copy['plant'] as Record<string, unknown> | undefined)?.['piping'] as Record<string, unknown> | undefined)?.['lines'] ??
      {}) as Record<string, Record<string, unknown>>;
    for (const line of Object.values(lines)) {
      const rules = (line['insulation'] as Record<string, unknown> | undefined)?.['exclusions'] as Record<string, unknown>[] | undefined;
      if (rules?.[0] !== undefined) rules[0]['surprise'] = true;
    }
    return copy;
  },
};

/** Shrinks the curve radius of the first trench below its top half-width: the excavation would fold, the loader must refuse it. */
const trenchRadiusMutation: SliceMutation = {
  kind: 'duplicate-id',
  path: 'civil.objects.<trench>.radii',
  label: 'targeted:shrinks a trench curve radius below the top half-width @ civil.objects.radii',
  apply: (raw) => {
    const copy = structuredClone(raw);
    const objects = ((copy['civil'] as Record<string, unknown> | undefined)?.['objects'] ?? {}) as Record<string, Record<string, unknown>>;
    for (const object of Object.values(objects)) if (object['category'] === 'trench') object['radii'] = [0.001];
    return copy;
  },
};

function winderInputsMutation(
  variant: string,
  edit: (winder: Record<string, unknown>, plates: number) => Record<string, unknown>,
): SliceMutation {
  return {
    kind: 'type-number',
    path: 'building.elements.<winder>.winder',
    label: `targeted:${variant} @ building.elements.<winder>.winder`,
    apply: (raw) => {
      const copy = structuredClone(raw);
      const elements = ((copy['building'] as Record<string, unknown> | undefined)?.['elements'] ?? {}) as Record<
        string,
        Record<string, unknown>
      >;
      for (const element of Object.values(elements)) {
        const winder = element['winder'] as Record<string, unknown> | undefined;
        if (element['category'] === 'radialStair' && winder !== undefined)
          element['winder'] = edit(winder, (element['plates'] as unknown[]).length);
      }
      return copy;
    },
  };
}

/** PRB-DIM-CAP: `count` copies of the first random variable (`R0`, `R1`, …), optionally named by the order and used by every limit state. */
function reliabilityDimensionMutation(
  variant: string,
  count: number,
  edit: { order: 'duplicate' | 'distinct' | 'unchanged'; used: boolean },
): SliceMutation {
  return {
    kind: 'long-array',
    path: 'probabilistic.variableOrder',
    label: `targeted:${variant} @ probabilistic.variableOrder`,
    apply: (raw) => {
      const copy = structuredClone(raw);
      const slice = copy['probabilistic'] as {
        variables: Record<string, Record<string, unknown>>;
        variableOrder: string[];
        limitStates: Record<string, Record<string, unknown>>;
      };
      const [first] = slice.variableOrder;
      const template = first === undefined ? undefined : slice.variables[first];
      if (first === undefined || template === undefined) return copy;
      const names = Array.from({ length: count }, (_, i) => `R${i}`);
      if (edit.order === 'duplicate') slice.variableOrder = Array.from({ length: count }, () => first);
      else {
        for (const name of names) slice.variables[name] = { ...template, name, id: `rv-fuzz.${name}` };
        if (edit.order === 'distinct') slice.variableOrder = [...slice.variableOrder, ...names];
      }
      if (edit.used)
        for (const limitState of Object.values(slice.limitStates))
          limitState['expression'] = `${String(limitState['expression'])} + 0 * (${names.join(' + ')})`;
      return copy;
    },
  };
}

/** PRB-DIM-CAP: every limit-state expression padded past MAX_EXPRESSION_LENGTH (each evaluation parses it). */
const longLimitStateMutation: SliceMutation = {
  kind: 'long-string',
  path: 'probabilistic.limitStates.<name>.expression',
  label: 'targeted:expression x 20000 chars @ probabilistic.limitStates.<name>.expression',
  apply: (raw) => {
    const copy = structuredClone(raw);
    const slice = copy['probabilistic'] as { limitStates: Record<string, Record<string, unknown>> };
    for (const limitState of Object.values(slice.limitStates))
      limitState['expression'] = `${String(limitState['expression'])}${' + 0'.repeat(5_000)}`;
    return copy;
  },
};

/** PRB-DIM-CAP: the first limit state copied 1 500 times (check_probabilistic without a name runs FORM on every one). */
const manyLimitStatesMutation: SliceMutation = {
  kind: 'long-array',
  path: 'probabilistic.limitStateOrder',
  label: 'targeted:limit states x1500 @ probabilistic.limitStateOrder',
  apply: (raw) => {
    const copy = structuredClone(raw);
    const slice = copy['probabilistic'] as { limitStates: Record<string, Record<string, unknown>>; limitStateOrder: string[] };
    const [first] = slice.limitStateOrder;
    const template = first === undefined ? undefined : slice.limitStates[first];
    if (first === undefined || template === undefined) return copy;
    for (let i = 0; i < 1_500; i++) {
      const name = `g${i}`;
      slice.limitStates[name] = { ...template, name, id: `ls-fuzz.${i}` };
      slice.limitStateOrder.push(name);
    }
    return copy;
  },
};

const constant = (params: Record<string, unknown>) => (): Record<string, unknown> => params;
const first = (record: object | undefined): string => Object.keys(record ?? {})[0] ?? 'missing';

function planDocument(actions: readonly GoldenAction[] | undefined, name: string): CadDocument {
  if (actions === undefined) throw new Error(`pluginSliceSeeds: no plan '${name}'`);
  const outcome = runPlan([...actions]);
  if (outcome.failedSteps.length > 0) throw new Error(`pluginSliceSeeds: plan '${name}' failed: ${outcome.failedSteps.join(' | ')}`);
  return outcome.document;
}

/** The implicit plan plus a sheet with a surface_uv gyroid and a strut lattice on it, so the mutations reach the cell maps. */
function implicitDocument(): CadDocument {
  const run = (doc: CadDocument, name: string, params: Record<string, unknown>): { document: CadDocument; id: string } => {
    const result = execute(doc, name, params);
    if (result.error !== undefined) throw new Error(`pluginSliceSeeds: ${name} refused: ${result.summary}`);
    return { document: result.document, id: result.affected[0] ?? '' };
  };
  const base = planDocument(implicitPlans['implicit_shell_gyroid_block'], 'implicit_shell_gyroid_block');
  const sheet = run(base, 'create_nurbs_surface', {
    degreeU: 1,
    degreeV: 1,
    poles: [
      [
        [0, 0, 0],
        [0, 20, 0],
      ],
      [
        [20, 0, 0],
        [20, 20, 0],
      ],
    ],
  });
  const map = { kind: 'surface_uv', sheetId: sheet.id, cellsU: 4, cellsV: 4, depth: 5, layers: 1 };
  const tpms = run(sheet.document, 'add_tpms_lattice', {
    kind: 'gyroid',
    form: 'sheet',
    thickness: 0.3,
    normalize: 'none',
    cellSize: 5,
    map,
  });
  return run(tpms.document, 'add_strut_lattice', { cell: 'cubic', cellSize: 5, radius: 0.4, map }).document;
}

/** The house template plus a vessel with a circular platform, a deck platform with railing and a braced pipe rack (06 STA M6 / M7 assemblies: parts with assemblyId, host links). */
function buildingWithPlatforms(): CadDocument {
  const house = planDocument(plans['building_house_template'], 'building_house_template');
  const scale = house.units === 'm' ? 0.001 : 1;
  const mm = (value: number): number => value * scale;
  const run = (doc: CadDocument, name: string, params: Record<string, unknown>): { document: CadDocument } => {
    const result = execute(doc, name, params);
    if (result.error !== undefined) throw new Error('pluginSliceSeeds: ' + name + ' refused: ' + result.summary);
    return result;
  };
  const vessel = run(house, 'add_equipment', {
    name: 'Column',
    location: [mm(40000), 0],
    size: [mm(2000), mm(2000), mm(8000)],
    shape: 'vertical_vessel',
  });
  const ring = run(vessel.document, 'add_circular_access_platform', {
    equipmentId: 'equipment-1',
    elevation: mm(3000),
    width: mm(800),
    railing: {},
  });
  const deck = run(ring.document, 'add_access_platform', {
    bounds: [
      [mm(50000), 0],
      [mm(53000), mm(2000)],
    ],
    gratingType: '19-W-4 1-1/4x3/16',
    bearingBarDirection: [1, 0],
    railing: {},
  });
  const rack = run(deck.document, 'add_pipe_rack', {
    origin: [mm(60000), 0],
    direction: [1, 0],
    length: mm(6000),
    bentSpacing: mm(3000),
    width: mm(3000),
    tiers: [mm(2500)],
    columnProfile: 'HEB200',
    tierBeamProfile: 'IPE200',
    bracingBays: [1],
    bracingProfile: 'L100x10',
  });
  const winder = run(rack.document, 'add_winder_stair', {
    start: [mm(30000), mm(-8000), 0],
    rise: mm(3000),
    riserMax: mm(180),
    going: mm(280),
    straightTreads: 3,
    winders: 3,
    turn: 'left',
  });
  return run(winder.document, 'add_spiral_stair', {
    start: [mm(36000), mm(-8000), 0],
    rise: mm(3000),
    riserMax: mm(180),
    outerRadius: mm(900),
    treadAngle: Math.PI / 8,
    turn: 'left',
    columnProfile: 'CHS168.3x6.3',
  }).document;
}

/** Element ids of the two HEB300 columns the audit seed stands on a combined footing (the last two steel columns of the building). */
function footingColumns(doc: CadDocument): string[] {
  const columns = Object.values(doc.building?.elements ?? {}).filter(
    (element) => element.category === 'member' && element.role === 'column' && element.profile === 'HEB300',
  );
  return columns.slice(-2).map((element) => element.id);
}

/** The platform building plus parametric equipment (06 EQP): a vessel, a heat exchanger, a storage tank and a pump with their nozzles and design data. */
function buildingWithEquipment(): CadDocument {
  const run = (doc: CadDocument, name: string, params: object): CadDocument => {
    const result = execute(doc, name, params);
    if (result.error !== undefined || result.rejected) throw new Error('pluginSliceSeeds: ' + name + ' refused: ' + result.summary);
    return result.document;
  };
  const withNozzles = (doc: CadDocument, tag: string, nozzles: readonly object[]): CadDocument =>
    nozzles.reduce<CadDocument>((next, nozzle) => run(next, 'add_nozzle', { equipment: tag, ...nozzle }), doc);
  let doc = run(buildingWithPlatforms(), 'add_vessel', { ...separatorParams, location: [0, 20000] });
  doc = withNozzles(doc, 'V-101', [
    ...separatorNozzles,
    {
      mark: 'P1',
      service: 'padded drain',
      dn: 100,
      rating: 'CL150',
      facing: 'RF',
      location: { on: 'shell', elevation: 800, orientationDeg: 90 },
      projection: 1000,
      pad: { outsideDiameter: 300, thickness: 12 },
    },
  ]);
  doc = run(doc, 'add_heat_exchanger', { ...bemParams, location: [15000, 20000] });
  doc = withNozzles(doc, 'E-301', bemNozzles);
  const lugs = {
    type: 'lugs',
    count: 4,
    lugHeight: 300,
    lugWidth: 200,
    lugProjection: 150,
    lugThickness: 20,
    lugBasePlateThickness: 25,
    lugBoltHoleDiameter: 30,
    lugElevation: 1000,
    baseElevation: 2000,
  };
  doc = run(doc, 'add_vessel', { ...separatorParams, tag: 'V-102', location: [0, 30000], support: lugs });
  doc = run(doc, 'add_heat_exchanger', {
    ...bemParams,
    tag: 'E-302',
    temaType: 'AKU',
    location: [15000, 30000],
    rearChannel: undefined,
    support: undefined,
    kettle: {
      enlargedInsideDiameter: 900,
      enlargedLength: 2000,
      transitionLength: 300,
      weirHeight: 500,
      weirStation: 400,
      weirThickness: 12,
    },
  });
  doc = run(doc, 'add_storage_tank', { ...tankParams, location: [60000, 30000] });
  doc = run(doc, 'add_pump', { ...pumpParams, location: [30000, 20000] });
  // S3P audit: cardinal / mirrored member, combined footing with plinth and grout, layered and boundary slabs, justified wall
  doc = run(doc, 'add_steel_member', {
    profile: 'UPN200',
    start: [80000, 5000, 3000],
    end: [86000, 5000, 3000],
    cardinalPoint: 4,
    mirror: true,
  });
  doc = run(doc, 'add_steel_member', { profile: 'HEB300', role: 'column', start: [80000, 0, 0], end: [80000, 0, 3000], cardinalPoint: 1 });
  doc = run(doc, 'add_steel_member', { profile: 'HEB300', role: 'column', start: [83000, 0, 0], end: [83000, 0, 3000] });
  doc = run(doc, 'add_footing', { columnIds: footingColumns(doc), plinthHeight: 200, grout: 25 });
  doc = run(doc, 'add_slab', {
    boundary: [
      [90000, 0],
      [95000, 0],
      [95000, 4000],
      [90000, 4000],
    ],
    slabType: 'composite floor',
    layers: [
      { material: 'screed', thickness: 60, function: 'screed' },
      { material: 'concrete', thickness: 200, function: 'structure' },
    ],
  });
  doc = run(doc, 'add_slab_by_boundary', {
    edges: [
      { kind: 'line', start: [90000, 10000], end: [95000, 10000] },
      { kind: 'line', start: [95000, 10000], end: [95000, 14000] },
      { kind: 'line', start: [95000, 14000], end: [90000, 14000], offset: 100 },
      { kind: 'line', start: [90000, 14000], end: [90000, 10000] },
    ],
  });
  doc = run(doc, 'draw_walls', {
    points: [
      [100000, 0],
      [106000, 0],
    ],
    justification: 'left',
    verticalReference: 'top',
    thickness: 200,
  });
  doc = run(doc, 'draw_walls', {
    points: [
      [100000, 5000],
      [106000, 5000],
    ],
    tiltDegrees: 15,
    thickness: 200,
  });
  const tilted = Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'wall' && element.tilt !== undefined);
  if (tilted !== undefined)
    doc = run(doc, 'set_wall_layers', {
      wallIds: [tilted.id],
      layers: [
        { material: 'concrete', thickness: 250 },
        { material: 'render', thickness: 20, function: 'finish' },
      ],
    });
  return run(doc, 'set_element_appearance', { categories: ['member', 'equipment'], appearance: 'painted', color: '#c9a227' });
}

/** Pump-to-vessel plus a capped run and a blind-flanged line with a flanged joint and an instrument, plus a run that continues from the open end of another (a `runEnd` ref: a capped end must never be one). */
function pipingSeedDocument(): CadDocument {
  const base = planDocument([...(plans['piping_pump_to_vessel'] as GoldenAction[]), ...cappedRunSteps, ...blindRunSteps], 'piping seed');
  const piping = base.plant?.piping;
  const capped = piping?.runOrder.at(-1);
  const line = capped === undefined ? undefined : piping?.runs[capped]?.lineId;
  if (piping === undefined || capped === undefined || line === undefined) return base;
  const open = execute(base, 'route_pipe', {
    lineId: line,
    from: { point: [3000, 0, 0], direction: [1, 0, 0] },
    legs: [{ direction: '+X', length: 500 }],
  });
  const openRun = open.affected[0];
  if (openRun === undefined) throw new Error(`pluginSliceSeeds: piping seed route refused: ${open.summary}`);
  const next = execute(open.document, 'route_pipe', {
    lineId: line,
    from: { portId: `${openRun}:end` },
    legs: [{ direction: '+X', length: 400 }],
  });
  if (next.rejected === true) throw new Error(`pluginSliceSeeds: piping seed continuation refused: ${next.summary}`);
  const header = piping.runOrder[0];
  const headerLine = header === undefined ? undefined : piping.runs[header]?.lineId;
  if (header === undefined || headerLine === undefined) return next.document;
  const tapped = execute(next.document, 'add_pipe_tap', {
    on: { runPart: { partId: `${header}/pipe-2` } },
    dn: 20,
    purpose: 'drain',
    endType: 'SW',
  });
  if (tapped.rejected === true) throw new Error(`pluginSliceSeeds: piping seed tap refused: ${tapped.summary}`);
  const mitred = execute(tapped.document, 'route_pipe', {
    lineId: headerLine,
    from: { point: [9000, 0, 0], direction: [1, 0, 0] },
    legs: [
      { direction: '+X', length: 3000 },
      { direction: '+Y', length: 3000 },
    ],
    turn: 'mitre',
    mitreJoints: 3,
    radiusMm: 300,
  });
  if (mitred.rejected === true) throw new Error(`pluginSliceSeeds: piping seed mitre refused: ${mitred.summary}`);
  const insulated = execute(mitred.document, 'update_pipeline', {
    lineId: headerLine,
    insulation: { code: 'H', thickness: 40, exclusions: [{ class: 'valve', thicknessMm: 0 }] },
  });
  if (insulated.rejected === true) throw new Error(`pluginSliceSeeds: piping seed insulation refused: ${insulated.summary}`);
  const machines = execute(insulated.document, 'set_bending_machines', {
    machines: [{ id: 'M1', minRadiusD: 3, maxDn: 100, gripLengthMm: 50 }],
  });
  if (machines.rejected === true) throw new Error(`pluginSliceSeeds: piping seed machines refused: ${machines.summary}`);
  // a second spec revision (a draft after an approved r1), the line and a spec-break run pinned to it explicitly: the fuzz reaches line.specRevision, run.spec and run.specRevision
  const specId = piping.lines[headerLine]?.spec ?? '';
  const approved = execute(
    machines.document,
    'approve_pipe_spec',
    { specId, at: '2026-12-03T09:00:00Z', confirmation: { nonce: 'seed' } },
    signingContext,
  );
  if (approved.rejected === true) throw new Error(`pluginSliceSeeds: piping seed approval refused: ${approved.summary}`);
  const drafted = execute(approved.document, 'edit_pipe_spec', {
    specId,
    ops: [{ op: 'updateComponent', id: 'P-BW', changes: { schedule: '80' } }],
  });
  if (drafted.rejected === true) throw new Error(`pluginSliceSeeds: piping seed edit refused: ${drafted.summary}`);
  const pinned = execute(drafted.document, 'update_lines_to_spec', { lineIds: [headerLine], revision: 2 });
  if (pinned.rejected === true) throw new Error(`pluginSliceSeeds: piping seed line pin refused: ${pinned.summary}`);
  const broken = execute(pinned.document, 'set_run_spec', { runId: openRun, spec: specId, revision: 2 });
  if (broken.rejected === true) throw new Error(`pluginSliceSeeds: piping seed spec break refused: ${broken.summary}`);
  return broken.document;
}

/** The civil golden plan, then the terrain tint and a site ground elevation (the civil document extension's reconcile re-derives the tint). */
function civilTintedDocument(): CadDocument {
  const steps: GoldenAction[] = [
    ...(plans['civil_site_terrain_road_drainage'] ?? []),
    { command: 'set_civil_display', params: { terrainTint: 'dem2' } },
    {
      command: 'set_site_context',
      params: { latitudeDeg: 48, longitudeDeg: 2, dateTime: '2026-06-21T12:00:00+02:00', groundElevation: 101 },
    },
  ];
  const tinted = planDocument(steps, 'civil_site_terrain_road_drainage_tinted');
  const trench = execute(tinted, 'add_trench', {
    points: [
      [0, 0],
      [30, 0],
      [30, 30],
    ],
    radii: [5],
    section: { type: 'trapezoidal', bottomWidth: 0.6, sideSlope: 0.5 },
    startInvert: 98,
    endInvert: 97.5,
    groundElevation: 100,
    carrier: { width: 0.3, height: 0.2 },
    bedding: 0.1,
    surround: 0.05,
    minCover: 0.6,
  });
  if (trench.rejected === true) throw new Error(`pluginSliceSeeds: civil seed trench refused: ${trench.summary}`);
  return trench.document;
}

const planOf = (table: Record<string, GoldenAction[]>, name: string) => (): CadDocument => planDocument(table[name], name);

/** The golden PLM plan needs a signature port that accepts a confirmation naming its signer (as tests/golden/golden.test.ts does). */
function plmDocument(): CadDocument {
  setSignaturePort({
    verify: (c) =>
      typeof c === 'object' && c !== null && 'as' in c ? { signer: String((c as { as: unknown }).as), signatureId: 'seed' } : null,
  });
  try {
    return planDocument(plmPlans['plm_release_eco'], 'plm_release_eco');
  } finally {
    setSignaturePort(null);
  }
}

const RELIABILITY_SECRET = 'fuzz-prb';
const reliabilityPort: HumanSignaturePort = {
  verify: (given, payload) =>
    typeof given === 'object' &&
    given !== null &&
    Reflect.get(given, 'secret') === RELIABILITY_SECRET &&
    Reflect.get(given, 'payload') === payload
      ? { signer: 'fuzz', signatureId: 'sig-fuzz' }
      : null,
  spend: () => true,
};
const reliabilityContext = (): ExecutionContext => ({ ...defaultContext(), humanSignature: reliabilityPort });

/** PHY-18 PRB-b: R - S with a signed acceptance of an importance-sampling + SORM study (the stored `study` carries every option). */
function reliabilityAccepted(): CadDocument {
  const doc: CadDocument = { ...rMinusS(), uid: '9'.repeat(32) };
  const options = { limitState: 'g', methods: ['sorm', 'is'], seed: 5, samples: 200, maxIterations: 60, tolerance: 1e-7 };
  const study = execute(doc, 'run_reliability_study', options).data as Record<string, unknown>;
  const resultHash = String(study['resultHash']);
  const payload = acceptancePayload('g', resultHash, 5, 200, 'fuzz seed', doc.uid ?? '');
  const confirmation = { secret: RELIABILITY_SECRET, payload };
  const accepted = execute(
    doc,
    'accept_reliability_result',
    { ...options, resultHash, justification: 'fuzz seed', confirmation },
    reliabilityContext(),
  );
  if (accepted.error !== undefined) throw new Error(`reliability seed: ${accepted.summary}`);
  return accepted.document;
}

const scanContext = (): ExecutionContext => ({ ...defaultContext(), pointClouds: fixturePort([{ key: KEY_A, points: [[0, 0, 0]] }]) });

function scanDocument(): CadDocument {
  const ctx = scanContext();
  const attached = execute({ ...createEmptyDocument(), units: 'm' }, 'attach_point_cloud', { assetKey: KEY_A }, ctx);
  return execute(attached.document, 'set_scan_crop', { name: 'crop', min: [-1, -1, -1], max: [1, 1, 1] }, ctx).document;
}

/** The scan document with a valid acceptance ledger entry per act and one bound to another document uid. */
function scanWithLedger(): CadDocument {
  const doc = scanDocument();
  const entry = {
    act: 'accept_registration' as const,
    targetId: 'reg-1.1',
    payload: 'a'.repeat(64),
    signer: 's',
    signatureId: 'id',
    signature: { alg: 'Ed25519', keyId: 'k-1', publicKey: 'a'.repeat(64), signature: 'b'.repeat(128), nonce: 'n-1' },
    documentUid: doc.uid ?? '',
  };
  const acceptanceLedger = [
    entry,
    { ...entry, act: 'accept_asbuilt_extraction' as const, targetId: 'ext-1.1' },
    { ...entry, documentUid: 'e'.repeat(32) },
  ];
  return { ...doc, scan: { ...(doc.scan as NonNullable<CadDocument['scan']>), acceptanceLedger } };
}

let gridStudySeed: ReturnType<typeof recordedGridStudy> | undefined;
const gridStudyFixture = (): ReturnType<typeof recordedGridStudy> => (gridStudySeed ??= recordedGridStudy());

/** The 05 bar with a verified convergence study (PHY-00 VNV-M3): the cae slice with its studies, behind an in-memory artifact port. */
let lsqSeed: ReturnType<typeof studyBar> | undefined;
const lsqFixture = (): ReturnType<typeof studyBar> => (lsqSeed ??= studyBar({ cells: [8, 4, 2, 1] }));
let dtSeed: ReturnType<typeof dtStudyBar> | undefined;
const dtFixture = (): ReturnType<typeof dtStudyBar> => (dtSeed ??= dtStudyBar());
let orderSeed: ReturnType<typeof orderStudyBar> | undefined;
const orderFixture = (): ReturnType<typeof orderStudyBar> => (orderSeed ??= orderStudyBar());
let studySeed: ReturnType<typeof studyBar> | undefined;
const studyFixture = (): ReturnType<typeof studyBar> => (studySeed ??= studyBar());

const analysisId = (doc: CadDocument): string => doc.analysis?.caseOrder[0] ?? 'missing';
/** PHY-06: two stacked cubes with a surface_to_surface pair (friction, activeSteps) and a torque-preloaded bolt section in a nonlinear_static case. */
function contactDocument(): CadDocument {
  const b = blocks({ holdUpper: true });
  const paired = must(
    b.doc,
    'add_contact_pair',
    pairParams(b, { friction: { mu: 0.2 }, activeSteps: [b.stepId], adjust: { kind: 'clearance', value: 0.01 } }),
  ).doc;
  return must(paired, 'add_bolt_pretension', {
    analysisId: b.analysisId,
    name: 'm1',
    entityId: b.lower,
    section: { point: [0.5, 0.5, 0.5], normal: [0, 0, 1] },
    preload: { kind: 'torque', torque: 5, diameter: 0.5, nutFactor: 0.2, nutFactorSource: 'synthetic seed' },
    preloadStepId: b.stepId,
    lockAfter: false,
  }).doc;
}

/** PHY-05 NLS-M3: the nonlinear bar (first case) with a buckling-mode imperfection pinned to the solved buckling case. */
let imperfectSeed: { doc: CadDocument; ctx: ExecutionContext } | undefined;
function imperfectFixture(): { doc: CadDocument; ctx: ExecutionContext } {
  if (imperfectSeed !== undefined) return imperfectSeed;
  const bar = imperfectBar();
  const added = execute(bar.doc, 'add_imperfection', {
    analysisId: bar.analysisId,
    fromAnalysisId: bar.bucklingId,
    modes: [{ mode: 1, amplitude: 0.5 }],
    amplitudeSource: SOURCE_TEXT,
  });
  if (added.error !== undefined) throw new Error(added.summary);
  imperfectSeed = { doc: added.document, ctx: bar.ctx };
  return imperfectSeed;
}
const studyId = (doc: CadDocument): string => doc.analysis?.cases[analysisId(doc)]?.topologyOrder?.[0] ?? 'missing';

/** `doc` with a valid human-act ledger entry and a copy bound to another document uid, in both ledgers, plus the matching fit dispositions. */
function withLedgers(doc: CadDocument): CadDocument {
  // the shape a real key produces: the exception kind carries a signer-chosen nonce, the payload kind (fit, margin) none
  const keyed = { alg: 'Ed25519', keyId: 'k-1', publicKey: 'a'.repeat(64), signature: 'b'.repeat(128) };
  const signature = { ...keyed, nonce: 'n-1' };
  const exception = {
    analysisId: analysisId(doc),
    studyId: 'cs-1.1',
    code: 'VNV_NOT_ASYMPTOTIC',
    justification: 'j',
    signer: 's',
    signatureId: 'id',
    signature,
    levelHashes: ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)],
    documentUid: doc.uid ?? '',
  };
  const fit = {
    decision: 'accepted',
    justification: 'j',
    inputsHash: 'h',
    signer: 's',
    signatureId: 'id',
    signature: keyed,
    documentUid: doc.uid ?? '',
  };
  const margin = {
    act: 'dispose_margin',
    analysisId: analysisId(doc),
    rowKey: 'k1',
    decision: 'accepted',
    justification: 'j',
    resultsHash: 'a'.repeat(64),
    signer: 's',
    signatureId: 'id',
    signature: keyed,
    documentUid: doc.uid ?? '',
  };
  const analysis = {
    ...doc.analysis,
    // SIG-REPLAY: one entry of each ledger is stamped with the step that recorded it, one is legacy (no stepKey)
    exceptionLedger: [
      { ...exception, stepKey: '7' },
      { ...exception, documentUid: 'e'.repeat(32) },
    ],
    fitDispositions: { 'row 1': fit },
    fitLedger: [
      { ...fit, rowKey: 'row 1', stepKey: '7' },
      { ...fit, rowKey: 'row 1', documentUid: 'e'.repeat(32) },
    ],
    dispositionLedger: [
      { ...margin, stepKey: '7' },
      { ...margin, act: 'dispose_thermal_limit', rowKey: 'lim-1:max' },
      { ...margin, documentUid: 'e'.repeat(32) },
    ],
  };
  return { ...doc, analysis } as CadDocument;
}

/** A trapeze carrying a modelled duct and a ladder tray (S3P-HSP-05), added to the pipe scene. */
function ductTrayTrapeze(doc: CadDocument): CadDocument {
  let next = execute(doc, 'import_hvac_spec', { spec: GALV_SPEC }).document;
  next = execute(next, 'route_duct', {
    systemId: 'SA-1',
    specId: GALV_SPEC.id,
    shape: 'rect',
    size: { widthMm: 400, depthMm: 300 },
    from: { point: [0, 6000, 3000], direction: [1, 0, 0] },
    legs: [{ direction: '+X', length: 4000 }],
  }).document;
  next = execute(next, 'import_containment_spec', { spec: TRAY_SPEC }).document;
  next = execute(next, 'route_containment', {
    specId: TRAY_SPEC.id,
    type: 'ladder',
    widthMm: 300,
    segregation: 'lv_power',
    from: { point: [0, 6600, 3000], direction: [1, 0, 0] },
    legs: [{ direction: '+X', length: 4000 }],
  }).document;
  const [ductId] = Object.keys(next.systems?.hvac?.runs ?? {});
  const [trayId] = Object.keys(next.systems?.electrical?.runs ?? {});
  return execute(next, 'place_trapeze', {
    strut: 'P1000',
    spanMm: 900,
    firstOffsetMm: 200,
    services: [
      { kind: 'duct', runId: ductId, alongMm: 2000, loadN: 100 },
      { kind: 'tray', runId: trayId, alongMm: 2000, loadN: 100 },
    ],
    reference: { kind: 'elevation', elevationMm: 5000 },
  }).document;
}

export const SLICE_SEEDS: Readonly<Record<string, PluginSliceSeed>> = {
  'physics-environment': {
    roots: ['spaceEnvironment'],
    build: missionDocument,
    query: { name: 'check_space_environment', params: constant({ profile: 'nasa_gsfc_screening' }) },
    mutate: { name: 'set_mission_environment', params: constant({ aoFluence: { value: 2e21, unit: 'atoms/cm^2', source: 'fuzz' } }) },
  },
  'physics-electro-optical': {
    roots: ['electroOptical'],
    build: electroOpticalDocument,
    query: { name: 'check_bonding', params: constant({}) },
    mutate: { name: 'delete_bond_path', params: (doc) => ({ pathId: first(doc.electroOptical?.bondPaths) }) },
  },
  'physics-corrosion': {
    roots: ['corrosion'],
    build: corrosionDocument,
    query: { name: 'check_material_compatibility', params: constant({}) },
    mutate: { name: 'set_service_environment', params: constant({ scheme: 'anodic_index', environment: 'harsh' }) },
  },
  'physics-vibroacoustics': {
    // reviews listed again so the 36 sampled cases reach the signed review (the 27-band spectrum otherwise dominates the pool)
    roots: ['vibroacoustics', 'vibroacoustics.reviews'],
    build: vibroacousticsDocument,
    query: { name: 'acoustic_spectrum_report', params: constant({ spectrum: 'flat130' }) },
    mutate: { name: 'convert_acoustic_spectrum', params: constant({ spectrum: 'flat130', to: 'octave', name: 'fuzz_octave' }) },
  },
  building: {
    roots: ['building'],
    extraMutations: [winderInputsMutation('winders = plates.length', (winder, plates) => ({ ...winder, winders: plates }))],
    build: buildingWithEquipment,
    query: { name: 'describe_building', params: constant({}) },
    mutate: { name: 'add_level', params: constant({ name: 'Fuzz level', elevation: 90000, height: 3000 }) },
  },
  civil: {
    roots: ['civil'],
    extraMutations: [trenchRadiusMutation],
    build: civilTintedDocument,
    query: { name: 'describe_civil', params: constant({}) },
    mutate: { name: 'set_coordinate_system', params: constant({ name: 'Fuzz CRS' }) },
  },
  piping: {
    roots: ['plant.piping'],
    extraMutations: [insulationRuleKeyMutation, legacyPinningMutation],
    build: pipingSeedDocument,
    query: { name: 'piping_takeoff', params: constant({}) },
    mutate: { name: 'set_piping_settings', params: constant({ lineNumberTemplate: '{dn}-{fluid}-{seq}-{class}' }) },
  },
  'piping-catalog': {
    roots: ['plant.catalog', 'plant.spec'],
    build: planOf(plans, 'piping_pump_to_vessel'),
    query: { name: 'list_piping_catalogs', params: constant({}) },
    mutate: { name: 'import_piping_catalog', params: constant({ catalog: rteJson('catalog_stub_cs150.json') }) },
  },
  pipeStress: {
    roots: ['plant.stress'],
    build: () => recordedModel().doc,
    query: { name: 'check_pipe_stress', params: (doc) => ({ modelId: first(doc.plant?.stress?.models) }) },
    mutate: { name: 'update_stress_model', params: (doc) => ({ modelId: first(doc.plant?.stress?.models), name: 'Fuzz' }) },
  },
  // a nozzle limit (with frameX) and the hot modulus on a recorded model
  'pipeStress#nozzle': {
    roots: ['plant.stress'],
    build: () => {
      const s = nozzleScene(true, true);
      return execute(s.doc, 'set_nozzle_load_limit', {
        modelId: s.id,
        portId: 'P-101:N2',
        holderId: s.restraintId,
        frameX: [1, 1, 0],
        standard: 'user',
        userLimits: { source: 'seed', resultantForce: 1e9 },
      }).document;
    },
    query: { name: 'check_nozzle_loads', params: (doc) => ({ modelId: first(doc.plant?.stress?.models) }) },
    mutate: { name: 'update_stress_model', params: (doc) => ({ modelId: first(doc.plant?.stress?.models), name: 'Fuzz' }) },
  },
  'plant-data': {
    roots: ['plant.data'],
    build: () => {
      const equipment = addEquipment(libraryDocument(), { name: 'Seed pump', location: [0, 0] });
      const pumped = assignPump(equipment.doc, equipment.id);
      let doc = execute(pumped.doc, 'define_object_filter', {
        id: 'seed-tags',
        name: 'Tagged',
        kind: 'simple',
        conditions: [{ field: 'tag', op: 'exists' }],
      }).document;
      doc = execute(doc, 'define_object_filter', {
        id: 'seed-not',
        name: 'Untagged',
        kind: 'compound',
        operator: 'not',
        filterIds: ['seed-tags'],
      }).document;
      doc = execute(doc, 'define_object_filter', {
        id: 'seed-ask',
        name: 'Class asked',
        kind: 'asking',
        asks: [{ param: 'className', field: 'class', op: 'eq' }],
      }).document;
      doc = execute(doc, 'define_select_set', { id: 'seed-fixed', name: 'Fixed', objects: [pumped.objectId] }).document;
      return execute(doc, 'define_select_set', { id: 'seed-set', name: 'Live', filter: 'seed-ask', args: { className: 'Equipment' } })
        .document;
    },
    query: { name: 'plant_data_table', params: constant({}) },
    mutate: { name: 'define_plant_hierarchy', params: constant({ nodes: [{ code: 'FZ', kind: 'site', name: 'Fuzz site' }] }) },
  },
  's3d-interop': {
    roots: ['plant.s3d'],
    build: () => {
      const profiled = execute({ ...createEmptyDocument(), units: 'mm' }, 'set_s3d_profile', {}).document;
      return execute(profiled, 'import_s3d_mapping', {
        table: 'section',
        format: 'csv',
        mode: 'apply',
        content: 'llullSection,s3dSection\nHEA200,HEA200\nIPE300,IPE300\n',
      }).document;
    },
    query: { name: 'check_s3d_export', params: constant({ routes: ['steel'] }) },
    mutate: { name: 'set_s3d_profile', params: constant({ profile: { naming: { maxNameLength: 24 } } }) },
  },
  coordination: {
    roots: ['systems.coordination'],
    build: () => {
      const approved = execute(routedPumpToVessel().doc, 'set_object_status', {
        objectIds: ['V-101'],
        state: 'approved',
        role: 'reviewer',
        reason: 'vessel GA issued',
      }).document;
      const owned = execute(approved, 'set_discipline_owner', { objectIds: ['P-101'], discipline: 'equipment' }).document;
      return execute(owned, 'set_active_discipline', { discipline: 'piping' }).document;
    },
    query: { name: 'check_integrity', params: constant({}) },
    mutate: { name: 'set_object_status', params: constant({ objectIds: ['P-101'], state: 'in_review', role: 'designer', reason: 'fuzz' }) },
  },
  interference: {
    roots: ['systems.interference'],
    build: () =>
      execute(
        execute(interferenceScene().doc, 'set_interference_aspects', { clearanceMm: { 'equipment/member': 100 } }).document,
        'run_interference_check',
        {},
      ).document,
    query: { name: 'todo_list', params: constant({ disciplines: ['interference'] }) },
    mutate: { name: 'set_interference_aspects', params: constant({ clearanceMm: { 'pipe/tray': 40 } }) },
  },
  electrical: {
    roots: ['systems.electrical'],
    build: () => {
      let doc = electricalPortRunDoc();
      doc = execute(doc, 'import_cable_list', { rows: [electricalCableParams('SEED-1', 20, 8)] }).document;
      doc = execute(doc, 'route_cables', { all: true }).document;
      doc = execute(doc, 'place_cable_markers', { all: true, intervalMm: 5000, atTrayEntries: true }).document;
      doc = execute(doc, 'import_instruments', {
        rows: [{ tag: 'PT-SEED', loop: 'L-1', equipment: 'PM-101', cable: 'SEED-1', side: 'to' }],
      }).document;
      doc = execute(doc, 'import_electrical_reference', { kind: 'cables', csv: 'tag,type\nSEED-1,XLPE\nGHOST-1,XLPE\n' }).document;
      doc = execute(doc, 'import_containment_spec', {
        spec: {
          id: 'SEED-BANK',
          types: ['duct_bank', 'reservation'],
          conduitSizes: [{ size: 'C100', innerDiameterMm: 100, outerDiameterMm: 110, bendRadiusMm: 600 }],
          ductBanks: [{ name: '2x2', rows: 2, columns: 2, conduitSize: 'C100', pitchMm: 200, coverMm: 75 }],
          horizontalBendRadiusMm: 600,
          verticalBendRadiusMm: 600,
          fillLimit: 0.4,
          fillLimitSource: 'seed',
          status: 'approved',
        },
      }).document;
      doc = execute(doc, 'route_containment', {
        specId: 'SEED-BANK',
        type: 'duct_bank',
        size: '2x2',
        segregation: 'lv_power',
        from: { point: [0, 30000, -1000] },
        legs: [{ direction: '+X', length: 8000 }],
      }).document;
      return execute(doc, 'reserve_cableway', {
        specId: 'SEED-BANK',
        widthMm: 600,
        heightMm: 200,
        segregation: 'control',
        from: [0, 40000, 4000],
        legs: [{ direction: '+X', length: 6000 }],
      }).document;
    },
    query: { name: 'check_electrical', params: constant({}) },
    mutate: { name: 'import_cable_list', params: constant({ rows: [electricalCableParams('FUZZ-1', 12, 6)] }) },
  },
  spaces: {
    roots: ['systems.spaces'],
    build: () => {
      const doc = execute(spacesDoc(), 'define_space_along_path', {
        name: 'SEED-PATH',
        kind: 'escape',
        polyline: [
          [0, 0],
          [4000, 0],
          [4000, 3000],
        ],
        width: 1000,
        zMin: 0,
        zMax: 2200,
      }).document;
      const selected = execute(doc, 'define_space_from_selection', {
        name: 'SEED-SEL',
        kind: 'maintenance',
        objectIds: ['P-201'],
        margin: 100,
      }).document;
      const dust = execute(selected, 'define_space', {
        name: 'SEED-DUST',
        kind: 'hazardous',
        box: { min: [20000, 0, 0], max: [22000, 2000, 2000] },
        hazard: { zone: 21, dustGroup: 'IIIB', maxSurfaceTempC: 135 },
      }).document;
      return execute(dust, 'set_ex_rating', {
        objectIds: ['V-201'],
        category: 2,
        gasGroup: 'IIB',
        tClass: 'T4',
        dustGroup: 'IIIC',
        maxSurfaceTempC: 100,
        protection: ['d', 'tb'],
      }).document;
    },
    query: { name: 'check_spaces', params: constant({}) },
    mutate: {
      name: 'define_space',
      params: constant({ name: 'FUZZ-SPACE', kind: 'zone', box: { min: [0, 0, 0], max: [1000, 1000, 1000] } }),
    },
  },
  naming: {
    roots: ['systems.naming'],
    build: () =>
      execute(createEmptyDocument(), 'define_tag_grammar', { class: 'duct', builtin: 'duct', values: { system: 'SA' } }).document,
    query: { name: 'parse_tag', params: constant({ tag: 'D-SA-001', grammar: 'duct' }) },
    mutate: { name: 'define_tag_grammar', params: constant({ class: 'support', builtin: 'support' }) },
  },
  copy: {
    roots: ['systems.copy'],
    // a linked skid (with its children) and a linked pump: the mutation edits a source, which re-synchronises the replicas
    build: () =>
      execute(assemblyDoc(), 'copy_objects_with_relationships', { objectIds: ['SK-1'], offset: [0, 50000, 0], linked: true }).document,
    query: { name: 'object_relationships', params: constant({ objectId: 'SK-1', depth: 2 }) },
    mutate: {
      name: 'add_nozzle',
      params: constant({
        equipment: 'SK-1',
        mark: 'N9',
        dn: 50,
        rating: 'CL150',
        location: { on: 'free', position: [500, 0, 400], direction: [1, 0, 0] },
        projection: 100,
      }),
    },
  },
  // the late half of the copy plugin (run and support links) shares the slice and its seed
  copyLinksLate: {
    roots: ['systems.copy'],
    // a linked tee scene (a header run with a branch, both linked): the mutation edits the source header, which re-synchronises the replica header and its branch
    build: () => {
      const tee = routedPumpToVesselWithTee();
      return execute(tee.doc, 'copy_objects_with_relationships', {
        objectIds: ['P-101', 'V-101', tee.line, tee.branchRunId],
        offset: [0, 8000, 0],
        linked: true,
      }).document;
    },
    query: { name: 'object_relationships', params: constant({ objectId: routedPumpToVesselWithTee().runId, depth: 2 }) },
    mutate: {
      name: 'edit_route',
      params: constant({ runId: routedPumpToVesselWithTee().runId, op: 'move_pi', index: 2, delta: [0, 0, 500] }),
    },
  },
  construction: {
    roots: ['systems.construction'],
    build: constructionSeedDocument,
    query: { name: 'work_package_report', params: constant({}) },
    mutate: { name: 'define_work_package', params: constant({ id: 'FUZZ-IWP', kind: 'iwp' }) },
  },
  fireproofing: {
    roots: ['plant.fireproofing'],
    extraMutations: [fireproofingCloneMutation],
    build: fireproofingDoc,
    query: { name: 'fireproofing_takeoff', params: constant({}) },
    mutate: { name: 'add_fireproofing', params: constant({ rule: { profileFamily: 'IPE' }, type: 'box', thicknessMm: 10 }) },
  },
  penetrations: {
    roots: ['systems.penetrations'],
    build: penetrationsSeedDocument,
    query: { name: 'check_penetrations', params: constant({}) },
    mutate: { name: 'request_provision', params: constant({ type: 'sleeve', clearanceMm: 10 }) },
  },
  steelConnections: {
    roots: ['plant.steelConnections'],
    build: steelConnectionsDoc,
    query: { name: 'steel_connection_takeoff', params: constant({}) },
    mutate: { name: 'add_assembly_connections', params: constant({ kind: 'fin_plate', toleranceMm: 400 }) },
  },
  drawings: {
    roots: ['systems.drawings'],
    build: drawingsDoc,
    query: { name: 'refresh_drawings', params: constant({}) },
    mutate: { name: 'define_label_rule', params: constant({ id: 'fuzz', template: '{tag} {name}' }) },
  },
  coordinates: {
    roots: ['systems.coordinates'],
    build: coordinatesDoc,
    query: { name: 'list_coordinate_systems', params: constant({}) },
    mutate: { name: 'define_coordinate_system', params: constant({ name: 'FUZZ-SYSTEM', origin: [0, 0, 0], rotationDegCcw: 15 }) },
  },
  servicePorts: {
    roots: ['systems.ports'],
    build: ahuDoc,
    query: {
      name: 'route_duct',
      params: constant({
        systemId: 'Q',
        specId: 'GALV-LP',
        shape: 'round',
        size: 'auto',
        from: { portId: 'AHU-101:SA1' },
        legs: [{ direction: '+X', length: 1000 }],
      }),
    },
    mutate: {
      name: 'add_equipment_port',
      params: constant({
        equipment: 'AHU-101',
        mark: 'FZ1',
        discipline: 'conduit',
        location: { position: [0, 0, 0], direction: [0, 0, 1] },
      }),
    },
  },
  'plant-equipment': {
    roots: ['building'],
    build: assemblyDoc,
    query: { name: 'equipment_ports', params: constant({}) },
    mutate: {
      name: 'add_air_cooler',
      params: constant({
        tag: 'FUZZ-E',
        location: [30000, 30000],
        bays: 1,
        tubeLengthMm: 6000,
        bundleWidthMm: 2000,
        fansPerBay: 2,
        fanDiameterMm: 2000,
        elevationMm: 3000,
        headers: { inletDn: 200, outletDn: 150 },
      }),
    },
  },
  equipmentPlacement: {
    roots: ['systems.placement'],
    extraMutations: [
      placementMutation('self reference', (constraints) => {
        const record = constraints['equipment-2'];
        if (record !== undefined) record['reference'] = { kind: 'equipment', equipmentId: 'equipment-2' };
      }),
      placementMutation('two-cycle', (constraints, order) => {
        constraints['equipment-1'] = {
          id: 'equipment-1',
          reference: { kind: 'equipment', equipmentId: 'equipment-2' },
          offsetMm: [1000, 0],
          alongPortMm: 0,
        };
        order.push('equipment-1');
      }),
    ],
    build: placementDoc,
    query: { name: 'equipment_ports', params: constant({}) },
    mutate: {
      name: 'place_equipment_relative',
      params: constant({ equipment: 'A-1', reference: { equipment: 'B-1' }, offsetMm: [-3000, 0] }),
    },
  },
  equipmentFoundations: {
    roots: ['systems.foundations'],
    build: foundedPumpDoc,
    query: { name: 'quantity_takeoff', params: constant({}) },
    mutate: { name: 'add_equipment_foundation', params: constant({ equipment: 'P-101', type: 'octagon', edgeMm: 100, heightMm: 500 }) },
  },
  materialHandling: {
    roots: ['systems.materialHandling'],
    boundary: true,
    build: () => {
      let doc = execute(createEmptyDocument(), 'set_units', { units: 'mm' }).document;
      doc = execute(doc, 'add_belt_conveyor', {
        start: [0, 0, 6000],
        sections: [{ kind: 'straight', lengthMm: 30000 }],
        beltWidthMm: 1000,
      }).document;
      doc = execute(doc, 'add_belt_conveyor', {
        start: [31900, -5000, 4000],
        headingDeg: 90,
        sections: [{ kind: 'straight', lengthMm: 20000 }],
        beltWidthMm: 1200,
        mark: 'CV-2',
      }).document;
      return execute(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } }).document;
    },
    query: { name: 'check_conveyor', params: constant({}) },
    mutate: { name: 'delete_conveyor', params: constant({ conveyor: 'CV-1', cascade: true }) },
  },
  hvac: {
    roots: ['systems.hvac'],
    build: () => {
      const covered = execute(ahuDoc(), 'import_hvac_spec', {
        spec: {
          ...GALV_SPEC,
          coverings: [
            { id: 'LINER', kind: 'lining', material: 'acoustic liner', thicknessMm: 25, roughnessMm: 1.5, source: 'seed' },
            { id: 'WOOL', kind: 'insulation', material: 'mineral wool', thicknessMm: 50, source: 'seed' },
          ],
        },
        replace: true,
      }).document;
      const zoned = execute(covered, 'define_space', {
        name: 'SEED-ZONE',
        kind: 'area',
        box: { min: [9000, 0, 0], max: [13000, 4000, 3000] },
      }).document;
      const zone = Object.keys(zoned.systems?.spaces?.spaces ?? {})[0] ?? 'space-1';
      const doc = hvacMainDoc({ diameterMm: 400 }, zoned);
      const main = hvacOnlyRun(doc).id;
      const ended = execute(doc, 'add_air_terminal', {
        runId: main,
        port: 'end',
        type: 'diffuser',
        designFlowM3s: 1,
        pressureDropPa: 20,
        spaceId: zone,
      }).document;
      const branched = execute(ended, 'route_duct', {
        systemId: 'SA-1',
        specId: 'GALV-LP',
        shape: 'round',
        size: { diameterMm: 250 },
        from: { run: main, atMm: 2000 },
        legs: [{ direction: '-Y', length: 2000 }],
        liningId: 'LINER',
        insulationId: 'WOOL',
      }).document;
      const branch = branched.systems?.hvac?.runOrder[1] ?? main;
      const terminated = execute(branched, 'add_air_terminal', {
        runId: branch,
        port: 'end',
        type: 'grille',
        designFlowM3s: 0.2,
        pressureDropPa: 10,
      }).document;
      const fanned = execute(terminated, 'insert_duct_component', {
        runId: main,
        at: { leg: 0, distance: 1000 },
        type: 'fan',
        fan: {
          curve: [
            { flowM3s: 0, pressurePa: 900 },
            { flowM3s: 1, pressurePa: 700 },
            { flowM3s: 2, pressurePa: 200 },
          ],
          efficiency: 0.6,
        },
      }).document;
      return execute(fanned, 'hvac_airflow_from_spaces', {
        basis: 'air_changes',
        spaces: ['SEED-ZONE'],
        ach: 6,
        systemId: 'SA-1',
        assign: true,
        shares: { [Object.keys(fanned.systems?.hvac?.terminals ?? {})[0] ?? 'none']: 3 },
      }).document;
    },
    extraMutations: [
      hvacSharesMutation('drops every key of shares', (shares) => ({
        ...shares,
        ...Object.fromEntries(Object.keys(shares).map((key) => [key, undefined])),
      })),
      hvacSharesMutation('adds a share of a terminal that does not serve the space', (shares) => ({ ...shares, ghost: 1e308 })),
      hvacSharesMutation('replaces shares by an empty object', () => ({})),
    ],
    query: { name: 'hvac_pressure_drop', params: constant({ systemId: 'SA-1' }) },
    mutate: { name: 'size_ducts', params: constant({ systemId: 'SA-1', method: 'equal_friction', targetPaPerM: 1 }) },
  },
  supports: {
    roots: ['systems.supports'],
    build: () => {
      const hung = execute(supportScene(), 'place_supports', HANGERS).document;
      const catalog = execute(hung, 'import_support_catalog', { catalog: STRUT_CATALOG }).document;
      const pipeTrapeze = execute(catalog, 'place_trapeze', {
        strut: 'P1000',
        spanMm: 500,
        services: [{ runId: Object.keys(hung.plant?.piping?.runs ?? {})[0], alongMm: 5600 }],
        reference: { kind: 'elevation', elevationMm: 5000 },
      }).document;
      const withTrapeze = ductTrayTrapeze(pipeTrapeze);
      const run = Object.keys(hung.plant?.piping?.runs ?? {})[0];
      const cantilever = execute(withTrapeze, 'place_designed_support', {
        runId: run,
        alongMm: 5600,
        frame: 'cantilever',
        section: 'P1000',
        armMm: 300,
        base: { kind: 'elevation', elevationMm: 0 },
      }).document;
      return execute(cantilever, 'place_designed_support', {
        runId: run,
        alongMm: 5600,
        frame: 'box_frame',
        section: 'P1000',
        widthMm: 1200,
        heightMm: 400,
        base: { kind: 'elevation', elevationMm: 0 },
      }).document;
    },
    query: { name: 'check_supports', params: constant({}) },
    mutate: {
      name: 'define_support_assembly',
      params: constant({
        id: 'FUZZ',
        slots: [
          { role: 'pipe', componentType: 'pipe_clamp' },
          { role: 'structure', componentType: 'beam_clamp' },
        ],
        restraint: 'rest',
      }),
    },
  },
  'piping-fabrication': {
    roots: ['plant.fabrication'],
    build: () => execute({ ...createEmptyDocument(), units: 'mm' }, 'import_pcf', { text: fixturePcf() }).document,
    query: { name: 'export_pcf', params: constant({}) },
    mutate: { name: 'import_pcf', params: constant({ text: fixturePcf(), lineIdOverride: 'FUZZ-1' }) },
  },
  pid: {
    roots: ['plant.pid'],
    build: () => runSteps(FEED_PUMP).doc,
    query: { name: 'pid_report', params: constant({ kind: 'connectivity' }) },
    mutate: { name: 'create_pid_sheet', params: constant({ number: 'PID-FUZZ' }) },
  },
  scan: {
    roots: ['scan'],
    build: scanDocument,
    ctx: scanContext,
    query: { name: 'check_point_clouds', params: constant({}) },
    mutate: { name: 'set_scan_crop', params: constant({ name: 'fuzz', min: [0, 0, 0], max: [1, 1, 1] }) },
  },
  // the acceptance ledger replays keep (accept_registration / accept_asbuilt_extraction)
  'scan#ledger': {
    roots: ['scan'],
    build: scanWithLedger,
    ctx: scanContext,
    query: { name: 'check_point_clouds', params: constant({}) },
    mutate: { name: 'set_scan_crop', params: constant({ name: 'fuzz', min: [0, 0, 0], max: [1, 1, 1] }) },
  },
  cfd: {
    roots: ['cfd'],
    build: () => gridStudyFixture().doc,
    ctx: () => gridStudyFixture().ctx,
    query: { name: 'check_cfd', params: constant({}) },
    mutate: { name: 'create_cfd_case', params: (doc) => caseParams(Object.keys(doc.entities).slice(0, 1), { id: 'fuzz' }) },
  },
  composites: {
    roots: ['composites'],
    build: planOf(plans, 'composites_flat_panel'),
    query: { name: 'check_laminate_rules', params: (doc) => ({ part: first(doc.composites?.parts) }) },
    mutate: { name: 'set_laminate_rules', params: (doc) => ({ part: first(doc.composites?.parts), symmetric: true }) },
  },
  fasteners: {
    roots: ['fasteners'],
    build: () => docWith(),
    query: { name: 'list_fastener_families', params: constant({}) },
    mutate: { name: 'import_fastener_catalog', params: constant({ catalog: sampleCatalogFile(), replace: true }) },
  },
  sheetmetal: {
    roots: ['sheetMetal'],
    build: () => bracket().doc,
    query: { name: 'check_sheet_metal', params: constant({}) },
    mutate: { name: 'create_sheet_metal_rule', params: constant({ ...RULE, name: 'fuzz rule', relief: { ...RULE.relief } }) },
  },
  surfacing: {
    roots: ['aero'],
    build: planOf(plans, 'aero_naca_trap_wing'),
    mutate: { name: 'airfoil_from_naca', params: constant({ designation: '0012' }) },
  },
  cae: {
    roots: ['analysis'],
    build: planOf(plans, 'fea_modal_cantilever'),
    mutate: { name: 'create_analysis', params: constant({ name: 'fuzz analysis', analysisType: 'static' }) },
  },
  // 14 FLL-D25: a modal case with a spin sweep; the targeted edits break its speeds, axis, point and rotor id (load validation must name them)
  'cae#spin': {
    roots: ['analysis'],
    build: () => {
      const planned = planOf(plans, 'fea_modal_cantilever')();
      const stored = planned.analysis?.cases[analysisId(planned)];
      if (stored === undefined || planned.analysis === undefined) throw new Error('no modal case');
      // the plan's frequency band minimum is refused with a sweep (FLL_SPIN_BAND): the sweep seed keeps the lowest modes
      const { frequencyRangeHz: _band, ...open } = stored;
      void _band;
      const doc = { ...planned, analysis: { ...planned.analysis, cases: { ...planned.analysis.cases, [stored.id]: open } } };
      return must(doc, 'set_modal_spin_sweep', {
        analysisId: analysisId(doc),
        axis: [0, 0, 1],
        point: [0, 0, 0],
        rpm: [1000, 2000, 3000],
        gyroscopic: true,
      }).doc;
    },
    extraMutations: [
      ['rpm := [2000, 1000]', { rpm: [2000, 1000] }],
      ['rpm := []', { rpm: [] }],
      ['rpm := [0, 1000]', { rpm: [0, 1000] }],
      ['rpm := 100 speeds', { rpm: Array.from({ length: 100 }, (_, index) => index + 1) }],
      ['axis := [0, 0, 0]', { axis: [0, 0, 0] }],
      ['point := [1, 2]', { point: [1, 2] }],
      ['rotorId := 5', { rotorId: 5 }],
      ['gyroscopic := "yes"', { gyroscopic: 'yes' }],
    ].map(
      ([label, patch]): SliceMutation => ({
        kind: 'dangling-reference',
        path: 'analysis.cases.*.spinSweep',
        label: `targeted:spinSweep ${String(label)} @ analysis.cases.*.spinSweep`,
        apply: (raw) => {
          const copy = structuredClone(raw);
          const cases = (copy['analysis'] as { cases: Record<string, Record<string, unknown>> }).cases;
          for (const analysisCase of Object.values(cases))
            if (analysisCase['spinSweep'] !== undefined) Object.assign(analysisCase['spinSweep'] as object, patch);
          return copy;
        },
      }),
    ),
  },
  // FEA-BL: a beam part (section, axis, 1-axis); the targeted edit turns the 1-axis onto the axis, which a load must refuse
  'cae#beam': {
    roots: ['analysis'],
    build: () => {
      return lineLoadedBar(barDocument());
    },
    extraMutations: [
      {
        kind: 'dangling-reference',
        path: 'analysis.cases.*.parts.*.orientation',
        label: 'targeted:beam orientation := axis @ analysis.cases.*.parts.*',
        apply: (raw) => {
          const copy = structuredClone(raw);
          const cases = (copy['analysis'] as { cases: Record<string, { parts: Record<string, Record<string, unknown>> }> }).cases;
          for (const analysisCase of Object.values(cases))
            for (const part of Object.values(analysisCase.parts)) if (part['kind'] === 'beam') part['orientation'] = part['axis'];
          return copy;
        },
      },
    ],
    mutate: { name: 'create_analysis', params: constant({ name: 'fuzz analysis', analysisType: 'static' }) },
  },
  // PHY-18 PRB-b: an accepted reliability result with its study (methods, maxIterations, tolerance), seed and samples
  'cae#reliability-accepted': {
    roots: ['probabilistic'],
    build: reliabilityAccepted,
    ctx: reliabilityContext,
    query: { name: 'check_probabilistic', params: constant({}) },
    extraMutations: [
      reliabilityDimensionMutation('variableOrder x1500 duplicates', 1_500, { order: 'duplicate', used: false }),
      reliabilityDimensionMutation('1500 distinct variables used by g', 1_500, { order: 'distinct', used: true }),
      reliabilityDimensionMutation('1500 variables outside variableOrder', 1_500, { order: 'unchanged', used: false }),
      longLimitStateMutation,
      manyLimitStatesMutation,
    ],
    mutate: {
      name: 'define_random_variable',
      params: constant({ name: 'S', unit: 'MPa', distribution: { kind: 'normal', mean: 210, sd: 40 }, citation: { text: 'fuzz' } }),
    },
  },
  // 14 FLL-M3: a printed part (walls + infill + build direction, coupon values) and the recorded printed coupons
  'cae#printed': {
    roots: ['analysis'],
    build: () => recordCoupon(recordCoupon(printedBar().printed, 'xy-20', 0.2, 'xy', 400), 'xy-60', 0.6, 'xy', 1100),
    query: {
      name: 'fit_print_infill_exponent',
      params: () => ({ pattern: 'gyroid', direction: 'xy', solidModulus: { value: 2000, unit: 'MPa' } }),
    },
    mutate: {
      name: 'set_print_idealization',
      params: (doc) => ({
        ...BAR_PRINT,
        analysisId: analysisId(doc),
        entityId: Object.keys(doc.analysis?.cases[analysisId(doc)]?.parts ?? {})[0] ?? 'missing',
      }),
    },
  },
  // 14 FLL-M3: a printed part with measured shear / Poisson coupons (ids stored on the part, resolved from the coupon bag)
  'cae#printed-measured': {
    roots: ['analysis'],
    build: measuredPrintedBar,
    query: {
      name: 'fit_print_infill_exponent',
      params: () => ({ pattern: 'gyroid', direction: 'xy', solidModulus: { value: 2000, unit: 'MPa' } }),
    },
    mutate: {
      name: 'record_print_coupon',
      params: constant({
        id: 'g-g13',
        pattern: 'gyroid',
        skinFraction: 0.5,
        infillDensity: 0.4,
        direction: 'z',
        modulus: { value: 500, unit: 'MPa' },
        shear: { modulus: { value: 200, unit: 'MPa' } },
        source: { citation: 'fuzz' },
        replace: true,
      }),
    },
  },
  // the same slice, removing the one coupon no part depends on
  'cae#printed-removal': {
    roots: ['analysis'],
    build: measuredPrintedBar,
    mutate: { name: 'remove_print_coupon', params: constant({ id: 'spare' }) },
  },
  // ENG-5: Willenborg retardation, a bending surface crack and a corner crack in the durability slice
  'cae#durability': {
    roots: ['analysis'],
    build: durabilityRetardationDoc,
    query: {
      name: 'stress_intensity',
      params: (doc) => ({ crackId: doc.analysis?.durability?.crackOrder[0] ?? 'missing', stress: { value: 100, unit: 'MPa' } }),
    },
    mutate: {
      name: 'define_crack',
      params: constant({
        name: 'fuzz crack',
        geometry: {
          kind: 'corner_quarter_elliptical',
          a: { value: 3, unit: 'mm' },
          c: { value: 6, unit: 'mm' },
          t: { value: 10, unit: 'mm' },
          b: { value: 100, unit: 'mm' },
        },
      }),
    },
  },
  // 14 FLL-M1: an implicit body (with its material) analysed with mesh source implicit_field
  'cae#field-mesh': {
    roots: ['analysis', 'implicit'],
    build: () => implicitAnalysis().doc,
    mutate: { name: 'set_mesh_controls', params: (doc) => ({ analysisId: analysisId(doc), source: 'geometry' }) },
  },
  // a second seed of the same plugin (`<plugin>#<variant>`): the analysis slice with a verified convergence study (PHY-00 VNV-M3)
  'cae#studies': {
    roots: ['analysis'],
    build: () => recordedStudy(studyFixture()).doc,
    ctx: () => studyFixture().ctx,
    query: { name: 'check_verification', params: (doc) => ({ analysisId: analysisId(doc), gciTarget: 0.05 }) },
    mutate: {
      name: 'delete_convergence_study',
      params: (doc) => ({
        analysisId: analysisId(doc),
        studyId: Object.keys(doc.analysis?.cases[analysisId(doc)]?.studies ?? {})[0] ?? 'missing',
      }),
    },
  },
  // PHY-00 VNV-M4: a least-squares (4 levels), a time-step (dt) and an element-order (p) study
  'cae#studies-lsq': {
    roots: ['analysis'],
    build: () => recordedStudy(lsqFixture()).doc,
    ctx: () => lsqFixture().ctx,
    query: { name: 'check_verification', params: (doc) => ({ analysisId: analysisId(doc), gciTarget: 0.05 }) },
    mutate: {
      name: 'delete_convergence_study',
      params: (doc) => ({
        analysisId: analysisId(doc),
        studyId: Object.keys(doc.analysis?.cases[analysisId(doc)]?.studies ?? {})[0] ?? 'missing',
      }),
    },
  },
  'cae#imperfection': {
    roots: ['analysis'],
    build: () => imperfectFixture().doc,
    ctx: () => imperfectFixture().ctx,
    query: { name: 'check_analysis', params: (doc) => ({ analysisId: analysisId(doc) }) },
    mutate: {
      name: 'delete_imperfection',
      params: (doc) => ({
        analysisId: analysisId(doc),
        imperfectionId: doc.analysis?.cases[analysisId(doc)]?.nonlinear?.imperfectionOrder?.[0] ?? 'missing',
      }),
    },
  },
  'cae#rotation': {
    roots: ['analysis'],
    build: () => rotatedBar().doc,
    query: { name: 'check_analysis', params: (doc) => ({ analysisId: analysisId(doc) }) },
    mutate: {
      name: 'delete_analysis_step',
      params: (doc) => ({
        analysisId: analysisId(doc),
        stepId: doc.analysis?.cases[analysisId(doc)]?.nonlinear?.stepOrder?.[0] ?? 'missing',
      }),
    },
  },
  'cae#studies-dt': {
    roots: ['analysis'],
    build: () => recordKind(dtFixture()).doc,
    ctx: () => dtFixture().ctx,
    query: { name: 'check_verification', params: (doc) => ({ analysisId: analysisId(doc), gciTarget: 0.05 }) },
    mutate: {
      name: 'delete_convergence_study',
      params: (doc) => ({
        analysisId: analysisId(doc),
        studyId: Object.keys(doc.analysis?.cases[analysisId(doc)]?.studies ?? {})[0] ?? 'missing',
      }),
    },
  },
  'cae#studies-order': {
    roots: ['analysis'],
    build: () => recordKind(orderFixture()).doc,
    ctx: () => orderFixture().ctx,
    query: { name: 'check_verification', params: (doc) => ({ analysisId: analysisId(doc), gciTarget: 0.05 }) },
    mutate: {
      name: 'delete_convergence_study',
      params: (doc) => ({
        analysisId: analysisId(doc),
        studyId: Object.keys(doc.analysis?.cases[analysisId(doc)]?.studies ?? {})[0] ?? 'missing',
      }),
    },
  },
  // the human-act ledgers replays keep (exceptionLedger, fitLedger, dispositionLedger) and the fit dispositions: a valid entry and one signed for another document uid
  'cae#ledgers': {
    roots: ['analysis'],
    build: () => withLedgers(recordedStudy(studyFixture()).doc),
    ctx: () => studyFixture().ctx,
    query: { name: 'check_verification', params: (doc) => ({ analysisId: analysisId(doc), gciTarget: 0.05 }) },
    mutate: { name: 'create_analysis', params: constant({ name: 'fuzz ledger analysis', analysisType: 'static' }) },
  },
  // PHY-06 M2: the contact pairs of a nonlinear_static case
  'cae#contact': {
    roots: ['analysis'],
    build: contactDocument,
    query: { name: 'check_contact', params: (doc) => ({ analysisId: analysisId(doc) }) },
    mutate: { name: 'update_contact_pair', params: (doc) => ({ analysisId: analysisId(doc), pair: 'stack', friction: { mu: 0.3 } }) },
  },
  // PHY-11 M2: the hold and the recorded creep summary of a creep case
  'cae#creep': {
    roots: ['analysis'],
    build: () => {
      const c = creepCube({ probes: [{ name: 'centre', quantity: 'ceeq' }] });
      return solveCube(c, holdFrd(1e-3)).doc;
    },
    query: { name: 'check_creep', params: (doc) => ({ analysisId: analysisId(doc) }) },
    mutate: { name: 'delete_creep_step', params: (doc) => ({ analysisId: analysisId(doc) }) },
  },
  // PHY-16 M4: the build set-up (direction, plate, layer height, strain with its source, a release step) of an am_build_distortion case
  'cae#am': {
    roots: ['analysis'],
    build: () => amBar({ release: true }).doc,
    query: { name: 'check_analysis', params: (doc) => ({ analysisId: analysisId(doc) }) },
    mutate: {
      name: 'set_inherent_strain',
      params: (doc) => ({ analysisId: analysisId(doc), exx: -0.003, eyy: 0, ezz: 0, source: 'fuzz seed', calibrated: false }),
    },
  },
  topology: {
    roots: ['analysis'],
    build: () => {
      // one box keep-in and one entity keep-out: the regions of a file are part of the slice
      const model = mbbModel();
      const boss = must(model.doc, 'add_box', { size: [3, 3, 1], position: [30, 10, 0], anchor: 'min' });
      return must(boss.doc, 'set_topology_regions', {
        studyId: model.studyId,
        keepIn: [{ kind: 'box', min: [0, 0, 0], max: [2, 2, 1] }],
        keepOut: [{ kind: 'entity', entityId: boss.affected[0] ?? '' }],
      }).doc;
    },
    query: { name: 'check_topology', params: (doc) => ({ studyId: studyId(doc) }) },
    mutate: { name: 'set_topology_settings', params: (doc) => ({ studyId: studyId(doc), penal: 3 }) },
  },
  // PHY-17 V1b: a min_volume study with a displacement constraint (target, component, limit, label) in the objective
  'topology#displacement': {
    roots: ['analysis'],
    build: () => {
      const model = mbbModel();
      return must(model.doc, 'set_topology_objective', {
        studyId: model.studyId,
        objective: {
          kind: 'min_volume',
          maxCompliance: 400,
          displacementConstraints: [
            { label: 'tip', target: { entityId: model.entityId, pointsNear: [[0, 20, 0]] }, component: 'uy', maxDisplacement: 0.5 },
          ],
        },
      }).doc;
    },
    query: { name: 'check_topology', params: (doc) => ({ studyId: studyId(doc) }) },
    mutate: { name: 'set_topology_settings', params: (doc) => ({ studyId: studyId(doc), penal: 3 }) },
  },
  // TOP-U U2: a mesh study (discretization mesh, no `voxel`) on a recorded 05 mesh
  'topology#mesh': {
    roots: ['analysis'],
    build: () => {
      const model = meshStudyModel();
      const boss = must(model.doc, 'add_box', { size: [1, 2, 2], position: [3, 0, 0], anchor: 'min' }, contextOf(model.store));
      const regions = must(
        boss.doc,
        'set_topology_regions',
        {
          studyId: model.studyId,
          keepIn: [
            { kind: 'box', min: [6, -1, -1], max: [9, 3, 3] },
            { kind: 'target', target: { entityId: model.entityId, facesNear: [[0, 1, 1]] }, depthVoxels: 1 },
          ],
          keepOut: [{ kind: 'entity', entityId: boss.affected[0] ?? '' }],
        },
        contextOf(model.store),
      );
      return must(
        regions.doc,
        'set_topology_settings',
        { studyId: model.studyId, solver: 'jacobi', amgPrecision: 'mixed' },
        contextOf(model.store),
      ).doc;
    },
    query: { name: 'check_topology', params: (doc) => ({ studyId: studyId(doc) }) },
    mutate: { name: 'set_topology_settings', params: (doc) => ({ studyId: studyId(doc), penal: 3 }) },
  },
  explicit: {
    roots: ['analysis'],
    build: () => {
      const bar = barModel();
      const common = { analysisId: bar.analysisId };
      const wall = must(bar.doc, 'add_time_history', {
        ...common,
        name: 'wall',
        kind: 'rigid_wall',
        wallId: bar.wallId,
        quantities: ['normal_force'],
      }).doc;
      const part = must(wall, 'add_time_history', {
        ...common,
        name: 'bar',
        kind: 'part',
        partId: bar.barId,
        quantities: ['momentum', 'mass'],
      }).doc;
      const tip = must(part, 'add_time_history', {
        ...common,
        name: 'tip',
        kind: 'node',
        target: { entityId: bar.barId, facesNear: [[5, 5, 200]] },
        quantities: ['velocity'],
        intervalS: 2e-6,
      }).doc;
      return shellContactHistories(tip, bar);
    },
    query: { name: 'explicit_energy_check', params: (doc) => ({ analysisId: analysisId(doc) }) },
    mutate: { name: 'create_analysis', params: constant({ name: 'fuzz explicit', analysisType: 'explicit_dynamics' }) },
  },
  // 14 FLL-M5: the drop case (walls, gravity, one initial velocity per part) made by create_drop_case
  'explicit#drop': {
    roots: ['analysis'],
    build: () => {
      const { doc, boxId } = dropVehicle();
      return must(doc, 'create_drop_case', levelDrop(boxId)).doc;
    },
    query: { name: 'explicit_energy_check', params: (doc) => ({ analysisId: analysisId(doc) }) },
    mutate: {
      name: 'set_initial_velocity',
      params: (doc) => ({
        analysisId: analysisId(doc),
        entityId: first(doc.analysis?.cases[analysisId(doc)]?.parts),
        velocity: { vector: [0, 0, -1], unit: 'm/s' },
      }),
    },
  },
  implicit: {
    roots: ['implicit'],
    build: implicitDocument,
    mutate: { name: 'create_scalar_field', params: constant({ kind: 'coordinate', axis: 'x' }) },
  },
  plm: {
    roots: ['plm'],
    build: plmDocument,
    query: { name: 'plm_status', params: constant({}) },
    mutate: { name: 'submit_for_review', params: constant({ comment: 'fuzz', at: '2026-11-02T10:00:00Z', by: 'u-0007' }) },
  },
  dynamics: {
    roots: ['flight'],
    build: () => {
      const table = {
        points: [
          [0, 0.1, 0.05],
          [0.4, 0.06, 0.04],
        ],
        source: 'fuzz table',
        grade: 'B',
      };
      const steps: [string, Record<string, unknown>][] = [
        ['add_flight_controller', { body: 'frame', maxRpm: 7000, id: 'fc' }],
        [
          'define_flight_scenario',
          {
            body: 'frame',
            controller: 'fc',
            durationS: 2,
            id: 'hover',
            setpoints: [{ t: 0 }, { t: 1, position: [0, 0, 1], yawDeg: 5 }],
            wind: { steady: [1, 0, 0], gusts: [{ startS: 0.5, durationS: 0.5, peak: [0, 2, 0] }] },
          },
        ],
        ['define_flight_scenario', { body: 'frame', durationS: 1, id: 'tumble', initialAngularVelocity: [0, 1, 0] }],
        ['add_rotor', rotorParams({ id: 'r-static', hub: [10, 0, 0], spinInertiaKgM2: 1e-5, bladeCount: 2 })],
        [
          'add_rotor',
          {
            ...rotorParams({ id: 'r-table', spin: 'cw', table }),
            thrustCoefficient: undefined,
            powerCoefficient: undefined,
            source: undefined,
          },
        ],
        ['set_body_drag', { body: 'frame', cdaM2: [0.01, 0.02, 0.05] }],
        ['add_battery', { id: 'pack', cellsSeries: 4, capacityMah: 5000, internalResistanceOhm: 0.05, source: 'fuzz pack' }],
        [
          'add_flight_powertrain',
          {
            id: 'pt',
            battery: 'pack',
            rotors: ['r1', 'r2'],
            datasheet: {
              nominalVoltageV: 14.8,
              terminalResistanceOhm: 0.1,
              torqueConstantNmPerA: 0.0104,
              rotorInertiaKgM2: 1e-5,
              noLoadCurrentA: 0.5,
            },
            motorSource: 'fuzz motor',
          },
        ],
        [
          'generate_aero_table',
          {
            id: 'wing',
            body: 'frame',
            surfaces: [
              {
                name: 'wing',
                pivots: true,
                sections: [
                  { leadingEdge: [20, 0, 0], chord: 100 },
                  { leadingEdge: [20, 300, 0], chord: 100 },
                ],
                spanwisePanels: 4,
                chordwisePanels: 2,
              },
            ],
            momentCentre: [0, 0, 0],
            alphasDeg: [-4, 0, 4],
            pivotsDeg: [-5, 5],
            pivotPoint: [20, 0, 0],
            servo: { rateDegS: 20 },
          },
        ],
        [
          'define_flight_scenario',
          {
            body: 'frame',
            durationS: 1,
            id: 'windy',
            setpoints: [{ t: 0, pivotDeg: { wing: 3 } }],
            wind: { turbulence: { sigmaMps: [1, 1, 0.5], seed: 5 } },
          },
        ],
        [
          'set_rotor_tilt',
          {
            rotor: 'r-static',
            axis: [0, 1, 0],
            minDeg: -30,
            maxDeg: 100,
            initialDeg: 5,
            rateDegS: 90,
            timeConstantS: 0.05,
            channel: 6,
            holdPowerW: 0.4,
            energyPerDegJ: 0.01,
            stallTorqueNm: 0.8,
            noLoadRateDegS: 120,
            thrustArmM: 0.01,
          },
        ],
        [
          'define_flight_scenario',
          { body: 'frame', durationS: 1, id: 'tilting', setpoints: [{ t: 0 }, { t: 0.5, tiltDeg: { 'r-static': 60 } }] },
        ],
      ];
      return steps.reduce((doc, [name, params]) => execute(doc, name, params).document, quadDrone());
    },
    query: { name: 'inspect_dynamics', params: constant({}) },
    mutate: { name: 'set_body_drag', params: constant({ body: 'frame', cdaM2: [0.1, 0.1, 0.1] }) },
  },
};

type SeedStep = { name: string; params: Record<string, unknown>; as?: string };

/** One PMSM, one stepper and one induction motor (DRV-M4) on their own rotor, each with a drive that the validation cross-checks against the motor kind. */
function machineSteps(): SeedStep[] {
  const rotor = (id: string, x: number): SeedStep[] => [
    { name: 'add_cylinder', params: { radius: 5, height: 5, position: [x, 200, 0], axis: [0, 0, 1] }, as: `cyl_${id}` },
    { name: 'add_rigid_body', params: { entityIds: [`$cyl_${id}`], id: `rotor_${id}`, massKg: 0.01 } },
    {
      name: 'add_body_joint',
      params: { kind: 'revolute', child: `rotor_${id}`, parent: 'ground', anchor: [x, 200, 0], axis: [0, 0, 1], id: `j_${id}` },
    },
  ];
  const source = { name: 'seed sheet', grade: 'C' };
  return [
    ...rotor('p', 0),
    ...rotor('s', 50),
    ...rotor('i', 100),
    {
      name: 'add_motor',
      params: {
        joint: 'j_p',
        kind: 'pmsm',
        id: 'mp',
        pmsmDatasheet: {
          polePairs: 4,
          phaseResistanceOhm: 0.05,
          inductanceH: 0.0002,
          fluxLinkageWb: 0.01,
          rotorInertiaKgM2: 1e-5,
          busVoltageV: 24,
          peakCurrentA: 20,
          thermal: { rthWindingHousingKPerW: 1.9, rthHousingAmbientKPerW: 4.7, tauWindingS: 41.5, tauMotorS: 809, maxWindingC: 155 },
        },
        gearhead: { ratio: 3, efficiency: 0.9 },
        source,
      },
    },
    {
      name: 'add_motor',
      params: {
        joint: 'j_s',
        kind: 'stepper',
        id: 'ms',
        stepperDatasheet: {
          stepsPerRev: 200,
          holdingTorqueNm: 0.5,
          ratedCurrentA: 2,
          phaseResistanceOhm: 1.5,
          phaseInductanceH: 0.003,
          rotorInertiaKgM2: 1e-5,
          detentTorqueNm: 0.01,
          pullOutCurve: [
            [0, 0.5],
            [600, 0.2],
          ],
        },
        source,
      },
    },
    {
      name: 'add_motor',
      params: {
        joint: 'j_i',
        kind: 'induction',
        id: 'mi',
        inductionDatasheet: {
          polePairs: 2,
          ratedVoltageV: 230,
          ratedFrequencyHz: 50,
          statorResistanceOhm: 0.5,
          rotorResistanceOhm: 0.4,
          statorLeakageReactanceOhm: 1,
          rotorLeakageReactanceOhm: 1,
          magnetisingReactanceOhm: 40,
          ironLossResistanceOhm: 800,
          rotorInertiaKgM2: 0.2,
        },
        source,
      },
    },
    {
      name: 'add_motion_profile',
      params: { id: 'pp', quantity: 'position', unit: 'deg', segments: [{ kind: 'move', law: 'linear', to: 90, duration: 1 }] },
    },
    {
      name: 'add_motion_profile',
      params: { id: 'fp', quantity: 'frequency', unit: 'Hz', segments: [{ kind: 'move', law: 'linear', to: 50, duration: 2 }] },
    },
    { name: 'set_motor_drive', params: { motor: 'mp', mode: 'torque', profile: 'tq', currentLimitA: 15, busVoltageV: 48 } },
    { name: 'set_motor_drive', params: { motor: 'ms', mode: 'position', profile: 'pp', stepDivision: 4, currentLimitA: 1.5 } },
    { name: 'set_motor_drive', params: { motor: 'mi', mode: 'frequency', profile: 'fp' } },
  ];
}

/**
 * The drive data of `doc.dynamics` (PHY-23: datasheet motors with thermal data, profiles, drives, transmissions, joint physics, load schedules, reference series). Dynamics is a core slice, not a plugin extension, so it has no row in
 * SLICE_SEEDS; tests/unit/contract/pluginSliceFuzz.test.ts runs it with the targeted `driveMutations` as well.
 */
export const DYNAMICS_SEED: PluginSliceSeed = {
  roots: ['dynamics', 'flight'],
  build: () => {
    const steps: { name: string; params: Record<string, unknown>; as?: string }[] = [
      { name: 'add_cylinder', params: { radius: 5, height: 5, position: [0, 0, 0], axis: [0, 0, 1] }, as: 'cylinder' },
      { name: 'add_rigid_body', params: { entityIds: ['$cylinder'], id: 'rotor', massKg: 0.001 } },
      {
        name: 'add_body_joint',
        params: { kind: 'revolute', child: 'rotor', parent: 'ground', anchor: [0, 0, 0], axis: [0, 0, 1], id: 'j' },
      },
      {
        name: 'add_motor',
        params: {
          joint: 'j',
          kind: 'dc',
          id: 'm',
          datasheet: {
            nominalVoltageV: 48,
            terminalResistanceOhm: 1.13,
            torqueConstantNmPerA: 0.0603,
            rotorInertiaKgM2: 1e-5,
            thermal: {
              rthWindingHousingKPerW: 1.9,
              rthHousingAmbientKPerW: 4.7,
              tauWindingS: 41.5,
              tauMotorS: 809,
              maxWindingC: 155,
              alphaPerK: 0.0039,
            },
          },
          gearhead: { ratio: 5, efficiency: 0.9 },
          source: { name: 'seed sheet', grade: 'C' },
        },
      },
      {
        name: 'add_motion_profile',
        params: {
          id: 'w',
          quantity: 'velocity',
          unit: 'rad/s',
          start: 1,
          segments: [
            { kind: 'move', law: 'cycloidal', to: 3, duration: 1 },
            { kind: 'dwell', duration: 1 },
          ],
        },
      },
      {
        name: 'add_motion_profile',
        params: {
          id: 'v',
          quantity: 'voltage',
          unit: 'V',
          segments: [
            {
              kind: 'table',
              points: [
                [0, 0],
                [1, 5],
              ],
              interpolation: 'monotone_cubic',
            },
          ],
        },
      },
      {
        name: 'set_motor_drive',
        params: { motor: 'm', mode: 'velocity', profile: 'w', gains: { kp: 0.1, ki: 1 }, sampleHz: 1000, target: 'j', feedforward: true },
      },
      { name: 'add_cylinder', params: { radius: 5, height: 5, position: [50, 0, 0], axis: [0, 0, 1] }, as: 'second' },
      { name: 'add_rigid_body', params: { entityIds: ['$second'], id: 'wheel', massKg: 0.01 } },
      {
        name: 'add_body_joint',
        params: { kind: 'revolute', child: 'wheel', parent: 'ground', anchor: [50, 0, 0], axis: [0, 0, 1], id: 'j2' },
      },
      { name: 'add_box', params: { size: [10, 10, 10], position: [0, 100, 0] }, as: 'third' },
      { name: 'add_rigid_body', params: { entityIds: ['$third'], id: 'nut', massKg: 0.1 } },
      {
        name: 'add_body_joint',
        params: { kind: 'prismatic', child: 'nut', parent: 'ground', anchor: [0, 100, 0], axis: [0, 0, 1], id: 'jn' },
      },
      {
        name: 'add_transmission',
        params: {
          kind: 'gear',
          driver: 'j',
          driven: 'j2',
          ratio: 2,
          efficiency: 0.95,
          efficiencyBack: 0.9,
          backlashDeg: 0.5,
          backlashInertia: 'per_step',
          id: 'tg',
        },
      },
      { name: 'add_transmission', params: { kind: 'lead_screw', screw: 'j', nut: 'jn', leadMm: 5, meanDiameterMm: 10, mu: 0.1, id: 'ts' } },
      {
        name: 'set_joint_physics',
        params: {
          joint: 'j2',
          friction: {
            model: 'stribeck',
            staticNm: 0.02,
            coulombNm: 0.01,
            stribeckVelocity: 0.5,
            viscousNmsPerRad: 0.001,
            source: { name: 'seed', grade: 'C' },
          },
          limits: { min: -2, max: 2, stiffness: 10, restitution: 0.5, inertia: 'per_step' },
          armatureKgM2: 1e-6,
        },
      },
      {
        name: 'add_motion_profile',
        params: { id: 'tq', quantity: 'torque', unit: 'N*m', segments: [{ kind: 'sine', amplitude: 0.01, frequencyHz: 2, cycles: 2 }] },
      },
      { name: 'add_load_schedule', params: { joint: 'j', kind: 'torque', profile: 'tq', id: 'ls' } },
      {
        name: 'add_motion_profile',
        params: {
          id: 'vo',
          quantity: 'opening',
          unit: 'fraction',
          start: 0.5,
          segments: [{ kind: 'move', law: 'linear', to: 1, duration: 1 }],
        },
      },
      {
        name: 'add_hydraulic_cylinder',
        params: {
          joint: 'jn',
          boreMm: 50,
          rodDiameterMm: 22,
          strokeMm: 200,
          initialExtensionMm: 20,
          extendsAlong: 'positive',
          direction: 'extend',
          supplyPressurePa: 1e7,
          orificeAreaMm2: 2,
          dischargeCoefficient: 0.62,
          oilDensityKgM3: 850,
          bulkModulusPa: 1.2e9,
          deadVolumeCm3: 300,
          valveProfile: 'vo',
          leakageLpmPerMPa: 0.3,
          reliefValve: { crackingPressurePa: 1.2e7, flowLpmPerMPa: 5 },
          pistonSealLeakageLpmPerMPa: 0.2,
          circuit: 'meter_out',
          returnDeadVolumeCm3: 120,
          inletCompressibility: true,
          inletOrificeAreaMm2: 8,
          supplyCheckValve: { crackingPressurePa: 1e5 },
          pumpFlowLimitLpm: 30,
          source: { name: 'seed', grade: 'C' },
          id: 'hc',
        },
      },
      {
        name: 'add_hydraulic_cylinder',
        params: {
          joint: 'jn',
          boreMm: 50,
          rodDiameterMm: 22,
          strokeMm: 200,
          initialExtensionMm: 20,
          extendsAlong: 'positive',
          direction: 'extend',
          supplyPressurePa: 1e7,
          orificeAreaMm2: 2,
          dischargeCoefficient: 0.62,
          oilDensityKgM3: 850,
          bulkModulusPa: 1.2e9,
          deadVolumeCm3: 300,
          valveProfile: 'vo',
          pistonSealLeakageLpmPerMPa: 0.2,
          supplyCheckValve: { crackingPressurePa: 2e5 },
          pumpFlowLimitLpm: 20,
          source: { name: 'seed', grade: 'C' },
          id: 'hc2',
        },
      },
      {
        name: 'add_reference_data',
        params: {
          id: 'rs',
          series: { quantity: 'joint_velocity', target: 'j', times: [0, 0.5, 1], values: [0, 1, 2], uncertainty: 0.1 },
          source: 'seed bench log',
          grade: 'B',
          bandRel: 0.1,
        },
      },
      ...machineSteps(),
      // a rotor and a body drag on bodies of the drive model: mutations of doc.dynamics (a body deleted, made fixed, an id reused) meet them
      { name: 'add_rotor', params: rotorParams({ body: 'wheel', id: 'rt', hub: [50, 0, 0], spinInertiaKgM2: 1e-6 }) },
      { name: 'set_body_drag', params: { body: 'nut', cdaM2: [0.01, 0.01, 0.02] } },
    ];
    let doc = createEmptyDocument();
    const ids = new Map<string, string>();
    for (const step of steps) {
      let text = JSON.stringify(step.params);
      for (const [name, id] of ids) text = text.split(`$${name}`).join(id);
      const result = execute(doc, step.name, JSON.parse(text) as Record<string, unknown>);
      if (result.document === doc) throw new Error(`DYNAMICS_SEED: ${step.name}: ${result.summary}`);
      if (step.as !== undefined) ids.set(step.as, result.affected[0] ?? '');
      doc = result.document;
    }
    return doc;
  },
  query: { name: 'check_motor_data', params: constant({ motor: 'm' }) },
  mutate: { name: 'set_motor_drive', params: constant({ motor: 'm', mode: 'voltage', volts: 5 }) },
};

/** The site context (`doc.siteContext`, plant 09 VIS FR-VIS-18) with a site CRS (EPSG:32633, origin from the site): a core slice with no plugin row; pluginSliceFuzz.test.ts runs it like DYNAMICS_SEED. */
export const SITE_CONTEXT_SEED: PluginSliceSeed = {
  roots: ['siteContext'],
  build: () => {
    const result = execute(createEmptyDocument(), 'set_site_context', {
      latitudeDeg: 48.2,
      longitudeDeg: 16.37,
      dateTime: '2026-06-21T14:30:00+02:00',
      northAngleDeg: 30,
      groundElevation: 170,
    });
    if (result.document.siteContext === undefined) throw new Error(`SITE_CONTEXT_SEED: ${result.summary}`);
    // a site CRS with a site-sourced origin and a default rotation: the fuzz reaches originSource / gridRotationSource and the follow path
    const crs = execute(result.document, 'set_site_crs', { epsg: 32633 });
    if (crs.document.siteContext?.crs === undefined) throw new Error(`SITE_CONTEXT_SEED: ${crs.summary}`);
    return crs.document;
  },
  query: { name: 'sun_position', params: constant({}) },
  mutate: { name: 'set_site_context', params: constant({ latitudeDeg: 10, longitudeDeg: 20, dateTime: '2026-01-01T12:00:00Z' }) },
};
