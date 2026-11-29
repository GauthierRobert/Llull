/** A document that exercises every part of the USD exchange: shapes, a mesh with uvs / normals, a material with textures, a component with instances and an instance array, a group, a light and a camera. */

import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import { type CadDocument, createEmptyDocument, DEFAULT_LAYER_ID } from '@core/model/types';
import { sha256Hex } from '@lib/sha256';
import { encodePng } from '@lib/png';
import { toBase64, memoryImageAssets } from './imageHeaderFixtures';
import { apply } from './commandAssertions';
import { execute } from '@core/commands/registry';

/** A valid 4x4 RGBA PNG. */
export const realPng = (shade: number): Uint8Array =>
  encodePng(
    4,
    4,
    Uint8Array.from({ length: 64 }, (_, i) => (i % 4 === 3 ? 255 : (i * 7 + shade) % 256)),
  );

const TETRA = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3] };

export interface UsdFixture {
  readonly doc: CadDocument;
  readonly ctx: ExecutionContext;
  readonly assets: ReturnType<typeof memoryImageAssets>;
}

export function usdFixture(): UsdFixture {
  const assets = memoryImageAssets({}, sha256Hex);
  const ctx: ExecutionContext = { ...defaultContext(), imageAssets: assets };
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [10, 20, 30], position: [5, 6, 7] });
  const boxId = doc.order[0] as string;
  doc = apply(doc, 'set_entity_name', { id: boxId, name: 'Plate' });
  doc = apply(doc, 'add_cylinder', { radius: 4, height: 50, position: [20, 0, 0] });
  const pinId = doc.order[1] as string;
  doc = apply(doc, 'set_entity_name', { id: pinId, name: 'Pin' });
  doc = apply(doc, 'group_entities', { ids: [boxId, pinId], name: 'Pair' });
  doc = {
    ...doc,
    components: {
      bolt: {
        id: 'bolt',
        name: 'Bolt',
        entities: {
          'bolt-box': {
            id: 'bolt-box',
            kind: 'box',
            size: [2, 2, 8],
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            layerId: DEFAULT_LAYER_ID,
            color: '#aa5500',
          },
          'bolt-cyl': {
            id: 'bolt-cyl',
            kind: 'cylinder',
            radius: 1,
            height: 3,
            position: [0, 0, 8],
            rotation: [0, 0, 0],
            layerId: DEFAULT_LAYER_ID,
            color: '#aa5500',
          },
        },
        order: ['bolt-box', 'bolt-cyl'],
      },
    },
  };
  doc = apply(doc, 'insert_instance', { componentId: 'bolt', position: [100, 0, 0] });
  doc = apply(doc, 'insert_instance', { componentId: 'bolt', position: [100, 50, 0], rotation: [0.3, 0.2, 0.1], scale: [1, 2, 1] });
  doc = apply(doc, 'add_instance_array', {
    componentId: 'bolt',
    counts: [3, 2, 1],
    step: [30, 30, 0],
    origin: [0, 200, 0],
    rotation: [0, 0, 0.5],
  });
  doc = {
    ...doc,
    entities: {
      ...doc.entities,
      tetra: {
        id: 'tetra',
        kind: 'mesh',
        mesh: { ...TETRA, uvs: [0, 0, 1, 0, 0, 1, 1, 1], normals: [0, 0, -1, 0, -1, 0, -1, 0, 0, 0.57735, 0.57735, 0.57735] },
        position: [0, 0, 100],
        rotation: [0.1, 0.2, 0.3],
        layerId: DEFAULT_LAYER_ID,
        color: '#00ff00',
        name: 'Tetra',
      },
    },
    order: [...doc.order, 'tetra'],
  };
  const albedo = execute(doc, 'import_texture', { name: 'albedo', base64: toBase64(realPng(1)) }, ctx);
  const normal = execute(albedo.document, 'import_texture', { name: 'bump', base64: toBase64(realPng(9)), colorSpace: 'linear' }, ctx);
  doc = normal.document;
  doc = apply(doc, 'create_material', { name: 'steel', density: 7850, densityUnit: 'kg/m^3', color: '#999999' });
  doc = execute(
    doc,
    'set_material_appearance',
    {
      material: 'steel',
      baseColor: { value: '#336699', texture: albedo.affected[0] },
      metalness: 0.8,
      roughness: 0.3,
      normal: { texture: normal.affected[0], normalScale: 1.5 },
      emission: '#ff8000',
      emissionStrength: 3,
      transmission: 0.25,
      ior: 1.4,
      coat: 0.6,
      coatRoughness: 0.2,
    },
    ctx,
  ).document;
  doc = apply(doc, 'assign_material', { materialName: 'steel', entityIds: [boxId, 'tetra'] });
  doc = apply(doc, 'add_light', {
    lightType: 'sun',
    intensity: 4,
    color: '#fff0e0',
    position: [0, 0, 500],
    target: [0, 0, 0],
    name: 'Sun',
  });
  doc = apply(doc, 'add_light', {
    lightType: 'spot',
    intensity: 40,
    position: [100, 100, 300],
    target: [100, 100, 0],
    coneAngle: 0.8,
    blend: 0.25,
    radius: 2,
    name: 'Spot',
  });
  doc = apply(doc, 'add_light', { lightType: 'area', intensity: 20, position: [0, 0, 400], width: 100, height: 50, name: 'Panel' });
  doc = apply(doc, 'add_camera', { position: [300, -300, 200], target: [0, 0, 0], focalLength: 35, fStop: 2.8, name: 'Cam' });
  return { doc, ctx, assets };
}
