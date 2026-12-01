import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { refuseS3d } from '../codes';
import { DEFAULT_S3D_PROFILE, S3D_SCHEMA, getS3d, withS3d, type S3dProfile, type S3dSeverity } from '../model';
import { changedPaths, deepMerge, profileHash } from '../profileMerge';
import { profilePatchSchema } from '../profileSchema';
import { effectiveSeverity } from '../rules/engine';
import { ALL_S3D_RULES } from '../rules/catalog';
import { profileProblems } from '../validate';

const NAME = 'set_s3d_profile';

type Patch = z.infer<typeof profilePatchSchema>;

/** Severity overrides in `patch` that lower a rule the profile may not lower (`overridable` false or an unforceable self-check). */
function lowered(patch: Patch): string[] {
  return Object.entries(patch.severity ?? {}).flatMap(([id, wanted]) => {
    const rule = ALL_S3D_RULES.find((candidate) => candidate.id === id);
    return rule !== undefined && effectiveSeverity(rule, { [id]: wanted as S3dSeverity }) !== wanted ? [id] : [];
  });
}

/**
 * @affects doc.plant.s3d.profile (created from the defaults on first use); mapping tables untouched
 * @invariant the patch is merged field by field onto the current (or default) profile; the merged profile is validated whole; a no-change call leaves the document as it is
 * @failure ifc.schema IFC4X3_ADD2 -> S3D_PROFILE_SCHEMA; equipment.bulkloadMode delete_replace -> S3D_BULKLOAD_MODE; an invalid field, an unknown rule id or a lowered non-overridable rule -> S3D_PROFILE_INVALID; document unchanged
 */
export const setS3dProfile = defineCommand({
  name: NAME,
  description:
    'Set the Smart 3D (Octave Forte 3D) target profile of the document: units, plant origin, IFC / PCF / steel / equipment options, name rules and rule severity overrides. ' +
    'Send only the fields to change: they are merged onto the current profile, or onto the defaults on first use; `{}` creates the default profile. ' +
    'Defaults: version "14", SIP "17", length mm, NPD in, origin offset [0,0,0] m rotation 0 deg mode site_placement, coordinateLimitM 100000, IFC4 with 50000 facets per product, ' +
    'PCF bore INCH coords MM, strict SKEY, ITEM-CODE commodity, steel ["cis2"] cardinal points 1-10, SDNF 3.0, equipment nozzles outward geometry step catalog reference bulkload append sheets csv, ' +
    'names up to 30 characters without \\/:*?"<>|, no severity override. `reset: true` starts from the defaults instead of the current profile. ' +
    'Refusals (document unchanged): S3D_PROFILE_SCHEMA (ifc.schema IFC4X3_ADD2: no evidence SIP reads IFC 4.3; use IFC4), S3D_BULKLOAD_MODE (delete_replace wipes catalog entries: append only), ' +
    'S3D_PROFILE_INVALID (a value out of range, an unknown rule id, or an override that lowers a rule the profile may not lower; `paths` name the fields). ' +
    'Returns data = { profile, changed (paths, e.g. "ifc.schema"), hash (sha256 of the profile) }. Next: import_s3d_mapping, check_s3d_export.',
  params: z.object({
    profile: profilePatchSchema
      .optional()
      .describe('Profile fields to change (deep partial); omitted = no field changes ({} still creates the default profile).'),
    reset: z.boolean().optional().describe('true: start from the default profile instead of the current one before applying `profile`.'),
  }),
  run: (doc, params): CommandResult => {
    const patch: Patch = params.profile ?? {};
    if (patch.ifc?.schema === 'IFC4X3_ADD2')
      return refuseS3d(
        doc,
        NAME,
        'S3D_PROFILE_SCHEMA',
        'IFC4X3_ADD2 is not accepted for the Smart 3D reference route',
        [],
        ['profile.ifc.schema'],
      );
    if (patch.equipment?.bulkloadMode === 'delete_replace')
      return refuseS3d(
        doc,
        NAME,
        'S3D_BULKLOAD_MODE',
        'Delete-and-Replace bulkload is not written',
        [],
        ['profile.equipment.bulkloadMode'],
      );
    const current = getS3d(doc);
    const base = params.reset === true || current === null ? DEFAULT_S3D_PROFILE : current.profile;
    const merged = deepMerge(base, patch);
    const problems = profileProblems(merged);
    const refused = lowered(patch);
    if (problems.length > 0 || refused.length > 0)
      return refuseS3d(
        doc,
        NAME,
        'S3D_PROFILE_INVALID',
        [
          ...problems.map((problem) => `${problem.path} ${problem.message}`),
          ...refused.map((id) => `profile.severity.${id} lowers a rule the profile may not lower`),
        ]
          .slice(0, 5)
          .join('; '),
        [],
        [...problems.map((problem) => problem.path), ...refused.map((id) => `profile.severity.${id}`)],
      );
    const profile = merged as S3dProfile;
    const changed = changedPaths(current?.profile ?? {}, profile);
    const hash = profileHash(profile);
    if (current !== null && changed.length === 0)
      return report(doc, `${NAME}: the profile already has these values; unchanged (hash ${hash.slice(0, 19)}).`, {
        profile,
        changed,
        hash,
      });
    return {
      document: withS3d(doc, { schema: S3D_SCHEMA, profile, tables: current?.tables ?? {} }),
      summary: `${NAME}: profile ${current === null ? 'created' : 'updated'}, ${changed.length} field(s) changed (${changed.slice(0, 4).join(', ')}${changed.length > 4 ? ', ...' : ''}), hash ${hash.slice(0, 19)}.`,
      affected: [],
      data: { profile, changed, hash },
    };
  },
});
