/** Stable `SCN_*` codes of the scan plugin with their one-line remediation (plant 10 TECHNICAL_SPEC §7.2, FR-SCN-21). */

import { tableRejection } from '@core/commands/noop';

export const SCAN_REMEDIATION: Readonly<Record<string, string>> = {
  SCN_ASSET_MISSING: 'Run `llull scan import <file>` on this machine (the asset key must be in the local store).',
  SCN_ASSET_UNAVAILABLE: 'Run on the desktop app or the llull CLI / server, which install the point-cloud port.',
  SCN_CLOUD_NOT_FOUND: 'List the attached clouds with describe_point_cloud or describe_scene; attach one with attach_point_cloud.',
  SCN_CLOUD_DUPLICATE: 'Use the existing cloud id; one asset is attached once.',
  SCN_CRS_NO_CALIBRATION: 'Call set_site_calibration first, or attach with placement "local".',
  SCN_CROP_INVALID: 'Give min < max on every axis (document units).',
  SCN_CROP_NOT_FOUND: 'List crops with describe_point_cloud; create one with set_scan_crop.',
  SCN_QUERY_LIMIT: 'Narrow the region or lower maxPoints and page.',
  SCN_FIT_TOO_FEW_POINTS: 'Enlarge the region (it must hold at least 30 points for a cylinder, 10 for a plane / sphere / circle).',
  SCN_FIT_NO_MODEL: 'Tighten the region around one object.',
  SCN_STEEL_NO_MATCH:
    'No catalogue section fits: widen `families`, give an axisHint for a short member, or model a built-up / non-catalogue section manually.',
  SCN_STEEL_AXIS_AMBIGUOUS:
    'The region is too short to tell the member axis from the section: pass axisHint (the member direction) or enlarge the region along the member.',
  SCN_STEEL_NO_CANDIDATE:
    'No catalogue outline has the section extents: widen `families`, check the region holds ONE member, or model it manually.',
  SCN_STEEL_THICKNESS_MISMATCH:
    'The measured web / flange thickness differs from the catalogue profile by more than the scan band: field-verify the section (a heavier or lighter profile of the same depth, or a plated member).',
  SCN_STEEL_PROFILE_UNKNOWN:
    'The extraction names a profile that is not in the llull catalogue (list_steel_profiles): model the member manually.',
  SCN_STEEL_LOW_COVERAGE: 'Scan the missing faces or field-verify h, b and the centre of the member.',
  SCN_TRACE_SKEW: 'Possible offset or two-plane bend: seed the trace again on the next straight and trace it separately.',
  SCN_TRACE_BEND_RADIUS_UNMEASURED:
    'The bend has too few scanned surface points (or its radius sits on the search bound): field-measure the bend radius.',
  SCN_REG_TARGETS_INSUFFICIENT: 'Add targets (at least 3 non-collinear pairs) or use ICP with an initial transform.',
  SCN_REG_DEGENERATE: 'Use targets that span a plane (not collinear, not coincident).',
  SCN_REG_TARGET_NOT_FOUND: 'Move the seed onto the target (a sphere within 2 radii of the seed).',
  SCN_REG_NOT_CONVERGED: 'Give an initial transform (from targets) or a region with a larger overlap.',
  SCN_REG_GLOBAL_NO_MATCH:
    'The clouds share no distinctive geometry (featureless, too little overlap) or the sampling missed it: retry with more ransacIterations or another seed, crop both clouds to the shared area, register with targets, or give ICP an initial transform.',
  SCN_REG_GLOBAL_TOO_FEW_POINTS:
    'Global registration needs at least 100 points in both clouds (in the region): enlarge the region or attach denser scans.',
  SCN_REG_GLOBAL_AMBIGUOUS:
    'Two different alignments explain the clouds equally (a symmetric scene or repeated structure; heavy noise can also look like this): register with targets or give ICP an initial transform; never accept the coarse result.',
  SCN_REG_BUNDLE_GRAPH:
    'Give edges between two different, attached stations (each pair once, `initial` a rigid motion) and a fixed station that is one of them; see `llull describe compute_bundle_registration`.',
  SCN_REG_BUNDLE_DISCONNECTED:
    'Every station must be linked to the fixed station through the edges: add the missing overlapping pairs (a station in no edge cannot be placed). With edges "auto" the message names the groups (positions in `stations`), the kept pairs and the dropped pairs with their verdicts: raise ransacIterations / maxCandidatePairs, lower minOverlap, or add a station that overlaps both groups; to keep the kept pairs, register each as compute_registration (targets / global+icp), add the missing link the same way and run the bundle with explicit edges (auto and explicit edges cannot be mixed).',
  SCN_REG_BUNDLE_EDGE_DROPPED:
    'An automatically tested station pair was not used (ambiguous or inconsistent alignment): register that pair with compute_registration targets, or give it as an explicit edge with a checked `initial`.',
  SCN_REG_BUNDLE_BRIDGE_UNVERIFIED:
    'An automatically found edge on no cycle (a bridge: the only link of the stations behind it, listed in data.discovery.bridges) failed its check at the adjusted poses (overlap collapsed, point-to-plane RMS far above the other edges, or the adjustment moved it far from its discovered pose). The bundle cannot correct a bridge, so the stations behind it are unverified: register the pair with compute_registration targets and use it as an explicit edge, or add a station that overlaps both sides so the edge lies on a loop.',
  SCN_REG_BUNDLE_LIMIT:
    'A bundle takes 2 to 64 stations, 1 to 256 edges (automatic edges: 1 to 190 candidate pairs and at most 5 million RANSAC samples over all pairs) and at most 200000 points per station after the voxel downsample: split the project, drop weak edges, raise voxelSize, or crop a station above 5 million raw points (set_scan_crop).',
  SCN_REG_BUNDLE_TOO_FEW_POINTS: 'A station keeps fewer than 30 points at this voxel: lower voxelSize or attach a denser scan.',
  SCN_REG_BUNDLE_NO_OVERLAP:
    'The named edge matches fewer than 30 point pairs at its initial transform: give it a better `initial` (compute_registration method global / targets, or global+icp) or drop the edge.',
  SCN_REG_NOT_RIGID: 'Pass the record from compute_registration unchanged.',
  SCN_REG_NOT_FOUND: 'List registrations with check_point_clouds or describe_point_cloud.',
  SCN_REG_SAME_CLOUD: 'Register two different clouds.',
  SCN_EXTRACTION_TAMPERED: 'Commit the extraction exactly as returned by the query (fit_primitive / extract_pipes).',
  SCN_EXTRACTION_NOT_FOUND: 'List extractions with check_point_clouds.',
  SCN_EXTRACTION_DUPLICATE: 'This extraction is already committed; use the existing pipe run.',
  SCN_HUMAN_GATE: 'A qualified reviewer must sign in the desktop app; an agent cannot accept.',
  SCN_DOCUMENT_UNIDENTIFIED: 'Run any document-changing command first (the document then gets a uid), and sign again.',
  SCN_ACCEPTANCE_UNBACKED:
    'The record says accepted but no verified human signature backs it (planted or copied status): have a reviewer accept it again.',
  SCN_ACCEPTANCE_UNVERIFIABLE: 'Run where the signing port is installed (the desktop app or the llull host) to re-verify the acceptance.',
  SCN_ENTITY_UNSUPPORTED: 'Pass pipe runs, boxes, cylinders, spheres or meshed solids.',
  SCN_ENTITY_NOT_FOUND: 'Pass entity ids from describe_scene or pipe-run ids (affected[0] of add_pipe_run).',
  SCN_REGISTRATION_UNVERIFIED: 'Ask a reviewer to accept_registration, or register with targets / ICP.',
  SCN_CLOUD_UNREGISTERED: 'Register the stations with compute_registration + apply_registration, or mark_registration_supplied.',
  SCN_EXTRACTION_STALE: 'Re-run the fit on the moved cloud and commit again.',
  SCN_EXTRACTION_UNVERIFIED: 'Field-verify the run, add a scan from another side, or accept the registration.',
  SCN_REVIEW_REQUIRED: 'A qualified reviewer must accept the extraction before fabrication (accept_asbuilt_extraction).',
  SCN_CLASH_FOUND: 'Re-route the line or field-verify the clash.',
  SCN_CLEARANCE_VIOLATION: 'Re-route or have a reviewer accept the reduced clearance.',
  SCN_PARAM_INVALID: 'Check the parameter against `llull describe <command>`.',
  NATIVE_TOOL_MISSING: 'Install the desktop app (it bundles llull-compute) or build solver/ (cargo build --release).',
};

/** "<command>: <code> — <message>; no-op." with the code's remediation. */
export const refuseScan = tableRejection(SCAN_REMEDIATION);
