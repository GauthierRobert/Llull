/** File names of the equipment package (plant 11 S3D, TECHNICAL_SPEC §5.8, S3D-EQP-09). */

export const GEOMETRY_FOLDER = 'equipment/geometry';
const REPLACEMENT = '_';

/** `sanitise(tag) + '.stp'`: every forbidden character, path separator and control character becomes `_` (collisions are S3D-EQP-09). */
export function geometryFileName(tag: string, forbiddenCharacters: string): string {
  const forbidden = new Set([...forbiddenCharacters, '/', '\\']);
  const clean = [...tag.trim()]
    .map((character) => (forbidden.has(character) || character.charCodeAt(0) < 32 ? REPLACEMENT : character))
    .join('');
  return `${clean === '' ? REPLACEMENT : clean}.stp`;
}
