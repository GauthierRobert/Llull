/** Hostile-input table: usda text and usdz packages (RV1 RV-M6), through `import_usd`. */
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { zipStore } from '@lib/zip';
import { asBytes, asText, repeated, type HostileReader } from './types';

const MESH = (name: string): string =>
  `def Mesh "${name}"\n{\n int[] faceVertexCounts = [3]\n int[] faceVertexIndices = [0, 1, 2]\n point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]\n}\n`;

/** A valid layer of `records` meshes. */
const meshesFile = (records: number): string => repeated('#usda 1.0\ndef Xform "Root"\n{\n', (i) => MESH(`m${i}`), '}\n', records);

const nested = (depth: number): string => `#usda 1.0\n${'def Xform "a"\n{\n'.repeat(depth)}${MESH('m')}${'}\n'.repeat(depth)}`;

export const USD_READERS: readonly HostileReader[] = [
  {
    name: 'usd: import_usd (execute, usda text)',
    covers: [
      'import_usd',
      'core/src/commands/exchange/usd/usdaParser.ts:parseUsda',
      'core/src/commands/exchange/usd/usdMeshIn.ts:readMesh',
      'core/src/commands/exchange/usd/usdMaterialsIn.ts:readUsdMaterial',
    ],
    input: 'text',
    build: (records) => meshesFile(records),
    nest: (depth) => nested(depth),
    read: (input) => execute(createEmptyDocument(), 'import_usd', { text: asText(input) }),
    accepts: (result) => (result as { affected: string[] }).affected.length >= 3,
    maxRecords: 1 << 12,
    extra: [
      { name: 'unterminated prim bodies', input: () => repeated('#usda 1.0\n', () => 'def Xform "a" {\n', '', 5000) },
      { name: 'unterminated arrays and tuples', input: () => `#usda 1.0\ndef Mesh "m" { point3f[] points = [${'('.repeat(5000)}` },
      {
        name: 'arrays nested past the value depth',
        input: () => `#usda 1.0\ndef Mesh "m" { int[] x = ${'['.repeat(5000)}${']'.repeat(5000)} }\n`,
      },
      { name: 'a reference cycle and a self reference', input: () => '#usda 1.0\ndef Xform "a" ( references = </a> ) {}\n' },
      { name: 'huge numbers and non-finite points', input: () => `#usda 1.0\n${MESH('m').replace('(1, 0, 0)', '(1e309, nan, -inf)')}` },
      {
        name: 'non-finite display colours, uvs, material inputs and emission',
        input: () =>
          `#usda 1.0\ndef Mesh "m"\n{\n int[] faceVertexCounts = [3]\n int[] faceVertexIndices = [0, 1, 2]\n point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]\n color3f[] primvars:displayColor = [(nan, 1e309, -inf)]\n texCoord2f[] primvars:st = [(nan, 0), (inf, 1), (0, 1e309)]\n rel material:binding = </M>\n}\ndef Material "M"\n{\n def Shader "S"\n {\n uniform token info:id = "UsdPreviewSurface"\n color3f inputs:diffuseColor = (nan, inf, 1e309)\n color3f inputs:emissiveColor = (inf, nan, 1)\n float inputs:opacity = nan\n }\n}\n`,
      },
      {
        name: 'a prototype-polluting metadata and dictionary key',
        input: () => '#usda 1.0\n( __proto__ = { path = </x> } )\ndef Xform "a" ( customData = { __proto__ = 1 } ) {}\n',
      },
      { name: 'binary crate magic', input: () => 'PXR-USDC\u0000\u0000\u0000\u0000' },
    ],
  },
  {
    name: 'usd: import_usd (execute, usdz package bytes)',
    covers: ['core/src/commands/exchange/usd/usdPackage.ts:readUsdSource'],
    input: 'bytes',
    build: (records) => zipStore([{ name: 'scene.usda', data: asBytes(meshesFile(records)) }], 64),
    read: (input) => execute(createEmptyDocument(), 'import_usd', { dataBase64: Buffer.from(asBytes(input)).toString('base64') }),
    accepts: (result) => (result as { affected: string[] }).affected.length >= 3,
    maxRecords: 1 << 12,
    extra: [
      { name: 'a package whose first bytes are a zip header only', input: () => Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]) },
    ],
  },
];
