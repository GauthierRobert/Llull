/** 12 MSEL: the selection commands through the backend (POST /command) leave the same document as the in-process registry, and a failure is a no-op over HTTP. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { app } from '../src/index';
import { _resetHistory } from '../src/live/commandBus';
import { _resetLiveDoc, getLiveSnapshot } from '../src/live/liveDocument';

interface PlanStep {
  readonly command: string;
  readonly params: Record<string, unknown>;
  readonly as?: string;
}

const PLAN = path.resolve(__dirname, '../../docs/physics/12-material-selection/validation/plans/substitute_block_ti_proposed.json');
const SELECTION: readonly PlanStep[] = [
  { command: 'material_index', params: { materials: ['aa7075_t6', 'ti6al4v_annealed'], indices: ['beam_stiffness'] } },
  {
    command: 'compare_materials',
    params: { materials: ['aa7075_t6', 'ti6al4v_annealed'], objectives: [{ index: 'beam_stiffness', weight: 1 }] },
  },
  { command: 'check_material_selection', params: {} },
];

describe('material selection over the backend', () => {
  beforeEach(() => {
    _resetLiveDoc();
    _resetHistory();
  });

  it('the substitute_block_ti plan and the selection queries give the in-process document and data through POST /command', async () => {
    let local = execute(createEmptyDocument(), 'set_units', { units: 'mm' }).document;
    await request(app)
      .post('/command')
      .send({ name: 'set_units', params: { units: 'mm' } });
    const steps = JSON.parse(readFileSync(PLAN, 'utf8')) as PlanStep[];
    let blockId = '';
    for (const step of [...steps.slice(1), ...SELECTION]) {
      const params = JSON.parse(JSON.stringify(step.params).replaceAll('$block', blockId)) as Record<string, unknown>;
      const result = execute(local, step.command, params);
      const response = await request(app).post('/command').send({ name: step.command, params });
      expect(response.status, step.command).toBe(200);
      expect(response.body.summary, step.command).toBe(result.summary);
      expect(response.body.data ?? null, step.command).toEqual(result.data ?? null);
      local = result.document;
      if (step.as === 'block') blockId = result.affected[0] ?? '';
    }
    expect(blockId).not.toBe('');
    const live = getLiveSnapshot().document;
    expect(live.featureHistory.every(({ origin }) => origin?.source === 'app')).toBe(true);
    // who ran a step and when is the only difference: the backend states it, the in-process registry has no caller to name
    const recorded = live.featureHistory.map(({ origin: _origin, ...step }) => step);
    expect(JSON.parse(JSON.stringify({ ...live, featureHistory: recorded }))).toEqual(JSON.parse(JSON.stringify(local)));
    expect(Object.values(live.entities).map((entity) => entity.materialId)).toEqual(['aa7075_t6']);
  });

  it('a refused selection command is a no-op over HTTP: unchanged document, the refusal in the summary', async () => {
    const before = JSON.stringify(getLiveSnapshot().document);
    const response = await request(app)
      .post('/command')
      .send({ name: 'substitute_material', params: { entityIds: ['nope'], from: 'a', to: 'b', designRule: 'same_geometry' } });
    expect(response.status).toBe(200);
    expect(response.body.changed).toBe(false);
    expect(response.body.summary).toContain('SEL_MATERIAL_NOT_FOUND');
    expect(JSON.stringify(getLiveSnapshot().document)).toBe(before);
  });
});
