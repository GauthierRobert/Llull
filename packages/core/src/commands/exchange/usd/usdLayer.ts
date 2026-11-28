/** The usda root layer of a document: header metadata (defaultPrim, metersPerUnit, upAxis) and the `/Root` scene. */

import type { CadDocument, DocumentUnit } from '../../../model/types';
import { MM_PER_UNIT } from '../../../model/units';
import { type UsdMaterials } from './usdMaterialsOut';
import { type UsdScene, ROOT, writeUsdScene } from './usdSceneOut';
import { usdNumber, usdString } from './usdText';

/** Metres per document unit (the layer's `metersPerUnit`). */
export const metersPerUnit = (units: DocumentUnit): number => MM_PER_UNIT[units] / 1000;

/** The layer text (a `#usda 1.0` file) and what it holds. */
export function buildUsdLayer(
  doc: CadDocument,
  ids: readonly string[],
  includeArrays: boolean,
  materials: UsdMaterials,
): { readonly text: string; readonly scene: UsdScene } {
  const scene = writeUsdScene(doc, ids, includeArrays, materials);
  const header = [
    '#usda 1.0',
    '(',
    `    defaultPrim = ${usdString(ROOT.slice(1))}`,
    `    doc = ${usdString('llull export_usd: Z-up, lengths in document units (metersPerUnit gives their size)')}`,
    `    metersPerUnit = ${usdNumber(metersPerUnit(doc.units))}`,
    '    upAxis = "Z"',
    ')',
    '',
  ];
  return { text: `${[...header, ...scene.lines].join('\n')}\n`, scene };
}
