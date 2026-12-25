import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';

interface Envelope {
  check: string;
  status: string;
  items: { code: string; status: string; ids: string[]; findingKey: string; values: Record<string, number> }[];
  inputsHash: string;
  reviewRequired: boolean;
}

function instance(doc: CadDocument, name: string): { doc: CadDocument; id: string } {
  const box = execute(doc, 'add_box', { size: [1, 1, 1] });
  const withComponent = execute(box.document, 'create_component', { name, entityIds: [box.affected[0]] }).document;
  const componentId = Object.keys(withComponent.components).at(-1);
  const inserted = execute(withComponent, 'insert_instance', { componentId });
  return { doc: inserted.document, id: inserted.affected[0] ?? '' };
}

function hinge(): { doc: CadDocument; jointId: string; a: string; b: string } {
  const a = instance(createEmptyDocument(), 'A');
  const b = instance(a.doc, 'B');
  const joint = execute(b.doc, 'add_joint', { kind: 'revolute', a: { instanceId: a.id }, b: { instanceId: b.id }, axis: 'z' });
  return { doc: joint.document, jointId: joint.affected[0] ?? '', a: a.id, b: b.id };
}

const check = (doc: CadDocument): { envelope: Envelope; summary: string; document: CadDocument; affected: string[] } => {
  const result = execute(doc, 'check_mechanism', {});
  return { envelope: result.data as Envelope, summary: result.summary, document: result.document, affected: result.affected };
};

function dynamicsDoc(withMotor: boolean, secondJoint: boolean): CadDocument {
  const actions = [
    { command: 'add_box', as: 'base', params: { size: [10, 10, 10] } },
    { command: 'add_box', as: 'link', params: { size: [10, 10, 10], position: [20, 0, 0] } },
    { command: 'add_rigid_body', params: { id: 'frame', entityIds: ['$base'], fixed: true } },
    { command: 'add_rigid_body', params: { id: 'arm', entityIds: ['$link'] } },
    {
      command: 'add_body_joint',
      params: { id: 'j1', kind: 'revolute', child: 'arm', parent: 'frame', anchor: [0, 0, 0], axis: [0, 1, 0] },
    },
    ...(secondJoint
      ? [
          {
            command: 'add_body_joint',
            params: { id: 'j2', kind: 'revolute', child: 'arm', parent: 'frame', anchor: [0, 0, 5], axis: [0, 1, 0] },
          },
        ]
      : []),
    ...(withMotor ? [{ command: 'add_motor', params: { joint: 'j1', kind: 'speed', rpm: 60, maxTorque: 10 } }] : []),
  ];
  return execute(createEmptyDocument(), 'build_project', { actions }).document;
}

type Pin = readonly [string, string, string, readonly [number, number, number], ('revolute' | 'prismatic' | 'spherical')?];

/** Links (bodies) pinned about +Y at the given points: [id, parent, child, anchor]; a prismatic joint slides along +X. */
function linkage(bodies: readonly string[], pins: readonly Pin[], more: readonly object[] = []): CadDocument {
  const result = execute(createEmptyDocument(), 'build_project', {
    actions: [
      ...bodies.flatMap((id, i) => [
        { command: 'add_box', as: id, params: { size: [10, 10, 10], position: [20 * i, 0, 0] } },
        { command: 'add_rigid_body', params: { id: `body-${id}`, entityIds: [`$${id}`] } },
      ]),
      ...pins.map(([id, parent, child, anchor, kind = 'revolute']) => ({
        command: 'add_body_joint',
        params: {
          id,
          kind,
          parent: parent === 'ground' ? 'ground' : `body-${parent}`,
          child: child === 'ground' ? 'ground' : `body-${child}`,
          anchor,
          axis: kind === 'prismatic' ? [1, 0, 0] : [0, 1, 0],
        },
      })),
      ...more,
    ],
  });
  expect(result.summary).not.toMatch(/rejected|failed/);
  return result.document;
}
const FOUR_BAR: readonly Pin[] = [
  ['o2', 'ground', 'crank', [0, 0, 0]],
  ['a', 'crank', 'coupler', [0, 0, 30]],
  ['o4', 'ground', 'rocker', [90, 0, 0]],
  ['b', 'coupler', 'rocker', [80, 0, 60]],
];

