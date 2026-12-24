// Slides one planar face along its normal by editing the boundary representation in place of a boolean (04 DIR, DES-4c): the topology stays the same, the
// face gets a translated plane, its vertices and straight edges translated copies, the side edges a new end. Only for a face whose neighbours are planes
// square to it and whose vertices join exactly two edges of the face and one side edge along the normal; anything else answers null and the caller takes
// another route. Every untouched face, edge and vertex is shared with the input.
#include "llull-kernel-occt/cpp/features.hxx"

#include <cmath>
#include <utility>

#include <BRepAdaptor_Curve.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Geom_Line.hxx>
#include <Geom_Surface.hxx>
#include <TopExp.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_DataMapOfShapeShape.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListIteratorOfListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Iterator.hxx>
#include <TopoDS_Solid.hxx>
#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>

#include "llull-kernel-occt/cpp/naming.hxx"
#include "llull-kernel-occt/src/features.rs.h"

namespace llull {

namespace {

constexpr double kParallel = 1e-9;

// The new vertices and edges of a slide, by the old ones (both FORWARD).
struct Replacements {
  TopTools_DataMapOfShapeShape vertices;
  TopTools_DataMapOfShapeShape edges;
};

bool straight(const TopoDS_Edge &edge) {
  return !BRep_Tool::Degenerated(edge) && BRepAdaptor_Curve(edge).GetType() == GeomAbs_Line;
}

TopoDS_Vertex replaced(const TopTools_DataMapOfShapeShape &vertices, const TopoDS_Vertex &vertex) {
  const TopoDS_Shape *found = vertices.Seek(vertex.Oriented(TopAbs_FORWARD));
  return found == nullptr ? vertex : TopoDS::Vertex(*found);
}

// A straight copy of `edge` between the images of its ends, running the way the old edge runs (its faces are planes: no parametric curve is needed).
// False when the ends meet or pass each other.
bool rebuild_edge(const TopoDS_Edge &edge, Replacements &made) {
  TopoDS_Vertex first, last;
  TopExp::Vertices(TopoDS::Edge(edge.Oriented(TopAbs_FORWARD)), first, last);
  if (first.IsNull() || last.IsNull() || first.IsSame(last)) return false;
  const TopoDS_Vertex start = replaced(made.vertices, first);
  const TopoDS_Vertex end = replaced(made.vertices, last);
  const gp_Vec before(BRep_Tool::Pnt(first), BRep_Tool::Pnt(last));
  const gp_Vec after(BRep_Tool::Pnt(start), BRep_Tool::Pnt(end));
  const double tolerance = BRep_Tool::Tolerance(edge);
  const double length = after.Magnitude();
  if (length <= 10 * (tolerance + BRep_Tool::Tolerance(start) + BRep_Tool::Tolerance(end)) || after.Dot(before) <= 0) return false;
  BRep_Builder builder;
  TopoDS_Edge copy;
  builder.MakeEdge(copy, new Geom_Line(BRep_Tool::Pnt(start), gp_Dir(after)), tolerance);
  builder.Add(copy, start.Oriented(TopAbs_FORWARD));
  builder.Add(copy, end.Oriented(TopAbs_REVERSED));
  builder.Range(copy, 0.0, length);
  made.edges.Bind(edge.Oriented(TopAbs_FORWARD), copy);
  return true;
}

// The vertices and edges the slide replaces, or false when the face does not qualify.
bool plan_slide(const TopoDS_Shape &solid, const TopoDS_Face &face, const gp_Dir &normal, double distance, Replacements &made) {
  TopTools_IndexedDataMapOfShapeListOfShape edges_at;
  TopExp::MapShapesAndUniqueAncestors(solid, TopAbs_VERTEX, TopAbs_EDGE, edges_at);
  TopTools_IndexedMapOfShape corners, rim;
  TopExp::MapShapes(face, TopAbs_VERTEX, corners);
  TopExp::MapShapes(face, TopAbs_EDGE, rim);
  BRep_Builder builder;
  for (int k = 1; k <= corners.Extent(); ++k) {
    const TopoDS_Vertex corner = TopoDS::Vertex(corners(k));
    TopoDS_Vertex moved;
    builder.MakeVertex(moved, BRep_Tool::Pnt(corner).Translated(gp_Vec(normal) * distance), BRep_Tool::Tolerance(corner));
    made.vertices.Bind(corner.Oriented(TopAbs_FORWARD), moved);
  }
  for (int k = 1; k <= rim.Extent(); ++k) {
    const TopoDS_Edge edge = TopoDS::Edge(rim(k));
    if (!straight(edge) || !rebuild_edge(edge, made)) return false;
  }
  for (int k = 1; k <= corners.Extent(); ++k) {
    const int at = edges_at.FindIndex(corners(k));
    if (at <= 0 || edges_at(at).Extent() != 3) return false;
    int sides = 0;
    for (TopTools_ListIteratorOfListOfShape it(edges_at(at)); it.More(); it.Next()) {
      const TopoDS_Edge edge = TopoDS::Edge(it.Value());
      if (rim.Contains(edge)) continue;
      ++sides;
      if (!straight(edge) || !BRepAdaptor_Curve(edge).Line().Direction().IsParallel(normal, kParallel)) return false;
      if (!rebuild_edge(edge, made)) return false;
    }
    if (sides != 1) return false;
  }
  return true;
}

// `old` with its replaced edges, on the plane translated by `shift` when it is the slid face; `old` itself when nothing of it changed.
TopoDS_Face rebuild_face(const TopoDS_Face &old, const Replacements &made, const gp_Vec *shift) {
  bool touched = shift != nullptr;
  TopTools_IndexedMapOfShape edges;
  TopExp::MapShapes(old, TopAbs_EDGE, edges);
  for (int k = 1; k <= edges.Extent() && !touched; ++k) touched = made.edges.IsBound(edges(k).Oriented(TopAbs_FORWARD));
  if (!touched) return old;
  BRep_Builder builder;
  TopoDS_Face face;
  if (shift == nullptr) {
    TopLoc_Location location;
    const Handle(Geom_Surface) surface = BRep_Tool::Surface(old, location);  // the untouched edges keep their parametric curves on it
    builder.MakeFace(face, surface, location, BRep_Tool::Tolerance(old));
  } else {
    builder.MakeFace(face, Handle(Geom_Surface)::DownCast(BRep_Tool::Surface(old)->Translated(*shift)), BRep_Tool::Tolerance(old));
  }
  builder.NaturalRestriction(face, Standard_False);
  for (TopoDS_Iterator wires(old.Oriented(TopAbs_FORWARD)); wires.More(); wires.Next()) {
    if (wires.Value().ShapeType() != TopAbs_WIRE) {
      builder.Add(face, wires.Value());
      continue;
    }
    TopoDS_Wire wire;
    builder.MakeWire(wire);
    for (TopoDS_Iterator it(wires.Value().Oriented(TopAbs_FORWARD)); it.More(); it.Next()) {
      const TopoDS_Shape *copy = made.edges.Seek(it.Value().Oriented(TopAbs_FORWARD));
      builder.Add(wire, copy == nullptr ? it.Value() : copy->Oriented(it.Value().Orientation()));
    }
    wire.Closed(wires.Value().Closed());
    builder.Add(face, wire.Oriented(wires.Value().Orientation()));
  }
  return TopoDS::Face(face.Oriented(old.Orientation()));
}

}  // namespace

std::unique_ptr<Shape> slide_planar_face(const Shape &shape, const TopoDS_Face &face, const gp_Dir &normal, double distance) {
  if (shape.shape.ShapeType() != TopAbs_SOLID) return nullptr;
  Replacements made;
  if (!plan_slide(shape.shape, face, normal, distance, made)) return nullptr;
  const gp_Vec shift = gp_Vec(normal) * distance;
  BRep_Builder builder;
  TopoDS_Solid solid;
  builder.MakeSolid(solid);
  for (TopoDS_Iterator shells(shape.shape.Oriented(TopAbs_FORWARD)); shells.More(); shells.Next()) {
    if (shells.Value().ShapeType() != TopAbs_SHELL) return nullptr;
    TopoDS_Shell shell;
    builder.MakeShell(shell);
    for (TopoDS_Iterator faces(shells.Value().Oriented(TopAbs_FORWARD)); faces.More(); faces.Next()) {
      const TopoDS_Face old = TopoDS::Face(faces.Value());
      builder.Add(shell, rebuild_face(old, made, old.IsSame(face) ? &shift : nullptr));
    }
    shell.Closed(shells.Value().Closed());
    builder.Add(solid, shell.Oriented(shells.Value().Orientation()));
  }
  // same faces in the same order: every face, the slid one included, keeps its name
  return naming::wrap_named(solid.Oriented(shape.shape.Orientation()), naming::face_names(shape));
}

}  // namespace llull
