/** Systems 03 SVC / S3P-HSP-01: supports placed by reference (elevation, coordinates plane, building level or slab) instead of a steel member, and every reader of them. */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { getCoordinates } from '@aec/systems/coordinates/model';
import { supportsDocument } from '@aec/systems/supports/document';
import { getSupports, type SupportReference } from '@aec/systems/supports/model';
import { supportsErrors } from '@aec/systems/supports/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { HANGERS, placed, supportScene } from './fixtures';

/** The support scene without its beams' use: hangers by reference at EL 5000 (where the beams' underside is: rod 652.85 either way). */
const byReference = (reference: SupportReference, extra: Record<string, unknown> = {}): CadDocument =>
  apply(supportScene(), 'place_supports', { ...HANGERS, reference, ...extra });

const REST = [
  {
    command: 'import_support_catalog',
    params: { catalog: { id: 'rest', components: [{ type: 'shoe', heightMm: 100, ratedLoadN: 8000, source: 'maker' }] } },
  },
  {
    command: 'define_support_assembly',
    params: {
      id: 'SHOE',
      slots: [
        { role: 'pipe', componentType: 'shoe' },
        { role: 'structure', componentType: 'shoe' },
      ],
      restraint: 'rest',
    },
  },
];

interface Placed {
  supports: Array<{
    id: string;
    mark: string;
    rodLengthMm?: number;
    legLengthMm?: number;
    memberId?: string;
    bearsOn: string;
    steelLevelMm: number;
  }>;
  skipped: Array<{ code: string; reason: string }>;
}

