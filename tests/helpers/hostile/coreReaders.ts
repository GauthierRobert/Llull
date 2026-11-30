/** Hostile-input table: core readers of user text (fonts, expressions, units, images, material libraries, saved documents) and PLM / protocol readers. */
import { execute } from '@core/commands/registry';
import { parseMaterialLibrary } from '@core/commands/materials/libraryFormat';
import { formHash } from '@core/commands/document/propertyModels';
import { serializeDocument } from '@core/commands/persistence/serialization';
import { dynamicsProblems } from '@core/commands/persistence/dynamicsValidation';
import { createEmptyDocument } from '@core/model/types';
import type { CadDocument, Entity } from '@core/model/types';
import { evaluateExpression } from '@lib/expression';
import { compileExpression } from '@lib/expressionProgram';
import { parseCpt } from '@lib/cpt';
import { float64ToBase64 } from '@lib/float64Base64';
import { parseFont, validateGlyphs } from '@lib/font/font';
import { parseHexRgb } from '@lib/isHexColor';
import { parseImageDataUrl } from '@lib/imageDataUrl';
import { pngHeader } from '@lib/pngHeader';
import { parseUnit } from '@lib/quantity';
import { parseIsoMetric, parseThreadDimensions } from '@lib/threadForm';
import { parseBody } from '@plm/pdm/args';
import { readPdm } from '@plm/pdm/read';
import { parseInstant } from '@plm/pdm/part21';
import { parseQuery } from '@protocol/discoveryRank';
import { parseCommandResponse } from '@protocol/restProtocol';
import { libraryFile } from '../../unit/materials/support';

/** A saved document with one implicit body of material petg, its body record changed by `mutate` (14 FLL-D6: the material is a reference). */
function implicitBodyDocument(mutate: (body: Record<string, unknown>) => void): string {
  const steps: [string, Record<string, unknown>][] = [
    ['create_material', { name: 'petg', density: 0.00127, color: '#88aacc', metalness: 0, roughness: 0.6 }],
    ['add_field_primitive', { shape: 'sphere', radius: 2 }],
  ];
  let doc = createEmptyDocument();
  for (const [name, params] of steps) doc = execute(doc, name, params).document;
  const field = Object.keys(doc.implicit?.fields ?? {})[0] ?? '';
  doc = execute(doc, 'create_implicit_body', { field, voxel: 0.5, material: 'petg' }).document;
  const saved = JSON.parse(serializeDocument(doc)) as { document: { implicit: { bodies: Record<string, Record<string, unknown>> } } };
  for (const body of Object.values(saved.document.implicit.bodies)) mutate(body);
  return JSON.stringify(saved);
}
/** A saved document with one material holding a PHY-15 linearCoefficient resistivity model, its stored form changed by `tamper` and its hash recomputed (as an attacker would), so the load checks behind the hash are reached. */
function linearModelDocument(tamper: (form: Record<string, unknown>) => void): string {
  let doc = execute(createEmptyDocument(), 'create_material', {
    name: 'cu',
    density: 8960,
    color: '#b87333',
    metalness: 1,
    roughness: 0.3,
  }).document;
  const form = { kind: 'linearCoefficient', variable: 'T', referenceValue: 1.7241e-8, coefficient: 0.00393, reference: 20 };
  const model = {
    id: 'rho.lin',
    property: 'electricalResistivity',
    unit: 'ohm*m',
    variables: [{ variable: 'T', unit: 'degC' }],
    form,
    validity: [{ variable: 'T', unit: 'degC', data: [-55, 150] }],
    basis: 'company',
    source: { citation: 'hostile sample' },
  };
  doc = execute(doc, 'define_property_model', { material: 'cu', model }).document;
  const saved = JSON.parse(serializeDocument(doc)) as {
    document: { materials: Record<string, { propertyModels: { form: Record<string, unknown>; coefficientsSha256: string }[] }> };
  };
  for (const material of Object.values(saved.document.materials))
    for (const stored of material.propertyModels ?? []) {
      tamper(stored.form);
      stored.coefficientsSha256 = formHash(stored.form as never);
    }
  return JSON.stringify(saved);
}
import { firaBytes } from '../../unit/wrap/fixtures';
import { seacFont, variableFont } from '../../unit/wrap/variableFonts';
import { variableTrueTypeWithMetrics } from '../../unit/wrap/variableTrueType';
import { kernedDeviceFont } from '../../unit/wrap/kernedFont';
import { aliasedStoreFont, gvarTupleFanFont, manyRangesFont, operatorFanFont, sharedSubrsFont } from '../../unit/wrap/hostileFonts';
import { run as plmRun } from '../../unit/plm/scenarioRunner';
import { inWork } from '../../unit/plm/fixtures';
import { asBytes, asText, orRefusal, repeated, type HostileReader } from './types';

