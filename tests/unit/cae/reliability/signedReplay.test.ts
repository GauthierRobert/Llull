/** SIG-REPLAY: accept_reliability_result follows the edited history (the ledger entry is stamped with its step). */
import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { HumanSignaturePort } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { acceptancePayload } from '@cae/reliability/acceptance';
import { isRecord } from '@lib/isRecord';
import { expectSignedReplayFollowsHistory } from '../../../helpers/signedReplay';
import { data, rMinusS, type Json } from './support';

const SECRET = 'sig-secret-sr';
const port: HumanSignaturePort = {
  verify: (given, payload) =>
    isRecord(given) && given['secret'] === SECRET && given['payload'] === payload ? { signer: 'alice', signatureId: 'sig-9' } : null,
  spend: () => true,
};
const ctx = { ...defaultContext(), humanSignature: port };
const doc: CadDocument = { ...rMinusS(), uid: 'e'.repeat(32) };
const resultHash = (
  (data(execute(doc, 'check_probabilistic', { limitState: 'g', seed: 7, samples: 300 }))['limitStates'] as Record<string, Json>)[
    'g'
  ] as Json
)['resultHash'] as string;
const params = { limitState: 'g', resultHash, seed: 7, samples: 300, justification: 'reviewed' };
const accepted = execute(
  doc,
  'accept_reliability_result',
  { ...params, confirmation: { secret: SECRET, payload: acceptancePayload('g', resultHash, 7, 300, 'reviewed', doc.uid ?? '') } },
  ctx,
);

describe('accept_reliability_result follows the history (SIG-REPLAY)', () => {
  it('suppress / delete / unsuppress / squash: the ledger entry is stamped, kept while live and dropped with its step', () => {
    expect(accepted.error, accepted.summary).toBeUndefined();
    const outcome = expectSignedReplayFollowsHistory(
      accepted.document,
      'accept_reliability_result',
      (next) => next.probabilistic?.acceptanceLedger?.[0],
      ctx,
    );
    for (const next of [outcome.suppressed, outcome.deleted, outcome.restored])
      expect(next.probabilistic?.acceptances?.['g']).toBeUndefined();
  });

  it('deleting the limit state step then regenerating re-applies nothing instead of failing', () => {
    const step = accepted.document.featureHistory.find((candidate) => candidate.name === 'define_limit_state');
    expect(step).toBeDefined();
    const deleted = execute(accepted.document, 'delete_step', { stepId: step?.id ?? '' }, ctx);
    expect(deleted.summary).not.toMatch(/FAILED/);
    expect(deleted.document.probabilistic?.acceptances?.['g']).toBeUndefined();
  });

  it('a stepKey of the wrong shape is refused on load', () => {
    const file = JSON.parse(JSON.stringify({ ...accepted.document })) as { probabilistic: { acceptanceLedger: Record<string, unknown>[] } };
    expect(file.probabilistic.acceptanceLedger[0]?.['stepKey']).toBeTypeOf('string');
    file.probabilistic.acceptanceLedger[0]!['stepKey'] = '';
    const result = execute(doc, 'load_document', { json: JSON.stringify({ ...file }) });
    expect(result.summary).not.toMatch(/^Loaded document/);
  });
});
