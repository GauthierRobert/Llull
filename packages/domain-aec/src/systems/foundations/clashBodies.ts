/** Clash bodies of equipment foundations: the concrete as one oriented box (kind `solid`, group = the foundation), connected to its equipment so it never clashes with it; an octagon uses the box across its flats. */

import type { CadDocument } from '@core/model/types';
import { fromMm } from '@core/model/units';
import type { ExternalBody } from '../../industrial/clash/clashSources';
import { concreteLevels, sizedFoundations } from './size';

export function foundationClashBodies(doc: CadDocument): readonly ExternalBody[] {
  return sizedFoundations(doc).map((sized): ExternalBody => {
    const { top, bottom } = concreteLevels(sized, doc);
    const [cos, sin] = [Math.cos(sized.element.angle), Math.sin(sized.element.angle)];
    return {
      id: `efnd-${sized.element.id}/body`,
      kind: 'solid',
      group: `efnd-${sized.element.id}`,
      connectedTo: [sized.element.id, `efnd-${sized.element.id}/grout`],
      box: {
        center: [sized.element.location[0], sized.element.location[1], (top + bottom) / 2],
        axes: [
          [cos, sin, 0],
          [-sin, cos, 0],
          [0, 0, 1],
        ],
        half: [fromMm(doc, sized.blockMm[0]) / 2, fromMm(doc, sized.blockMm[1]) / 2, (top - bottom) / 2],
      },
    };
  });
}
