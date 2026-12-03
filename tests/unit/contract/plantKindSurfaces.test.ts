/**
 * TR-S3P-19 / FR-S3P-45 / VC-S3P-42: every object kind the gap 12 S3P milestones added reaches the cross-cutting surfaces (clash bodies, IFC, report / takeoff, colour-by-rule properties) of one document that holds
 * them all (`tests/helpers/s3pUnitFixture.ts`). A surface a kind has no meaning on is stated with its reason (`na`), never left blank; a missing surface fails here. Adding a kind = adding a row.
 * Kinds of other milestones still in flight (designed supports, electrical markers / reference, relationships, select lists) add their rows when they merge.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { entityPropertyBag } from '@core/geometry/entityProperties';
import { entityPropertyProviders } from '@core/plugins/host';
import type { CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import { elementBoxes } from '@aec/industrial/clash/clashBoxes';
import { aspectBodies } from '@aec/systems/interference/aspectSources';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { buildUnitFixture } from '../../helpers/s3pUnitFixture';

type Na = { readonly na: string };
interface Surfaces {
  readonly kind: string;
  /** `body`: an id of `externalBodies` matches; `element`: the building element has clash boxes. */
  readonly clash: { readonly body: RegExp } | { readonly element: string } | Na;
  /** An envelope id of `aspectBodies` (maintenance / operational / insulation aspects of `run_interference_check`) the kind registers, when it has one. */
  readonly aspect?: RegExp;
  /** A regular expression the IFC text matches. */
  readonly ifc: RegExp | Na;
  /** `takeoff`: a `quantity_takeoff` key; `command`: a read-only report whose JSON data matches. */
  readonly report:
    | { readonly takeoff: string }
    | { readonly command: string; readonly params: Record<string, unknown>; readonly matches: RegExp };
  /** `entity`: an entity id (or a regexp over the entity ids) whose property bag holds `key` = `value` (or contains it when multi-valued). */
  readonly colour: { readonly entity: string | RegExp; readonly key: string; readonly value: string } | Na;
}

