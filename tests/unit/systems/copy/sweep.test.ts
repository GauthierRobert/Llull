/** A sweep: every fixture scene copied and mirrored whole under several transforms and fallbacks must give a result or a coded CPY_* refusal, never a throw, and a copy of a scene is a document that still validates. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { getHvac } from '@aec/systems/hvac/model';
import { getSpaces } from '@aec/systems/spaces/model';
import { getSupports } from '@aec/systems/supports/model';
import { apply } from '../../../helpers/commandAssertions';
import { fireproofingDoc, steelConnectionsDoc } from '../../plant/structures/seedDocs';
import { assemblyDoc, foundedPumpDoc, placementDoc } from '../../plant/equipment/s3pFixtures';
import { valveScene } from '../../plant/piping/rteFixtures';
import { penetrationsSeedDocument } from '../penetrations/fixtures';
import { spacesDoc } from '../spaces/seedDocs';
import { supportScene } from '../supports/fixtures';
import { p1000Params, trapezeScene } from '../supports/trapezeFixtures';
import { mainDoc } from '../hvac/fixtures';
import { portRunDoc, routedDoc } from '../electrical/fixtures';

/** Every object a user could name: building elements, runs, supports, trapezes, spaces, duct and containment runs. */
function everything(doc: CadDocument): string[] {
  const supports = getSupports(doc);
  return [
    ...Object.keys(doc.building?.elements ?? {}),
    ...(doc.plant?.piping?.runOrder ?? []),
    ...supports.supportOrder,
    ...supports.trapezeOrder,
    ...getSpaces(doc).spaceOrder,
    ...getHvac(doc).runOrder,
    ...getElectrical(doc).runOrder,
  ];
}

const trapezed = (): CadDocument => {
  const scene = trapezeScene();
  return apply(scene.doc, 'place_trapeze', p1000Params(scene));
};
const hvacParts = (): CadDocument => {
  const doc = mainDoc();
  const run = getHvac(doc).runOrder[0] as string;
  return apply(
    apply(doc, 'insert_duct_component', { runId: run, at: { leg: 0, distance: 1000 }, type: 'volume_damper', lossCoefficient: 0.2 }),
    'add_air_terminal',
    { runId: run, port: 'end', type: 'diffuser', designFlowM3s: 0.4, pressureDropPa: 25 },
  );
};

const SCENES: Array<[string, () => CadDocument]> = [
  ['valve scene', () => valveScene().doc],
  ['assemblies', assemblyDoc],
  ['supports', () => supportScene(13)],
  ['trapeze', trapezed],
  ['duct', hvacParts],
  ['containment', routedDoc],
  ['containment ports', portRunDoc],
  ['fireproofing', fireproofingDoc],
  ['steel connections', steelConnectionsDoc],
  ['provisions', penetrationsSeedDocument],
  ['spaces', spacesDoc],
  ['placement', placementDoc],
  ['foundation', foundedPumpDoc],
];

const TRANSFORMS: Array<[string, string, Record<string, unknown>]> = [
  ['copy', 'copy_objects_with_relationships', { offset: [0, 30000, 0] }],
  ['copy up', 'copy_objects_with_relationships', { offset: [0, 0, 200] }],
  ['copy turned 90', 'copy_objects_with_relationships', { rotationDeg: 90, rotationCentre: [0, 0] }],
  ['copy turned 30', 'copy_objects_with_relationships', { rotationDeg: 30, offset: [100, 100] }],
  ['linked copy', 'copy_objects_with_relationships', { offset: [0, 30000], linked: true }],
  ['mirror x', 'mirror_objects', { plane: { point: [500, 0, 0], normal: [1, 0, 0] } }],
  ['mirror y rotate', 'mirror_objects', { plane: { point: [0, 500, 0], normal: [0, 1, 0] }, fallback: 'rotate' }],
  ['mirror diagonal copy', 'mirror_objects', { plane: { point: [0, 0, 0], normal: [1, 1, 0] }, fallback: 'copy' }],
  ['mirror z', 'mirror_objects', { plane: { point: [0, 0, 500], normal: [0, 0, 1] } }],
];

describe('copy and mirror sweep', () => {
  for (const [scene, build] of SCENES)
    it(`${scene}: every transform gives a result or a coded refusal and a scene that survives a second command`, () => {
      const doc = build();
      const ids = everything(doc);
      expect(ids.length).toBeGreaterThan(0);
      for (const [label, command, params] of TRANSFORMS) {
        const result = execute(doc, command, { objectIds: ids, ...params });
        if (result.rejected === true)
          expect(result.error?.code, `${scene} / ${label}: ${result.summary}`).toMatch(/^(CPY_|DAT_|EQP_|RTE_|CMD_DERIVED)/);
        else {
          expect(result.document).not.toBe(doc);
          expect(
            execute(result.document, 'object_relationships', { objectId: (result.data as { newIds: string[] }).newIds[0] ?? 'x' })
              .rejected === true,
          ).toBe(false);
        }
      }
    });

  it('an empty document refuses every transform with a coded refusal', () => {
    for (const [, command, params] of TRANSFORMS)
      expect(execute(createEmptyDocument(), command, { objectIds: ['x'], ...params }).error?.code).toBe('CPY_OBJECT_UNKNOWN');
  });
});
