/** Which cables a command acts on: `all`, or tags / ids; unknown names are reported, never skipped silently. */

import type { Cable, ElectricalSlice } from '../model';

export function selectCables(
  electrical: ElectricalSlice,
  names: readonly string[] | undefined,
  all: boolean | undefined,
): { readonly ok: true; readonly cables: Cable[] } | { readonly ok: false; readonly reason: string } {
  const everything = electrical.cableOrder.map((id) => electrical.cables[id] as Cable);
  if (all === true) return everything.length === 0 ? { ok: false, reason: 'the document has no cables' } : { ok: true, cables: everything };
  if (names === undefined || names.length === 0) return { ok: false, reason: 'give cableIds (tags or ids) or all: true' };
  const found: Cable[] = [];
  const unknown: string[] = [];
  for (const name of names) {
    const cable = electrical.cables[name] ?? everything.find((candidate) => candidate.tag === name);
    if (cable === undefined) unknown.push(name);
    else if (!found.includes(cable)) found.push(cable);
  }
  return unknown.length > 0 ? { ok: false, reason: `unknown cable(s): ${unknown.join(', ')}` } : { ok: true, cables: found };
}
