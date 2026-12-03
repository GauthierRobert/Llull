import { describe, expect, it } from 'vitest';
import { createLiveEventGate } from '@ui/hooks/liveEventGate';

/** A paint scheduler the test advances by hand. */
function manualPaints(): { schedule: (task: () => void) => void; paint: () => void; pending: () => number } {
  const tasks: Array<() => void> = [];
  return { schedule: (task) => void tasks.push(task), paint: () => tasks.shift()?.(), pending: () => tasks.length };
}

describe('live event gate', () => {
  it('runs events at once while nothing is deferred', () => {
    const paints = manualPaints();
    const gate = createLiveEventGate(paints.schedule);
    const seen: string[] = [];
    gate.run(() => seen.push('a'));
    gate.run(() => seen.push('b'));
    expect(seen).toEqual(['a', 'b']);
    expect(paints.pending()).toBe(0);
  });

  it('holds the events behind a deferred snapshot until it ran, in arrival order', () => {
    const paints = manualPaints();
    const gate = createLiveEventGate(paints.schedule);
    const seen: string[] = [];
    gate.afterPaint(() => seen.push('snapshot'));
    gate.run(() => seen.push('document'));
    gate.run(() => seen.push('command'));
    expect(seen).toEqual([]);
    paints.paint();
    expect(seen).toEqual(['snapshot', 'document', 'command']);
  });

  it('chains two deferred snapshots one paint each', () => {
    const paints = manualPaints();
    const gate = createLiveEventGate(paints.schedule);
    const seen: string[] = [];
    gate.afterPaint(() => seen.push('first'));
    gate.afterPaint(() => seen.push('second'));
    gate.run(() => seen.push('after'));
    paints.paint();
    expect(seen).toEqual(['first']);
    paints.paint();
    expect(seen).toEqual(['first', 'second', 'after']);
  });

  it('drops what is queued once disposed', () => {
    const paints = manualPaints();
    const gate = createLiveEventGate(paints.schedule);
    const seen: string[] = [];
    gate.afterPaint(() => seen.push('snapshot'));
    gate.run(() => seen.push('command'));
    gate.dispose();
    paints.paint();
    gate.run(() => seen.push('late'));
    expect(seen).toEqual([]);
  });
});
