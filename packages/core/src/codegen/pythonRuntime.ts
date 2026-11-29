/**
 * Python runtime embedded at the top of generated CadQuery / build123d scripts.
 * @invariant the TRACE half is backend-independent: every helper records the llull command it maps to (`LLULL_TRACE`), so running the
 *   script reproduces the llull feature history exactly.
 * @invariant a BACKEND block only wraps library calls (`_polygon_face`, `_extrude`, `_revolve`, `_solid_from_faces`,
 *   `_make_box`…`_make_torus`, `_place`, `_wrap`, `_assemble`); SHARED_GEOMETRY holds the llull frame conventions and the OCP fillet /
 *   chamfer / shell once for both libraries.
 * @see apply_code_trace (consumes LLULL_TRACE), server/python/llull_bridge.py (runs the script)
 */

import { OCP_SWEPT_PY, SWEPT_TRACE_PY } from './pythonSwept';
import { OCP_SUBDIVISION_PY, SUBDIVISION_PY, SUBDIVISION_TRACE_PY } from './pythonSubdivision';
import { CHAMFER_TRACE_PY, OCP_CHAMFER_PY } from './pythonChamfer';

export type PythonBackend = 'cadquery' | 'build123d';

const TRACE_RUNTIME = String.raw`
LLULL_TRACE = {"version": 1, "units": LLULL_UNITS, "parameters": [], "features": []}
LLULL_LIVE = {}


def _num(v):
    text = repr(float(v))
    if "e" in text or "E" in text:
        text = ("%.20f" % float(v)).rstrip("0").rstrip(".")
    if text.endswith(".0"):
        text = text[:-2]
    return "0" if text in ("-0", "") else text


class Param(float):
    """A number that remembers the llull parameter expression it was computed from."""

    def __new__(cls, value, expr):
        self = float.__new__(cls, value)
        self.expr = expr
        return self


def _src(v):
    return v.expr if isinstance(v, Param) else _num(v)


def _binary(symbol, a, b):
    if isinstance(b, bool) or not isinstance(b, (int, float)):
        return NotImplemented
    fa, fb = float(a), float(b)
    value = {"+": fa + fb, "-": fa - fb, "*": fa * fb, "/": fa / fb}[symbol]
    return Param(value, "(%s %s %s)" % (_src(a), symbol, _src(b)))


Param.__add__ = lambda a, b: _binary("+", a, b)
Param.__radd__ = lambda a, b: _binary("+", b, a)
Param.__sub__ = lambda a, b: _binary("-", a, b)
Param.__rsub__ = lambda a, b: _binary("-", b, a)
Param.__mul__ = lambda a, b: _binary("*", a, b)
Param.__rmul__ = lambda a, b: _binary("*", b, a)
Param.__truediv__ = lambda a, b: _binary("/", a, b)
Param.__rtruediv__ = lambda a, b: _binary("/", b, a)
Param.__neg__ = lambda a: Param(-float(a), "(-%s)" % _src(a))
Param.__pos__ = lambda a: a


def param(name, value):
    """Declare a named llull parameter. value may be a number or an expression of other parameters."""
    LLULL_TRACE["parameters"].append({"name": name, "expression": _src(value)})
    return Param(float(value), name)


def _term(v):
    term = {"value": float(v)}
    if isinstance(v, Param):
        term["expression"] = v.expr
    return term


def _terms(values):
    return [_term(v) for v in values]


def _radians(degrees):
    return degrees * math.pi / 180


class Solid:
    """A live llull solid: the backend shape plus the trace reference that created it."""

    def __init__(self, ref, shape, color, name):
        self.ref, self.shape, self.color, self.name = ref, shape, color, name


def _record(command, params, name=None):
    feature = {"command": command, "params": params}
    if name:
        feature["name"] = str(name)
    LLULL_TRACE["features"].append(feature)
    return feature


def _new(command, params, shape, color, name, consumes=()):
    feature = _record(command, params, name)
    feature["ref"] = "f%d" % len(LLULL_TRACE["features"])
    for solid in consumes:
        LLULL_LIVE.pop(solid.ref, None)
    solid = Solid(feature["ref"], shape, color or "#c8553d", name)
    LLULL_LIVE[solid.ref] = solid
    return solid


def _primitive(command, params, local, position, rotation, color, name):
    params = dict(params)
    params["position"] = _terms(position)
    params["rotation"] = _terms([_radians(r) for r in rotation])
    if color:
        params["color"] = color
    shape = _place(local, [float(r) for r in rotation], [float(p) for p in position])
    return _new(command, params, shape, color, name)


def _xy(points):
    return [[float(x), float(y)] for x, y in points]


def box(size, position=(0, 0, 0), rotation=(0, 0, 0), color=None, name=None):
    """Box of size (x, y, z) centred on position."""
    w, h, d = size
    return _primitive("add_box", {"size": _terms(size)}, _make_box(float(w), float(h), float(d)),
                      position, rotation, color, name)


def cylinder(radius, height, position=(0, 0, 0), rotation=(0, 0, 0), color=None, name=None):
    """Cylinder along +Z centred on position."""
    return _primitive("add_cylinder", {"radius": _term(radius), "height": _term(height)},
                      _make_cylinder(float(radius), float(height)), position, rotation, color, name)


def sphere(radius, position=(0, 0, 0), rotation=(0, 0, 0), color=None, name=None):
    """Sphere centred on position."""
    return _primitive("add_sphere", {"radius": _term(radius)}, _make_sphere(float(radius)),
                      position, rotation, color, name)


def cone(radius, height, position=(0, 0, 0), rotation=(0, 0, 0), color=None, name=None):
    """Cone with its base centre on position and its apex at +Z height."""
    return _primitive("add_cone", {"radius": _term(radius), "height": _term(height)},
                      _make_cone(float(radius), float(height)), position, rotation, color, name)


def torus(ring_radius, tube_radius, position=(0, 0, 0), rotation=(0, 0, 0), color=None, name=None):
    """Torus around +Z centred on position."""
    return _primitive("add_torus", {"ringRadius": _term(ring_radius), "tubeRadius": _term(tube_radius)},
                      _make_torus(float(ring_radius), float(tube_radius)), position, rotation, color, name)


def wedge(size, position=(0, 0, 0), rotation=(0, 0, 0), color=None, name=None):
    """Ramp of size (x, y, z): full height y at z=0, sloping to 0 at z; min corner on position."""
    w, h, d = size
    return _primitive("add_wedge", {"size": _terms(size)}, _make_wedge(float(w), float(h), float(d)),
                      position, rotation, color, name)


def pyramid(base_width, base_depth, height, position=(0, 0, 0), rotation=(0, 0, 0), color=None, name=None):
    """Rectangular pyramid: base centre on position, apex at +Z height."""
    params = {"baseWidth": _term(base_width), "baseDepth": _term(base_depth), "height": _term(height)}
    return _primitive("add_pyramid", params, _make_pyramid(float(base_width), float(base_depth), float(height)),
                      position, rotation, color, name)


def extrude(profile, depth, position=(0, 0, 0), rotation=(0, 0, 0), color=None, name=None):
    """Closed XY polygon extruded along +Z by depth; profile origin on position."""
    params = {"profile": [_terms(p) for p in profile], "depth": _term(depth)}
    return _primitive("extrude_profile", params, _make_extrusion(_xy(profile), float(depth)),
                      position, rotation, color, name)


def revolve(profile, axis="z", angle=360, segments=32, position=(0, 0, 0), rotation=(0, 0, 0),
            color=None, name=None):
    """Closed (radial, axial) polygon revolved about axis x|y|z by angle degrees."""
    params = {"profile": [_terms(p) for p in profile], "axis": axis, "angle": _term(_radians(angle)),
              "segments": int(segments)}
    return _primitive("revolve_profile", params, _make_revolution(_xy(profile), axis, float(angle)),
                      position, rotation, color, name)


def mesh(positions, color=None, name=None):
    """World-space triangle soup (x0, y0, z0, x1, ...) for geometry with no analytic form."""
    body = {"positions": [float(v) for v in positions]}
    if color:
        body["color"] = color
    return _new("import_mesh", {"bodies": [body]}, _make_mesh(body["positions"]), color, name)


def custom(shape, color=None, name=None):
    """Adopt any backend shape built with raw CadQuery/build123d (imported into llull as a mesh)."""
    body = {"positions": _triangles(shape)}
    if color:
        body["color"] = color
    return _new("import_mesh", {"bodies": [body]}, shape, color, name)


def _combine(op, a, b, kind):
    params = {"op": op, "a": {"ref": a.ref}, "b": {"ref": b.ref}}
    return _new("boolean", params, _boolean(kind, a.shape, b.shape), a.color, None, consumes=(a, b))


def union(a, b):
    return _combine("union", a, b, "union")


def cut(a, b):
    """a minus b."""
    return _combine("subtract", a, b, "cut")


def intersect(a, b):
    return _combine("intersect", a, b, "intersect")


def _round(command, size_key, solid, edges, size, near, make):
    params = {"id": {"ref": solid.ref}, "edgeIndices": [int(e) for e in edges], size_key: _term(size)}
    feature = _record(command, params)
    shape = make(solid.shape, [int(e) for e in edges], near, float(size))
    rounded = Solid(solid.ref, shape, solid.color, solid.name)
    LLULL_LIVE.pop(solid.ref, None)
    feature["ref"] = rounded.ref = "f%d" % len(LLULL_TRACE["features"])
    LLULL_LIVE[rounded.ref] = rounded
    return rounded


def fillet(solid, edges, radius, near=None):
    """Round edges (llull unique-edge indices; near = their mid points, preferred when given)."""
    return _round("fillet_edge", "radius", solid, edges, radius, near, _fillet)


def chamfer(solid, edges, distance, near=None):
    return _round("chamfer_edge", "distance", solid, edges, distance, near, _chamfer)


def fillet_laws(solid, edges, laws, near=None):
    """Round edges with one radius law each: law = (size, size_end | None, [(t, size)...], linear | "monotone", nodes | None); nodes = (t, radius) pairs OCCT interpolates with a cubic spline of zero end slopes (a straight or monotone law is sent as graded nodes along its exact curve: OCP has no exact straight or monotone law)."""
    entries = []
    for index, law in zip(edges, laws):
        entry = {"index": int(index), "size": _term(law[0])}
        if law[1] is not None:
            entry["sizeEnd"] = _term(law[1])
        if law[2]:
            entry["sizes"] = [{"t": float(t), "size": float(s)} for t, s in law[2]]
        if law[3]:
            entry["interpolation"] = "monotone" if law[3] == "monotone" else "linear"
        entries.append(entry)
    feature = _record("fillet_edge", {"id": {"ref": solid.ref}, "edges": entries})
    shape = _fillet_laws(solid.shape, [int(e) for e in edges], near, laws)
    rounded = Solid(solid.ref, shape, solid.color, solid.name)
    LLULL_LIVE.pop(solid.ref, None)
    feature["ref"] = rounded.ref = "f%d" % len(LLULL_TRACE["features"])
    LLULL_LIVE[rounded.ref] = rounded
    return rounded


def shell(solid, thickness):
    """Hollow inward: the solid minus its inward offset (a sealed cavity)."""
    feature = _record("shell_solid", {"id": {"ref": solid.ref}, "thickness": _term(thickness)})
    hollow = Solid(solid.ref, _shell(solid.shape, float(thickness)), solid.color, solid.name)
    LLULL_LIVE.pop(solid.ref, None)
    feature["ref"] = hollow.ref = "f%d" % len(LLULL_TRACE["features"])
    LLULL_LIVE[hollow.ref] = hollow
    return hollow


def translate(solid, delta):
    _record("move_entities", {"ids": [{"ref": solid.ref}], "delta": _terms(delta)})
    moved = Solid(solid.ref, _translate(solid.shape, [float(d) for d in delta]), solid.color, solid.name)
    LLULL_LIVE[solid.ref] = moved
    return moved


def remove(solid):
    _record("delete_entities", {"ids": [{"ref": solid.ref}]})
    LLULL_LIVE.pop(solid.ref, None)


def label(solid, name):
    _record("set_entity_name", {"id": {"ref": solid.ref}, "name": str(name)})
    solid.name = str(name)
    return solid


def finish():
    """Collect every live solid (named + coloured) into one exportable model."""
    return _assemble(list(LLULL_LIVE.values()))
`;

