/** SIG-REPLAY: the plant signed gates (approve_pipe_spec, issue_isometric) follow the edited history on replay. */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { expectSignedReplayFollowsHistory } from '../../helpers/signedReplay';
import { AT, signedPlantDoc, signingContext } from '../../helpers/signedPlantDoc';

describe('approve_pipe_spec follows the history', () => {
  it('suppress / delete / unsuppress / squash: the approval is stamped, kept while live and dropped with its step', () => {
    const doc = signedPlantDoc();
    const outcome = expectSignedReplayFollowsHistory(doc, 'approve_pipe_spec', (next) => next.plant?.spec?.approvals?.[0], signingContext);
    for (const next of [outcome.suppressed, outcome.deleted, outcome.restored])
      expect(next.plant?.spec?.specs['CS150-A1']?.[0]?.status).toBe('draft');
  });

  it('editing an earlier step keeps the approval of the live step', () => {
    const doc = signedPlantDoc();
    const welds = doc.featureHistory.find((step) => step.name === 'number_welds');
    const edited = execute(
      doc,
      'edit_step_params',
      { stepId: welds?.id as string, params: { ...(welds?.params as object) } },
      signingContext,
    );
    expect(edited.error, edited.summary).toBeUndefined();
    expect(edited.document.plant?.spec?.approvals).toHaveLength(1);
    expect(edited.document.plant?.spec?.specs['CS150-A1']?.[0]?.status).toBe('approved');
  });

  it('deleting the spec import step then regenerating re-applies nothing instead of failing', () => {
    const doc = signedPlantDoc();
    const imported = doc.featureHistory.find((step) => step.name === 'import_pipe_spec');
    const deleted = execute(doc, 'delete_step', { stepId: imported?.id as string }, signingContext);
    expect(deleted.error, deleted.summary).toBeUndefined();
    expect(deleted.summary).not.toMatch(/FAILED/);
    expect(deleted.document.plant?.spec?.specs['CS150-A1']).toBeUndefined();
  });

  it('a hand-planted stepKey of the wrong shape is refused on load', () => {
    const doc = signedPlantDoc();
    const approvals = (doc.plant?.spec?.approvals ?? []).map((entry) => ({ ...entry, stepKey: '' }));
    const bad = { ...doc, plant: { ...doc.plant, spec: { ...doc.plant?.spec, approvals } } };
    expect(() => deserializeDocument(serializeDocument(bad as unknown as CadDocument))).toThrow(/approvals/);
    const fine = {
      ...doc,
      plant: { ...doc.plant, spec: { ...doc.plant?.spec, approvals: approvals.map((entry) => ({ ...entry, stepKey: '7' })) } },
    };
    expect(() => deserializeDocument(serializeDocument(fine as unknown as CadDocument))).not.toThrow();
  });
});

describe('issue_isometric follows the history', () => {
  it('suppress / delete / unsuppress / squash: the issue ledger entry is stamped, kept while live and dropped with its step', () => {
    const doc = signedPlantDoc();
    const outcome = expectSignedReplayFollowsHistory(
      doc,
      'issue_isometric',
      (next) => next.plant?.fabrication?.issueLedger?.[0],
      signingContext,
      { squash: false },
    );
    for (const next of [outcome.suppressed, outcome.deleted, outcome.restored])
      expect(Object.keys(next.plant?.fabrication?.issues ?? {})).toEqual([]);
  });

  it('the stored issue carries no stepKey (bookkeeping stays in the ledger)', () => {
    const issue = Object.values(signedPlantDoc().plant?.fabrication?.issues ?? {})[0];
    expect(issue).toBeDefined();
    expect(issue).not.toHaveProperty('stepKey');
  });

  it('deleting the line import step then regenerating re-applies nothing instead of failing', () => {
    const doc = signedPlantDoc();
    const imported = doc.featureHistory.find((step) => step.name === 'import_pcf');
    expect(imported).toBeDefined();
    const deleted = execute(doc, 'delete_step', { stepId: imported?.id as string }, signingContext);
    expect((deleted.data as { notReapplied?: unknown }).notReapplied).toEqual([
      doc.featureHistory.find((s) => s.name === 'issue_isometric')?.id,
    ]);
    expect(Object.keys(deleted.document.plant?.fabrication?.issues ?? {})).toEqual([]);
  });

  it('a replayed step whose line exists but cannot be read is the real refusal, not "re-applies nothing"', () => {
    const doc = signedPlantDoc();
    const piping = { lines: { 'L-101': { id: 'L-101' } }, runs: {}, runOrder: [] };
    const unreadable = { ...doc, plant: { ...doc.plant, piping } } as unknown as CadDocument;
    const params = { lineId: 'L-101', revision: 'A', purpose: 'for_construction', at: AT, confirmation: { verified: true } };
    const result = execute(unreadable, 'issue_isometric', params, { ...signingContext, replaying: true });
    expect(result.error?.code).toBe('ISO_NO_PIPING');
    expect((result.data as { notReapplied?: unknown } | undefined)?.notReapplied).toBeUndefined();
  });
});