describe('place_supports by reference', () => {
  it('an elevation plane gives the same rod as the beam, without a member; the length is derived, never stored', () => {
    const result = ok(supportScene(), 'place_supports', { ...HANGERS, reference: { kind: 'elevation', elevationMm: 5000 } });
    const rows = (result.data as Placed).supports;
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => Math.abs((row.rodLengthMm as number) - 652.85) < 1e-6 && row.memberId === undefined)).toBe(true);
    expect(rows[0]?.bearsOn).toBe('EL 5000');
    expect(result.summary).toContain('on EL 5000, rod 652.85 mm');
    const stored = placed(result.document)[0];
    expect(stored?.reference).toEqual({ kind: 'elevation', elevationMm: 5000 });
    expect(stored).not.toHaveProperty('rodLengthMm');
    expect((result.data as Placed).skipped).toEqual([]);
  });

  it('a named elevation plane of the coordinates plugin; the rod follows the plane when it moves', () => {
    const withPlane = apply(supportScene(), 'add_elevation_plane', { name: 'TOS-RACK', elevationMm: 5000 });
    const doc = apply(withPlane, 'place_supports', { ...HANGERS, reference: { kind: 'plane', plane: 'TOS-RACK' } });
    const rodOf = (source: CadDocument): number =>
      data<{ rows: Array<{ items: Array<{ role: string; lengthMm?: number }> }> }>(source, 'support_bom', {}).rows[0]?.items.find(
        (item) => item.role === 'connector',
      )?.lengthMm as number;
    expect(rodOf(doc)).toBeCloseTo(652.85, 6);
    const slice = getCoordinates(doc);
    const [id] = slice.planeOrder as [string];
    const raised = {
      ...doc,
      systems: { ...doc.systems, coordinates: { ...slice, planes: { ...slice.planes, [id]: { ...slice.planes[id], elevationMm: 5200 } } } },
    } as CadDocument;
    expect(rodOf(raised)).toBeCloseTo(852.85, 6);
    const lowered = {
      ...doc,
      systems: { ...doc.systems, coordinates: { ...slice, planes: { ...slice.planes, [id]: { ...slice.planes[id], elevationMm: 4200 } } } },
    } as CadDocument;
    const check = data<{ findings: Array<{ code: string }> }>(lowered, 'check_supports', {});
    expect(check.findings.map((finding) => finding.code)).toEqual(Array(5).fill('HSP_REFERENCE_SIDE'));
    expect(Object.keys(supportsDocument.reconcile?.(doc, lowered).document.entities ?? {}).filter((key) => key.endsWith('/body'))).toEqual(
      [],
    );
  });

  it('a building level is a plane at its elevation, a slab hangs from its underside', () => {
    const withLevel = apply(supportScene(), 'add_level', { name: 'Roof', elevation: 5200, height: 3000 });
    const levelId = Object.keys(withLevel.building?.levels ?? {}).at(-1) as string;
    const atLevel = apply(withLevel, 'place_supports', { ...HANGERS, reference: { kind: 'level', levelId } });
    expect(placed(atLevel)).toHaveLength(5);
    expect(data<Placed>(atLevel, 'support_bom', {})).toBeDefined();
    const byName = apply(withLevel, 'place_supports', { ...HANGERS, reference: { kind: 'level', levelId: 'Roof' } });
    expect(placed(byName)).toHaveLength(5);
    const slab = ok(withLevel, 'add_slab', {
      levelId,
      thickness: 200,
      boundary: [
        [-3000, -1000],
        [3000, -1000],
        [3000, 9000],
        [-3000, 9000],
      ],
    });
    const slabId = (slab.data as { elementId: string }).elementId;
    const onSlab = ok(slab.document, 'place_supports', { ...HANGERS, reference: { kind: 'slab', slabId } }).data as Placed;
    const rows = onSlab.supports;
    expect(rows.map((row) => row.bearsOn)).toEqual(Array(3).fill('slab SL1 underside'));
    expect(onSlab.skipped.map((row) => row.code)).toEqual(['HSP_REFERENCE_UNKNOWN', 'HSP_REFERENCE_UNKNOWN']);
    expect(rows[0]?.steelLevelMm).toBe(5000);
    expect(rows[0]?.rodLengthMm).toBeCloseTo(652.85, 6);
  });

  it('rests stand on a plane below: leg = pipe underside - shoe - plane - shoe', () => {
    const doc = apply(supportScene(), 'import_support_catalog', { catalog: (REST[0]?.params as { catalog: unknown }).catalog });
    const withAssembly = apply(doc, 'define_support_assembly', REST[1]?.params);
    const result = ok(withAssembly, 'place_supports', {
      line: HANGERS.line,
      assemblyId: 'SHOE',
      at: [{ leg: 1, distance: 2800 }],
      reference: { kind: 'elevation', elevationMm: 0 },
    });
    const row = (result.data as Placed).supports[0];
    expect(row?.legLengthMm).toBeCloseTo(4200 - 57.15 - 100 - 100, 6);
    const sheet = data<{ sheets: Array<{ content: string }> }>(result.document, 'export_support_drawing', {}).sheets[0]?.content;
    expect(sheet).toContain('REF EL +0');
    expect(sheet).toContain('LEG L = ');
  });
});

