/**
 * The execution context every server / CLI `execute` call runs in: process defaults + the FE artifact port + the material library provider + the
 * signature port of this machine (trust store, 09 PLM) + the local vault's objects (`LLULL_VAULT`) + the host version stamped into export provenance. Human-only acts are cleared by that port, never by a caller label.
 */

import { defaultContext } from '@core/commands/context';
import type { ExecutionContext, PlanStepEvent } from '@core/commands/types';
import type { HumanSignaturePort } from '@core/model/analysis';
import { createLibraryProvider } from '../libraries/libraryStore';
import { createSignaturePort } from '../plm/signaturePort';
import { objectsOf } from '../plm/vault/location';
import { benchmarkReportPortIfCorpus } from '../fea/benchmarkReportPort';
import { defaultFeArtifactStore } from '../fea/artifactStore';
import { defaultPointCloudPort } from '../scan/pointCloudPort';
import { defaultMeshAssetStore } from '../meshAssets/store';
import { defaultImageAssetStore } from '../imageAssets/store';
import { cfdResultPort } from '../cfd/resultPort';
import { currentScope } from '../native/deferredRun';
import { exportFilePort } from '../exchange/exportFiles';
import { hostVersion } from './hostVersion';
import { defaultFlowFilePort } from '../cfd/flowFilePort';
import { createViewportCapturePort } from '../viewport/capturePort';

export function serverContext(
  onStep?: (event: PlanStepEvent) => void,
  humanSignature: HumanSignaturePort = createSignaturePort(),
): ExecutionContext {
  return {
    ...defaultContext(),
    feaArtifacts: defaultFeArtifactStore(),
    cfdResults: cfdResultPort(defaultFeArtifactStore()),
    humanSignature,
    benchmarks: benchmarkReportPortIfCorpus(),
    libraries: createLibraryProvider(),
    objects: objectsOf(),
    ...(onStep !== undefined ? { onStep } : {}),
    pointClouds: defaultPointCloudPort(),
    flowFiles: defaultFlowFilePort(),
    meshAssets: defaultMeshAssetStore(),
    imageAssets: defaultImageAssetStore(),
    exportFiles: exportFilePort(),
    hostVersion: hostVersion(),
    viewportCapture: createViewportCapturePort(),
    // inside `resolveDeferred`: the memo the runs of that resolve share (TECHNICAL_SPEC 13.9)
    resolveMemo: currentScope()?.memo ?? null,
  };
}
