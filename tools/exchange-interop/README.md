# exchange-interop

Checks that llull's exports open in **other** CAD / BIM / mesh tools, using those tools' own readers rather than llull's. llull's
self-checks re-read a file with the same kernel that wrote it, so they cannot catch a file another program rejects. This gate can.
Every defect it checks for was found once in a real plant export (the sugar-factory demo, 2026-11-28):

| Format                   | Independent reader                         | Fails on                                                                                           |
| ------------------------ | ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| STEP AP242 / AP214, IGES | OCP (OpenCascade, the reader FreeCAD uses) | refused file, invalid solid (BRepCheck), inside-out solid (volume ≤ 0), unnamed or uncoloured part |
| IFC4 / IFC4X3            | IfcOpenShell (Bonsai, FreeCAD BIM)         | schema violation, product geometry that does not build, duplicate GlobalId                         |
| glTF / GLB               | Khronos glTF-Validator                     | validator error, millimetre positions (glTF is metres), Z-up (glTF is +Y up)                       |
| 3MF                      | lib3mf (3MF Consortium, slicers)           | strict-read refusal, mesh object not manifold and oriented                                         |
| STL                      | welded-edge analysis                       | open / non-manifold body, inside-out body                                                          |
| OBJ                      | text analysis                              | no objects, no MTL materials (colours lost), Z-up                                                  |
| PCF                      | ISOGEN structure                           | missing units / pipeline reference, disconnected line, fitting or valve without SKEY               |
| DEXPI 1.3 / 2.0          | pyDEXPI                                    | 1.3 refused in strict mode, 2.0 load errors                                                        |
| DXF                      | ezdxf recover + audit                      | audit errors                                                                                       |

## Set up once

```bash
python3 -m venv ~/.venvs/llull-interop
~/.venvs/llull-interop/bin/pip install cadquery-ocp ifcopenshell lib3mf pydexpi ezdxf
mkdir -p ~/.cache/llull/gltf-validator && npm --prefix ~/.cache/llull/gltf-validator i gltf-validator@2.0.0-dev.3.10
```

Keep cadquery-ocp in its own venv: build123d pins a different OCP and breaks CadQuery when both are installed together.

## Run

```bash
tools/exchange-interop/export-all.sh model.llull.json out/           # every format the CLI writes (needs the native llull-kernel)
GLTF_VALIDATOR_DIR=~/.cache/llull/gltf-validator \
  ~/.venvs/llull-interop/bin/python tools/exchange-interop/check.py out/ --up-height <model height in m>
```

Exit code 1 when a check fails. A missing reader is reported as `SKIP`, never as a pass. `--up-height` is the model's z extent in
metres (`llull describe_scene` bounds). With it, the glTF and OBJ checks can tell a Z-up file from a +Y-up one.

When an exporter, an importer or the geometry of an entity kind changes, run it on the plant demo
(`docs/demo/sugar-factory`, two plans) and on the part that changed. `verify-llull` §6 makes this part of the definition of done.
