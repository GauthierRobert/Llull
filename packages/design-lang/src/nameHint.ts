import { isRecord } from '@lib/isRecord';
import { similarNames } from '@lib/similarNames';

/** "Did you mean <alias>?" when a step failed and a plain name in `params` is close to a bound alias (`isEntity` words are ids, not typos). */
export function nameHint(params: unknown, aliasNames: readonly string[], isEntity: (word: string) => boolean): string | null {
  const words: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === 'string') words.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (isRecord(value)) Object.values(value).forEach(collect);
  };
  collect(params);
  for (const word of words) {
    const near = isEntity(word) ? [] : similarNames(word, aliasNames);
    if (near.length > 0) return `"${word}" is not an alias — did you mean ${near.join(', ')}?`;
  }
  return null;
}
