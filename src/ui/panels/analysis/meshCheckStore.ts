// "Check the mesh": solves the case again on coarser and finer meshes (run_convergence_study) and follows the number the study is about.

import { create } from 'zustand';
import type { AnalysisCase } from '@core/model/analysis';
import { firstElasticFrequencyHz } from '@cae/index';
import { errorMessage } from '@lib/errorMessage';
import { onDocumentReplaced } from '@ui/store/documentReplaced';
import { postExchange } from '@ui/store/serverCommands';

/** Size ratio between two meshes: enough to see a trend, without a coarsest mesh that misses the part. */
const RATIO = 1.5;

/** The result to follow; null = this type has no single number (heat and transient cases need a probe). */
export function meshCheckQuantity(study: AnalysisCase): Record<string, unknown> | null {
  const { results } = study;
  if (study.type === 'static') {
    const [first, ...rest] = results?.loadCases ?? [];
    if (first === undefined) return null;
    const worst = rest.reduce((best, loadCase) => (loadCase.maxVonMises.value > best.maxVonMises.value ? loadCase : best), first);
    return { kind: 'field_max', field: 'von_mises', loadCase: worst.name };
  }
  if (study.type === 'modal') {
    const frequencies = results?.frequenciesHz ?? [];
    const first = firstElasticFrequencyHz(frequencies);
    return first === undefined ? null : { kind: 'frequency', mode: frequencies.indexOf(first) + 1 };
  }
  return study.type === 'buckling' && results?.bucklingFactors !== undefined ? { kind: 'buckling_factor', mode: 1 } : null;
}

interface MeshCheckState {
  /** Study whose mesh is being checked. */
  running: string | null;
  /** Why the last check of a study did not finish. */
  failure: { readonly analysisId: string; readonly text: string } | null;
}

export const useMeshCheckStore = create<MeshCheckState>()(() => ({ running: null, failure: null }));
onDocumentReplaced(() => useMeshCheckStore.setState({ running: null, failure: null }));

export async function startMeshCheck(study: AnalysisCase): Promise<void> {
  const quantity = meshCheckQuantity(study);
  if (quantity === null || useMeshCheckStore.getState().running !== null) return;
  const analysisId = study.id;
  useMeshCheckStore.setState({ running: analysisId, failure: null });
  let failure: string | null = null;
  try {
    const answer = await postExchange('run_convergence_study', { analysisId, quantity, levels: 3, ratio: RATIO });
    if (answer.isError) failure = answer.summary;
  } catch (error) {
    failure = errorMessage(error);
  }
  if (useMeshCheckStore.getState().running !== analysisId) return; // another document was opened meanwhile
  useMeshCheckStore.setState({ running: null, failure: failure === null ? null : { analysisId, text: failure } });
}