describe('mobility of closed loops (audit C-17)', () => {
  // planar Grubler: M = 3 (n - 1) - 2 j, with n links including the frame
  it('a planar four-bar has 1 freedom (3·3 - 2·4), not 6·3 - 5·4 = -2; its motor drives it', () => {
    const [item] = check(linkage(['crank', 'coupler', 'rocker'], FOUR_BAR)).envelope.items;
    expect(item?.code).toBe('FPR_MECH_UNDERCONSTRAINED');
    expect(item?.values).toEqual({ mobility: 1, bodies: 3, joints: 4, drives: 0, redundant: 3 });
    const motor = [{ command: 'add_motor', params: { joint: 'o2', kind: 'speed', rpm: 60, maxTorque: 10 } }];
    expect(check(linkage(['crank', 'coupler', 'rocker'], FOUR_BAR, motor)).envelope.items[0]?.code).toBe('FPR_MECH_OK');
  });

  it('a slider-crank has 1 freedom, a planar five-bar 2 (3·4 - 2·5)', () => {
    const slider = linkage(
      ['crank', 'rod', 'piston'],
      [
        ['o', 'ground', 'crank', [0, 0, 0]],
        ['pin', 'crank', 'rod', [0, 0, 30]],
        ['wrist', 'rod', 'piston', [100, 0, 0]],
        ['bore', 'ground', 'piston', [100, 0, 0], 'prismatic'],
      ],
    );
    expect(check(slider).envelope.items[0]?.values['mobility']).toBe(1);
    const five = linkage(
      ['p', 'q', 'r', 's'],
      [
        ['j1', 'ground', 'p', [0, 0, 0]],
        ['j2', 'p', 'q', [0, 0, 30]],
        ['j3', 'q', 'r', [40, 0, 70]],
        ['j4', 'r', 's', [90, 0, 40]],
        ['j5', 'ground', 's', [90, 0, 0]],
      ],
    );
    expect(check(five).envelope.items[0]?.values['mobility']).toBe(2);
  });

  it('a pinned triangle, a braced four-bar and two bars pinned in one straight line are structures', () => {
    const triangle = linkage(
      ['p', 'q'],
      [
        ['j1', 'ground', 'p', [0, 0, 0]],
        ['j2', 'p', 'q', [40, 0, 50]],
        ['j3', 'ground', 'q', [90, 0, 0]],
      ],
    );
    // the middle pin of the straight pair can start to move sideways (rank gives 1 freedom at the drawn pose) but cannot go anywhere
    const straight = linkage(
      ['p', 'q'],
      [
        ['j1', 'ground', 'p', [0, 0, 0]],
        ['j2', 'p', 'q', [40, 0, 0]],
        ['j3', 'ground', 'q', [90, 0, 0]],
      ],
    );
    const braced = linkage(
      ['crank', 'coupler', 'rocker', 'brace'],
      [...FOUR_BAR, ['k1', 'crank', 'brace', [0, 0, 20]], ['k2', 'brace', 'rocker', [85, 0, 30]]],
    );
    for (const doc of [triangle, straight, braced]) {
      const [item] = check(doc).envelope.items;
      expect(item?.code).toBe('FPR_MECH_LOCKED');
      expect(item?.values['mobility']).toBeLessThanOrEqual(0);
    }
  });

  it('a parallelogram four-bar drawn flat (a change point: 2 instantaneous freedoms) moves with 1', () => {
    const flat = linkage(
      ['crank', 'coupler', 'rocker'],
      [
        ['o2', 'ground', 'crank', [0, 0, 0]],
        ['a', 'crank', 'coupler', [30, 0, 0]],
        ['o4', 'ground', 'rocker', [90, 0, 0]],
        ['b', 'coupler', 'rocker', [120, 0, 0]],
      ],
    );
    expect(check(flat).envelope.items[0]?.values['mobility']).toBe(1);
  });

  it('a four-bar of assembly instances (add_joint) has 1 freedom too', () => {
    let doc = createEmptyDocument();
    const ids = ['frame', 'crank', 'coupler', 'rocker'].map((name) => {
      const next = instance(doc, name);
      doc = next.doc;
      return next.id;
    });
    for (const [a, b, pivot] of [
      [0, 1, [0, 0, 0]],
      [1, 2, [0, 30, 0]],
      [0, 3, [90, 0, 0]],
      [2, 3, [80, 60, 0]],
    ] as const)
      doc = execute(doc, 'add_joint', {
        kind: 'revolute',
        a: { instanceId: ids[a] },
        b: { instanceId: ids[b] },
        axis: 'z',
        pivot,
      }).document;
    expect(check(doc).envelope.items[0]?.values).toEqual({ mobility: 1, bodies: 4, joints: 4, drives: 0, redundant: 3 });
  });

  it.each([
    ['revolute', 1],
    ['prismatic', 1],
    ['cylindrical', 2],
    ['pin_slot', 2],
    ['planar', 3],
    ['ball', 3],
  ])('a lone %s joint leaves its own %i freedom(s)', (kind, freedoms) => {
    const a = instance(createEmptyDocument(), 'A');
    const b = instance(a.doc, 'B');
    const slot = kind === 'pin_slot' ? { slotAxis: 'x' } : {};
    const { document, summary } = execute(b.doc, 'add_joint', {
      kind,
      a: { instanceId: a.id },
      b: { instanceId: b.id },
      axis: 'z',
      ...slot,
    });
    expect(check(document).envelope.items[0]?.values['mobility'], summary).toBe(freedoms);
  });
});

