#!/usr/bin/env python3
"""Open llull exports in independent readers and fail on what another CAD tool would reject.

    python3 tools/exchange-interop/check.py <dir-or-files...> [--json report.json]

One check per file extension; a reader that is not installed is SKIPPED (reported, never silently passed):
  .stp/.step/.igs/.iges  OCP (OpenCascade, the reader FreeCAD uses): reads, every solid valid (BRepCheck), positive volume, names, colours
  .ifc                   IfcOpenShell (Bonsai / FreeCAD BIM): schema validation, every product's geometry tessellates, no duplicate GlobalId
  .glb/.gltf             Khronos glTF-Validator (node, GLTF_VALIDATOR_DIR) + the spec frame: +Y up, metres
  .3mf                   lib3mf (3MF Consortium, used by slicers): strict read, every mesh object manifold and oriented
  .stl                   every connected body closed (each edge used twice) with outward normals (positive signed volume)
  .obj                   named objects, an MTL with materials, +Y up
  .pcf                   ISOGEN structure: units + pipeline reference, every line one connected piece, SKEY on every fitting / valve
  .xml (DEXPI)           pyDEXPI: Proteus 1.3 loads strictly, DEXPI 2.0 loads with no error entries
  .dxf                   ezdxf recover + audit: no errors
Exit code 1 when any check fails. The frame checks take --up-height (the model's real height in metres, z extent in llull) as a hint.
"""

from __future__ import annotations

import argparse
import collections
import json
import struct
import subprocess
import sys
from pathlib import Path
from typing import Callable

Result = dict  # {"file", "check", "status": pass|fail|skip, "details": [...]}


def result(path: Path, check: str, problems: list[str], info: list[str], skipped: str | None = None) -> Result:
    status = "skip" if skipped else ("fail" if problems else "pass")
    return {"file": str(path), "check": check, "status": status, "problems": problems, "info": info, **({"skipped": skipped} if skipped else {})}


# ── exact B-rep: STEP / IGES ─────────────────────────────────────────────────────────────────────────────────────────────────────


