// Per-member hover / selection tint of an instance array (pure): a colour multiplier per drawn slot (three's instanceColor multiplies the
// material colour; values above 1 brighten).

import { parseInstanceMemberId } from '@core/model/instanceArray';

export const SELECTED_TINT: readonly [number, number, number] = [1.9, 1.5, 0.45];
export const HOVER_TINT: readonly [number, number, number] = [1.35, 1.35, 1.35];

/** Member indices of array `arrayId` named by `selection` (`<arrayId>#<index>` references; entity ids and other arrays are skipped). */
export function selectedMemberIndices(selection: readonly string[], arrayId: string): ReadonlySet<number> {
  const picked = new Set<number>();
  for (const id of selection) {
    const member = parseInstanceMemberId(id);
    if (member !== null && member.arrayId === arrayId) picked.add(member.index);
  }
  return picked;
}

/** True when any member of the tier is tinted (otherwise no instanceColor buffer is needed). */
export function anyTinted(members: Uint32Array, selected: ReadonlySet<number>, hovered: number | null): boolean {
  if (selected.size === 0 && hovered === null) return false;
  return members.some((index) => selected.has(index) || index === hovered);
}

/** Writes the tint of every slot of `members` into `out` (3 floats per slot, white when untinted; selected wins over hover); returns `out`. */
export function writeMemberTints(
  out: Float32Array,
  members: Uint32Array,
  selected: ReadonlySet<number>,
  hovered: number | null,
): Float32Array {
  members.forEach((index, slot) => {
    const tint = selected.has(index) ? SELECTED_TINT : index === hovered ? HOVER_TINT : null;
    out[slot * 3] = tint?.[0] ?? 1;
    out[slot * 3 + 1] = tint?.[1] ?? 1;
    out[slot * 3 + 2] = tint?.[2] ?? 1;
  });
  return out;
}