/**
 * Library-independent geometry, built on the backend primitives (`_polygon_face`, `_extrude`, `_revolve`, `_solid_from_faces`) so every
 * llull frame convention lives in one place.
 */
const SHARED_GEOMETRY = String.raw`
def _make_wedge(w, h, d):
    return _extrude(_polygon_face([(0, 0, 0), (0, h, 0), (0, 0, d)]), (w, 0, 0))


def _make_polyhedron(points, faces):
    return _solid_from_faces([_polygon_face([points[i] for i in face]) for face in faces])


def _make_pyramid(w, d, h):
    points = [(-w / 2, -d / 2, 0), (w / 2, -d / 2, 0), (w / 2, d / 2, 0), (-w / 2, d / 2, 0), (0, 0, h)]
    return _make_polyhedron(points, [(0, 3, 2, 1), (0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)])


def _make_extrusion(profile, depth):
    return _extrude(_polygon_face([(x, y, 0) for x, y in profile]), (0, 0, depth))


def _make_revolution(profile, axis, angle):
    # llull frames (packages/core/src/geometry/revolution.ts): profile (radial r, axial a); sweep from +X.
    if axis == "x":
        points, direction = [(a, r, 0) for r, a in profile], (1, 0, 0)
    elif axis == "y":
        points, direction = [(r, a, 0) for r, a in profile], (0, -1, 0)
    else:
        points, direction = [(r, 0, a) for r, a in profile], (0, 0, 1)
    return _revolve(_polygon_face(points), direction, angle)


def _unique_edges(topods):
    from OCP.TopAbs import TopAbs_EDGE
    from OCP.TopExp import TopExp
    from OCP.TopoDS import TopoDS

    try:
        from OCP.TopTools import TopTools_IndexedMapOfShape as IndexedShapeMap
    except ImportError:  # OCP >= 7.8 exposes the map only as a template instance
        from OCP.collections import IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher as IndexedShapeMap

    edges = IndexedShapeMap()
    TopExp.MapShapes_s(topods, TopAbs_EDGE, edges)
    as_edge = getattr(TopoDS, "Edge_s", None) or TopoDS.Edge  # renamed in OCP >= 7.8
    return [as_edge(edges.FindKey(i)) for i in range(1, edges.Extent() + 1)]


def _edge_mid(edge):
    from OCP.BRepAdaptor import BRepAdaptor_Curve

    curve = BRepAdaptor_Curve(edge)
    point = curve.Value((curve.FirstParameter() + curve.LastParameter()) / 2)
    return (point.X(), point.Y(), point.Z())


def _select_edges(topods, edges, near, tolerance=None):
    """llull edge selection: by mid point when given (robust across OCC builds), else by index. With a tolerance a mid point further from every edge raises."""
    unique = _unique_edges(topods)
    if near:
        mids = [_edge_mid(edge) for edge in unique]
        distance = lambda a, b: sum((x - y) ** 2 for x, y in zip(a, b))
        nearest = [min(range(len(unique)), key=lambda i: distance(mids[i], p)) for p in near]
        if tolerance is not None and any(distance(mids[i], p) > tolerance ** 2 for i, p in zip(nearest, near)):
            raise ValueError("llull: no edge of the solid has its mid point at %s (within %s); the edge to chamfer cannot be told" % (near, tolerance))
        return [unique[i] for i in nearest]
    return [unique[i] for i in edges] if edges else unique


def _round_with(maker, shape, edges, near, size):
    topods = _shape_of(shape).wrapped
    builder = maker(topods)
    for edge in _select_edges(topods, edges, near):
        builder.Add(size, edge)
    builder.Build()
    if not builder.IsDone():
        raise ValueError("llull: the kernel refused to round these edges")
    return _wrap(builder.Shape())


def _fillet(shape, edges, near, radius):
    from OCP.BRepFilletAPI import BRepFilletAPI_MakeFillet

    return _round_with(BRepFilletAPI_MakeFillet, shape, edges, near, radius)


def _fillet_laws(shape, edges, near, laws):
    from OCP.BRepFilletAPI import BRepFilletAPI_MakeFillet
    from OCP.gp import gp_Pnt2d

    topods = _shape_of(shape).wrapped
    builder = BRepFilletAPI_MakeFillet(topods)
    for edge, law in zip(_select_edges(topods, edges, near), laws):
        size, size_end, _points, _linear, nodes = law
        if nodes:
            array = _occ_array("Array1OfPnt2d")(1, len(nodes))
            for position, (t, radius) in enumerate(nodes):
                array.SetValue(position + 1, gp_Pnt2d(float(t), float(radius)))
            builder.Add(array, edge)
        elif size_end is not None:
            builder.Add(float(size), float(size_end), edge)
        else:
            builder.Add(float(size), edge)
    builder.Build()
    if not builder.IsDone():
        raise ValueError("llull: the kernel refused to round these edges")
    return _wrap(builder.Shape())


def _chamfer(shape, edges, near, distance):
    from OCP.BRepFilletAPI import BRepFilletAPI_MakeChamfer

    return _round_with(BRepFilletAPI_MakeChamfer, shape, edges, near, distance)


def _shell(shape, thickness):
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCP.BRepOffset import BRepOffset_Skin
    from OCP.BRepOffsetAPI import BRepOffsetAPI_MakeOffsetShape
    from OCP.GeomAbs import GeomAbs_Arc
    from OCP.ShapeFix import ShapeFix_Solid
    from OCP.TopAbs import TopAbs_SHELL
    from OCP.TopoDS import TopoDS

    topods = _shape_of(shape).wrapped
    offset = BRepOffsetAPI_MakeOffsetShape()
    offset.PerformByJoin(topods, -thickness, 1e-4, BRepOffset_Skin, False, False, GeomAbs_Arc, False)
    cavity = offset.Shape()
    if cavity.ShapeType() == TopAbs_SHELL:
        # A solid with curved faces offsets to a bare shell: close it, or the cut cannot subtract it.
        cavity = ShapeFix_Solid().SolidFromShell(TopoDS.Shell_s(cavity))
    cut = BRepAlgoAPI_Cut(topods, cavity)
    cut.Build()
    return _wrap(cut.Shape())


def _make_mesh(positions):
    points = [tuple(positions[i:i + 3]) for i in range(0, len(positions), 3)]
    return _make_polyhedron(points, [(i, i + 1, i + 2) for i in range(0, len(points), 3)])


def _unique_names(solids):
    # STEP assemblies need unique child names; llull names need not be unique (repeated parts): "Name", "Name (2)", ...
    used, names = set(), []
    for index, solid in enumerate(solids):
        base = solid.name or "solid_%d" % (index + 1)
        name, copy = base, 1
        while name in used:
            copy += 1
            name = "%s (%d)" % (base, copy)
        used.add(name)
        names.append(name)
    return names


def _boolean(kind, a, b):
    result = {"union": a.fuse, "cut": a.cut, "intersect": a.intersect}[kind](b)
    return result.clean()
`;

