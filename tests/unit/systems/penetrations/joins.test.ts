/** Penetrations across duct and tray services, openings in walls, and the joins: clash exemption, IFC, integrity, To Do List, stale openings (SVC-M4). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getPenetrations } from '@aec/systems/penetrations/model';
import { apply, data, ok } from '../../../helpers/commandAssertions';
import { mainDoc } from '../hvac/fixtures';
import { trayDoc } from '../electrical/fixtures';
import { pipeThroughSlab } from './fixtures';

interface Found {
  crossings: Array<{ sourceKind: string; hostKind: string; status: string; shape: string; outerSizeMm: number[] }>;
  counts: { total: number; byCode: Record<string, number> };
}

const WALL_ACROSS_TRAY = {
  points: [
    [10000, -2000],
    [10000, 2000],
  ],
  thickness: 200,
  height: 6000,
};

describe('services of every plugin', () => {
  it('finds an HVAC duct through a slab and a wall (round section from the sized run)', () => {
    let doc = mainDoc({ diameterMm: 400 });
    doc = apply(doc, 'add_slab', {
      boundary: [
        [4500, 3000],
        [6500, 3000],
        [6500, 5000],
        [4500, 5000],
      ],
      thickness: 200,
      offset: 3000,
    });
    doc = apply(doc, 'draw_walls', {
      points: [
        [3500, -2000],
        [3500, 2000],
      ],
      thickness: 200,
      height: 3000,
    });
    const found = data<Found>(doc, 'find_penetrations', {});
    expect(found.crossings.map((crossing) => [crossing.sourceKind, crossing.hostKind, crossing.shape]).sort()).toEqual([
      ['duct', 'slab', 'round'],
      ['duct', 'wall', 'round'],
    ]);
    expect(found.crossings[0]?.outerSizeMm[0]).toBeCloseTo(400, 3);
    const made = data<{ penetrations: Array<{ innerDiameterMm: number }> }>(doc, 'request_provision', { clearanceMm: 50 }).penetrations;
    expect(made.map((provision) => provision.innerDiameterMm)).toEqual([500, 500]);
  });

  it('finds an electrical tray through a wall (rect) and a window of the wall opens it', () => {
    const doc = apply(trayDoc(), 'draw_walls', WALL_ACROSS_TRAY);
    const found = data<Found>(doc, 'find_penetrations', {});
    expect(found.crossings).toHaveLength(1);
    expect(found.crossings[0]).toMatchObject({ sourceKind: 'tray', hostKind: 'wall', shape: 'rect', status: 'unopened' });
    const wallId = Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'wall')?.id as string;
    const opened = apply(doc, 'add_window', { wallId, offset: 2000, width: 1200, height: 2000, sillHeight: 3000 });
    expect(data<Found>(opened, 'find_penetrations', {}).crossings[0]?.status).toBe('opened');
  });
});

describe('clash exemption', () => {
  it('a duct through a wall clashes until its provision is approved (a request exempts nothing)', () => {
    const doc = apply(mainDoc({ diameterMm: 400 }), 'draw_walls', {
      points: [
        [3500, -2000],
        [3500, 2000],
      ],
      thickness: 200,
      height: 3000,
    });
    const clashes = (d: typeof doc): number => (data<{ clashes: unknown[] }>(d, 'check_clashes', {}).clashes ?? []).length;
    expect(clashes(doc)).toBeGreaterThan(0);
    const requested = apply(doc, 'request_provision', {});
    expect(clashes(requested)).toBe(clashes(doc));
    const ids = getPenetrations(requested).order;
    expect(clashes(apply(requested, 'set_provision_status', { provisionIds: ids, status: 'approved' }))).toBe(0);
  });
});

describe('IFC, integrity and To Do List', () => {
  it('exports IfcOpeningElement + IfcRelVoidsElement and a sleeve IfcPipeSegment (USERDEFINED, SLEEVE)', () => {
    const { doc } = pipeThroughSlab();
    const requestedSleeve = apply(doc, 'request_provision', { type: 'sleeve' });
    const proxy = data<{ ifc: string }>(requestedSleeve, 'export_ifc', {}).ifc;
    expect(proxy).toContain('.PROVISIONFORVOID.');
    expect(proxy).not.toContain('IFCOPENINGELEMENT');
    expect(proxy).not.toContain('IFCRELVOIDSELEMENT');
    const sleeve = apply(requestedSleeve, 'set_provision_status', {
      provisionIds: getPenetrations(requestedSleeve).order,
      status: 'approved',
    });
    const ifc = data<{ ifc: string }>(sleeve, 'export_ifc', {}).ifc;
    expect(ifc).toContain('IFCOPENINGELEMENT');
    expect(ifc).toContain('IFCRELVOIDSELEMENT');
    expect(ifc).toMatch(/IFCPIPESEGMENT\('[^']+',\$,'Sleeve [^']+',\$,'SLEEVE'.*\.USERDEFINED\.\)/);
    expect(ifc).toContain('IFCRELFILLSELEMENT');
    expect(ifc).toContain('Pset_llullPenetration');
    const opening = apply(apply(doc, 'request_provision', { type: 'opening' }), 'set_provision_status', {
      provisionIds: getPenetrations(apply(doc, 'request_provision', { type: 'opening' })).order,
      status: 'approved',
    });
    const plain = data<{ ifc: string }>(opening, 'export_ifc', {}).ifc;
    expect(plain).toContain('IFCOPENINGELEMENT');
    expect(plain).not.toContain("'SLEEVE'");
    const rejected = apply(sleeve, 'set_provision_status', { provisionIds: getPenetrations(sleeve).order, status: 'rejected' });
    expect(data<{ ifc: string }>(rejected, 'export_ifc', {}).ifc).not.toContain('IFCOPENINGELEMENT');
  });

  it('deleting the host or the service drops its provisions (cascade) and says so', () => {
    const { doc, slabId, pipeId } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', {});
    const byHost = execute(requested, 'delete_building_element', { elementIds: [slabId] });
    expect(getPenetrations(byHost.document).order).toEqual([]);
    expect(byHost.summary).toContain('Dropped 1 provision');
    expect(getPenetrations(apply(requested, 'delete_building_element', { elementIds: [pipeId] })).order).toEqual([]);
    expect(data<{ findings: unknown[] }>(byHost.document, 'check_integrity', {}).findings).toEqual([]);
  });

  it('a cut slab opening is frozen: moving the pipe leaves the provision stale (not dragged along) and remove_provision clears the finding', () => {
    const { doc, pipeId } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', {});
    const id = getPenetrations(requested).order[0] as string;
    const approved = apply(requested, 'set_provision_status', { provisionIds: [id], status: 'approved' });
    const cut = ok(approved, 'create_openings_from_provisions', {}).document;
    const before = getPenetrations(cut).provisions[id]?.point;
    const moved = apply(cut, 'move_building_element', { elementIds: [pipeId], delta: [400, 0] });
    expect(getPenetrations(moved).provisions[id]?.point).toEqual(before);
    const check = data<{ findings: Array<{ code: string; fixCommand: string }> }>(moved, 'check_penetrations', {});
    expect(check.findings.map((finding) => finding.code).sort()).toEqual(['SVC_PROVISION_STALE', 'SVC_UNOPENED_CROSSING']);
    const fixed = apply(moved, check.findings.find((finding) => finding.code === 'SVC_PROVISION_STALE')?.fixCommand as string, {
      provisionIds: [id],
    });
    expect(data<{ findings: Array<{ code: string }> }>(fixed, 'check_penetrations', {}).findings.map((finding) => finding.code)).toEqual([
      'SVC_UNOPENED_CROSSING',
    ]);
  });
});
