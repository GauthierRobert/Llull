/** S3D command refusals (plant 11 S3D, TECHNICAL_SPEC §8): code -> remediation. Finding codes and their fix hints live with the rules. */

import { tableRejection } from '@core/commands/noop';

export const S3D_REMEDIATION: Readonly<Record<string, string>> = {
  S3D_PROFILE_MISSING: "set_s3d_profile with the client's values (or {} for the defaults)",
  S3D_PROFILE_INVALID: 'fix the listed paths',
  S3D_PROFILE_SCHEMA: 'use IFC4 (or IFC2X3) for the Smart 3D reference route; IFC4X3 is not documented as readable by SIP',
  S3D_BULKLOAD_MODE: 'Append is the only bulkload mode llull writes (Delete-and-Replace wipes catalog entries)',
  S3D_MAPPING_TABLE_UNKNOWN:
    'use one of the nine tables: spec, component, size, section, material, member_type, codelist, equipment_class, hierarchy',
  S3D_MAPPING_FORMAT: 'send csv text in content, an .xlsx in base64, or json rows',
  S3D_MAPPING_COLUMN:
    'use the columns of the table (TECHNICAL_SPEC §3.2): key and required value columns must be present, no unknown column',
  S3D_MAPPING_DUPLICATE: 'keep one row per key',
  S3D_MAPPING_EMPTY: 'fix the rejected rows; apply needs at least one accepted row',
  S3D_ROUTE_EMPTY: 'add objects for the requested routes or change routes / scope',
  S3D_STL_NONE: 'add steel members (add_steel_member) or widen the scope',
  S3D_EXPORT_BLOCKED: 'fix the error findings (data.findings), or force with a forceReason (a reviewer decision)',
  S3D_FORCE_REASON_MISSING: 'give a non-empty forceReason with force',
  S3D_SELFCHECK_FAILED: 'report a writer bug; nothing was written',
  DAT_HIERARCHY_UNKNOWN: 'pass the code, S1/P1/U10 path or id of a node of define_plant_hierarchy (plant_data_table lists them)',
  S3D_PARAM_INVALID: 'fix the listed parameter',
};

export const refuseS3d = tableRejection(S3D_REMEDIATION);