const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

/** `JSON.parse` whose syntax / depth errors are refusals (the readers under test take the parsed value). */
const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) return undefined;
    throw error;
  }
};

let pdmBase: string | null = null;
/** The PDM export of a released-style item (`export_step_pdm`), once. */
const pdmText = (): string => {
  if (pdmBase === null) {
    const result = plmRun(inWork(), 'export_step_pdm', { organization: { id: 'CAGE-1A2B3', name: 'Acme Aero' } });
    pdmBase = (result.data as { step: string }).step;
  }
  return pdmBase;
};
const pdmBuild = (records: number): string => {
  const base = pdmText();
  const at = base.lastIndexOf('ENDSEC;');
  const filler = Array.from({ length: records }, (_, k) => `#${900000 + k}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('u${k}','','',#1,#2,$);\n`).join(
    '',
  );
  return base.slice(0, at) + filler + base.slice(at);
};

const libraryBuild = (records: number): string => {
  const file = libraryFile();
  const first = (file['materials'] as Record<string, unknown>[])[0] as Record<string, unknown>;
  return JSON.stringify({ ...file, materials: Array.from({ length: records + 1 }, (_, k) => ({ ...first, id: `m${k}`, name: `m${k}` })) });
};

let boxEntity: Entity | null = null;
const documentBuild = (records: number): string => {
  boxEntity ??= (() => {
    const result = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
    return result.document.entities[result.affected[0] as string] as Entity;
  })();
  const base: CadDocument = createEmptyDocument();
  const ids = Array.from({ length: records }, (_, k) => `box-${k}`);
  const doc: CadDocument = { ...base, entities: Object.fromEntries(ids.map((id) => [id, { ...(boxEntity as Entity), id }])), order: ids };
  return serializeDocument(doc);
};

/** A saved document with one exact ruled polygon loft, its record changed by `tamper`: the hostile combinations of `polygon: true`. */
const polygonLoftDocument = (tamper: (record: Record<string, unknown>) => void): string => {
  const rect = (h: number): number[][] => [
    [-h, -h],
    [h, -h],
    [h, h],
    [-h, h],
  ];
  const made = execute(createEmptyDocument(), 'loft_sections', {
    ruled: true,
    sections: [
      { section: rect(3), center: [0, 0, 0] },
      { section: rect(1), center: [0, 0, 5] },
    ],
  });
  const saved = JSON.parse(serializeDocument(made.document)) as { document: { entities: Record<string, Record<string, unknown>> } };
  for (const record of Object.values(saved.document.entities)) tamper(record);
  return JSON.stringify(saved);
};

/** A saved document holding one instance array (VIS1), with `tamper` applied to its parsed record: the hostile variants of the packed table. */
const arrayDocument = (tamper: (record: Record<string, unknown>) => void): string => {
  let doc = createEmptyDocument();
  doc = execute(doc, 'add_box', { size: [1, 1, 1] }).document;
  doc = execute(doc, 'create_component', { name: 'C', entityIds: doc.order, componentId: 'c' }).document;
  doc = execute(doc, 'add_instance_array', { componentId: 'c', counts: [2, 2, 1], step: [5, 5, 5] }).document;
  const saved = JSON.parse(serializeDocument(doc)) as { document: { instanceArrays: Record<string, Record<string, unknown>> } };
  for (const record of Object.values(saved.document.instanceArrays)) tamper(record);
  return JSON.stringify(saved);
};

const png1x1 = (): Uint8Array =>
  Uint8Array.from(
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64'),
  );

