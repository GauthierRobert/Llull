/** X4: import_svg → extrude_profile golden plan (a rounded plate with a hole-free exact outline, snapshot + replay equality via `describePlans`). */
import type { GoldenAction } from './plans';
import { describePlans } from './describePlans';

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="40mm" viewBox="0 0 60 40"><g id="Plate">' +
  '<path d="M 5 5 H 55 A 5 5 0 0 1 60 10 V 30 C 60 36 55 40 50 40 H 10 L 0 30 V 10 A 5 5 0 0 1 5 5 Z" stroke="#336699"/>' +
  '<circle cx="30" cy="20" r="6"/></g></svg>';

const plans: Record<string, GoldenAction[]> = {
  svg_import_extrude: [
    { command: 'import_svg', params: { text: SVG, layersFromGroups: true }, as: 'plate' },
    { command: 'extrude_profile', params: { id: '$plate', depth: 4 } },
  ],
};

describePlans(plans);
