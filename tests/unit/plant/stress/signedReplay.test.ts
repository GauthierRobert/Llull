/** SIG-REPLAY: approve_pipe_stress (a plugin carry, not a seed) follows the edited history: the approval is stamped and carried only while its step is live. */

import { describe, expect, it, vi } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { HumanSignaturePort } from '@core/model/analysis';
import { humanGatePayload } from '@core/model/humanGate';
import { withDocumentUid } from '@core/model/documentUid';
import type { CadDocument } from '@core/model/types';
import { expectSignedReplayFollowsHistory } from '../../../helpers/signedReplay';
import { recordedModel } from './m3Fixtures';

const AT = '2026-11-02T09:30:00Z';
const port: HumanSignaturePort = {
  verify: vi.fn((signature: unknown, payload: string) =>
    (signature as { payload?: string }).payload === payload ? { signer: 'alice', signatureId: 'sig-1' } : null,
  ),
  spend: () => true,
};
const ctx: ExecutionContext = { ...defaultContext(), humanSignature: port };

function approved(): { doc: CadDocument; id: string } {
  const { doc, id } = recordedModel();
  const results = doc.plant?.stress?.models[id]?.recorded;
  const payload = humanGatePayload(
    'plant:approve_pipe_stress',
    [id],
    withDocumentUid({ inputHash: results?.inputHash, resultHash: results?.resultHash }, doc),
    'n1',
  );
  const result = execute(doc, 'approve_pipe_stress', { modelId: id, confirmation: { payload, nonce: 'n1' }, at: AT }, ctx);
  expect(result.error, result.summary).toBeUndefined();
  return { doc: result.document, id };
}

describe('approve_pipe_stress follows the history (carry)', () => {
  it('stamps the approval; suppress / delete / unsuppress drop it, replay keeps it', () => {
    const { doc, id } = approved();
    const outcome = expectSignedReplayFollowsHistory(doc, 'approve_pipe_stress', (next) => next.plant?.stress?.models[id]?.approval, ctx, {
      carried: true,
      squash: false, // squash_steps refuses a range holding the marker step (a no-op report aborts its merged plan; unchanged by SIG-REPLAY)
    });
    for (const next of [outcome.suppressed, outcome.deleted, outcome.restored]) {
      expect(next.plant?.stress?.models[id]?.approval).toBeUndefined();
      expect(next.plant?.stress?.models[id]?.recorded).toBeDefined();
    }
  });

  it('a legacy approval without a stepKey is still carried (as before SIG-REPLAY)', () => {
    const { doc, id } = approved();
    const model = doc.plant?.stress?.models[id];
    const { stepKey: _stamp, ...legacy } = model?.approval ?? ({} as never);
    const stripped = {
      ...doc,
      plant: { ...doc.plant, stress: { ...doc.plant?.stress, models: { [id]: { ...model, approval: legacy } } } },
    };
    const replayed = execute(stripped as unknown as CadDocument, 'replay_history', {}, ctx).document;
    expect(replayed.plant?.stress?.models[id]?.approval).toEqual(legacy);
  });

  it('a legacy approval survives deleting its approve step (the documented limit: nothing ties it to a step)', () => {
    const { doc, id } = approved();
    const model = doc.plant?.stress?.models[id];
    const { stepKey: _stamp, ...legacy } = model?.approval ?? ({} as never);
    const stripped = {
      ...doc,
      plant: { ...doc.plant, stress: { ...doc.plant?.stress, models: { [id]: { ...model, approval: legacy } } } },
    } as unknown as CadDocument;
    const step = stripped.featureHistory.find((candidate) => candidate.name === 'approve_pipe_stress');
    const deleted = execute(stripped, 'delete_step', { stepId: step?.id ?? '' }, ctx);
    expect(deleted.error, deleted.summary).toBeUndefined();
    expect(deleted.document.plant?.stress?.models[id]?.approval).toEqual(legacy);
  });
});
