/** ENG-10b: a modal (natural frequency) question reaches the modal path of the catalog; controls keep their rank. */
import { describe, expect, it } from 'vitest';
import { searchTools } from '@protocol/discovery';

const top = (query: string, count: number): string[] => searchTools(query, count).map((hit) => hit.name);

describe('modal analysis discoverability', () => {
  it.each([
    'natural frequency',
    'natural frequencies of a bracket',
    'modal analysis',
    'eigenfrequency',
    'mode shapes',
    'vibration modes',
    'vibration mode',
  ])('"%s" ranks create_analysis (analysisType modal) in the top 3', (query) => {
    expect(top(query, 3)).toContain('create_analysis');
  });

  it('"resonance" leads with the resonance check and still lists create_analysis among the first analysis tools', () => {
    // check_rotor_resonance (14 FLL-M4) matches by name and the two dynamic set-up tools by description: create_analysis follows them.
    expect(top('resonance', 1)).toEqual(['check_rotor_resonance']);
    expect(top('resonance', 4)).toContain('create_analysis');
  });

  it.each([
    ['spin sweep', 'set_modal_spin_sweep'],
    ['frequency sweep', 'set_frequency_sweep'],
  ])('the specialised "%s" query still finds %s first', (query, expected) => {
    expect(top(query, 1)).toEqual([expected]);
  });

  it('"campbell diagram" finds the spin sweep and the resonance check first', () => {
    expect(top('campbell diagram', 2)).toEqual(expect.arrayContaining(['set_modal_spin_sweep', 'check_rotor_resonance']));
  });

  it.each(['natural frequency', 'natural frequencies of a bracket', 'mode shapes', 'eigenfrequency'])(
    '"%s" also surfaces the solve step in the top 6',
    (query) => {
      expect(top(query, 6)).toContain('fea_solve');
    },
  );

  it('mode shapes also surface the result readers', () => {
    expect(top('mode shapes', 6)).toEqual(expect.arrayContaining(['fea_result_field', 'render_fea_results']));
  });

  it.each([
    ['stress plot', 'render_fea_results'],
    ['export step', 'export_step'],
    ['how heavy is it', 'mass_properties'],
    ['round the edges', 'fillet_edge'],
    ['take a picture', 'render_view'],
    ['random vibration PSD', 'define_vibration_spectrum'],
    ['harmonic response', 'sdof_response'],
  ])('control "%s" still ranks %s in the top 3', (query, expected) => {
    expect(top(query, 3)).toContain(expected);
  });

  it('a generic modal phrase does not promote the specialised spin sweep through the "modal" in its name', () => {
    expect(top('natural frequency', 5)).not.toContain('set_modal_spin_sweep');
    expect(top('mode shapes', 1)).toEqual(['create_analysis']);
  });

  it('"campbell diagram" lists the spin sweep next to the resonance check that draws the Campbell lines', () => {
    expect(top('campbell diagram', 2)).toEqual(expect.arrayContaining(['set_modal_spin_sweep', 'check_rotor_resonance']));
  });

  it.each([
    ['spin sweep', 'set_modal_spin_sweep'],
    ['modal spin sweep', 'set_modal_spin_sweep'],
  ])('the spin sweep stays first for its own words: "%s"', (query, expected) => {
    expect(top(query, 1)).toEqual([expected]);
  });
});
