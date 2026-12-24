/** The limit on simultaneous heavy runs: order, hand-over of the slot, and callers that leave the queue. */

import { expect, it } from 'vitest';
import { runSlots } from '../src/process/runSlots';

const gate = (): { readonly opened: Promise<void>; open(): void } => {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open: () => open() };
};
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

it('runs at most `limit` tasks, the others in order as slots free, also after a failure', async () => {
  const slots = runSlots(1);
  const first = gate();
  const order: string[] = [];
  const task = (name: string, wait?: Promise<void>) => async (): Promise<string> => {
    order.push(name);
    await wait;
    if (name === 'b') throw new Error('b failed');
    return name;
  };
  const waited: string[] = [];
  const a = slots.run(undefined, () => waited.push('a'), task('a', first.opened));
  const b = slots.run(undefined, () => waited.push('b'), task('b')).catch((error: Error) => error.message);
  const c = slots.run(undefined, () => waited.push('c'), task('c'));
  await settle();
  expect([order, waited]).toEqual([['a'], ['b', 'c']]);
  first.open();
  expect(await Promise.all([a, b, c])).toEqual(['a', 'b failed', 'c']);
  expect(order).toEqual(['a', 'b', 'c']);
  expect(await slots.run(undefined, () => waited.push('d'), task('d'))).toBe('d');
  expect(waited).toEqual(['b', 'c']);
});

it('a caller that leaves the queue runs nothing and does not hold a slot', async () => {
  const slots = runSlots(1);
  const first = gate();
  const a = slots.run(
    undefined,
    () => undefined,
    () => first.opened,
  );
  const leaving = new AbortController();
  let ran = false;
  const b = slots.run(
    leaving.signal,
    () => undefined,
    () => Promise.resolve((ran = true)),
  );
  leaving.abort();
  expect(await b).toBeNull();
  first.open();
  await a;
  expect(ran).toBe(false);
  expect(
    await slots.run(
      leaving.signal,
      () => undefined,
      () => Promise.resolve(1),
    ),
  ).toBeNull();
  expect(
    await slots.run(
      undefined,
      () => undefined,
      () => Promise.resolve(2),
    ),
  ).toBe(2);
});