describe('refusals by name', () => {
  it('a plane on the wrong side, unknown, or not over the slab is refused with its code', () => {
    const doc = supportScene();
    expectRefusal(doc, 'place_supports', { ...HANGERS, reference: { kind: 'elevation', elevationMm: 4000 } }, 'HSP_REFERENCE_SIDE');
    expectRefusal(doc, 'place_supports', { ...HANGERS, reference: { kind: 'elevation', elevationMm: 4250 } }, 'HSP_REFERENCE_SIDE');
    expectRefusal(doc, 'place_supports', { ...HANGERS, reference: { kind: 'plane', plane: 'NOPE' } }, 'HSP_REFERENCE_UNKNOWN');
    expectRefusal(doc, 'place_supports', { ...HANGERS, reference: { kind: 'level', levelId: 'NOPE' } }, 'HSP_REFERENCE_UNKNOWN');
    expectRefusal(doc, 'place_supports', { ...HANGERS, reference: { kind: 'slab', slabId: 'NOPE' } }, 'HSP_REFERENCE_UNKNOWN');
    expectRefusal(
      doc,
      'place_supports',
      { ...HANGERS, reference: { kind: 'elevation', elevationMm: 5000 }, memberId: 'SB1' },
      'HSP_REFERENCE_INVALID',
    );
    const withLevel = apply(doc, 'add_level', { name: 'Roof', elevation: 5200, height: 3000 });
    const levelId = Object.keys(withLevel.building?.levels ?? {}).at(-1) as string;
    const slab = ok(withLevel, 'add_slab', {
      levelId,
      boundary: [
        [10000, 10000],
        [11000, 10000],
        [11000, 11000],
        [10000, 11000],
      ],
    });
    const slabId = (slab.data as { elementId: string }).elementId;
    const refusal = expectRefusal(
      slab.document,
      'place_supports',
      { ...HANGERS, reference: { kind: 'slab', slabId } },
      'HSP_REFERENCE_UNKNOWN',
    );
    expect(refusal.summary).toContain('is not over slab');
  });

  it('a rest cannot stand on a plane above the pipe', () => {
    const doc = apply(
      apply(supportScene(), 'import_support_catalog', { catalog: (REST[0]?.params as { catalog: unknown }).catalog }),
      'define_support_assembly',
      REST[1]?.params,
    );
    expectRefusal(
      doc,
      'place_supports',
      { line: HANGERS.line, assemblyId: 'SHOE', at: [{ leg: 1, distance: 2800 }], reference: { kind: 'elevation', elevationMm: 6000 } },
      'HSP_REFERENCE_SIDE',
    );
    expectRefusal(
      doc,
      'place_supports',
      { line: HANGERS.line, assemblyId: 'SHOE', at: [{ leg: 1, distance: 2800 }], reference: { kind: 'elevation', elevationMm: 4150 } },
      'HSP_REFERENCE_SIDE',
    );
  });

  it('is pure', () => {
    const doc = supportScene();
    expectPure(doc, () => execute(doc, 'place_supports', { ...HANGERS, reference: { kind: 'elevation', elevationMm: 5000 } }));
  });
});

describe('every reader handles a support without memberId', () => {
  const doc = byReference({ kind: 'elevation', elevationMm: 5000 });

  it('loads, check_supports, bom and the drawing', () => {
    const loads = data<{ supports: Array<{ loadN: number }> }>(doc, 'support_loads', { source: 'weight', contents: 'water' }).supports;
    expect(loads[0]?.loadN).toBeCloseTo(952.17, 2);
    const check = data<{ counts: { total: number }; supports: Array<{ utilisation: number }> }>(doc, 'check_supports', {});
    expect(check.counts.total).toBe(0);
    expect(check.supports[0]?.utilisation).toBeCloseTo(952.17 / 3300, 4);
    const sheet = data<{ sheets: Array<{ content: string }> }>(doc, 'export_support_drawing', {}).sheets[0]?.content;
    expect(sheet).toContain('REF EL +5000 EL 5000');
    expect(sheet).toContain('ROD L = 652.85');
  });

  it('derived bodies and clash bodies connect to the run only', () => {
    const id = placed(doc)[0]?.id as string;
    expect(doc.entities[`${id}/body`]?.kind).toBe('mesh');
    const bodies = externalBodies(doc).filter((body) => body.group === id);
    expect(bodies).toHaveLength(3);
    expect(bodies[0]?.connectedTo).toEqual(['run-8.1']);
  });

  it('persists, reloads and validates the slice (old files without reference still load)', () => {
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(getSupports(loaded).supports).toEqual(getSupports(doc).supports);
    const good = getSupports(doc);
    const [first] = good.supportOrder as [string];
    expect(supportsErrors(good)).toEqual([]);
    const one = { ...good, supportOrder: [first] };
    expect(supportsErrors({ ...one, supports: { [first]: { ...good.supports[first], memberId: 'SB1' } } })).toEqual([
      expect.stringContaining('memberId and reference are exclusive'),
    ]);
    expect(supportsErrors({ ...one, supports: { [first]: { ...good.supports[first], reference: { kind: 'wall' } } } })).not.toEqual([]);
    const { trapezes: _a, trapezeOrder: _b, ...old } = good;
    expect(supportsErrors(old)).toEqual([]);
    const oldDoc = { ...doc, systems: { ...doc.systems, supports: old as never } } as CadDocument;
    expect(getSupports(oldDoc).trapezeOrder).toEqual([]);
    expect(data<{ counts: { total: number } }>(oldDoc, 'check_supports', {}).counts.total).toBe(0);
  });
});