const SURFACES: readonly Surfaces[] = [
  {
    kind: 'duct run',
    clash: { body: /^duct-[\d.]+\/seg-0$/ },
    ifc: /IFCDUCTSEGMENT\(/,
    report: { takeoff: 'duct.rect.m' },
    colour: { entity: 'duct-10.1/seg-0', key: 'tag', value: 'hvac' },
  },
  {
    kind: 'raceway carrier (tray, conduit)',
    clash: { body: /^crun-[\d.]+\/seg-0$/ },
    ifc: /IFCCABLECARRIERSEGMENT\(/,
    report: { takeoff: 'racewayCarrier.ladder.m' },
    colour: { entity: 'crun-12.1/seg-0', key: 'tag', value: 'electrical' },
  },
  {
    kind: 'cable',
    clash: { na: 'a cable has no body: it lies in its carrier, whose body is checked' },
    ifc: /IFCCABLESEGMENT\(/,
    report: { takeoff: 'cable.lv_power.m' },
    colour: { na: 'a cable has no entity: colour its carrier' },
  },
  {
    kind: 'support assembly (hanger, trapeze)',
    clash: { body: /^hsup-[\d.]+\/pipe-part$/ },
    ifc: /Pset_llullSupportAssembly/,
    report: { takeoff: 'supportAssembly.RH-1.ea' },
    colour: { entity: /^hsup-[\d.]+\/body$/, key: 'tag', value: 'pipe-support-assembly' },
  },
  {
    kind: 'equipment template (assembly)',
    clash: { element: 'equipment-3' },
    ifc: /IFCBUILDINGELEMENTPROXY\('[^']*',\$,'E-201'/,
    report: { takeoff: 'equipment.E-201.ea' },
    colour: { entity: 'equipment-3:bundle-1', key: 'category', value: 'equipment' },
  },
  {
    kind: 'equipment foundation',
    clash: { body: /^efnd-equipment-1\/body$/ },
    ifc: /IFCFOOTING\(/,
    report: { takeoff: 'equipmentFoundation.block.m3' },
    colour: { entity: 'efnd-equipment-1/body', key: 'tag', value: 'equipment-foundation' },
  },
  {
    kind: 'fireproofing',
    clash: {
      na: 'a covering of its host, not a body of check_clashes: it is the host insulation aspect of run_interference_check (aspect)',
    },
    aspect: /^fireproofing-[\d.]+\/fireproofing$/,
    ifc: /IFCCOVERING\(/,
    report: { takeoff: 'fireproofing.box-add.m3' },
    colour: { entity: 'member-2:body', key: 'fireproofing', value: 'box-add' },
  },
  {
    kind: 'provision / sleeve',
    clash: { na: 'a provision is a clash exemption of its crossing (registerClashExemptions), not a body' },
    ifc: /PROVISIONFORVOID/,
    report: { takeoff: 'provision.sleeve.ea' },
    colour: { entity: 'slab-1:body', key: 'provisionStatus', value: 'requested' },
  },
  {
    kind: 'steel connection (clip angles, plates)',
    clash: { body: /^steelcon-[\d.]+\/angle-1-web$/ },
    ifc: /IFCPLATE\([^\n]*'steelcon-/,
    report: { takeoff: 'steelConnection.shear_clip.kg' },
    colour: { entity: /^steelcon-[\d.]+\/body$/, key: 'tag', value: 'steel-connection' },
  },
  {
    kind: 'trench',
    clash: { body: /^trench-1\/seg-0$/ },
    ifc: /'TRENCH'/,
    report: { takeoff: 'trench.rectangular.m3' },
    colour: { entity: 'trench-1:body', key: 'tag', value: 'trench' },
  },
  {
    kind: 'pipe tap',
    clash: { body: /^tie-[\d.]+\/stub$/ },
    ifc: /Pset_llullPipeTap/,
    report: { takeoff: 'pipeTap.drain.ea' },
    colour: { na: 'a tap has no entity: it is a stub (clash body, IFC pipe segment) on its host' },
  },
  {
    kind: 'mitred bend',
    clash: { body: /^run-27\.1\/elbow-1$/ },
    ifc: /run-27\.1\/elbow-1/,
    report: { takeoff: 'pipeMitre.cuts.ea' },
    colour: { entity: 'run-27.1/elbow-1', key: 'bend', value: 'mitre' },
  },
  {
    kind: 'designed support (goal post, T post, cantilever)',
    clash: { body: /^hdsg-[\d.]+\/post-1$/ },
    ifc: /Assembly',\$,IFCLABEL\('designed goal_post'\)/,
    report: { takeoff: 'supportDesigned.goal_post.ea' },
    colour: { entity: /^hdsg-[\d.]+\/body$/, key: 'tag', value: 'pipe-support-assembly' },
  },
  {
    kind: 'cable marker',
    clash: { na: 'a marker is a tag at a point of the cable route: no body' },
    ifc: /IFCANNOTATION\([^\n]*'CABLEMARKER'/,
    report: { command: 'marker_schedule', params: {}, matches: /C-101-F/ },
    colour: { na: 'a marker is derived data of the route with no entity: colour its carrier' },
  },
  {
    kind: 'instrument',
    clash: { na: 'an index record located by its equipment / line reference: no body' },
    ifc: { na: 'an index record with no geometry of its own: it is not a model object (its equipment is exported)' },
    report: { takeoff: 'instrument.flow.ea' },
    colour: { na: 'an index record has no entity' },
  },
  {
    kind: 'space from selection / path',
    clash: { na: 'a space is a volume checked by check_spaces and the interference run (keep-out kinds), not a clash body' },
    ifc: /IFCSPACE\([^\n]*'ESC-1'/,
    report: { command: 'space_contents', params: { spaceId: 'SEL-1' }, matches: /equipment|P-101/ },
    colour: { na: 'a space has no entity: it is a volume, not a body to paint' },
  },
  {
    kind: 'space',
    clash: { na: 'a space is a volume checked by check_spaces and the interference run (keep-out kinds), not a clash body' },
    ifc: /Pset_llullSpace/,
    report: { command: 'space_contents', params: { spaceId: 'AREA-1' }, matches: /pipe|equipment|run/ },
    colour: { na: 'a space has no entity: it is a volume, not a body to paint' },
  },
  {
    kind: 'belt conveyor',
    clash: { body: /^conv-[\d.]+\/seg-0$/ },
    ifc: /IFCBUILDINGELEMENTPROXY\([^\n]*'BELT_CONVEYOR'/,
    report: { takeoff: 'beltConveyor.w1000.m' },
    colour: { entity: /^conv-[\d.]+\/belt$/, key: 'tag', value: 'belt-conveyor' },
  },
  {
    kind: 'transfer chute',
    clash: { body: /^chute-[\d.]+\/seg-0$/ },
    ifc: /IFCBUILDINGELEMENTPROXY\([^\n]*'TRANSFER_CHUTE'/,
    report: { takeoff: 'transferChute.transfer-chute.ea' },
    colour: { entity: /^chute-[\d.]+\/hood$/, key: 'tag', value: 'transfer-chute' },
  },
  {
    kind: 'work package',
    clash: { na: 'data only: it groups objects that carry their own bodies' },
    ifc: { na: 'data only: it groups objects, it is not a model object (the objects it groups are exported)' },
    report: { command: 'work_package_report', params: {}, matches: /IWP-1/ },
    colour: { entity: 'run-8.1/pipe-1', key: 'workPackage', value: 'IWP-1' },
  },
];

let doc: CadDocument;
let ifc = '';
let takeoffKeys: string[] = [];
let lines: Array<{ key: string; quantity: number }> = [];
let bag: (id: string) => Record<string, unknown>;

beforeAll(() => {
  const fixture = buildUnitFixture();
  expect(fixture.refused).toEqual([]);
  doc = fixture.doc;
  ifc = (execute(doc, 'export_ifc', {}).data as { ifc: string }).ifc;
  lines = (execute(doc, 'quantity_takeoff', {}).data as { lines: Array<{ key: string; quantity: number }> }).lines;
  takeoffKeys = lines.map((line) => line.key);
  const providers = entityPropertyProviders();
  bag = (id) => entityPropertyBag(doc, id, providers) as Record<string, unknown>;
});

const isNa = (cell: object): cell is Na => 'na' in cell;

describe('every S3P object kind reaches clash, IFC, report / takeoff and colour (FR-S3P-45, TR-S3P-19)', () => {
  it('lists each kind once and gives every non-applicable surface a reason', () => {
    expect(new Set(SURFACES.map((row) => row.kind)).size).toBe(SURFACES.length);
    for (const row of SURFACES)
      for (const cell of [row.clash, row.ifc, row.colour])
        if (!(cell instanceof RegExp) && isNa(cell)) expect(cell.na.length, row.kind).toBeGreaterThan(20);
  });

  it.each(SURFACES.map((row) => [row.kind, row] as const))('%s: check_clashes body', (_kind, row) => {
    if (isNa(row.clash)) return;
    if ('element' in row.clash) {
      const element = getBuilding(doc).elements[row.clash.element];
      expect(element, row.clash.element).toBeDefined();
      expect(elementBoxes(doc, getBuilding(doc), element as NonNullable<typeof element>).length).toBeGreaterThan(0);
    } else {
      const { body } = row.clash;
      expect(
        externalBodies(doc).some((candidate) => body.test(candidate.id)),
        String(body),
      ).toBe(true);
    }
  });

  it.each(SURFACES.filter((row) => row.aspect !== undefined).map((row) => [row.kind, row] as const))(
    '%s: interference aspect envelope',
    (_kind, row) => {
      expect(aspectBodies(doc).some((envelope) => (row.aspect as RegExp).test(envelope.id))).toBe(true);
    },
  );

  it.each(SURFACES.map((row) => [row.kind, row] as const))('%s: export_ifc', (_kind, row) => {
    if (row.ifc instanceof RegExp) expect(ifc).toMatch(row.ifc);
    else expect(isNa(row.ifc)).toBe(true);
  });

  it.each(SURFACES.map((row) => [row.kind, row] as const))('%s: report / takeoff', (_kind, row) => {
    if ('takeoff' in row.report) expect(takeoffKeys, row.report.takeoff).toContain(row.report.takeoff);
    else {
      const result = execute(doc, row.report.command, row.report.params);
      expect(result.rejected, result.summary).toBeUndefined();
      expect(JSON.stringify(result.data) + result.summary).toMatch(row.report.matches);
    }
  });

  it.each(SURFACES.map((row) => [row.kind, row] as const))('%s: colour-by-rule property', (_kind, row) => {
    if (isNa(row.colour)) return;
    const { entity, key, value } = row.colour;
    const id = typeof entity === 'string' ? entity : Object.keys(doc.entities).find((candidate) => entity.test(candidate));
    expect(id, String(entity)).toBeDefined();
    const found = bag(id as string)[key];
    expect(Array.isArray(found) ? found : [found], `${id} ${key}`).toContain(value);
  });
});

describe('the takeoff line of a kind equals the quantity of its own report (conservation)', () => {
  const total = (pattern: RegExp, unit: string): number =>
    lines.filter((line) => pattern.test(line.key) && line.key.endsWith(`.${unit}`)).reduce((sum, line) => sum + line.quantity, 0);
  const data = <T>(command: string, params: Record<string, unknown> = {}): T => execute(doc, command, params).data as T;

  it('duct: duct.*.m = hvac_takeoff length by size; sheet m2 = its total sheet area', () => {
    const report = data<{ lengthBySize: Array<{ lengthM: number }>; totalSheetM2: number }>('hvac_takeoff');
    expect(total(/^duct\./, 'm')).toBeCloseTo(
      report.lengthBySize.reduce((sum, row) => sum + row.lengthM, 0),
      3,
    );
    expect(total(/^duct\./, 'm2')).toBeCloseTo(report.totalSheetM2, 3);
  });

  it('raceway and cable: racewayCarrier.*.m = electrical_takeoff containment, cable.*.m = its cable length, and the converted legacy tray is counted once', () => {
    const report = data<{ containment: Array<{ lengthM: number }>; cables: Array<{ lengthM: number }> }>('electrical_takeoff');
    expect(total(/^racewayCarrier\./, 'm')).toBeCloseTo(
      report.containment.reduce((sum, row) => sum + row.lengthM, 0),
      3,
    );
    expect(total(/^cable\./, 'm')).toBeCloseTo(
      report.cables.reduce((sum, row) => sum + row.lengthM, 0),
      3,
    );
    expect(Object.keys(doc.systems?.electrical?.converted ?? {})).toEqual(['tray-1']);
    expect(lines.some((line) => line.key.startsWith('tray.'))).toBe(false);
  });

  it('supports: one takeoff each = the rows of support_bom', () => {
    const report = data<{ rows: unknown[] }>('support_bom', { line: '100-P-1001-CS150' });
    expect(total(/^support(Assembly|Designed|Trapeze)\./, 'ea')).toBe(report.rows.length);
  });

  it('trench and mitre: excavation and mitre cuts / welds equal trench_quantities and piping_takeoff', () => {
    expect(total(/^trench\.(rectangular|trapezoidal)/, 'm3')).toBeCloseTo(
      data<{ totals: { excavationM3: number } }>('trench_quantities').totals.excavationM3,
      6,
    );
    const counts = data<{ counts: Record<string, number> }>('piping_takeoff').counts;
    expect(total(/^pipeMitre\.cuts/, 'ea')).toBe(counts['pipeMitre']);
    expect(total(/^pipeMitre\.welds/, 'ea')).toBe(counts['mitreWelds']);
  });
});