def check_brep(path: Path, _args: argparse.Namespace) -> Result:
    try:
        from OCP.BRepCheck import BRepCheck_Analyzer
        from OCP.BRepGProp import BRepGProp
        from OCP.GProp import GProp_GProps
        from OCP.IFSelect import IFSelect_RetDone
        from OCP.IGESCAFControl import IGESCAFControl_Reader
        from OCP.Quantity import Quantity_Color
        from OCP.STEPCAFControl import STEPCAFControl_Reader
        from OCP.TCollection import TCollection_ExtendedString
        from OCP.TDataStd import TDataStd_Name
        from OCP.TDF import TDF_LabelSequence
        from OCP.TDocStd import TDocStd_Document
        from OCP.TopAbs import TopAbs_SOLID
        from OCP.TopExp import TopExp_Explorer
        from OCP.XCAFDoc import XCAFDoc_ColorType, XCAFDoc_DocumentTool
    except ImportError:
        return result(path, "brep", [], [], "OCP not installed (pip install cadquery-ocp)")
    iges = path.suffix.lower() in (".igs", ".iges")
    doc = TDocStd_Document(TCollection_ExtendedString("interop"))
    reader = IGESCAFControl_Reader() if iges else STEPCAFControl_Reader()
    reader.SetNameMode(True)
    reader.SetColorMode(True)
    if reader.ReadFile(str(path)) != IFSelect_RetDone:
        return result(path, "brep", ["the reader refused the file"], [])
    if not reader.Transfer(doc):
        return result(path, "brep", ["transfer to shapes failed"], [])
    shapes = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    colours = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    free = TDF_LabelSequence()
    shapes.GetFreeShapes(free)
    problems: list[str] = []
    invalid: list[str] = []
    inverted: list[str] = []
    unnamed = uncoloured = solids = 0
    total = 0.0
    generic = {"SOLID", "SHELL", "COMPOUND", "", "?"}

    def walk(label, inherited_colour: bool) -> None:
        nonlocal unnamed, uncoloured, solids, total
        attr = TDataStd_Name()
        name = attr.Get().ToExtString() if label.FindAttribute(TDataStd_Name.GetID_s(), attr) else ""
        shape = shapes.GetShape_s(label)
        colour = Quantity_Color()
        coloured = inherited_colour or any(colours.GetColor(shape, kind, colour) for kind in (XCAFDoc_ColorType.XCAFDoc_ColorSurf, XCAFDoc_ColorType.XCAFDoc_ColorGen))
        if shapes.IsAssembly_s(label) or shapes.IsReference_s(label):
            target = label
            if shapes.IsReference_s(label):
                from OCP.TDF import TDF_Label

                target = TDF_Label()
                shapes.GetReferredShape_s(label, target)
                walk(target, coloured)
                return
            children = TDF_LabelSequence()
            shapes.GetComponents_s(target, children)
            for i in range(1, children.Length() + 1):
                walk(children.Value(i), coloured)
            return
        if name.strip().upper() in generic:
            unnamed += 1
        if not coloured:
            # a multi-body part: STEP puts the colour on each solid of the compound, not on the part
            every = TopExp_Explorer(shape, TopAbs_SOLID)
            coloured = every.More()
            while every.More():
                kinds = (XCAFDoc_ColorType.XCAFDoc_ColorSurf, XCAFDoc_ColorType.XCAFDoc_ColorGen)
                coloured = coloured and any(colours.GetColor(every.Current(), kind, colour) for kind in kinds)
                every.Next()
        if not coloured:
            uncoloured += 1
        explorer = TopExp_Explorer(shape, TopAbs_SOLID)
        while explorer.More():
            solid = explorer.Current()
            solids += 1
            props = GProp_GProps()
            BRepGProp.VolumeProperties_s(solid, props)
            total += props.Mass()
            if not BRepCheck_Analyzer(solid).IsValid():
                invalid.append(name or "?")
            if props.Mass() <= 0:
                inverted.append(name or "?")
            explorer.Next()

    for i in range(1, free.Length() + 1):
        walk(free.Value(i), False)
    if solids == 0:
        problems.append("no solid in the file")
    if invalid:
        problems.append(f"{len(invalid)} invalid solid(s) (BRepCheck): {summarize(invalid)}")
    if inverted:
        problems.append(f"{len(inverted)} inside-out solid(s) (volume <= 0): {summarize(inverted)}")
    if unnamed:
        problems.append(f"{unnamed} part(s) without a name (read as SOLID / empty)")
    if uncoloured:
        problems.append(f"{uncoloured} part(s) without a colour")
    return result(path, "brep", problems, [f"{free.Length()} roots, {solids} solids, volume {total:.6g} (file units^3)"])


def summarize(items: list[str], limit: int = 8) -> str:
    counts = collections.Counter(items)
    head = ", ".join(f"{name} x{n}" if n > 1 else name for name, n in counts.most_common(limit))
    return head + (f", … ({len(counts) - limit} more)" if len(counts) > limit else "")


# ── IFC ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────


def check_ifc(path: Path, _args: argparse.Namespace) -> Result:
    try:
        import multiprocessing

        import ifcopenshell
        import ifcopenshell.geom
        import ifcopenshell.validate
    except ImportError:
        return result(path, "ifc", [], [], "ifcopenshell not installed (pip install ifcopenshell)")
    model = ifcopenshell.open(str(path))
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(model, logger, express_rules=False)
    problems = [f"schema: {str(s)[:200]}" for s in logger.statements[:10]]
    if len(logger.statements) > 10:
        problems.append(f"… {len(logger.statements) - 10} more schema issues")
    products = [p for p in model.by_type("IfcProduct") if p.Representation]
    settings = ifcopenshell.geom.settings()
    iterator = ifcopenshell.geom.iterator(settings, model, multiprocessing.cpu_count())
    meshed = 0
    if iterator.initialize():
        while True:
            meshed += 1
            if not iterator.next():
                break
    if meshed < len(products):
        problems.append(f"{len(products) - meshed} of {len(products)} products have geometry IfcOpenShell cannot build")
    ids = [root.GlobalId for root in model.by_type("IfcRoot")]
    if len(ids) != len(set(ids)):
        problems.append(f"{len(ids) - len(set(ids))} duplicate GlobalId(s)")
    proxies = len(model.by_type("IfcBuildingElementProxy"))
    info = [f"{model.schema}, {len(products)} products with geometry, {proxies} IfcBuildingElementProxy (unclassified)"]
    return result(path, "ifc", problems, info)


# ── glTF ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