/** A `dynamics` record with `records` motion profiles and motor drives (PHY-23), with `segment` as the one segment of every profile. */
const driveDynamics = (records: number, segment: unknown = { kind: 'dwell', duration: 1 }): string => {
  const ids = Array.from({ length: records }, (_, k) => `p${k}`);
  const profiles = Object.fromEntries(ids.map((id) => [id, { id, quantity: 'velocity', unit: 'rad/s', segments: [segment] }]));
  const drives = Object.fromEntries(
    ids.map((id) => [id, { id, mode: 'velocity', profile: id, gains: { kp: 1, ki: 0, kpPosition: 0 }, sampleHz: 1000 }]),
  );
  // one PMSM, stepper or induction motor per record (DRV-M4) with a drive of a mode its kind takes, so the large-record cases reach their readers
  const source = { name: 'hostile sample', grade: 'C' };
  const machines = Object.fromEntries(
    ids.map((id, k) => {
      const base = { id: `m${id}`, joint: `j${id}`, source };
      const kind = k % 3;
      return [
        base.id,
        kind === 0
          ? {
              ...base,
              kind: 'pmsm',
              datasheet: {
                polePairs: 4,
                phaseResistanceOhm: 0.05,
                inductanceH: 0.0002,
                fluxLinkageWb: 0.01,
                rotorInertiaKgM2: 1e-5,
                busVoltageV: 24,
                peakCurrentA: 20,
              },
            }
          : kind === 1
            ? {
                ...base,
                kind: 'stepper',
                datasheet: {
                  stepsPerRev: 200,
                  holdingTorqueNm: 0.5,
                  ratedCurrentA: 2,
                  phaseResistanceOhm: 1.5,
                  phaseInductanceH: 0.003,
                  rotorInertiaKgM2: 1e-5,
                  pullOutCurve: [
                    [0, 0.5],
                    [600, 0.2],
                  ],
                },
              }
            : {
                ...base,
                kind: 'induction',
                datasheet: {
                  polePairs: 2,
                  ratedVoltageV: 230,
                  ratedFrequencyHz: 50,
                  statorResistanceOhm: 0.5,
                  rotorResistanceOhm: 0.4,
                  statorLeakageReactanceOhm: 1,
                  rotorLeakageReactanceOhm: 1,
                  magnetisingReactanceOhm: 40,
                  rotorInertiaKgM2: 0.2,
                },
              },
      ];
    }),
  );
  const machineJoints = Object.fromEntries(
    ids.map((id) => [
      `j${id}`,
      {
        id: `j${id}`,
        kind: 'revolute',
        parent: 'ground',
        child: `bm${id}`,
        anchor: [0, 0, 0],
        axis: [0, 0, 1],
        damping: 0,
        friction: 0,
        initialVelocity: 0,
      },
    ]),
  );
  const machineDrives = Object.fromEntries(
    ids.map((id, k) => [
      `m${id}`,
      k % 3 === 0
        ? { id: `m${id}`, mode: 'torque', profile: `t${id}` }
        : k % 3 === 1
          ? { id: `m${id}`, mode: 'velocity', profile: id, stepDivision: 4 }
          : { id: `m${id}`, mode: 'voltage', volts: 230, frequencyHz: 50 },
    ]),
  );
  const torqueProfiles = Object.fromEntries(
    ids.map((id) => [`t${id}`, { id: `t${id}`, quantity: 'torque', unit: 'N*m', segments: [segment] }]),
  );
  return JSON.stringify({
    gravity: [0, 0, -9.81],
    bodies: {},
    joints: machineJoints,
    motors: machines,
    propellers: {},
    profiles: { ...profiles, ...torqueProfiles },
    drives: { ...drives, ...machineDrives },
  });
};

const isRecordLike = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** A `dynamics` record with `records` gear transmissions, joint physics, load schedules (PHY-23 DRV-M2) and reference series (DRV-M3) between the joints it declares, `tamper` applied to each. */
const mechanismDynamics = (records: number, tamper: (record: Record<string, unknown>) => void = () => undefined): string => {
  const ids = Array.from({ length: records }, (_, k) => k);
  const joint = (id: string): Record<string, unknown> => ({
    id,
    kind: 'revolute',
    parent: 'ground',
    child: `b-${id}`,
    anchor: [0, 0, 0],
    axis: [0, 0, 1],
    damping: 0,
    friction: 0,
    initialVelocity: 0,
  });
  const joints = Object.fromEntries(
    ids.flatMap((k) => [
      [`a${k}`, joint(`a${k}`)],
      [`b${k}`, joint(`b${k}`)],
      [`p${k}`, { ...joint(`p${k}`), kind: 'prismatic' }],
    ]),
  );
  const source = { name: 's', grade: 'C' };
  const transmissions = Object.fromEntries(
    ids.map((k) => [`t${k}`, { kind: 'gear', id: `t${k}`, driver: `a${k}`, driven: `b${k}`, ratio: 2, efficiency: 0.9, backlashDeg: 0.5 }]),
  );
  const jointPhysics = Object.fromEntries(
    ids.map((k) => [
      `a${k}`,
      {
        id: `a${k}`,
        friction: { model: 'stiction', static: 2, kinetic: 1, source },
        limits: { min: -1, max: 1, stiffness: 10 },
        armatureKgM2: 0.1,
      },
    ]),
  );
  const loadSchedules = Object.fromEntries(
    ids.map((k) => [`l${k}`, { id: `l${k}`, target: { joint: `a${k}` }, kind: 'torque', constant: 1 }]),
  );
  const referenceSeries = Object.fromEntries(
    ids.map((k) => [
      `r${k}`,
      {
        id: `r${k}`,
        quantity: 'joint_velocity',
        target: `a${k}`,
        times: [0, 1, 2],
        values: [0, 1, 2],
        source,
        uncertainty: 0.1,
        bandRel: 0.05,
      },
    ]),
  );
  const hydraulicCylinders = Object.fromEntries(
    ids.map((k) => [
      `h${k}`,
      {
        id: `h${k}`,
        joint: `p${k}`,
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
        valve: { opening: 0.5 },
        source,
      },
    ]),
  );
  for (const table of [transmissions, jointPhysics, loadSchedules, referenceSeries, hydraulicCylinders])
    for (const record of Object.values(table)) tamper(record);
  return JSON.stringify({
    gravity: [0, 0, -9.81],
    bodies: {},
    joints,
    motors: {},
    propellers: {},
    transmissions,
    jointPhysics,
    loadSchedules,
    referenceSeries,
    hydraulicCylinders,
  });
};