const CADQUERY_BACKEND = String.raw`
import cadquery as cq


def _place(shape, rotation, position):
    rx, ry, rz = rotation
    origin = (0, 0, 0)
    shape = shape.rotate(origin, (0, 0, 1), rz).rotate(origin, (0, 1, 0), ry).rotate(origin, (1, 0, 0), rx)
    return shape.translate(cq.Vector(*position))


def _translate(shape, delta):
    return shape.translate(cq.Vector(*delta))


def _polygon_face(points3d):
    return cq.Face.makeFromWires(cq.Wire.makePolygon([cq.Vector(*p) for p in points3d], close=True))


def _extrude(face, vector):
    return cq.Solid.extrudeLinear(face, cq.Vector(*vector))


def _revolve(face, direction, angle):
    return cq.Solid.revolve(face.outerWire(), [], angle, cq.Vector(0, 0, 0), cq.Vector(*direction))


def _solid_from_faces(faces):
    # A mesh of several disjoint bodies sews into several shells: one solid each.
    solids = [cq.Solid.makeSolid(shell) for shell in cq.Shell.makeShell(faces).Shells()]
    return solids[0] if len(solids) == 1 else cq.Compound.makeCompound(solids)


def _make_box(w, h, d):
    return cq.Solid.makeBox(w, h, d, cq.Vector(-w / 2, -h / 2, -d / 2))


def _make_cylinder(r, h):
    return cq.Solid.makeCylinder(r, h, cq.Vector(0, 0, -h / 2))


def _make_sphere(r):
    return cq.Solid.makeSphere(r, angleDegrees1=-90, angleDegrees2=90)


def _make_cone(r, h):
    return cq.Solid.makeCone(r, 0, h)


def _make_torus(ring, tube):
    return cq.Solid.makeTorus(ring, tube)


def _wrap(topods):
    return cq.Shape.cast(topods)


def _shape_of(shape):
    if isinstance(shape, cq.Workplane):
        return cq.Compound.makeCompound([v for v in shape.vals() if isinstance(v, cq.Shape)])
    return shape


def _triangles(shape, tolerance=0.01):
    vertices, triangles = _shape_of(shape).tessellate(tolerance, 0.1)
    return [c for t in triangles for i in t for c in vertices[i].toTuple()]


def _assemble(solids):
    assembly = cq.Assembly(name="llull")
    for name, solid in zip(_unique_names(solids), solids):
        assembly.add(_shape_of(solid.shape), name=name, color=cq.Color(solid.color))
    return assembly


def export_step(model, path):
    model.save(path, exportType="STEP")
`;

