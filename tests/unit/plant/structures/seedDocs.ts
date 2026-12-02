/** Seed documents of the fireproofing and steel connection slices (tests/helpers/pluginSliceSeeds.ts). */
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../../../helpers/commandAssertions';

/** Column IPE300 and a beam IPE300 whose start is 20 mm clear of the column face, with fireproofing on both. */
export function fireproofingDoc(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [170, 0, 3800], end: [5000, 0, 3800] });
  return apply(doc, 'add_fireproofing', {
    rule: { profileFamily: 'IPE' },
    type: 'contour',
    thicknessMm: 25,
    rating: 'R60',
    zoneTopMm: 3900,
  });
}

/** The same frame with a frame connection (flush) and an assembly connection at the other end. */
export function steelConnectionsDoc(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [170, 0, 3800], end: [5000, 0, 3800] });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [5170, 0, 3800], end: [9000, 0, 3800] });
  doc = apply(doc, 'connect_members', { type: 'flush', toleranceMm: 30 });
  return apply(doc, 'add_assembly_connections', { memberIds: [doc.building?.elementOrder[1] as string], kind: 'splice', toleranceMm: 400 });
}