export const CORE_READERS: readonly HostileReader[] = [
  {
    name: 'core: dynamics transmissions, joint physics, load schedules and reference series (load-time validation of a saved document)',
    covers: [
      'core/src/commands/persistence/transmissionsValidation.ts:transmissionProblem',
      'core/src/commands/persistence/transmissionsValidation.ts:jointPhysicsProblem',
      'core/src/commands/persistence/transmissionsValidation.ts:loadScheduleProblem',
      'core/src/commands/persistence/transmissionsValidation.ts:transmissionReferenceProblems',
      'core/src/commands/persistence/referenceSeriesValidation.ts:referenceSeriesProblem',
      'core/src/commands/persistence/referenceSeriesValidation.ts:referenceSeriesReferenceProblems',
      'core/src/commands/persistence/hydraulicsValidation.ts:hydraulicCylinderProblem',
      'core/src/commands/persistence/hydraulicsValidation.ts:hydraulicReferenceProblems',
    ],
    input: 'text',
    build: (records) => mechanismDynamics(records),
    read: (input) => dynamicsProblems(parsedJson(asText(input))),
    accepts: (result) => Array.isArray(result) && result.length === 0,
    maxRecords: 5000,
    extra: [
      {
        name: 'unknown transmission kind',
        input: () => mechanismDynamics(3, (record) => void ('driver' in record && (record['kind'] = 'foo'))),
      },
      {
        name: 'friction model named after a prototype member',
        input: () =>
          mechanismDynamics(3, (record) => void (isRecordLike(record['friction']) && (record['friction']['model'] = '__proto__'))),
      },
      {
        name: 'limits that are not an object',
        input: () => mechanismDynamics(3, (record) => void ('limits' in record && (record['limits'] = 'abc'))),
      },
      {
        name: 'load target that is not an object',
        input: () => mechanismDynamics(3, (record) => void ('target' in record && (record['target'] = 7))),
      },
      {
        name: 'series times that do not increase',
        input: () => mechanismDynamics(3, (record) => void ('times' in record && (record['times'] = [2, 1, 0]))),
      },
      {
        name: 'series values as a string',
        input: () => mechanismDynamics(3, (record) => void ('times' in record && (record['values'] = 'abc'))),
      },
      {
        name: 'series quantity named after a prototype member',
        input: () => mechanismDynamics(3, (record) => void ('times' in record && (record['quantity'] = '__proto__'))),
      },
      {
        name: 'a ledger series with several points',
        input: () => mechanismDynamics(3, (record) => void ('times' in record && (record['quantity'] = 'ledger_energy'))),
      },
      {
        name: 'six series of 100000 points exceed the document budget',
        input: () =>
          mechanismDynamics(6, (record) => {
            if ('times' in record)
              [record['times'], record['values']] = [
                Array.from({ length: 100_000 }, (_, k) => k),
                Array.from({ length: 100_000 }, () => 0),
              ];
          }),
      },
      {
        name: 'series with 200000 points',
        input: () =>
          mechanismDynamics(1, (record) => {
            if ('times' in record)
              [record['times'], record['values']] = [
                Array.from({ length: 200_000 }, (_, k) => k),
                Array.from({ length: 200_000 }, () => 0),
              ];
          }),
      },
      {
        name: 'transmissions that drive each other in a circle',
        input: () => {
          const dynamics = JSON.parse(mechanismDynamics(3)) as { transmissions: Record<string, unknown> };
          dynamics.transmissions['back'] = { kind: 'gear', id: 'back', driver: 'b0', driven: 'a0', ratio: 2 };
          return JSON.stringify(dynamics);
        },
      },
      {
        name: 'a body inertia that is not positive definite (all zero)',
        input: () => {
          const dynamics = JSON.parse(mechanismDynamics(3)) as { bodies: Record<string, Record<string, unknown>> };
          for (const body of Object.values(dynamics.bodies)) body['inertiaKgM2'] = [0, 0, 0, 0, 0, 0];
          return JSON.stringify(dynamics);
        },
      },
      {
        name: 'a body inertia that breaks the triangle inequality',
        input: () => {
          const dynamics = JSON.parse(mechanismDynamics(3)) as { bodies: Record<string, Record<string, unknown>> };
          for (const body of Object.values(dynamics.bodies)) body['inertiaKgM2'] = [1, 1, 5, 0, 0, 0];
          return JSON.stringify(dynamics);
        },
      },
      {
        name: 'every transmission drives the same joint',
        input: () => mechanismDynamics(3, (record) => void ('driven' in record && (record['driven'] = 'b0'))),
      },
    ],
  },
  {
    name: 'core: dynamics profiles and drives (load-time validation of a saved document)',
    covers: [
      'core/src/commands/persistence/drivesValidation.ts:profileProblem',
      'core/src/commands/persistence/drivesValidation.ts:driveProblem',
      'core/src/commands/persistence/machinesValidation.ts:pmsmMotorProblem',
      'core/src/commands/persistence/machinesValidation.ts:stepperMotorProblem',
      'core/src/commands/persistence/machinesValidation.ts:inductionMotorProblem',
    ],
    input: 'text',
    build: (records) => driveDynamics(records),
    read: (input) => dynamicsProblems(parsedJson(asText(input))),
    accepts: (result) => Array.isArray(result) && result.every((problem) => String(problem).includes('no datasheet motor')),
    maxRecords: 20000,
    extra: [
      { name: 'segment of an unknown kind', input: () => driveDynamics(3, { kind: 'foo' }) },
      { name: 'segment that is null', input: () => driveDynamics(3, null) },
      { name: 'move with an unknown law', input: () => driveDynamics(3, { kind: 'move', law: 'bogus', to: 1, duration: 1 }) },
      {
        name: 'move law named after a prototype member',
        input: () => driveDynamics(3, { kind: 'move', law: 'constructor', to: 1, duration: 1 }),
      },
      { name: 'table with points as a string', input: () => driveDynamics(3, { kind: 'table', points: 'abc', interpolation: 'linear' }) },
      { name: 'table with null points', input: () => driveDynamics(3, { kind: 'table', points: [null, null], interpolation: 'linear' }) },
      { name: 'table without points', input: () => driveDynamics(3, { kind: 'table', interpolation: 'linear' }) },
    ],
  },
  {
    name: 'core: parseFont (TrueType / OpenType)',
    covers: [
      'core/src/lib/font/font.ts:parseFont',
      'core/src/lib/font/stroke.ts:readStrokeFont',
      'core/src/lib/font/cff.ts:readCff',
      'core/src/lib/font/sfnt.ts:readDirectory',
      'core/src/lib/font/sfnt.ts:readHeader',
      'core/src/lib/font/sfnt.ts:readPermissions',
      'core/src/lib/font/sfnt.ts:readNames',
      'import_font',
    ],
    input: 'bytes',
    build: () => firaBytes(),
    skipLinear: 'a binary font container: its size is not a record count',
    read: (input) => parseFont(asBytes(input)),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'core: parseFont (CFF2 variable font at an instance: fvar, avar, variation store, blend, HVAR)',
    covers: [
      'core/src/lib/font/cffIndex.ts:readIndex',
      'core/src/lib/font/cffIndex.ts:readDict',
      'core/src/lib/font/variation.ts:readVariationSpace',
      'core/src/lib/font/variation.ts:readItemVariationStore',
      'core/src/lib/font/variation.ts:readAdvanceDeltas',
    ],
    input: 'bytes',
    build: () => variableFont({ avar: true, hvar: [3, 2, 1] }),
    extra: [
      { name: '4000 font dicts share one 262 144-entry Subrs INDEX', input: () => sharedSubrsFont(4000, 262_144, 1) },
      { name: '256 font dicts, each used, share one 262 144-entry Subrs INDEX', input: () => sharedSubrsFont(256, 262_144, 256) },
      { name: '4096 data subtables alias one subtable of 4096 region indexes', input: () => aliasedStoreFont(4096, 4096) },
      { name: 'a subtable lists more regions than the store has', input: () => aliasedStoreFont(8, 1, 9) },
      { name: 'an FDSelect of 20 000 one-glyph ranges', input: () => manyRangesFont(20_000) },
      { name: 'an FDSelect whose ranges do not increase', input: () => manyRangesFont(100, true) },
      { name: '2000 glyphs of 70 000 operators each (font-wide operator budget)', input: () => operatorFanFont(2000) },
    ],
    skipLinear: 'a binary font container: its size is not a record count',
    read: (input) => {
      const parsed = parseFont(asBytes(input), { wght: 650, wdth: 112.5 });
      return parsed.ok ? validateGlyphs(parsed.font) : parsed;
    },
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'core: parseFont (variable TrueType at an instance: gvar tuples, avar 2 delta store, MVAR, HVAR)',
    covers: [
      'core/src/lib/font/gvar.ts:readGvar',
      'core/src/lib/font/mvar.ts:readMetricDeltas',
      'core/src/lib/font/variation.ts:readVerticalAdvanceDeltas',
      'core/src/lib/font/variation.ts:readTopSideBearingDeltas',
      'core/src/lib/font/sfnt.ts:readNameStrings',
    ],
    input: 'bytes',
    build: () => variableTrueTypeWithMetrics(),
    extra: [
      { name: 'a glyph of 20 000 points with 4095 size-0 tuples over one run of zero deltas', input: () => gvarTupleFanFont(4095) },
      {
        name: 'the same glyph with 90 tuples (just under the per-glyph cap: read within the time budget)',
        input: () => gvarTupleFanFont(90),
      },
    ],
    skipLinear: 'a binary font container: its size is not a record count',
    read: (input) => {
      const parsed = parseFont(asBytes(input), { wght: 650, wdth: 112.5 });
      if (!parsed.ok) return parsed;
      for (let glyph = 0; glyph < parsed.font.numGlyphs; glyph++) parsed.font.verticalAdvance(glyph);
      const named = parseFont(asBytes(input), {}, 'Bold Condensed');
      return named.ok ? validateGlyphs(named.font) : named;
    },
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'core: text_outline (GPOS pair kerning + GDEF 1.3 variation store at an instance)',
    covers: ['core/src/lib/font/gpos.ts:gdefKerningDelta', 'text_outline'],
    input: 'bytes',
    build: () => kernedDeviceFont(),
    extra: [
      { name: 'the kerning device offset is 0xFFFF', input: () => kernedDeviceFont('deviceOffset') },
      { name: 'the kerning device row is past the data subtable', input: () => kernedDeviceFont('innerRow') },
      { name: 'the kerning device outer index is past the store', input: () => kernedDeviceFont('outerIndex') },
    ],
    skipLinear: 'a binary font container: its size is not a record count',
    read: (input) => {
      const imported = execute(createEmptyDocument(), 'import_font', { base64: toBase64(asBytes(input)), variation: { wght: 900 } });
      const font = imported.affected[0];
      if (font === undefined) return imported;
      const text = execute(imported.document, 'add_text', { content: 'AB', position: [0, 0, 0], height: 7, font });
      const id = text.affected[0];
      return id === undefined ? text : execute(text.document, 'text_outline', { id });
    },
    accepts: (result) =>
      (result as { rejected?: boolean; data?: unknown }).rejected === undefined && (result as { data?: unknown }).data !== undefined,
  },
  {
    name: 'core: parseFont (CFF with seac, an arithmetic operator and a charset)',
    covers: ['core/src/lib/font/cffEncoding.ts:readCharset'],
    input: 'bytes',
    build: () => seacFont(),
    skipLinear: 'a binary font container: its size is not a record count',
    read: (input) => {
      const parsed = parseFont(asBytes(input));
      return parsed.ok ? validateGlyphs(parsed.font) : parsed;
    },
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'core: import_font (execute, base64)',
    covers: [],
    input: 'bytes',
    build: () => firaBytes(),
    skipLinear: 'a binary font container: its size is not a record count',
    read: (input) => execute(createEmptyDocument(), 'import_font', { base64: toBase64(asBytes(input)) }),
    accepts: (result) => (result as { affected: string[] }).affected.length > 0,
  },
  {
    name: 'core: evaluateExpression',
    covers: ['core/src/lib/expression.ts:tokenize'],
    input: 'text',
    build: (records) => `1${' + 2 * (3 - 1)'.repeat(records)}`,
    nest: (depth) => '('.repeat(depth) + '1' + ')'.repeat(depth),
    extra: [
      { name: 'unary minus chain', input: () => '-'.repeat(100_000) + '1' },
      { name: 'power chain', input: () => '2^'.repeat(100_000) + '2' },
      { name: 'function call nest', input: () => 'sin('.repeat(100_000) + '1' + ')'.repeat(100_000) },
    ],
    read: (input) => [evaluateExpression(asText(input), { w: 1 }), compileExpression(asText(input), ['w'])],
    accepts: (result) => (result as [{ ok: boolean }])[0].ok,
    budgetMs: 60_000,
  },
  {
    name: 'core: parseUnit',
    covers: ['core/src/lib/quantity.ts:parseUnit'],
    input: 'text',
    build: (records) => `W/(m*K)${'*m'.repeat(records)}`,
    nest: (depth) => '('.repeat(depth) + 'm' + ')'.repeat(depth),
    extra: [{ name: 'many exponent shorthands', input: () => 'm3'.repeat(100_000) }],
    read: (input) => parseUnit(asText(input)),
    accepts: (result) => !('code' in (result as object)),
  },
  {
    name: 'core: parseImageDataUrl',
    covers: ['core/src/lib/imageDataUrl.ts:parseImageDataUrl'],
    input: 'text',
    build: (records) => `data:image/png;base64,${toBase64(Uint8Array.from([...png1x1(), ...new Array<number>(records * 8).fill(0)]))}`,
    read: (input) => parseImageDataUrl(asText(input)),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'core: pngHeader (size of a PNG frame received from the renderer)',
    covers: ['core/src/lib/pngHeader.ts:pngHeader'],
    input: 'bytes',
    build: (records) => Uint8Array.from([...png1x1(), ...new Array<number>(records * 8).fill(0)]),
    read: (input) => pngHeader(asBytes(input)),
    accepts: (result) => (result as { width: number } | null)?.width === 1,
    extra: [
      { name: 'signature only', input: () => Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]) },
      { name: 'IHDR of the wrong length', input: () => Uint8Array.from([...png1x1().slice(0, 11), 99, ...png1x1().slice(12)]) },
      { name: 'zero width', input: () => Uint8Array.from([...png1x1().slice(0, 16), 0, 0, 0, 0, ...png1x1().slice(20)]) },
      { name: 'not a PNG', input: () => new Uint8Array(64).fill(255) },
    ],
  },
  {
    name: 'core: parseMaterialLibrary (llull-material-library JSON)',
    covers: ['core/src/commands/materials/libraryFormat.ts:parseMaterialLibrary', 'import_material_library'],
    input: 'text',
    build: libraryBuild,
    read: (input) => parseMaterialLibrary(parsedJson(asText(input))),
    accepts: (result) => (result as { ok: boolean }).ok,
    maxRecords: 4000,
  },
  {
    name: 'core: load_document (execute, saved JSON)',
    covers: ['load_document'],
    input: 'text',
    build: documentBuild,
    nest: (depth) => '['.repeat(depth) + ']'.repeat(depth),
    read: (input) => execute(createEmptyDocument(), 'load_document', { json: asText(input) }),
    accepts: (result) => (result as { affected: string[] }).affected.length > 0,
    maxRecords: 4000,
    extra: [
      { name: 'instance array: count far beyond the table', input: () => arrayDocument((record) => (record['count'] = 2 ** 31)) },
      {
        name: 'instance array: table of 4 MB of base64 for a count of 4',
        input: () => arrayDocument((record) => (record['transforms'] = 'A'.repeat(4_000_000))),
      },
      {
        name: 'instance array: every double NaN',
        input: () => arrayDocument((record) => (record['transforms'] = float64ToBase64(new Float64Array(24).fill(Number.NaN)))),
      },
      { name: 'instance array: table as a nested array', input: () => arrayDocument((record) => (record['transforms'] = [[[1]]])) },
      { name: 'instance array: component id __proto__', input: () => arrayDocument((record) => (record['componentId'] = '__proto__')) },
      { name: 'instance array: omitted unsorted', input: () => arrayDocument((record) => (record['omitted'] = [2, 1])) },
      { name: 'instance array: omitted out of range', input: () => arrayDocument((record) => (record['omitted'] = [0, 4])) },
      { name: 'instance array: omitted as long as count', input: () => arrayDocument((record) => (record['omitted'] = [0, 1, 2, 3])) },
      { name: 'instance array: connectedTo not an array', input: () => arrayDocument((record) => (record['connectedTo'] = { 0: 'wall' })) },
      { name: 'instance array: connectedTo with a non-string', input: () => arrayDocument((record) => (record['connectedTo'] = ['a', 7])) },
      { name: 'instance array: connectedTo duplicated', input: () => arrayDocument((record) => (record['connectedTo'] = ['a', 'a'])) },
      { name: 'instance array: connectedTo empty', input: () => arrayDocument((record) => (record['connectedTo'] = [])) },
      {
        name: 'instance array: connectedTo of 100000 ids',
        input: () => arrayDocument((record) => (record['connectedTo'] = Array.from({ length: 100_000 }, (_, k) => `h${k}`))),
      },
      { name: 'instance array: omitted not an array', input: () => arrayDocument((record) => (record['omitted'] = { 0: 1 })) },
      { name: 'polygon loft: ruled false', input: () => polygonLoftDocument((record) => (record['ruled'] = false)) },
      { name: 'polygon loft: closed true', input: () => polygonLoftDocument((record) => (record['closed'] = true)) },
      { name: 'polygon loft: with exact sections', input: () => polygonLoftDocument((record) => (record['sections'] = [])) },
      { name: 'polygon loft: with exact faces', input: () => polygonLoftDocument((record) => (record['faces'] = [])) },
      {
        name: 'implicit body: material that is not in the document',
        input: () => implicitBodyDocument((body) => (body['materialId'] = 'ghost')),
      },
      { name: 'implicit body: material id __proto__', input: () => implicitBodyDocument((body) => (body['materialId'] = '__proto__')) },
      { name: 'implicit body: material id as an object', input: () => implicitBodyDocument((body) => (body['materialId'] = { petg: 1 })) },
      {
        name: 'linear resistivity model: coefficient as a string',
        input: () => linearModelDocument((form) => (form['coefficient'] = 'fast')),
      },
      { name: 'linear resistivity model: reference 1e308', input: () => linearModelDocument((form) => (form['reference'] = 1e308)) },
      {
        name: 'linear resistivity model: variable __proto__',
        input: () => linearModelDocument((form) => (form['variable'] = '__proto__')),
      },
      {
        name: 'linear resistivity model: rho negative inside the range (hash recomputed by an attacker is still refused)',
        input: () => linearModelDocument((form) => (form['coefficient'] = -1)),
      },
    ],
  },
  {
    name: 'core: thread designations and colours',
    covers: [
      'core/src/lib/threadForm.ts:parseThreadDimensions',
      'core/src/lib/threadForm.ts:parseIsoMetric',
      'core/src/lib/isHexColor.ts:parseHexRgb',
    ],
    input: 'text',
    build: (records) => `M${'1'.repeat(records)}x1.5-6H`,
    read: (input) => [parseThreadDimensions(asText(input)), parseIsoMetric(asText(input)), parseHexRgb(asText(input))],
    accepts: () => true,
  },
  {
    name: 'plm: readPdm (AP242 PDM file)',
    covers: ['plm/src/pdm/read.ts:readPdm', 'plm/src/pdm/args.ts:parseBody', 'plm/src/pdm/part21.ts:parseInstant'],
    input: 'text',
    build: pdmBuild,
    nest: (depth) => `ISO-10303-21;\nDATA;\n#1=A(${'('.repeat(depth)}${')'.repeat(depth)});\nENDSEC;\n`,
    read: (input) => [readPdm(asText(input)), parseBody(asText(input)), parseInstant(asText(input))],
    accepts: (result) => typeof (result as unknown[])[0] === 'object',
  },
  {
    name: 'protocol: parseQuery and parseCommandResponse',
    covers: ['protocol/src/discoveryRank.ts:parseQuery', 'protocol/src/restProtocol.ts:parseCommandResponse'],
    input: 'text',
    build: (records) => repeated('', (k) => `box${k} fillet `, 'edge', records),
    read: (input) => [parseQuery(asText(input)), orRefusal(() => parseCommandResponse(parsedJson(asText(input)), 200))],
    accepts: () => true,
  },
  {
    name: 'core: parseCpt (GMT colour palette table)',
    covers: ['core/src/lib/cpt.ts:parseCpt'],
    input: 'text',
    build: (records) => repeated('# RANGE = 0/4900\n', (k) => `${k} ${k % 256}/0/0 ${k + 1} 0/${k % 256}/0\n`, 'B black\n', records),
    read: (input) => parseCpt(asText(input)),
    accepts: (result) => (result as { ok: boolean }).ok,
    extra: [
      { name: 'z beyond double range (1e309)', input: () => '0 0/0/0 1e309 1/1/1\n' },
      { name: 'NaN z', input: () => 'NaN 0/0/0 1 1/1/1\n' },
      { name: 'RANGE 1e309', input: () => '# RANGE = 0/1e309\n0 0/0/0 1 1/1/1\n' },
      { name: 'RANGE NaN', input: () => '# RANGE = NaN/10\n0 0/0/0 1 1/1/1\n' },
      { name: 'hinge header', input: () => '# HARD_HINGE\n# RANGE = -1/1\n-1 0/0/0 1 1/1/1\n' },
    ],
  },
];
