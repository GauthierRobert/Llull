/** The hostile-input table: every reader of untrusted text or bytes, grouped by family (`tests/helpers/hostile/*`). */
import type { HostileReader } from './hostile/types';
import { BCF_READERS } from './hostile/bcfReaders';
import { AEC_READERS } from './hostile/aecReaders';
import { ELECTRICAL_READERS } from './hostile/electricalReaders';
import { SERVICES_READERS } from './hostile/servicesReaders';
import { DEXPI20_READERS } from './hostile/dexpi20Readers';
import { AERO_READERS } from './hostile/aeroReaders';
import { CAE_READERS } from './hostile/caeReaders';
import { CREEP_READERS } from './hostile/creepReaders';
import { CORE_READERS } from './hostile/coreReaders';
import { FLIGHT_READERS } from './hostile/flightReaders';
import { GLTF_READERS } from './hostile/gltfReaders';
import { LINK_READERS } from './hostile/linkReaders';
import { TWIN_READERS } from './hostile/twinReaders';
import { USD_READERS } from './hostile/usdReaders';
import { EXCHANGE_READERS } from './hostile/exchangeReaders';
import { MESH_READERS } from './hostile/meshReaders';
import { IMAGE_READERS } from './hostile/imageReaders';
import { PLANT_DATA_READERS } from './hostile/plantDataReaders';
import { STEEL_S3D_READERS } from './hostile/steelS3dReaders';
import { PACKAGE_S3D_READERS } from './hostile/packageS3dReaders';
import { S3D_MAPPING_READERS } from './hostile/s3dMappingReaders';
import { CFD_FILE_READERS } from './hostile/cfdFileReaders';
import { XML_READERS } from './hostile/xmlReaders';
import { NATIVE_OUTPUT_READERS } from './hostile/nativeOutputReaders';

export type { HostileReader } from './hostile/types';

export const HOSTILE_READERS: readonly HostileReader[] = [
  ...XML_READERS,
  ...MESH_READERS,
  ...IMAGE_READERS,
  ...EXCHANGE_READERS,
  ...BCF_READERS,
  ...GLTF_READERS,
  ...USD_READERS,
  ...LINK_READERS,
  ...TWIN_READERS,
  ...CAE_READERS,
  ...CREEP_READERS,
  ...AERO_READERS,
  ...AEC_READERS,
  ...ELECTRICAL_READERS,
  ...SERVICES_READERS,
  ...DEXPI20_READERS,
  ...PLANT_DATA_READERS,
  ...STEEL_S3D_READERS,
  ...PACKAGE_S3D_READERS,
  ...S3D_MAPPING_READERS,
  ...CORE_READERS,
  ...FLIGHT_READERS,
  ...CFD_FILE_READERS,
  ...NATIVE_OUTPUT_READERS,
];
