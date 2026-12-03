/**
 * Golden plan of 12 S3P (spec pinning): approve r1, edit the spec (draft r2), route a line, approve r2. The line is derived with r1 while r2 is a draft and stays on r1 after
 * the approval (pinned, out of date: the snapshot holds specRevision 1). Replay re-applies each approval from the ledger (its `pinning` flag), so the pin and the
 * derived parts are identical to the first run (L8).
 */

import type { GoldenAction } from './plans';
import { IMPORTS } from './pipingPlans';

const AT = '2026-12-03T09:00:00Z';
const by = (nonce: string): Record<string, unknown> => ({ confirmation: { alg: 'Ed25519', as: 'reviewer', nonce: `golden-${nonce}` } });

export const pipingPlansSpecRevision: Record<string, GoldenAction[]> = {
  piping_spec_revision_pin: [
    ...IMPORTS,
    { command: 'approve_pipe_spec', params: { specId: 'CS150', at: AT, ...by('r1') } },
    { command: 'edit_pipe_spec', params: { specId: 'CS150', ops: [{ op: 'updateComponent', id: 'P-BW', changes: { schedule: '80' } }] } },
    { command: 'create_pipeline', params: { service: 'P', sequence: '5001', spec: 'CS150', dn: 100 }, as: 'line' },
    {
      command: 'route_pipe',
      params: {
        lineId: '$line',
        from: { point: [0, 0, 0], direction: [1, 0, 0] },
        legs: [
          { direction: '+X', length: 3000 },
          { direction: '+Y', length: 2000 },
        ],
      },
      as: 'run',
    },
    { command: 'approve_pipe_spec', params: { specId: 'CS150', at: AT, ...by('r2') } },
    { command: 'check_piping', params: { lineIds: ['$line'] } },
    { command: 'piping_takeoff', params: { runId: '$run' } },
  ],
};
