/** Guide section 27 of `llull guide` (Smart 3D interop, plant 11 S3D, FR-S3D-26); composed after section 26 in guide.ts. Every command named here must exist (conventions test). */

export const INTEROP_GUIDE_SECTION: string = `
## 27. Smart 3D interop: hand a plant to Hexagon Smart 3D / Octave Forte 3D (toolset plant_interop, plant 11 S3D)

llull cannot run Smart 3D, Smart Interop Publisher (SIP) or the Smart 3D API: every S3D job ends at files on disk plus a validation report. What Smart 3D does with
the files is graded B / C evidence (licence-gated documentation read through search extracts) until a licensed site confirms it; never tell the owner a file "imports".

Routes and what is native:
- reference: \`export_ifc\` profile=s3d writes IFC4 (never IFC4X3: SIP has no documented IFC 4.3 reader) with the plant origin offset in the IfcSite placement, named
  products, single-value property sets and Pset_llullS3D.S3D_SystemPath; the S3D administrator translates it with SIP into a Reference 3D model.
- steel: \`export_cis2\` writes a CIS/2 LPM6 design model (STRUCTURAL_FRAME_SCHEMA) for File > Import > Structure, with the project section / grade maps;
  \`export_sdnf\` writes SDNF 3.0 for AVEVA / Tekla contractors (record layout unconfirmed). Import Structure creates, it does not update: a re-import may duplicate members.
- piping: \`export_pcf\` profile=s3d writes S3D spec names and NOMINAL bores of that spec plus a short-code sidecar. PCF is a HAND-OFF (CAESAR II, iso tools, partner
  converters), not a native Smart 3D import.
- equipment: sheets keyed on Tag (equipment, nozzles with outward unit directions, hierarchy) and one STEP AP242 per tag at its local datum; no SAT (no ACIS writer).
- pid: P&ID <-> 3D tag consistency (Correlate with Design Basis matches by name); DEXPI goes in the package for SDx / partners, Smart 3D has no documented DEXPI import.

Minimal plan (≤ 5 calls once the model exists):
1. \`set_s3d_profile\` with the client's handover values ({} = the named defaults: IFC4, mm, NPD in, offset 0, 30-character names).
2. \`import_s3d_mapping\` per table (spec, component, size, section, material, member_type, codelist, equipment_class, hierarchy): mode preview first, then apply.
   Tables come from the CLIENT's catalogue: never invent a Smart 3D name; a missing row is a finding, not a guess. Rows you typed are unverified (S3D-GEN-11 warns).
3. \`check_s3d_export\` (read-only): findings with rule id, layer L0 syntax / L1 model / L2 target profile / L3 mapping / L4 self-check, severity, grade, ids, fix hint.
   Fix errors in the model or the tables; rules backed only by grade B / C evidence are warnings or info.
4. \`export_s3d_package\` (or one route: \`export_cis2\`, \`export_ifc\`, \`export_pcf\`) --save <dir>: manifest.json (units, origin, NPD system, nozzle convention, table hashes)
   + validation-report.json + the route files. Errors refuse S3D_EXPORT_BLOCKED; force needs forceReason and is a reviewer's decision (manifest forced: true,
   reviewRequired). A file llull cannot re-read is never written (S3D_SELFCHECK_FAILED, not forceable).
5. Report in one sentence: files written, errors / warnings, forced or not, and that SIP and the Smart 3D import were not run (open questions OQ-S3D-01 … 14).
`;
