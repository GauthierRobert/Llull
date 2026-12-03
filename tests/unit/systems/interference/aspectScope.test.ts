/** Aspect envelopes of piping parts: own tap stubs and supports never hit them, an aspect that is off is not computed, the local check sees them (review fixes of S3P-M12). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { aspectHits } from '@aec/systems/interference/aspectHits';
import { aspectBodies } from '@aec/systems/interference/aspectSources';
import { apply, ok } from '../../../helpers/commandAssertions';
import { addValveRun } from './aspectFixtures';

describe('connected bodies of the owner never hit its envelopes', () => {
  it('a tap on the pipe piece next to a flange, inside its bolt-removal disc, gives no hit', () => {
    const s = addValveRun();
    const pieces = (execute(s.doc, 'piping_takeoff', {}).data as { pipePieces: Array<{ id: string; cutLengthMm: number }> }).pipePieces;
    const pipe = pieces[0];
    const tapped = ok(s.doc, 'add_pipe_tap', {
      on: { runPart: { partId: pipe?.id, atMm: (pipe?.cutLengthMm ?? 0) - 1, direction: [0, 1, 0] } },
      dn: 20,
      purpose: 'vent',
      endType: 'SW',
    }).document;
    expect(aspectHits(tapped, 0)).toEqual([]);
    expect(
      aspectHits(apply(tapped, 'add_steel_member', { start: [2000, 80, 0], end: [4000, 80, 0], profile: 'IPE300' }), 0).length,
    ).toBeGreaterThan(0);
  });

  it('a foreign body in the disc is still a hit (control)', () => {
    const s = addValveRun();
    const doc = apply(s.doc, 'add_steel_member', { start: [2000, 80, 0], end: [4000, 80, 0], profile: 'IPE300' });
    expect(aspectHits(doc, 0).length).toBeGreaterThan(0);
  });
});

describe('aspect settings', () => {
  it('an aspect set to off, or physical off, computes no hit', () => {
    const s = addValveRun();
    const doc = apply(s.doc, 'add_steel_member', { start: [2000, 0, 1000], end: [4000, 0, 1000], profile: 'IPE300' });
    expect(aspectBodies(doc).length).toBeGreaterThan(0);
    const all = { physical: 'required', insulation: 'required', maintenance: 'required', operational: 'required' } as const;
    expect(aspectHits(doc, 0, undefined, undefined, all).length).toBeGreaterThan(0);
    expect(aspectHits(doc, 0, undefined, undefined, { ...all, maintenance: 'off', operational: 'off' })).toEqual([]);
    expect(aspectHits(doc, 0, undefined, undefined, { ...all, physical: 'off' })).toEqual([]);
  });

  it('the local check stores a new envelope hit for the element it changed, and focus limits the pairs', () => {
    const s = addValveRun();
    const on = apply(s.doc, 'set_interference_aspects', { localCheck: true, aspects: { operational: 'required' } });
    const added = execute(on, 'add_steel_member', { start: [2000, 0, 1000], end: [4000, 0, 1000], profile: 'IPE300' });
    expect(added.summary).toContain('local interference check');
    expect(aspectHits(added.document, 0, new Set(['member-1'])).length).toBeGreaterThan(0);
    expect(aspectHits(added.document, 0, new Set(['nothing']))).toEqual([]);
  });
});
