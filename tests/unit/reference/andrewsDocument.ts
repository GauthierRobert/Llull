/** Andrews' squeezer as a document built through the commands (PHY-10 plan of VC-DRV-32): metres, boxes at the centres of mass with measured mass and inertia. */
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { ANDREWS } from './andrewsModel';

type P = [number, number, number];
const unit = (angle: number): P => [Math.cos(angle), Math.sin(angle), 0];
const plus = (a: P, b: P, scale = 1): P => [a[0] + scale * b[0], a[1] + scale * b[1], 0];

function step(doc: CadDocument, command: string, params: Record<string, unknown>): { doc: CadDocument; id: string } {
  const result = execute(doc, command, params);
  if (result.affected.length === 0 && command !== 'set_units' && command !== 'set_gravity')
    throw new Error(`${command}: ${result.summary}`);
  return { doc: result.document, id: result.affected[0] ?? '' };
}

export function andrewsDocument(): CadDocument {
  const p = ANDREWS.parameters;
  const g = (key: string): number => p[key] ?? Number.NaN;
  const [be, th, ga, ph, de, om, ep] = ANDREWS.q0 as [number, number, number, number, number, number, number];
  const pivotA: P = [g('xa'), g('ya'), 0];
  const pivotB: P = [g('xb'), g('yb'), 0];
  const hingeP: P = [g('rr') * Math.cos(be), g('rr') * Math.sin(be), 0];
  const hingeH = plus(hingeP, unit(be + th), -g('d'));
  const rod4Start = plus(pivotA, unit(de), g('zt'));
  const rod6Start = plus(pivotA, unit(ep - Math.PI / 2), g('u'));
  const parts: { id: string; mass: number; inertia: number; com: P }[] = [
    { id: 'b1', mass: g('m1'), inertia: g('i1'), com: [g('ra') * Math.cos(be), g('ra') * Math.sin(be), 0] },
    { id: 'b2', mass: g('m2'), inertia: g('i2'), com: plus(hingeP, unit(be + th), -g('da')) },
    { id: 'b3', mass: g('m3'), inertia: g('i3'), com: plus(plus(pivotB, unit(ga), g('sa')), unit(ga + Math.PI / 2), g('sb')) },
    { id: 'b5', mass: g('m5'), inertia: g('i5'), com: plus(plus(pivotA, unit(de), g('ta')), unit(de + Math.PI / 2), g('tb')) },
    { id: 'b4', mass: g('m4'), inertia: g('i4'), com: plus(rod4Start, unit(ph + de - Math.PI / 2), g('e') - g('ea')) },
    { id: 'b7', mass: g('m7'), inertia: g('i7'), com: plus(plus(pivotA, unit(ep), g('ua')), unit(ep + Math.PI / 2), g('ub')) },
    { id: 'b6', mass: g('m6'), inertia: g('i6'), com: plus(rod6Start, unit(om + ep), g('zf') - g('fa')) },
  ];
  let doc = step(createEmptyDocument(), 'set_units', { units: 'm' }).doc;
  for (const part of parts) {
    const box = step(doc, 'add_box', { size: [0.004, 0.004, 0.004], position: part.com, anchor: 'center' });
    doc = step(box.doc, 'add_rigid_body', {
      entityIds: [box.id],
      id: part.id,
      massKg: part.mass,
      inertiaKgM2: [part.inertia, part.inertia, part.inertia, 0, 0, 0],
    }).doc;
  }
  const revolute = (id: string, child: string, parent: string, anchor: P): void => {
    doc = step(doc, 'add_body_joint', { kind: 'revolute', id, child, parent, anchor, axis: [0, 0, 1] }).doc;
  };
  revolute('beta', 'b1', 'ground', [0, 0, 0]);
  revolute('Theta', 'b2', 'b1', hingeP);
  revolute('gamma', 'b3', 'ground', pivotB);
  revolute('delta', 'b5', 'ground', pivotA);
  revolute('Phi', 'b4', 'b5', rod4Start);
  revolute('epsilon', 'b7', 'ground', pivotA);
  revolute('Omega', 'b6', 'b7', rod6Start);
  revolute('h3', 'b3', 'b2', hingeH);
  revolute('h4', 'b4', 'b2', hingeH);
  revolute('h6', 'b6', 'b2', hingeH);
  doc = step(doc, 'set_gravity', { gravity: [0, 0, 0] }).doc;
  const forkEnd = plus(plus(pivotB, unit(ga), g('sd')), unit(ga - Math.PI / 2), g('sc'));
  doc = step(doc, 'add_spring', {
    bodyA: 'b3',
    bodyB: 'ground',
    pointA: forkEnd,
    pointB: [g('xc'), g('yc'), 0],
    stiffness: g('c0'),
    freeLengthMm: g('l0') * 1000,
  }).doc;
  doc = step(doc, 'add_load_schedule', { kind: 'torque', joint: 'beta', constant: g('mom'), id: 'squeeze_motor' }).doc;
  return doc;
}
