/** The `look` parameters shared by render_view, render_walkthrough and render_motion (VIZ1-a). */

import { z } from '../schema';
import { DEFAULT_ACCENT_COLOR, PRESENTATION_LOOK_VERSION } from './presentationLook';

export const lookParams = {
  look: z
    .enum(['engineering', 'presentation'])
    .optional()
    .describe(
      '"engineering" (default): the technical raster, flat colours as stored, unchanged. ' +
        `"presentation" (raster mode only, ${PRESENTATION_LOOK_VERSION}): a deterministic figure look for reports and reviews. Parts are drawn in light neutral greys ` +
        '(except the accent entities and entities with an explicit appearance, which keep their colour), lit by fixed studio lights (key, fill, rim, hemisphere ' +
        'ambient in camera space), with screen-space ambient occlusion, dark 2-3 px outlines and soft contact shadows on a vertical grey gradient ' +
        '(a given `background` replaces the gradient). No sun shadows or site sky; with the native renderer it is drawn by the CPU twin. ' +
        'Same inputs, same bytes (data.look, data.lookVersion, svgSha256 differ from the engineering picture).',
    ),
  accentEntityIds: z
    .array(z.string())
    .optional()
    .describe(
      'Presentation look only: entity ids drawn in the accent colour (the one coloured thing in a neutral picture). Default: the review highlight set with shading "review", else none. Unknown ids are ignored and named in the summary.',
    ),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'accentColor must be #rrggbb')
    .optional()
    .describe(`Presentation look only: accent colour "#rrggbb". Default "${DEFAULT_ACCENT_COLOR}".`),
  contactShadow: z
    .boolean()
    .optional()
    .describe(
      'Presentation look only: draw a soft dark ellipse on the ground plane (the lowest drawn point) under each part. Default true; false = none.',
    ),
};
