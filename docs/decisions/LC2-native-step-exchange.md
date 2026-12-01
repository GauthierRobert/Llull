# LC2 — STEP exchange on the native kernel (no Python)

Status: decided 2026-11-30 by the owner ("do the STEP rewrite"), following the LC1 rule: what only exists because of a legacy path is removed
once its native replacement is the default. The native `llull-kernel` (OCCT 7.9.2, RS1 / KI7) has been the default kernel of the desktop
app, the backend and the CLI since LC1 step 1, and it already read and wrote STEP (`import_step_exact`, `export_step_ap242`). The CLI tools
`import_step` / `export_step` still went through the CadQuery Python bridge: a second OpenCascade (OCP 7.7/7.8 wheels) next to the
native one, a 128 MB JSON reply cap, no triangle budget, and names / colours dropped on assemblies (`docs/QUALITY_GATES.md` defects 2,
3, 10, 13).

## What changes

| Before                                                                                             | After                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `export_step`: `export_code` → CadQuery script in Python → STEP (native writer only as a fallback) | `export_step`: `export_step_ap242` (AP214, no validation properties) on `ctx.kernel`, always; no `language` parameter                                                                                     |
| `import_step`: Python bridge `op: import_step` (CadQuery assembly walk + BRepMesh) → `import_mesh` | `import_step`: new read-only command `tessellate_step` (exact kernel) → `import_mesh`; the recorded step is `import_mesh`, so replay needs no kernel                                                      |
| Exchange directory (`LLULL_EXCHANGE_DIR`) reachable only through the Python port                   | `ExchangeFilesPort` (`server/src/exchangeFiles.ts`), independent of Python; also used by the FEA `path` arguments                                                                                         |
| `llull_bridge.py` ops `probe`, `run` (+ STEP export), `import_step`                                | `probe`, `run` (import_code only)                                                                                                                                                                         |
| Native STEP readers drop open shells / loose faces                                                 | Import option `sheets` (C++ `import_support.hxx`, Rust `ImportOptions::sheets`, TS `ImportShapesOptions.sheets`): kept as `sheet: true` entries for mesh imports; `import_step_exact` never asks for them |
| `@lib/stepNames` (ASCII placeholders around CadQuery's double-encoding of non-ASCII names)         | removed: the XDE writer encodes names as ISO 10303-21 strings                                                                                                                                             |

`tessellate_step` reads through the XDE product reader when the kernel has it (names, colours, placements), flattens the tree (a part placed
n times gives n bodies; a mirrored placement reverses the winding), meshes each distinct solid once at 0.05 mm (the bridge's chord) in the
document unit, keeps solids that fail BRepCheck (`data.invalid`) and open surfaces (`data.sheets`), and refuses over `MAX_IMPORT_BODIES` /
`MAX_IMPORT_TRIANGLES` with `KRN_IMPORT_TOO_LARGE` instead of killing a process.

Two behaviour changes agents can see:

- `import_step` places meshes in the **document unit** (the kernel reads millimetres; the bridge handed raw millimetres to a metre document).
- `export_step` is now subject to the exact export's gates: export-controlled content (`confirmExportControlled`, as before) and imported
  bodies whose sender validation properties were red / not checkable or ply solids written from triangles (`acceptUnverified`, a human
  signature; `XCH_UNVERIFIED_BODIES` / `XCH_HUMAN_GATE`, 403 on `GET /export/step`). The CadQuery path skipped the second gate.

Sheets are kept for STEP only: the IGES reader does not take the `sheets` option yet, so a surface-only IGES still refuses with
`KRN_STEP_NO_SOLID`.

## What stays Python, and why

- `import_code` runs the user's CadQuery / build123d script: the input is Python. The bundled CPython + CadQuery now serves only this
  (off by default: `LLULL_ALLOW_CODE_EXECUTION=1`).
- Reference oracles (`quality/step_reference.py`, `quality/synthetic_step.py`, `docs/**/validation/*.py`, `tests/fixtures/crs/*.py`): an
  oracle must not share the code it checks, and most use numpy / scipy / pyproj / OCP on purpose.
- Tools that drive Python-only hosts or third-party readers: `quality/render/cycles_from_job.py` (Blender), `tests/helpers/usdchecker.py`
  (OpenUSD), `tools/exchange-interop/check.py` (IfcOpenShell, lib3mf, pyDEXPI, ezdxf, OCP), `tools/freecad-oracle/`, the drawing-to-model
  skill scripts (build123d, trimesh, manifold3d).

## Consequences

- STEP export and import need the exact kernel: without `llull-kernel` they refuse with `CMD_KERNEL_UNAVAILABLE` / `KRN_NO_EXACT_KERNEL`
  (`GET /export/step` answers 503), where they used to need CadQuery.
- The STEP quality gate (`server/tests/quality/stepImport.gate.ts`) imports through `tessellate_step`; CadQuery is still needed there for
  the OCP reference. Its `knownIssues` ratchet must be re-run on the corpus (`npm run quality`): checks the native reader now passes have
  to be removed from `quality/corpus.json`.
- Gate result (2026-11-30, stress tier, every corpus file): 372 / 372 with the ratchet updated; 23 former `knownIssues` now pass
  (colours and part names on assemblies, the Raspberry Pi surfaces, `rc-buggy-suspension`, most of `kuka-kr600`).
- Open: `kuka-kr600` imports 54 of 61 solids: the native mesher refuses the other 7 whatever the chord, and the sidecar can exhaust memory
  on them (follow-up in `llull-kernel`).
- Open: whether the desktop installer should keep bundling CPython + CadQuery (several hundred MB) now that only `import_code` uses it.