VALIDATOR_JS = r"""
const dir = process.env.GLTF_VALIDATOR_DIR;
const v = (await import(dir ? `${dir}/node_modules/gltf-validator/index.js` : 'gltf-validator')).default;
const fs = await import('node:fs');
const r = await v.validateBytes(new Uint8Array(fs.readFileSync(process.argv.at(-1))), { maxIssues: 20 });
process.stdout.write(JSON.stringify({ errors: r.issues.numErrors, warnings: r.issues.numWarnings,
  messages: r.issues.messages.filter((m) => m.severity === 0).slice(0, 10).map((m) => `${m.code} ${m.pointer ?? ''} ${m.message}`) }) + '\n');
"""


def gltf_json(path: Path) -> dict:
    data = path.read_bytes()
    if data[:4] == b"glTF":
        length = struct.unpack_from("<I", data, 12)[0]
        return json.loads(data[20 : 20 + length])
    return json.loads(data)


def check_gltf(path: Path, args: argparse.Namespace) -> Result:
    problems: list[str] = []
    info: list[str] = []
    run = subprocess.run(["node", "--input-type=module", "-e", VALIDATOR_JS, str(path)], capture_output=True, text=True)
    if run.returncode == 0:
        report = json.loads(run.stdout.strip().splitlines()[-1])
        info.append(f"glTF-Validator: {report['errors']} errors, {report['warnings']} warnings")
        if report["errors"]:
            problems.extend(f"validator: {m}" for m in report["messages"])
    else:
        info.append("glTF-Validator not available (npm i gltf-validator; set GLTF_VALIDATOR_DIR) — spec frame checked only")
    doc = gltf_json(path)
    lo, hi = accessor_bounds(doc)
    if lo is not None:
        size = [h - l for l, h in zip(lo, hi)]
        info.append(f"POSITION bounds size {[round(s, 3) for s in size]} (before node transforms)")
        if max(size) > 5000:
            problems.append(f"extent {max(size):.0f} > 5000: positions look like millimetres (glTF is metres)")
        if args.up_height is not None:
            height = args.up_height
            if abs(size[1] - height) > 0.05 * height + 0.01 and abs(size[2] - height) <= 0.05 * height + 0.01:
                problems.append(f"model height {height} m is on glTF Z, not +Y: the file is Z-up (glTF is +Y up)")
    return result(path, "gltf", problems, info)


def accessor_bounds(doc: dict):
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    found = False
    for mesh in doc.get("meshes", []):
        for primitive in mesh.get("primitives", []):
            index = primitive.get("attributes", {}).get("POSITION")
            if index is None:
                continue
            accessor = doc["accessors"][index]
            if "min" in accessor and "max" in accessor:
                found = True
                lo = [min(a, b) for a, b in zip(lo, accessor["min"])]
                hi = [max(a, b) for a, b in zip(hi, accessor["max"])]
    return (lo, hi) if found else (None, None)


# ── 3MF / STL / OBJ ──────────────────────────────────────────────────────────────────────────────────────────────────────────────


def check_3mf(path: Path, _args: argparse.Namespace) -> Result:
    try:
        import lib3mf
    except ImportError:
        return result(path, "3mf", [], [], "lib3mf not installed (pip install lib3mf)")
    wrapper = lib3mf.get_wrapper()
    model = wrapper.CreateModel()
    reader = model.QueryReader("3mf")
    reader.SetStrictModeActive(True)
    try:
        reader.ReadFromFile(str(path))
    except Exception as error:  # noqa: BLE001 - any reader refusal is the finding
        return result(path, "3mf", [f"lib3mf refused the file: {error}"], [])
    problems = [f"reader warning: {reader.GetWarning(i)}" for i in range(reader.GetWarningCount())]
    bad: list[str] = []
    count = 0
    objects = model.GetMeshObjects()
    while objects.MoveNext():
        mesh = objects.GetCurrentMeshObject()
        count += 1
        if not mesh.IsManifoldAndOriented():
            bad.append(mesh.GetName() or "?")
    if bad:
        problems.append(f"{len(bad)} mesh object(s) not manifold and oriented (slicers reject or repair them): {summarize(bad)}")
    return result(path, "3mf", problems, [f"{count} mesh objects"])