const BUILD123D_BACKEND = String.raw`
import build123d as bd


def _place(shape, rotation, position):
    rx, ry, rz = rotation
    shape = shape.rotate(bd.Axis.Z, rz).rotate(bd.Axis.Y, ry).rotate(bd.Axis.X, rx)
    return shape.moved(bd.Location(tuple(position)))


def _translate(shape, delta):
    return shape.moved(bd.Location(tuple(delta)))


def _polygon_face(points3d):
    return bd.Face(bd.Wire.make_polygon([bd.Vector(*p) for p in points3d], close=True))


def _extrude(face, vector):
    return bd.Solid.extrude(face, bd.Vector(*vector))


def _revolve(face, direction, angle):
    return bd.Solid.revolve(face, angle, bd.Axis((0, 0, 0), direction))


def _solid_from_faces(faces):
    # A mesh of several disjoint bodies sews into several shells: one solid each.
    from OCP.BRepBuilderAPI import BRepBuilderAPI_Sewing

    sewing = BRepBuilderAPI_Sewing()
    for face in faces:
        sewing.Add(face.wrapped)
    sewing.Perform()
    solids = [bd.Solid(shell) for shell in bd.Compound(sewing.SewedShape()).shells()]
    return solids[0] if len(solids) == 1 else bd.Compound(solids)


def _make_box(w, h, d):
    return bd.Solid.make_box(w, h, d).moved(bd.Location((-w / 2, -h / 2, -d / 2)))


def _make_cylinder(r, h):
    return bd.Solid.make_cylinder(r, h).moved(bd.Location((0, 0, -h / 2)))


def _make_sphere(r):
    return bd.Solid.make_sphere(r)


def _make_cone(r, h):
    return bd.Solid.make_cone(r, 0, h)


def _make_torus(ring, tube):
    return bd.Solid.make_torus(ring, tube)


def _wrap(topods):
    return bd.Shape.cast(topods)


def _shape_of(shape):
    return shape


def _triangles(shape, tolerance=0.01):
    vertices, triangles = shape.tessellate(tolerance, 0.1)
    return [c for t in triangles for i in t for c in tuple(vertices[i])]


def _assemble(solids):
    children = []
    for name, solid in zip(_unique_names(solids), solids):
        shape = solid.shape
        shape.label = name
        shape.color = bd.Color(solid.color)
        children.append(shape)
    return bd.Compound(label="llull", children=children)


def export_step(model, path):
    bd.export_step(model, path)
`;

