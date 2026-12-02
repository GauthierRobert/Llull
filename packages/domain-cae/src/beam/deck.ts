/** CalculiX `*BEAM SECTION` of a beam part (05 §13.x): section kind, its dimensions and the direction of the section's local 1-axis. */

import { commentText, linesText, row } from '../decks/format';
import type { DeckContext, DeckSections } from '../decks/context';
import { sectionCard, sectionText } from './section';

/**
 * Section cards of `entityId` when it is a beam part, else null.
 * @invariant RECT writes `width, height` (width along the 1-axis line), CIRC the diameter, PIPE the outer radius and the wall (CalculiX 2.21, see `sectionCard`); dimensions in the analysis length unit
 */
export function beamSectionCards(ctx: DeckContext, entityId: string): DeckSections | null {
  const idealization = ctx.analysis.parts[entityId];
  if (idealization?.kind !== 'beam') return null;
  const card = sectionCard(idealization.section, ctx.lengthToAnalysis);
  return {
    text: linesText([
      `** beam '${commentText(entityId, 80)}': ${sectionText(idealization.section)} (document units); data lines: dimensions, local 1-axis direction`,
      `*BEAM SECTION, ELSET=${ctx.elset(entityId)}, MATERIAL=${ctx.materialName(entityId)}, SECTION=${card.name}`,
      row(...card.values),
      row(...idealization.orientation),
    ]),
  };
}