describe('check_mechanism', () => {
  it('a single hinge has mobility 1 and no drive: warn FPR_MECH_UNDERCONSTRAINED with the counts', () => {
    const { doc, jointId } = hinge();
    const { envelope, summary, affected } = check(doc);
    expect(envelope.check).toBe('mechanism');
    expect(envelope.status).toBe('warn');
    expect(envelope.reviewRequired).toBe(true);
    expect(envelope.items).toHaveLength(1);
    const [item] = envelope.items;
    expect(item?.code).toBe('FPR_MECH_UNDERCONSTRAINED');
    expect(item?.ids).toEqual([jointId]);
    expect(item?.findingKey).toBe(`mechanism:FPR_MECH_UNDERCONSTRAINED:${jointId}`);
    expect(item?.values).toEqual({ mobility: 1, bodies: 2, joints: 1, drives: 0 });
    expect(summary).toContain('check_mechanism: warn');
    expect(affected).toEqual([]);
  });

  it('a drive relation couples two hinges: mobility 1, driven by the relation, so FPR_MECH_OK', () => {
    const { doc, jointId, b } = hinge();
    const c = instance(doc, 'C');
    const second = execute(c.doc, 'add_joint', { kind: 'revolute', a: { instanceId: b }, b: { instanceId: c.id }, axis: 'z' });
    const coupled = execute(second.document, 'add_drive_relation', { driver: jointId, driven: second.affected[0], ratio: 2 });
    const { envelope } = check(coupled.document);
    expect(envelope.items.map((item) => item.code)).toEqual(['FPR_MECH_OK']);
    expect(envelope.items[0]?.values).toEqual({ mobility: 1, bodies: 3, joints: 2, drives: 1 });
    expect(envelope.status).toBe('pass');
  });

  it('a motor-driven dynamics hinge is FPR_MECH_OK', () => {
    const { envelope } = check(dynamicsDoc(true, false));
    expect(envelope.items.map((item) => [item.code, item.status])).toEqual([['FPR_MECH_OK', 'pass']]);
    expect(envelope.items[0]?.values).toEqual({ mobility: 1, bodies: 2, joints: 1, drives: 1 });
  });

  it('a body pinned twice to the ground is over-constrained: fail FPR_MECH_LOCKED', () => {
    const { envelope } = check(dynamicsDoc(false, true));
    expect(envelope.status).toBe('fail');
    expect(envelope.items[0]?.code).toBe('FPR_MECH_LOCKED');
    expect(envelope.items[0]?.values['mobility']).toBe(-4);
    expect(envelope.items[0]?.ids).toEqual(['j1', 'j2']);
  });

  it('kinematic and dynamics models are each reported', () => {
    const { doc } = hinge();
    const both = { ...dynamicsDoc(true, false), joints: doc.joints, jointOrder: doc.jointOrder };
    expect(check(both).envelope.items.map((item) => item.code)).toEqual(['FPR_MECH_UNDERCONSTRAINED', 'FPR_MECH_OK']);
  });

  it('no joints: not_run FPR_MECH_NONE, unchanged document', () => {
    const doc = createEmptyDocument();
    const { envelope, document } = check(doc);
    expect(envelope.status).toBe('not_run');
    expect(envelope.items.map((item) => item.code)).toEqual(['FPR_MECH_NONE']);
    expect(document).toBe(doc);
  });

  it('dynamics model without joints is not a mechanism either', () => {
    const doc = dynamicsDoc(false, false);
    const empty = { ...doc, dynamics: { ...doc.dynamics!, joints: {} } };
    expect(check(empty).envelope.status).toBe('not_run');
  });

  it('is pure and deterministic', () => {
    const { doc } = hinge();
    const before = JSON.stringify(doc);
    const first = check(doc);
    expect(JSON.stringify(doc)).toBe(before);
    expect(first.document).toBe(doc);
    expect(check(doc).envelope.inputsHash).toBe(first.envelope.inputsHash);
  });
});