/** OCC array classes across OCP versions: OCP <= 7.9 has TColStd_ / TColgp_ classes, OCP 8 (OCCT 8, build123d >= 0.13) OCP.collections. */
const OCC_ARRAYS_PY = String.raw`
_OCC_ARRAYS = {
    "Array1OfReal": ("TColStd", "Array1_double"),
    "Array1OfInteger": ("TColStd", "Array1_int"),
    "Array2OfReal": ("TColStd", "Array2_double"),
    "Array1OfPnt": ("TColgp", "Array1_gp_Pnt"),
    "Array2OfPnt": ("TColgp", "Array2_gp_Pnt"),
    "Array1OfPnt2d": ("TColgp", "Array1_gp_Pnt2d"),
}


def _occ_array(name):
    import importlib

    package, modern = _OCC_ARRAYS[name]
    legacy = getattr(importlib.import_module("OCP." + package), package + "_" + name, None)
    return legacy if legacy is not None else getattr(importlib.import_module("OCP.collections"), modern)
`;

/** Full runtime block for a backend: geometry builders first, then the traced helpers. */
export function pythonRuntime(backend: PythonBackend): string {
  const builders = backend === 'cadquery' ? CADQUERY_BACKEND : BUILD123D_BACKEND;
  return [
    'import math',
    OCC_ARRAYS_PY,
    builders,
    SHARED_GEOMETRY,
    OCP_CHAMFER_PY,
    SUBDIVISION_PY,
    OCP_SUBDIVISION_PY,
    OCP_SWEPT_PY,
    TRACE_RUNTIME,
    CHAMFER_TRACE_PY,
    SUBDIVISION_TRACE_PY,
    SWEPT_TRACE_PY,
  ]
    .map((block) => block.trim())
    .join('\n\n\n')
    .concat('\n');
}
