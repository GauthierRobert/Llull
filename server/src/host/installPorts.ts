/**
 * The host ports of the backend and of the local CLI, installed once per process: native engines, asset / artifact stores, providers. The series
 * backend (`../series/install`) is not here: the server bridges MQTT, the CLI only reads the store. Kernel and physics are asynchronous and
 * installed by the caller.
 */

import { setImageAssetPort } from '@core/geometry/imageAssets';
import { setMeshAssetPort } from '@core/geometry/mesh/assets';
import { installArtifactPort } from '@implicit/index';
import { defaultFeArtifactStore } from '../fea/artifactStore';
import { defaultImageAssetStore } from '../imageAssets/store';
import { installPipingLibraryProvider } from '../libraries/pipingLibraryStore';
import { defaultMeshAssetStore } from '../meshAssets/store';
import { installFieldEngine } from '../native/fieldEngine';
import { installGeometryQueryEngine } from '../native/geometryQueryEngine';
import { installHiddenLinePort } from '../native/hiddenLinePort';
import { installMediaPort } from '../native/mediaPort';
import { installMeshCodecPort } from '../native/meshCodecPort';
import { installMeshTilePort } from '../native/meshTilePort';
import { installPathTracePort } from '../native/pathTracePort';
import { installRasterPort } from '../native/rasterPort';
import { installSpatialIndex } from '../native/spatialIndexPort';
import { installFontProvider } from './fontProvider';

export function installHostPorts(): void {
  installRasterPort();
  installPathTracePort();
  installHiddenLinePort();
  installMeshCodecPort();
  installMeshTilePort();
  installMediaPort();
  installFontProvider();
  installPipingLibraryProvider();
  installGeometryQueryEngine();
  installSpatialIndex();
  installFieldEngine();
  setMeshAssetPort(defaultMeshAssetStore());
  setImageAssetPort(defaultImageAssetStore());
  installArtifactPort(defaultFeArtifactStore());
}
