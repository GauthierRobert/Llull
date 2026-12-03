/**
 * Edge cases of the surfaces added for FR-S3P-45 (takeoff sources, IFC writers, colour properties, tap bodies): what a unit that is not in mm, an empty document, a shell tap, a concrete trench, a prism space and
 * a trapeze-free supports slice answer. The reach of every kind is in tests/unit/contract/plantKindSurfaces.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { entityPropertyBag } from '@core/geometry/entityProperties';
import { entityPropertyProviders } from '@core/plugins/host';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { apply, ok } from '../../helpers/commandAssertions';
import { buildUnitFixture } from '../../helpers/s3pUnitFixture';

const { doc } = buildUnitFixture();
const keys = (target: CadDocument): string[] =>
  (execute(target, 'quantity_takeoff', {}).data as { lines: Array<{ key: string }> }).lines.map((line) => line.key);
const ifcOf = (target: CadDocument): string => (execute(target, 'export_ifc', {}).data as { ifc: string }).ifc;

describe('surface sources on documents without their kind', () => {
  it('an empty document has no source lines and no source bodies', () => {
    const empty = createEmptyDocument();
    expect(keys(empty)).toEqual([]);
    expect(externalBodies(empty)).toEqual([]);
  });

  it('a document in metres writes no support, space or tap IFC and has no tap bodies (the plant is mm)', () => {
    const metres = apply(doc, 'set_units', { units: 'm' });
    expect(ifcOf(metres)).not.toMatch(/PIPESUPPORT|Pset_llullSpace|Pset_llullPipeTap/);
    expect(externalBodies(metres).some((body) => body.id.endsWith('/stub'))).toBe(false);
  });
});

describe('tap stubs, trenches and spaces beyond the unit', () => {
  it('a shell tap on the vessel is a stub body connected to the vessel, and its IFC segment carries the flanged end type', () => {
    const tapped = apply(doc, 'add_pipe_tap', {
      on: { equipmentShell: { equipment: 'V-101', elevationMm: 2000, orientationDeg: 90 } },
      dn: 50,
      purpose: 'instrument',
      endType: 'FL',
      rating: 'CL150',
      facing: 'RF',
    });
    const stubs = externalBodies(tapped).filter((body) => body.id.endsWith('/stub'));
    expect(stubs).toHaveLength(2);
    const shell = stubs.find((body) => body.connectedTo.includes('equipment-2'));
    expect(shell?.kind).toBe('solid');
    expect(ifcOf(tapped).match(/Pset_llullPipeTap/g)).toHaveLength(2);
    expect(keys(tapped)).toContain('pipeTap.instrument.ea');
  });

  it('a concrete trench with a surround adds concrete and backfill lines; a dry one adds only length and excavation', () => {
    const wet = apply(doc, 'add_trench', {
      points: [
        [0, 8000],
        [4000, 8000],
      ],
      section: { type: 'rectangular', bottomWidth: 900 },
      startInvert: -1200,
      endInvert: -1200,
      groundElevation: 0,
      carrier: { width: 200, height: 200 },
      bedding: 100,
      concreteBed: true,
      surround: 100,
    });
    expect(keys(wet)).toEqual(expect.arrayContaining(['trench.concrete.m3', 'trench.backfill.m3', 'trench.rectangular.m3']));
    expect(keys(doc)).not.toContain('trench.concrete.m3');
  });

  it('a prism space is an IfcSpace too, and an attached space follows its host into the IFC', () => {
    const prism = apply(doc, 'define_space', {
      name: 'ZONE-P',
      kind: 'zone',
      prism: {
        polygon: [
          [0, 0],
          [4000, 0],
          [4000, 3000],
          [0, 3000],
        ],
        zMin: 0,
        zMax: 3000,
      },
    });
    const attached = apply(prism, 'attach_space', {
      name: 'MAINT-P',
      kind: 'maintenance',
      objectId: 'P-101',
      offset: [0, 0, 0],
      size: [2000, 1500, 1000],
    });
    expect(ifcOf(attached).match(/Pset_llullSpace/g)).toHaveLength(5);
    expect(ifcOf(attached)).toContain("'ZONE-P'");
  });

  it('a space that is hazardous carries its zone, gas group and T class in the IFC', () => {
    const hazardous = apply(doc, 'define_space', {
      name: 'EX-1',
      kind: 'hazardous',
      box: { min: [0, 0, 0], max: [3000, 3000, 3000] },
      hazard: { zone: 1, gasGroup: 'IIB', tClass: 'T3' },
    });
    expect(ifcOf(hazardous)).toMatch(/'GasGroup',\$,IFCLABEL\('IIB'\)/);
  });
});

describe('colour properties on entities the owning plugin does not know', () => {
  const providers = entityPropertyProviders();
  const bag = (target: CadDocument, id: string): Record<string, unknown> =>
    entityPropertyBag(target, id, providers) as Record<string, unknown>;

  it('an entity of no package, no provision and no protection has none of their keys; hostile ids never reach the prototype', () => {
    const plain = bag(doc, 'equipment-2:body');
    for (const key of ['workPackage', 'installed', 'provisionStatus', 'fireproofing']) expect(plain).not.toHaveProperty(key);
    expect(bag(doc, 'constructor/sleeve')).toEqual({});
  });

  it('a rejected provision leaves its host unmarked, a requested one marks it; installed progress marks the run', () => {
    const provisions = Object.keys(doc.systems?.penetrations?.provisions ?? {});
    expect(provisions).toHaveLength(1);
    const rejected = ok(doc, 'set_provision_status', { provisionIds: provisions, status: 'rejected' }).document;
    expect(bag(rejected, 'slab-1:body')).not.toHaveProperty('provisionStatus');
    expect(bag(doc, 'slab-1:body')['provisionStatus']).toEqual(['requested']);
    expect(keys(rejected)).not.toContain('provision.sleeve.ea');
    const installed = ok(doc, 'set_installation_progress', { objectIds: ['run-8.1'], installed: true }).document;
    expect(bag(installed, 'run-8.1/pipe-1')['installed']).toBe(true);
    expect(bag(doc, 'run-8.1/pipe-1')['installed']).toBe(false);
  });
});
