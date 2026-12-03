/** relativeTo start points of route_duct and route_containment (S3P-CRD-06): resolved in the frame the command reads, then converted once. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getHvac } from '@aec/systems/hvac/model';
import { getElectrical } from '@aec/systems/electrical/model';
import { RELATIVE_ENTRY_COMMANDS } from '@aec/systems/coordinates/relativeEntry';
import { apply, expectRefusal } from '../../../helpers/commandAssertions';
import { GALV_SPEC, ahuDoc } from '../hvac/fixtures';
import { equipmentDoc, withSpec } from '../electrical/fixtures';

const near = (a: readonly number[] | undefined, b: readonly number[]): void =>
  b.forEach((value, index) => expect(a?.[index]).toBeCloseTo(value, 6));

const duct = (from: Record<string, unknown>, frame?: string): Record<string, unknown> => ({
  systemId: 'SA-1',
  specId: 'GALV-LP',
  shape: 'round',
  size: { diameterMm: 400 },
  from,
  legs: [{ direction: '+X', length: 3000 }],
  ...(frame === undefined ? {} : { frame }),
});
const tray = (from: Record<string, unknown>, frame?: string): Record<string, unknown> => ({
  specId: 'LADDER-300',
  type: 'ladder',
  widthMm: 300,
  segregation: 'lv_power',
  from,
  legs: [{ direction: '+X', length: 3000 }],
  ...(frame === undefined ? {} : { frame }),
});

describe('route_duct relative start', () => {
  it('starts at an offset from equipment, along the frame axes of the input frame', () => {
    const doc = apply(ahuDoc(), 'define_coordinate_system', { name: 'S90', origin: [0, 0, 0], rotationDegCcw: 90 });
    const world = apply(doc, 'route_duct', duct({ point: { relativeTo: { object: 'AHU-101' }, offset: [0, 0, 2000] } }));
    near(Object.values(getHvac(world).runs)[0]?.start, [0, 0, 3000]);
    const turned = apply(doc, 'route_duct', duct({ point: { relativeTo: { object: 'AHU-101' }, offset: [1000, 0, 0] } }, 'S90'));
    near(Object.values(getHvac(turned).runs)[0]?.start, [0, 1000, 1000]);
  });

  it('refuses an unknown target without changing the document', () => {
    const doc = ahuDoc();
    const result = expectRefusal(
      doc,
      'route_duct',
      duct({ point: { relativeTo: { object: 'NOPE' } } }),
      'HVC_RELATIVE_INVALID',
      'from.point',
    );
    expect(result.summary).toContain('NOPE');
    expect(execute(doc, 'route_duct', duct({ point: { relativeTo: { previous: true } } })).error?.code).toBe('HVC_RELATIVE_INVALID');
  });
});

describe('route_containment relative start', () => {
  it('starts at an offset from equipment and refuses unknown targets', () => {
    const doc = withSpec(equipmentDoc());
    const next = apply(doc, 'route_containment', tray({ point: { relativeTo: { object: 'MCC-1' }, offset: [0, 0, 4000] } }));
    near(Object.values(getElectrical(next).runs)[0]?.start, [0, 0, 4000 + 1100]);
    expectRefusal(doc, 'route_containment', tray({ point: { relativeTo: { object: 'NOPE' } } }), 'ELC_RELATIVE_INVALID', 'from.point');
  });

  it('is listed with the other relative-entry commands', () => {
    expect(RELATIVE_ENTRY_COMMANDS).toEqual(expect.arrayContaining(['route_duct', 'route_containment']));
    expect(GALV_SPEC.id).toBe('GALV-LP');
  });
});

describe('an unknown frame with a relative start point', () => {
  it('reports the frame refusal of the command, not a relative-point one', () => {
    const doc = ahuDoc();
    expectRefusal(doc, 'route_duct', duct({ point: { relativeTo: { object: 'AHU-101' } } }, 'NOFRAME'), 'HVC_FRAME_UNSUPPORTED');
    expectRefusal(
      withSpec(equipmentDoc()),
      'route_containment',
      tray({ point: { relativeTo: { object: 'MCC-1' } } }, 'NOFRAME'),
      'ELC_FRAME_UNSUPPORTED',
    );
  });
});
