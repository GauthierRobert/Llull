/** add_time_history kinds contact and shell parts (EXP-TH-b): requests, refusals, job wiring, units, cascade deletes, slice validation. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { ExplicitSpec } from '@core/model/explicit';
import type { CadDocument } from '@core/model/types';
import { buildExplicitJob } from '@cae/index';
import { historyUnit } from '@cae/explicit/historyJob';
import { explicitErrors } from '@cae/explicit/model';
import { barModel, code, must } from './support';

function setup(): { doc: CadDocument; analysisId: string; barId: string; plateId: string; contactId: string; shelled: CadDocument } {
  const model = barModel({ size: 5 });
  const plate = must(model.doc, 'add_box', { size: [50, 50, 2], position: [-20, -20, -10], anchor: 'min' });
  const plateId = plate.affected[0] ?? '';
  let doc = must(plate.document, 'assign_material', { materialName: 'steel_like', entityIds: [plateId] }).document;
  doc = must(doc, 'set_part_idealization', { analysisId: model.analysisId, entityId: plateId }).document;
  const contact = must(doc, 'add_contact', {
    analysisId: model.analysisId,
    name: 'impact',
    kind: 'nodes_to_surface',
    a: [model.barId],
    b: [plateId],
  });
  const shelled = must(contact.document, 'set_explicit_shell', { analysisId: model.analysisId, entityId: plateId, shell: true }).document;
  return {
    doc: contact.document,
    analysisId: model.analysisId,
    barId: model.barId,
    plateId,
    contactId: contact.affected[1] ?? '',
    shelled,
  };
}

const fixture = setup();
const { analysisId, contactId } = fixture;
const specOf = (doc: CadDocument): ExplicitSpec | undefined => doc.analysis?.cases[analysisId]?.explicit;
const contactParams = {
  analysisId,
  name: 'impact_force',
  kind: 'contact',
  contactId,
  quantities: ['normal_force', 'normal_impulse', 'energy'],
};
const shellParams = {
  analysisId,
  name: 'plate',
  kind: 'part',
  partId: fixture.plateId,
  quantities: ['kinetic_energy', 'von_mises_max', 'plastic_strain_max', 'membrane_resultant_max', 'bending_moment_max'],
};

describe('add_time_history kind contact', () => {
  it('stores a contact request purely, resolves a name to the id and wires the job index', () => {
    const before = structuredClone(fixture.doc);
    const added = must(fixture.doc, 'add_time_history', contactParams);
    expect(fixture.doc).toEqual(before);
    expect(specOf(added.document)?.timeHistories?.[added.affected[1] ?? '']).toEqual({
      name: 'impact_force',
      kind: 'contact',
      contactId,
      quantities: ['normal_force', 'normal_impulse', 'energy'],
    });
    const byName = must(fixture.doc, 'add_time_history', { ...contactParams, contactId: 'impact' });
    expect(specOf(byName.document)?.timeHistories?.[byName.affected[1] ?? '']?.contactId).toBe(contactId);
    const built = buildExplicitJob(added.document, analysisId, null);
    if (!built.ok) throw new Error(built.message);
    expect(built.job.timeHistories).toMatchObject([
      { kind: 'contact', contact: 0, quantities: ['normal_force', 'normal_impulse', 'energy'] },
    ]);
    expect(explicitErrors(JSON.parse(JSON.stringify(added.document)) as Record<string, unknown>)).toEqual([]);
  });

  it('refuses without a change: unknown contact, missing / extra contactId, wall quantities are fine but node ones are not', () => {
    const refused = (extra: Record<string, unknown>): string | undefined => {
      const result = execute(fixture.doc, 'add_time_history', { ...contactParams, ...extra });
      expect(result.document).toBe(fixture.doc);
      expect(result.affected).toEqual([]);
      return code(result);
    };
    expect(refused({ contactId: 'ct-9.9' })).toBe('EXP_CONTACT_NOT_FOUND');
    expect(refused({ contactId: undefined })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ quantities: ['velocity'] })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ kind: 'rigid_wall', wallId: undefined })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(code(execute(fixture.doc, 'add_time_history', { ...shellParams, kind: 'part', contactId }))).toBe('EXP_TIME_HISTORY_INVALID');
  });

  it('deleting the contact drops its histories only; a vanished contact fails the job and the slice', () => {
    const contactHistory = must(fixture.doc, 'add_time_history', contactParams);
    const partHistory = must(contactHistory.document, 'add_time_history', {
      analysisId,
      name: 'bar_mass',
      kind: 'part',
      partId: fixture.barId,
      quantities: ['mass'],
    });
    const deleted = must(partHistory.document, 'delete_analysis_item', { analysisId, itemId: contactId });
    expect(specOf(deleted.document)?.timeHistoryOrder).toEqual([partHistory.affected[1]]);
    expect(specOf(deleted.document)?.contactOrder).toEqual([]);
    const orphan = structuredClone(contactHistory.document);
    const spec = specOf(orphan) as { contactOrder?: string[] } | undefined;
    if (spec === undefined) throw new Error('no spec');
    spec.contactOrder = [];
    expect(buildExplicitJob(orphan, analysisId, null)).toMatchObject({ ok: false, code: 'EXP_TIME_HISTORY_INVALID' });
    expect(explicitErrors(JSON.parse(JSON.stringify(orphan)) as Record<string, unknown>)).toHaveLength(1);
    const raw = JSON.parse(JSON.stringify(contactHistory.document)) as {
      analysis: { cases: Record<string, { explicit: Record<string, unknown> }> };
    };
    const entry = Object.values(raw.analysis.cases[analysisId]?.explicit['timeHistories'] as Record<string, Record<string, unknown>>)[0];
    if (entry !== undefined) delete entry['contactId'];
    expect(explicitErrors(raw as unknown as Record<string, unknown>)).toHaveLength(1);
  });
});

describe('add_time_history on shell parts', () => {
  it('accepts shell-only quantities for a shell part and wires the part index', () => {
    const added = must(fixture.shelled, 'add_time_history', shellParams);
    expect(specOf(added.document)?.timeHistories?.[added.affected[1] ?? '']?.quantities).toEqual(shellParams.quantities);
    const built = buildExplicitJob(added.document, analysisId, null);
    if (!built.ok) throw new Error(built.message);
    const parts = [fixture.barId, fixture.plateId].sort();
    expect(built.job.timeHistories).toMatchObject([
      { kind: 'part', part: parts.indexOf(fixture.plateId), quantities: shellParams.quantities },
    ]);
    expect(explicitErrors(JSON.parse(JSON.stringify(added.document)) as Record<string, unknown>)).toEqual([]);
  });

  it('refuses a shell-only quantity on a solid part (command, job and slice) and unchanged otherwise', () => {
    const result = execute(fixture.doc, 'add_time_history', { ...shellParams, partId: fixture.barId });
    expect(code(result)).toBe('EXP_TIME_HISTORY_INVALID');
    expect(result.document).toBe(fixture.doc);
    expect(result.summary).toContain('von_mises_max');
    // a shell part that stops being a shell after the request was stored: the job and the slice both refuse it
    const added = must(fixture.shelled, 'add_time_history', shellParams).document;
    const cleared = must(added, 'set_explicit_shell', { analysisId, entityId: fixture.plateId, shell: false }).document;
    expect(buildExplicitJob(cleared, analysisId, null)).toMatchObject({ ok: false, code: 'EXP_TIME_HISTORY_INVALID' });
    expect(explicitErrors(JSON.parse(JSON.stringify(cleared)) as Record<string, unknown>)).toHaveLength(1);
  });
});

describe('historyUnit of the new quantities', () => {
  it('names stress, force per length, moment per width and strain in both unit systems', () => {
    const quantities = ['von_mises_max', 'membrane_resultant_max', 'bending_moment_max', 'plastic_strain_max'];
    expect(quantities.map((name) => historyUnit(name, { length: 'mm', stress: 'MPa', energy: 'mJ' }))).toEqual(['MPa', 'N/mm', 'N', '-']);
    expect(quantities.map((name) => historyUnit(name, { length: 'm', stress: 'Pa', energy: 'J' }))).toEqual(['Pa', 'N/m', 'N', '-']);
  });
});