def mesh_bodies(triangles: list[tuple[tuple[float, ...], ...]]) -> tuple[int, int, int]:
    """(bodies, bodies with open or non-manifold edges, bodies with inward normals) of a welded triangle soup."""
    index: dict[tuple[float, ...], int] = {}
    faces = [tuple(index.setdefault(tuple(round(c, 4) for c in p), len(index)) for p in tri) for tri in triangles]
    points = [None] * len(index)
    for p, i in index.items():
        points[i] = p
    parent = list(range(len(index)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    edges: collections.Counter = collections.Counter()
    for a, b, c in faces:
        for u, v in ((a, b), (b, c), (c, a)):
            edges[(min(u, v), max(u, v))] += 1
            parent[find(u)] = find(v)
    open_roots = {find(u) for (u, _), n in edges.items() if n != 2}
    volume: collections.Counter = collections.Counter()
    for a, b, c in faces:
        (ax, ay, az), (bx, by, bz), (cx, cy, cz) = points[a], points[b], points[c]
        volume[find(a)] += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
    roots = {find(a) for a, _, _ in faces}
    box: dict[int, list[float]] = {}
    for i, p in enumerate(points):
        b = box.setdefault(find(i), [*p, *p])
        for k in range(3):
            b[k], b[k + 3] = min(b[k], p[k]), max(b[k + 3], p[k])

    def is_void(r: int) -> bool:
        # an inward closed surface strictly inside an outward one is the cavity of a hollow body (a vessel wall), not an inverted part
        inner = box[r]
        return any(
            o != r and volume[o] > -volume[r] and all(box[o][k] <= inner[k] and inner[k + 3] <= box[o][k + 3] for k in range(3))
            for o in roots
            if o not in open_roots and volume[o] > 0
        )

    inward = sum(1 for r in roots if r not in open_roots and volume[r] <= 0 and not is_void(r))
    return len(roots), len(open_roots), inward


def read_stl(path: Path) -> list[tuple[tuple[float, ...], ...]]:
    data = path.read_bytes()
    count = struct.unpack_from("<I", data, 80)[0] if len(data) >= 84 else 0
    if len(data) == 84 + 50 * count:
        return [tuple(struct.unpack_from("<3f", data, 84 + 50 * i + 12 + 12 * k) for k in range(3)) for i in range(count)]
    vertices = [tuple(map(float, line.split()[1:4])) for line in data.decode("ascii", "replace").splitlines() if line.strip().startswith("vertex")]
    return [tuple(vertices[i : i + 3]) for i in range(0, len(vertices) - 2, 3)]


def stl_solids(path: Path) -> list[tuple[str, list]]:
    """Named solids of an ASCII STL (export_stl perEntity=true), else one unnamed solid with every triangle."""
    data = path.read_bytes()
    if data[:6].lower() != b"solid " or b"facet" not in data[:2000]:
        return [("", read_stl(path))]
    solids: list[tuple[str, list]] = []
    name, vertices = "", []
    for line in data.decode("ascii", "replace").splitlines():
        words = line.split()
        if not words:
            continue
        if words[0] == "solid":
            name, vertices = " ".join(words[1:]), []
        elif words[0] == "vertex":
            vertices.append(tuple(map(float, words[1:4])))
        elif words[0] == "endsolid":
            solids.append((name, [tuple(vertices[i : i + 3]) for i in range(0, len(vertices) - 2, 3)]))
    return solids


def check_stl(path: Path, _args: argparse.Namespace) -> Result:
    solids = stl_solids(path)
    problems: list[str] = []
    info: list[str] = []
    if len(solids) == 1 and solids[0][0] == "":
        bodies, open_bodies, inward = mesh_bodies(solids[0][1])
        info.append(f"{bodies} connected bodies in one merged solid (export perEntity=true to check each part)")
        if open_bodies:
            info.append(f"{open_bodies} connected bodies open or non-manifold — ambiguous in a merged STL (touching parts weld together)")
        if inward:
            problems.append(f"{inward} closed bodies are inside-out (inward normals, negative volume)")
        return result(path, "stl", problems, info)
    open_parts: list[str] = []
    inward_parts: list[str] = []
    for name, triangles in solids:
        _, open_bodies, inward = mesh_bodies(triangles)
        if open_bodies:
            open_parts.append(name)
        if inward:
            inward_parts.append(name)
    if open_parts:
        problems.append(f"{len(open_parts)} part(s) not closed / non-manifold (edges not used exactly twice): {summarize(open_parts)}")
    if inward_parts:
        problems.append(f"{len(inward_parts)} part(s) inside-out (negative volume): {summarize(inward_parts)}")
    return result(path, "stl", problems, [f"{len(solids)} named solids"])


def check_obj(path: Path, args: argparse.Namespace) -> Result:
    problems: list[str] = []
    objects = materials = 0
    mtllib: str | None = None
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    with path.open(encoding="utf-8", errors="replace") as handle:
        for line in handle:
            if line.startswith("v "):
                xyz = [float(c) for c in line.split()[1:4]]
                lo = [min(a, b) for a, b in zip(lo, xyz)]
                hi = [max(a, b) for a, b in zip(hi, xyz)]
            elif line.startswith("o "):
                objects += 1
            elif line.startswith("usemtl "):
                materials += 1
            elif line.startswith("mtllib "):
                mtllib = line.split(maxsplit=1)[1].strip()
    if objects == 0:
        problems.append("no named objects (o …)")
    if mtllib is None or materials == 0:
        problems.append("no materials (mtllib / usemtl): colours are lost")
    elif not (path.parent / mtllib).exists():
        problems.append(f"mtllib {mtllib} is missing next to the file")
    if args.up_height is not None and lo[0] != float("inf"):
        size = [h - l for l, h in zip(lo, hi)]
        if abs(size[1] - args.up_height * args.obj_unit) > 0.05 * args.up_height * args.obj_unit and abs(size[2] - args.up_height * args.obj_unit) <= 0.05 * args.up_height * args.obj_unit:
            problems.append("height is on Z: Blender / Maya / three.js read OBJ as +Y up and the model lies on its side")
    return result(path, "obj", problems, [f"{objects} objects, {materials} usemtl"])


# ── plant data: PCF, DEXPI, DXF ──────────────────────────────────────────────────────────────────────────────────────────────────

PCF_HEADER = {"ISOGEN-FILES", "UNITS-BORE", "UNITS-CO-ORDS", "UNITS-WEIGHT", "UNITS-BOLT-DIA", "UNITS-BOLT-LENGTH", "PIPELINE-REFERENCE", "MATERIALS", "ITEM-CODE"}
PCF_NEEDS_SKEY = {"ELBOW", "TEE", "VALVE", "FLANGE", "OLET", "REDUCER-CONCENTRIC", "REDUCER-ECCENTRIC", "CAP", "BEND", "VALVE-ANGLE", "FLANGE-BLIND"}


def check_pcf_file(path: Path) -> list[str]:
    problems: list[str] = []
    components: list[dict] = []
    header: set[str] = set()
    current: dict | None = None
    for line in path.read_text(encoding="ascii", errors="replace").splitlines():
        if not line.strip():
            continue
        words = line.split()
        if not line.startswith(" "):
            if words[0] in PCF_HEADER:
                header.add(words[0])
                current = None
            else:
                current = {"type": words[0], "points": [], "skey": None}
                components.append(current)
        elif current is not None:
            if words[0] in ("END-POINT", "BRANCH1-POINT", "CO-ORDS"):
                current["points"].append(tuple(round(float(c), 1) for c in words[1:4]))
            elif words[0] == "SKEY":
                current["skey"] = words[1] if len(words) > 1 else None
    for key in ("UNITS-BORE", "UNITS-CO-ORDS", "PIPELINE-REFERENCE"):
        if key not in header:
            problems.append(f"{path.name}: missing {key}")
    missing = collections.Counter(c["type"] for c in components if c["type"] in PCF_NEEDS_SKEY and not c["skey"])
    for kind, n in missing.items():
        problems.append(f"{path.name}: {n} {kind} without SKEY")
    owner: dict[tuple, int] = {}
    parent = list(range(len(components)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, component in enumerate(components):
        for point in component["points"]:
            if point in owner:
                parent[find(i)] = find(owner[point])
            else:
                owner[point] = i
    pieces = len({find(i) for i, c in enumerate(components) if c["points"]})
    if pieces > 1:
        problems.append(f"{path.name}: {pieces} disconnected pieces")
    return problems


def check_pcf(path: Path, _args: argparse.Namespace) -> Result:
    files = sorted(path.glob("*.pcf")) if path.is_dir() else [path]
    problems = [p for f in files for p in check_pcf_file(f)]
    return result(path, "pcf", problems, [f"{len(files)} line file(s)"])


def check_dexpi(path: Path, _args: argparse.Namespace) -> Result:
    try:
        from pydexpi.loaders import public as dexpi
    except ImportError:
        return result(path, "dexpi", [], [], "pydexpi not installed (pip install pydexpi)")
    head = path.read_bytes()[:400].decode("utf-8", "replace")
    if "<PlantModel" in head:
        try:
            dexpi.ProteusSerializer().load(path.parent, path.stem)
        except Exception as error:  # noqa: BLE001 - a refusal is the finding
            return result(path, "dexpi", [f"pyDEXPI refuses the Proteus 1.3 file: {str(error)[:400]}"], [])
        return result(path, "dexpi", [], ["Proteus 1.3 loads strictly"])
    report = dexpi.load_xml_with_report(path.read_bytes(), strict=False)
    errors = [e for e in report.errors if e.level.value == "error"]
    kinds = collections.Counter(e.message.split(" Loaded without")[0][:160] for e in errors)
    problems = [f"{n} x {message}" for message, n in kinds.most_common(10)]
    warnings = sum(1 for e in report.errors if e.level.value != "error")
    return result(path, "dexpi", problems, [f"DEXPI 2.0: {len(errors)} errors, {warnings} warnings"])


def check_dxf(path: Path, _args: argparse.Namespace) -> Result:
    try:
        from ezdxf import recover
    except ImportError:
        return result(path, "dxf", [], [], "ezdxf not installed (pip install ezdxf)")
    doc, auditor = recover.readfile(str(path))
    problems = [f"audit: {e.message}" for e in auditor.errors[:10]]
    return result(path, "dxf", problems, [f"{doc.dxfversion}, {len(doc.modelspace())} entities, {len(auditor.fixes)} fixes"])


def is_dexpi(path: Path) -> bool:
    head = path.read_bytes()[:400].decode("utf-8", "replace")
    return "<PlantModel" in head or "dexpi" in head.lower()


CHECKS: dict[str, Callable[[Path, argparse.Namespace], Result]] = {
    ".stp": check_brep, ".step": check_brep, ".igs": check_brep, ".iges": check_brep, ".ifc": check_ifc, ".glb": check_gltf,
    ".gltf": check_gltf, ".3mf": check_3mf, ".stl": check_stl, ".obj": check_obj, ".pcf": check_pcf, ".dxf": check_dxf,
}


def targets(paths: list[str]) -> list[Path]:
    found: list[Path] = []
    for raw in paths:
        path = Path(raw)
        if path.is_dir() and path.suffix.lower() != ".pcf":
            found.extend(sorted(p for p in path.iterdir() if p.suffix.lower() in CHECKS or (p.suffix.lower() == ".xml" and is_dexpi(p))))
        else:
            found.append(path)
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("paths", nargs="+")
    parser.add_argument("--json", help="write the full report here")
    parser.add_argument("--up-height", type=float, help="model height in metres (llull z extent) for the up-axis checks")
    parser.add_argument("--obj-unit", type=float, default=1000.0, help="OBJ length units per metre (default 1000: mm)")
    args = parser.parse_args()
    results = []
    for path in targets(args.paths):
        check = check_dexpi if path.suffix.lower() == ".xml" else CHECKS.get(path.suffix.lower())
        if check is None:
            continue
        try:
            results.append(check(path, args))
        except Exception as error:  # noqa: BLE001 - a crashing reader is a failed check, not a crashed run
            results.append(result(path, check.__name__, [f"reader crashed: {type(error).__name__}: {error}"], []))
        r = results[-1]
        mark = {"pass": "PASS", "fail": "FAIL", "skip": "SKIP"}[r["status"]]
        print(f"{mark} {r['check']:6} {r['file']}" + (f"  ({r['skipped']})" if r.get("skipped") else ""))
        for line in r["info"]:
            print(f"       {line}")
        for line in r["problems"]:
            print(f"     ✗ {line}")
    if args.json:
        Path(args.json).write_text(json.dumps(results, indent=2))
    failed = sum(r["status"] == "fail" for r in results)
    print(f"\n{len(results)} file(s): {sum(r['status'] == 'pass' for r in results)} pass, {failed} fail, {sum(r['status'] == 'skip' for r in results)} skipped")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
