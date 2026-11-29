# EN12 — export: selection only, batch, OBJ materials, DXF layers

Status: built. Depends on X3 (`export_dxf` / `export_svg`) and EN11 (layer properties).

## Audit (before the change)

| Item                            | State found                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entityIds` on the 3D exporters | `export_stl`, `export_obj`, `export_3mf`, `export_gltf`, `export_step_ap242`, `export_iges` all take `entityIds` (omit or `[]` = everything) and accept instance-array ids and `<arrayId>#<i>` members. `export_dxf` / `export_svg` take `ids` (an explicit empty list is refused `EXPORT2D_EMPTY_SELECTION`).                                  |
| `useSelection` flag             | absent everywhere.                                                                                                                                                                                                                                                                                                                              |
| UI export control               | `ModelExport` (format select + Export) had no selection option.                                                                                                                                                                                                                                                                                 |
| Batch export                    | absent (no command, no CLI driver).                                                                                                                                                                                                                                                                                                             |
| glTF                            | export writes one PBR material per distinct appearance of the document **material** (colour, metalness, roughness, finish maps, clearcoat); `import_gltf` reads full materials with textures (RV-M6). The RV1 per-entity `appearance` (texture channels) is NOT written by `export_gltf` (it is by `export_usd`). Left as is: a gap, see below. |
| OBJ materials                   | `export_obj` already wrote an MTL (one `newmtl` per entity colour, `Kd`, `usemtl` per object) and the CLI `--save x.obj` wrote `x.mtl` beside it. Missing: material / appearance colour, textures (`map_Kd`, `vt`).                                                                                                                             |
| DXF layers                      | done by X3 + EN11: R2000 LAYER table (name, ACI + true colour, hidden = negative ACI, locked), LTYPE table, lineweight (group 370) on layers / entities; the layer table is built from the exported entities only (`writer.layerNames`), so a selection keeps just the layers it uses. Verified by a test here; nothing built.                  |

## Decisions

### `useSelection` (every exporter)

`useSelection: true` exports exactly `doc.selection`. One helper (`exchange/exportSelection.ts`) gives identical semantics:

- `useSelection` absent / false: the id list passed (omitted = everything), unchanged.
- true with an explicit id list (`entityIds` / `ids`): `EXPORT_SELECTION_CONFLICT`.
- true with nothing selected, or no selected entity of the exporter's dimension (3D exporters keep 3D ids, DXF / SVG keep 2D ids; unknown ids drop):
  `EXPORT_SELECTION_EMPTY`. Never falls back to "everything".

Applies to `export_stl`, `export_obj`, `export_3mf`, `export_gltf`, `export_step_ap242`, `export_iges`, `export_dxf`, `export_svg`. The existing explicit-id behaviour
of each is untouched (including `[]` = everything on the 3D exporters; that quirk is documented, not changed). `export_code`, `export_usd`, `export_urdf` have no subset
parameter and are out of scope.

`doc.selection` is the selection held by the document the command runs on: a file's saved selection, or under `llull --app` the live server document's selection set with `set_selection`. It is NOT the viewport highlight: the UI never sends its selection to the server. The Export control therefore passes explicit `entityIds` from the UI store.

### `export_batch`

`export_batch { jobs: [{ command, params?, fileName? }], stopOnError?, confirmExportControlled? }`, read-only, `kernelOptional`. Pure composition: each job runs through
`execute` (its own params validation, kernel / guard / export-control gates) on the SAME document, so jobs are independent (several formats, several selections).
Allowed commands: the eight above (no recursion, no non-export).

- Output: `data.files` = `[{ fileName, text | base64 }]` in job order (the shape `--save <dir>/` already writes: no CLI change needed for batch), plus `data.jobs`
  (`index, command, status exported | failed | skipped, fileNames, summary, code?`) and counts. An OBJ job adds `<name>.mtl` and its texture images.
- File names are validated before anything runs (plain names, unique case-insensitively, an OBJ's `.mtl` counts): a bad set refuses the whole batch
  (`EXPORT_BATCH_INVALID`). Default name `<format>-<job number>.<ext>`.
- Partial failure: a failed job is reported in `data.jobs` (its refusal summary and code) and the others still export; `stopOnError` skips the jobs after the first failure.
  The batch result is a refusal (`EXPORT_BATCH_FAILED`) only when no job exported. A job whose result is not a bundle-able payload (`export_3mf` `toFile`, a host file)
  fails `EXPORT_BATCH_NO_PAYLOAD`.
- Export control: the batch is gated like every export (`confirmExportControlled`); each job is gated again by its own command, so a controlled document needs the
  confirmation on both (a signature is single-use and bound to the command, so one signature cannot cover several jobs).

### OBJ materials

- `Kd` = the entity's appearance base colour value, else its document material colour, else the entity colour (as `export_gltf` / `export_usd`). A plain entity keeps the
  material name `m_<rrggbb>`.
- A base-colour texture (`appearance.baseColor.texture`, image bytes read through `ctx.imageAssets`) is written as `map_Kd <mtlName>_<key>.<png|jpg>` with
  `vt` records and `f v/vt/vn` faces; the image comes back in `data.textureFiles` and `--save x.obj` writes it beside the OBJ (and `export_batch` adds it to `files`).
  UVs are the viewport's box projection (`boxUv`) in the WORLD frame, one tile per `appearance.uvScale` (default 100) document units: a moved body slides its texture,
  unlike the viewport, which projects in the body frame. An unreadable or HDR texture is skipped with `data.warnings`; the colour stays.
- Not written (MTL has no portable slot or it would invent semantics): roughness / metalness / normal / emission textures, opacity (`d 1`). Those need the PBR MTL
  extension (`Pr`, `Pm`, `norm`); left for a follow-up if a consumer needs it.

### Left (gap, not built)

- `export_gltf` ignores the per-entity RV1 `appearance` (texture channels, emission, transmission); it writes document-material factors and finishes only. Writing them is
  the glTF twin of `usd/usdMaterialsOut.ts` and needs texture embedding in the GLB; boarded as a follow-up.
- UI: the Export control got a "Selection only" checkbox (STL, STEP AP242, IGES: it passes the store selection as `entityIds`; an empty selection reports
  "Nothing is selected" and exports nothing). 3MF (desktop-owned dialog), legacy STEP and the code exports have no subset parameter, the checkbox is disabled for them.
  No batch preset UI: there is no dialog to host it; agents use `llull export_batch --save outdir/`.

### Review follow-up

- `export_batch` always names an OBJ job's material library after the job file (a job `mtlName` is ignored), so `mtllib` points at the returned `.mtl`; a texture file name that another job's file already uses fails that job `EXPORT_BATCH_FILE_CLASH`.
- Total payload cap `maxPayloadBytes` (characters of text + base64, default and maximum 512 MiB): the job that would pass it and every later job fail `EXPORT_BATCH_TOO_LARGE`.
- Structural checks (count, names) run before the export-control gate so a single-use signature is not spent on an invalid batch; `jobs[i].signatureId` records the signature that cleared a job's gate. File names refuse Windows device names and a trailing dot (also in `--save` for texture names).
- OBJ `vt` is projected in the entity frame (inverse of position + Euler rotation), as the viewport does, so a moved or rotated body keeps its texture.
- The Export control sends only 3D selected ids.
