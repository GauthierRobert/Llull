import { commandCatalog } from '@core/commands/schema';
import { checkS3dExport } from './commands/checkS3dExport';
import { exportCis2 } from './commands/exportCis2';
import { exportS3dPackage } from './commands/exportS3dPackage';
import { exportSdnf } from './commands/exportSdnf';
import { importS3dMapping } from './commands/importS3dMapping';
import { setS3dProfile } from './commands/setS3dProfile';

/** Commands of the `s3d-interop` plugin (toolset `plant_interop`). */
export const s3dInteropCatalog = commandCatalog(setS3dProfile, importS3dMapping, checkS3dExport, exportCis2, exportSdnf, exportS3dPackage);
