// OCCT side of the llull native kernel facade. Each maker follows the builders of the retired opencascade.js kernel (VC-KRN-25): same
// builders, same placement order, same post-boolean unify.
#include "llull-kernel-occt/cpp/facade.hxx"

#include <algorithm>
#include <chrono>

#include <cmath>
#include <iostream>
#include <limits>
#include <sstream>
#include <stdexcept>

#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_GTransform.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepTools.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRepPrimAPI_MakeTorus.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <Message.hxx>
#include <Message_Messenger.hxx>
#include <Message_PrinterOStream.hxx>
#include <Poly_Triangulation.hxx>
#include <STEPControl_Writer.hxx>
#include <ShapeAnalysis_ShapeContents.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <Standard_Version.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <gp_Ax1.hxx>
#include <gp_GTrsf.hxx>
#include <gp_Mat.hxx>
#include <gp_Trsf.hxx>

#include "llull-kernel-occt/cpp/naming.hxx"
#include "llull-kernel-occt/cpp/progress.hxx"
#include "llull-kernel-occt/cpp/query_support.hxx"
#include "llull-kernel-occt/cpp/sewn_solids.hxx"
#include "llull-kernel-occt/cpp/surface_bounds.hxx"
#include "llull-kernel-occt/src/lib.rs.h"

namespace llull {

namespace {

using naming::Named;

void require_length(rust::Slice<const double> values, size_t length, const char *what) {
  if (values.size() != length) throw std::invalid_argument(std::string(what) + ": wrong number of components");
}

std::unique_ptr<Shape> wrap(const TopoDS_Shape &shape) {
  if (shape.IsNull()) return nullptr;
  return std::make_unique<Shape>(shape);
}

// Closed planar polygon face through `polygon` (x, y, z triples); null shape when OCC rejects the wire or the face.
TopoDS_Shape polygon_face(rust::Slice<const double> polygon) {
  if (polygon.size() < 9 || polygon.size() % 3 != 0) throw std::invalid_argument("polygon: need >= 3 points");
  BRepBuilderAPI_MakePolygon wire;
  for (size_t i = 0; i < polygon.size(); i += 3) wire.Add(gp_Pnt(polygon[i], polygon[i + 1], polygon[i + 2]));
  wire.Close();
  if (!wire.IsDone()) return TopoDS_Shape();
  BRepBuilderAPI_MakeFace face(wire.Wire(), Standard_False);
  return face.IsDone() ? TopoDS_Shape(face.Face()) : TopoDS_Shape();
}

// llull placement M = T · Rx · Ry · Rz · anchorShift (packages/kernel-occt/src/occtShapes.ts placementTransform).
gp_Trsf placement(rust::Slice<const double> rotation, rust::Slice<const double> position, rust::Slice<const double> anchor_shift) {
  require_length(rotation, 3, "rotation");
  require_length(position, 3, "position");
  require_length(anchor_shift, 3, "anchor shift");
  gp_Trsf total;
  total.SetTranslation(gp_Vec(position[0], position[1], position[2]));
  const double axes[3][3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
  for (int k = 0; k < 3; ++k) {
    gp_Trsf turn;
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(axes[k][0], axes[k][1], axes[k][2])), rotation[k]);
    total.Multiply(turn);
  }
  if (anchor_shift[0] != 0 || anchor_shift[1] != 0 || anchor_shift[2] != 0) {
    gp_Trsf local;
    local.SetTranslation(gp_Vec(anchor_shift[0], anchor_shift[1], anchor_shift[2]));
    total.Multiply(local);
  }
  return total;
}

// `shape` flagged for the adaptive mass rule when `flag`.
std::unique_ptr<Shape> flagged(std::unique_ptr<Shape> shape, bool flag) {
  if (shape != nullptr && flag) shape->refined_mass = true;
  return shape;
}

TopoDS_Shape transformed_copy(const TopoDS_Shape &shape, const gp_Trsf &transform) {
  BRepBuilderAPI_Transform transformer(shape, transform, Standard_True);
  return transformer.Shape();
}

// A transformed copy that keeps the face names (the copy's faces are the history images of the original's).
std::unique_ptr<Shape> transformed_named(const Shape &shape, const gp_Trsf &transform) {
  BRepBuilderAPI_Transform transformer(shape.shape, transform, Standard_True);
  const std::vector<Named> inputs{naming::named(shape)};
  const TopoDS_Shape result = transformer.Shape();
  return flagged(naming::wrap_named(result, naming::inherit(result, inputs, naming::history_of(inputs, transformer), "transform")), shape.refined_mass);
}

std::unique_ptr<Shape> with_roles(const TopoDS_Shape &shape, bool axial) {
  return naming::wrap_named(shape, naming::primitive_roles(shape, axial));
}

// Tight box from the exact geometry: BRepBndLib::Add bounds curved faces by their control polygons and widens by the tolerances.
// A B-spline face with many patches (a blend face of a long chain; a trimmed one only when its rectangle box is proved equal to its own) is bounded by Bezier patch (surface_bounds.hxx: the exact box to 1e-9 of its diagonal, 40x faster than AddOptimal); every other
// shape keeps AddOptimal unchanged.
Bnd_Box bounds_of(const TopoDS_Shape &shape) {
  Bnd_Box box;
  std::vector<TopoDS_Face> others;
  std::vector<std::pair<TopoDS_Face, Bnd_Box>> deferred;  // trimmed faces: only the box of their rectangle is known
  bool split = false;
  for (TopExp_Explorer faces(shape, TopAbs_FACE); faces.More(); faces.Next()) {
    const TopoDS_Face face = TopoDS::Face(faces.Current());
    Bnd_Box outer;
    if (query::add_spline_bounds(face, box, query::kBoundsMaxDepth, &outer)) split = true;
    else if (!outer.IsVoid()) deferred.push_back({face, outer});
    else others.push_back(face);
  }
  if (!split) {
    box = Bnd_Box();
    BRepBndLib::AddOptimal(shape, box, Standard_False, Standard_False);
    return box;
  }
  for (const TopoDS_Face &face : others) BRepBndLib::AddOptimal(face, box, Standard_False, Standard_False);
  // a trimmed face lies in the box of its rectangle: when the box gathered so far already holds that, the face adds nothing (the cut-off corners of a corner star's sub-patches lie in its vertex fans)
  for (const auto &[face, outer] : deferred) {
    double a0, b0, c0, a1, b1, c1, x0, y0, z0, x1, y1, z1;
    box.Get(a0, b0, c0, a1, b1, c1);
    outer.Get(x0, y0, z0, x1, y1, z1);
    const double slack = 3e-9 * std::max(std::sqrt((a1 - a0) * (a1 - a0) + (b1 - b0) * (b1 - b0) + (c1 - c0) * (c1 - c0)), 1e-12);
    if (x0 >= a0 - slack && y0 >= b0 - slack && z0 >= c0 - slack && x1 <= a1 + slack && y1 <= b1 + slack && z1 <= c1 + slack) box.Add(outer);  // holds it to 3e-9 of the diagonal: enclose it
    else BRepBndLib::AddOptimal(face, box, Standard_False, Standard_False);
  }
  for (TopExp_Explorer edges(shape, TopAbs_EDGE, TopAbs_FACE); edges.More(); edges.Next()) BRepBndLib::AddOptimal(edges.Current(), box, Standard_False, Standard_False);
  for (TopExp_Explorer vertices(shape, TopAbs_VERTEX, TopAbs_EDGE); vertices.More(); vertices.Next()) BRepBndLib::AddOptimal(vertices.Current(), box, Standard_False, Standard_False);
  return box;
}

void push_bounds(rust::Vec<double> &out, const Bnd_Box &box) {
  const gp_Pnt min = box.CornerMin();
  const gp_Pnt max = box.CornerMax();
  for (double value : {min.X(), min.Y(), min.Z(), max.X(), max.Y(), max.Z()}) out.push_back(value);
}

// A face the fixed Gauss rule integrates by sampling: anything but the elementary surfaces.
bool has_freeform_face(const TopoDS_Shape &shape) {
  for (TopExp_Explorer faces(shape, TopAbs_FACE); faces.More(); faces.Next()) {
    switch (BRepAdaptor_Surface(TopoDS::Face(faces.Current()), Standard_False).GetType()) {
      case GeomAbs_Plane:
      case GeomAbs_Cylinder:
      case GeomAbs_Cone:
      case GeomAbs_Sphere:
      case GeomAbs_Torus:
        break;
      default:
        return true;
    }
  }
  return false;
}

bool is_closed_solid(const TopoDS_Shape &shape) {
  TopExp_Explorer solids(shape, TopAbs_SOLID);
  TopExp_Explorer free_faces(shape, TopAbs_FACE, TopAbs_SOLID);
  return solids.More() && !free_faces.More();
}

}  // namespace

Bnd_Box tight_bounds(const TopoDS_Shape &shape) { return bounds_of(shape); }

void init_runtime() {
  // stdout carries the NDJSON protocol: OCCT's default printer and any std::cout chatter go to stderr instead.
  Message::DefaultMessenger()->RemovePrinters(STANDARD_TYPE(Message_PrinterOStream));
  std::cout.rdbuf(std::cerr.rdbuf());
}

rust::String occt_version() { return rust::String(OCC_VERSION_COMPLETE); }

std::unique_ptr<Shape> make_box(rust::Slice<const double> origin, rust::Slice<const double> size) {
  require_length(origin, 3, "origin");
  require_length(size, 3, "size");
  BRepPrimAPI_MakeBox maker(gp_Pnt(origin[0], origin[1], origin[2]), size[0], size[1], size[2]);
  return with_roles(maker.Shape(), false);
}

std::unique_ptr<Shape> make_cylinder(double radius, double height) {
  BRepPrimAPI_MakeCylinder maker(radius, height);
  return with_roles(maker.Shape(), true);
}

std::unique_ptr<Shape> make_sphere(double radius) {
  BRepPrimAPI_MakeSphere maker(radius);
  return with_roles(maker.Shape(), true);
}

std::unique_ptr<Shape> make_cone(double base_radius, double top_radius, double height) {
  BRepPrimAPI_MakeCone maker(base_radius, top_radius, height);
  return with_roles(maker.Shape(), true);
}

std::unique_ptr<Shape> make_torus(double ring_radius, double tube_radius) {
  BRepPrimAPI_MakeTorus maker(ring_radius, tube_radius);
  return with_roles(maker.Shape(), true);
}

std::unique_ptr<Shape> make_prism(rust::Slice<const double> polygon, rust::Slice<const double> direction) {
  require_length(direction, 3, "direction");
  const TopoDS_Shape face = polygon_face(polygon);
  if (face.IsNull()) return nullptr;
  BRepPrimAPI_MakePrism maker(face, gp_Vec(direction[0], direction[1], direction[2]), Standard_False, Standard_True);
  const TopoDS_Shape result = maker.Shape();
  return naming::wrap_named(result, naming::swept_roles(result, face, maker, "side"));
}

std::unique_ptr<Shape> make_revolution(rust::Slice<const double> polygon, rust::Slice<const double> axis, double angle) {
  require_length(axis, 3, "axis");
  const TopoDS_Shape face = polygon_face(polygon);
  if (face.IsNull()) return nullptr;
  BRepPrimAPI_MakeRevol maker(face, gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(axis[0], axis[1], axis[2])), angle, Standard_False);
  const TopoDS_Shape result = maker.Shape();
  return naming::wrap_named(result, naming::swept_roles(result, face, maker, "section"));
}

std::unique_ptr<Shape> make_sewn_solid(rust::Slice<const double> positions, rust::Slice<const uint32_t> indices) {
  if (positions.size() % 3 != 0 || indices.size() % 3 != 0 || indices.empty()) return nullptr;
  const size_t vertex_count = positions.size() / 3;
  for (const uint32_t vertex : indices)
    if (vertex >= vertex_count) return nullptr;
  constexpr double kSewing = 1e-6;
  // every connected component of the mesh is sewn on its own: separate bodies never share a shell
  const std::vector<int> component = triangle_components(positions, indices, kSewing);
  const int components = component.empty() ? 0 : *std::max_element(component.begin(), component.end()) + 1;
  std::vector<std::unique_ptr<BRepBuilderAPI_Sewing>> sewings;
  for (int c = 0; c < components; ++c)
    sewings.push_back(std::make_unique<BRepBuilderAPI_Sewing>(kSewing, Standard_True, Standard_True, Standard_True, Standard_False));
  for (size_t t = 0; t < indices.size(); t += 3) {
    double corners[9];
    for (int k = 0; k < 3; ++k)
      for (int axis = 0; axis < 3; ++axis) corners[k * 3 + axis] = positions[indices[t + k] * 3 + axis];
    const gp_Vec u(corners[3] - corners[0], corners[4] - corners[1], corners[5] - corners[2]);
    const gp_Vec v(corners[6] - corners[0], corners[7] - corners[1], corners[8] - corners[2]);
    if (u.Crossed(v).SquareMagnitude() < 1e-24) continue;
    const TopoDS_Shape face = polygon_face(rust::Slice<const double>(corners, 9));
    if (!face.IsNull()) sewings[static_cast<size_t>(component[t / 3])]->Add(face);
  }
  TopoDS_Compound shells;
  BRep_Builder builder;
  builder.MakeCompound(shells);
  for (const auto &sewing : sewings) {
    sewing->Perform();
    const TopoDS_Shape sewn = sewing->SewedShape();
    if (sewn.IsNull()) continue;
    for (TopExp_Explorer shell(sewn, TopAbs_SHELL); shell.More(); shell.Next()) builder.Add(shells, shell.Current());
  }
  // each outer shell its own solid, voids inside the solid that holds them, every shell oriented by its volume sign
  const TopoDS_Shape solids = solids_of_shells(shells);
  return solids.IsNull() ? nullptr : wrap(solids);
}

std::unique_ptr<Shape> placed(const Shape &shape, rust::Slice<const double> rotation, rust::Slice<const double> position,
                              rust::Slice<const double> anchor_shift) {
  return transformed_named(shape, placement(rotation, position, anchor_shift));
}

std::unique_ptr<Shape> scaled(const Shape &shape, double factor) {
  gp_Trsf transform;
  transform.SetScale(gp_Pnt(0, 0, 0), factor);
  return transformed_named(shape, transform);
}

std::unique_ptr<Shape> gtransformed(const Shape &shape, rust::Slice<const double> matrix, rust::Slice<const double> translation) {
  if (matrix.size() != 9 || translation.size() != 3) return nullptr;
  const gp_Mat linear(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5], matrix[6], matrix[7], matrix[8]);
  if (std::abs(linear.Determinant()) < 1e-12) return nullptr;
  gp_GTrsf map;
  map.SetVectorialPart(linear);
  map.SetTranslationPart(gp_XYZ(translation[0], translation[1], translation[2]));
  BRepBuilderAPI_GTransform transformer(shape.shape, map, Standard_True);
  if (!transformer.IsDone()) return nullptr;
  const std::vector<Named> inputs{naming::named(shape)};
  const TopoDS_Shape result = transformer.Shape();
  return flagged(naming::wrap_named(result, naming::inherit(result, inputs, naming::history_of(inputs, transformer), "gtransform")), true);
}

namespace {

template <class Builder>
bool run_boolean(Builder &builder, const Shape &a, const Shape &b, TopoDS_Shape &result, Handle(BRepTools_History) & history) {
  TopTools_ListOfShape arguments, tools;
  arguments.Append(a.shape);
  tools.Append(b.shape);
  builder.SetArguments(arguments);
  builder.SetTools(tools);
  builder.SetRunParallel(Standard_True);
  Handle(OpProgress) progress = new OpProgress;
  builder.Build(progress->Start());
  if (progress->broke()) throw_timeout(*progress);
  if (!builder.IsDone()) return false;
  result = builder.Shape();
  history = builder.History();
  return true;
}

}  // namespace

std::unique_ptr<Shape> boolean_op(const Shape &a, const Shape &b, int32_t operation, bool unify) {
  return checked_boolean(a, b, operation, unify, true);
}

std::unique_ptr<Shape> checked_boolean(const Shape &a, const Shape &b, int32_t operation, bool unify, bool check) {
  TopoDS_Shape result;
  Handle(BRepTools_History) history;
  bool done = false;
  if (operation == 0) {
    BRepAlgoAPI_Fuse builder;
    done = run_boolean(builder, a, b, result, history);
  } else if (operation == 1) {
    BRepAlgoAPI_Cut builder;
    done = run_boolean(builder, a, b, result, history);
  } else if (operation == 2) {
    BRepAlgoAPI_Common builder;
    done = run_boolean(builder, a, b, result, history);
  } else {
    throw std::invalid_argument("boolean: unknown operation");
  }
  if (!done) return nullptr;
  const std::vector<Named> inputs{naming::named(a), naming::named(b)};
  std::vector<std::string> names = naming::inherit(result, inputs, history, "boolean");
  if (unify) {
    try {
      // Merge the faces a boolean split so face / edge indices stay stable for later fillets.
      // The merge works on a copy of the boolean result with its own geometry. Run on the result itself it edits edges the result
      // shares with the operands (an edge between two faces of one surface gets the double parameter curve of a seam): when the
      // merged solid then came out invalid, the result kept as the fallback, and the cached operands, were already damaged and
      // meshed open (a boss coaxial with a cylindrical face of the body: the union was refused although it had succeeded).
      BRepBuilderAPI_Copy copy(result, Standard_True, Standard_False);
      const TopoDS_Shape isolated = copy.Shape();
      const std::vector<Named> original{Named{result, names}};
      const std::vector<Named> split{Named{isolated, naming::inherit(isolated, original, naming::history_of(original, copy), "copy")}};
      ShapeUpgrade_UnifySameDomain unifier(isolated, Standard_True, Standard_True, Standard_False);
      unifier.AllowInternalEdges(Standard_False);
      unifier.Build();
      const TopoDS_Shape unified = unifier.Shape();
      // a merge that breaks the solid is dropped: the untouched boolean result is returned
      // checked on every core: this runs for each boolean
      if (unified.IsNull() || (check && !BRepCheck_Analyzer(unified, Standard_True, Standard_True).IsValid()))
        throw Standard_Failure("unify: invalid result");
      return flagged(naming::wrap_named(unified, naming::inherit(unified, split, unifier.History(), "unify")), a.refined_mass || b.refined_mass);
    } catch (const Standard_Failure &) {
      // fall through: the boolean result itself
    }
  }
  return flagged(naming::wrap_named(result, std::move(names)), a.refined_mass || b.refined_mass);
}

std::unique_ptr<Shape> prefixed(const Shape &shape, rust::Str prefix) {
  std::vector<std::string> names = naming::face_names(shape);
  const std::string head = std::string(prefix) + ":";
  for (std::string &name : names) name = head + name;
  return flagged(naming::wrap_named(shape.shape, std::move(names)), shape.refined_mass);
}

MeshOut tessellate(const Shape &shape, double linear_deflection, double angular_deflection) {
  // OCCT keeps a triangulation that is already finer than asked: clean it so the mesh depends only on the deflection requested, not on earlier calls.
  BRepTools::Clean(shape.shape);
  // faces mesh independently of each other once their edges are divided: in parallel, with the same triangles
  BRepMesh_IncrementalMesh mesher(shape.shape, linear_deflection, Standard_False, angular_deflection, Standard_True);
  MeshOut out;
  out.missing_faces = 0;
  out.closed_solid = is_closed_solid(shape.shape);
  uint32_t offset = 0;
  for (TopExp_Explorer explorer(shape.shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    const TopoDS_Face face = TopoDS::Face(explorer.Current());
    TopLoc_Location location;
    const Handle(Poly_Triangulation) triangulation = BRep_Tool::Triangulation(face, location);
    if (triangulation.IsNull()) {
      ++out.missing_faces;
      continue;
    }
    const gp_Trsf transform = location.Transformation();
    const int nodes = triangulation->NbNodes();
    for (int i = 1; i <= nodes; ++i) {
      const gp_Pnt node = triangulation->Node(i).Transformed(transform);
      out.positions.push_back(node.X());
      out.positions.push_back(node.Y());
      out.positions.push_back(node.Z());
    }
    // A REVERSED face's stored triangles wind against the solid's outward normal: flip them.
    const bool reversed = face.Orientation() == TopAbs_REVERSED;
    for (int i = 1; i <= triangulation->NbTriangles(); ++i) {
      int first = 0, second = 0, third = 0;
      triangulation->Triangle(i).Get(first, second, third);
      out.indices.push_back(offset + static_cast<uint32_t>(first) - 1);
      out.indices.push_back(offset + static_cast<uint32_t>(reversed ? third : second) - 1);
      out.indices.push_back(offset + static_cast<uint32_t>(reversed ? second : third) - 1);
    }
    offset += static_cast<uint32_t>(nodes);
  }
  return out;
}

// Relative accuracy asked of the adaptive rule, and the error estimate up to which its result is trusted.
constexpr double kRefinedEps = 1e-9;
constexpr double kRefinedDrift = 1e-5;

GProp_GProps volume_props_uncached(const Shape &shape, const TopoDS_Shape &piece, bool only_closed, double *rel_error, double *tripped);

GProp_GProps volume_props(const Shape &shape, const TopoDS_Shape &piece, bool only_closed, double *rel_error, double *tripped) {
  // the fixed rule touches neither `rel_error` nor `tripped`, so a hit is the same call; a refined shape (adaptive rule, with its estimates) is not cached
  if (shape.refined_mass) return volume_props_uncached(shape, piece, only_closed, rel_error, tripped);
  for (const Shape::VolumeEntry &entry : shape.volumes)
    if (entry.only_closed == only_closed && entry.piece.IsSame(piece)) return entry.props;
  GProp_GProps props = volume_props_uncached(shape, piece, only_closed, rel_error, tripped);
  shape.volumes.push_back({piece, only_closed, props});
  return props;
}

GProp_GProps volume_props_uncached(const Shape &shape, const TopoDS_Shape &piece, bool only_closed, double *rel_error, double *tripped) {
  // Default (Gauss) rule, as the OCP 7.9.3 reference of VC-KRN-25: the adaptive Eps rule drifts on toroidal and some freeform faces
  // (up to 1.6e-6 relative volume, Ixx != Iyy on a symmetric ring, on the NIST corpus) while its error estimate stays near 1e-15.
  const auto fixed = [&]() {
    GProp_GProps fixed_rule;
    BRepGProp::VolumeProperties(piece, fixed_rule, only_closed, Standard_False, Standard_False);
    return fixed_rule;
  };
  // A fixed Gauss rule is wrong on a rational B-spline face with few spans (4.4e-4 relative volume, 0.4 % area on a sphere mapped to an ellipsoid
  // by BRepBuilderAPI_GTransform, 01 DEF VC-DEF-11), while the adaptive rule is wrong on others (1.8e-5 on conic blend faces): so only a shape
  // built by a deformation uses the adaptive rule, when its own error estimate is within 1e-5 (the fixed rule's error was 1.4e-6 on a pushed 100 mm slab).
  if (!shape.refined_mass || !has_freeform_face(piece)) {
    // the fixed rule too reads a narrow feature of a large graded B-spline face as flat (an imported plate with a bump): by span when the piece has such faces
    if (has_freeform_face(piece)) {
      int cut = 0;
      const TopoDS_Compound pieces = query::span_faces(piece, cut, true);
      if (cut > 0) {
        GProp_GProps by_span;
        BRepGProp::VolumeProperties(pieces, by_span, Standard_False, Standard_False, Standard_False);
        return by_span;
      }
      // a B-spline face of many knot cells is integrated by strips (mass_patch.hxx): the same value as the fixed rule to its own error, several times faster
      GProp_GProps strips;
      if (query::fast_volume_properties(piece, strips)) return strips;
    }
    return fixed();
  }
  GProp_GProps adaptive;
  int cut = 0;
  const TopoDS_Compound pieces = query::span_faces(piece, cut, true);
  const double error = cut > 0 ? BRepGProp::VolumeProperties(pieces, adaptive, kRefinedEps, Standard_False, Standard_False)
                                     : BRepGProp::VolumeProperties(piece, adaptive, kRefinedEps, only_closed, Standard_False);
  if (!(error <= kRefinedDrift)) {
    if (tripped != nullptr && !(*tripped >= error)) *tripped = error;
    return fixed();
  }
  if (rel_error != nullptr) *rel_error = error;
  return adaptive;
}

bool adaptive_rule(const Shape &shape) { return shape.refined_mass && has_freeform_face(shape.shape); }

bool refined_mass_flag(const Shape &shape) { return shape.refined_mass; }

rust::Vec<double> patch_properties_probe(const Shape &shape, int32_t mode) {
  // mode 0 area, 1 volume, 2 volume of the reversed shape, 3 volume and 4 area of the shape moved by a rotation (0.7 rad about an axis through (1, 2, 3)) and a translation (1000, -500, 250) put into its faces' locations,
  // 5 volume and 7 area of the shape translated only, 6 volume of the shape rotated only.
  // [faces taken, strips: mass, centre x y z, central inertia xx yy zz xy xz yz, BRepGProp fixed rule: the same ten, seconds of each]
  const auto push = [](rust::Vec<double> &out, const GProp_GProps &props) {
    out.push_back(props.Mass());
    const gp_Pnt centre = props.CentreOfMass();
    out.push_back(centre.X()), out.push_back(centre.Y()), out.push_back(centre.Z());
    const gp_Mat about_centre = props.MatrixOfInertia();
    const int pairs[6][2] = {{0, 0}, {1, 1}, {2, 2}, {0, 1}, {0, 2}, {1, 2}};
    for (const auto &pair : pairs) out.push_back(about_centre.Value(pair[0] + 1, pair[1] + 1));
  };
  const bool volume = mode == 1 || mode == 2 || mode == 3 || mode == 5 || mode == 6;
  TopoDS_Shape target = shape.shape;
  if (mode == 2) target = target.Reversed();
  if (mode >= 3) {
    gp_Trsf turn, shift;
    turn.SetRotation(gp_Ax1(gp_Pnt(1, 2, 3), gp_Dir(1, 2, 2)), mode == 5 || mode == 7 ? 0.0 : 0.7);
    shift.SetTranslation(gp_Vec(mode == 6 ? 0 : 1000, mode == 6 ? 0 : -500, mode == 6 ? 0 : 250));
    target = target.Moved(TopLoc_Location(shift * turn));
  }
  rust::Vec<double> out;
  out.push_back(query::eligible_patch_faces(target));
  GProp_GProps strips, fixed;
  const auto started = std::chrono::steady_clock::now();
  const bool taken = volume ? query::fast_volume_properties(target, strips) : query::fast_surface_properties(target, strips);
  if (!taken) {
    out.clear();
    return out;
  }
  const auto middle = std::chrono::steady_clock::now();
  if (volume) BRepGProp::VolumeProperties(target, fixed, Standard_False, Standard_False, Standard_False);
  else BRepGProp::SurfaceProperties(target, fixed, Standard_False, Standard_False);
  const auto finished = std::chrono::steady_clock::now();
  push(out, strips);
  push(out, fixed);
  out.push_back(std::chrono::duration<double>(middle - started).count());
  out.push_back(std::chrono::duration<double>(finished - middle).count());
  return out;
}

void set_patch_integrator(bool on) { query::set_patch_integrator(on); }
void set_patch_order(int32_t order) { query::set_patch_order(order); }
void set_patch_agreement(double tolerance) { query::set_patch_agreement(tolerance); }
int32_t last_patch_refusal() { return query::last_patch_refusal(); }
void set_patch_sampling_cap(int32_t samples) { query::set_patch_sampling_cap(samples); }
void set_patch_refuse_every(int32_t n) { query::set_patch_refuse_every(n); }
double last_domain_gap() { return query::last_domain_gap(); }

int32_t span_cut_count(const Shape &shape) {
  int cut = 0;
  query::span_faces(shape.shape, cut, false);
  return cut;
}

GProp_GProps surface_props(const Shape &shape, const TopoDS_Shape &piece, double *tripped) {
  const auto fixed = [&]() {
    GProp_GProps fixed_rule;
    BRepGProp::SurfaceProperties(piece, fixed_rule, Standard_False, Standard_False);
    return fixed_rule;
  };
  if (!shape.refined_mass || !has_freeform_face(piece)) {
    if (has_freeform_face(piece)) {
      int cut = 0;
      const TopoDS_Compound pieces = query::span_faces(piece, cut, false);
      if (cut > 0) {
        GProp_GProps by_span;
        BRepGProp::SurfaceProperties(pieces, by_span, Standard_False, Standard_False);
        return by_span;
      }
      GProp_GProps strips;
      if (query::fast_surface_properties(piece, strips)) return strips;
    }
    return fixed();
  }
  GProp_GProps adaptive;
  int cut = 0;
  const TopoDS_Compound pieces = query::span_faces(piece, cut, false);
  const double error = cut > 0 ? BRepGProp::SurfaceProperties(pieces, adaptive, kRefinedEps, Standard_False)
                                     : BRepGProp::SurfaceProperties(piece, adaptive, kRefinedEps, Standard_False);
  if (error <= kRefinedDrift) return adaptive;
  if (tripped != nullptr && !(*tripped >= error)) *tripped = error;
  return fixed();
}

const Bnd_Box &bounds_cached(const Shape &shape) {
  if (!shape.bounds_cache) shape.bounds_cache = bounds_of(shape.shape);
  return *shape.bounds_cache;
}

double bounding_diagonal(const Shape &shape) {
  const Bnd_Box &box = bounds_cached(shape);
  if (box.IsVoid() || box.IsOpen()) return 0.0;
  return box.CornerMin().Distance(box.CornerMax());
}

rust::Vec<double> shape_bounds(const Shape &shape) {
  const Bnd_Box &box = bounds_cached(shape);
  rust::Vec<double> out;
  if (box.IsVoid() || box.IsOpen()) return out;
  push_bounds(out, box);
  return out;
}

MassOut mass_properties(const Shape &shape) {
  // Part frame (TR-KRN-41): integrate about the bounding-box centre rounded to 1 mm, then shift the centroid back.
  const Bnd_Box &box = bounds_cached(shape);
  const gp_Pnt min = box.CornerMin();
  const gp_Pnt max = box.CornerMax();
  const double origin[3] = {std::round((min.X() + max.X()) / 2) + 0.0, std::round((min.Y() + max.Y()) / 2) + 0.0,
                            std::round((min.Z() + max.Z()) / 2) + 0.0};
  TopoDS_Shape local = shape.shape;
  if (origin[0] != 0 || origin[1] != 0 || origin[2] != 0) {
    gp_Trsf shift;
    shift.SetTranslation(gp_Vec(-origin[0], -origin[1], -origin[2]));
    local = transformed_copy(shape.shape, shift);
  }
  MassOut out;
  out.rel_error = std::numeric_limits<double>::quiet_NaN();
  double estimate = std::numeric_limits<double>::quiet_NaN();
  double tripped = std::numeric_limits<double>::quiet_NaN();
  const GProp_GProps volume = volume_props(shape, local, true, &estimate, &tripped);
  const GProp_GProps surface = surface_props(shape, local, &tripped);
  out.rel_error = estimate;
  out.note = query::guard_note(tripped);
  const double signed_volume = volume.Mass();
  out.volume = std::fabs(signed_volume);
  out.area = surface.Mass();
  const double sign = signed_volume < 0 ? -1.0 : 1.0;
  const gp_Pnt centre = volume.CentreOfMass();
  for (double value : {centre.X() + origin[0], centre.Y() + origin[1], centre.Z() + origin[2]}) out.centroid.push_back(value);
  const gp_Mat inertia = volume.MatrixOfInertia();
  for (const auto &cell : {std::pair<int, int>{1, 1}, {2, 2}, {3, 3}, {1, 2}, {1, 3}, {2, 3}})
    out.inertia.push_back(sign * inertia.Value(cell.first, cell.second));
  push_bounds(out.bounds, box);
  return out;
}

AnalysisOut analyze(const Shape &shape) {
  AnalysisOut out;
  BRepCheck_Analyzer checker(shape.shape, Standard_True);
  out.valid = checker.IsValid();
  ShapeAnalysis_ShapeContents contents;
  contents.Perform(shape.shape);
  out.free_faces = contents.NbFreeFaces();
  out.free_edges = contents.NbFreeEdges();
  TopTools_IndexedMapOfShape solids;
  TopExp::MapShapes(shape.shape, TopAbs_SOLID, solids);
  out.solids = solids.Extent();
  // the shape is its only solid (the usual case): its area is the lump's, not integrated twice (bit-identical: the same piece, the same rule)
  const bool is_the_solid = solids.Extent() == 1 && shape.shape.IsSame(solids(1));
  double whole_area = 0;
  for (int i = 1; i <= solids.Extent(); ++i) {
    const GProp_GProps volume = volume_props(shape, solids(i), false, nullptr);
    const GProp_GProps area = surface_props(shape, solids(i));
    out.lumps.push_back(std::fabs(volume.Mass()));
    out.lumps.push_back(area.Mass());
    push_bounds(out.lumps, is_the_solid ? bounds_cached(shape) : bounds_of(solids(i)));
    whole_area = area.Mass();
  }
  out.area = is_the_solid ? whole_area : surface_props(shape, shape.shape).Mass();
  return out;
}

std::unique_ptr<StepWriter> new_step_writer() { return std::make_unique<StepWriter>(); }

bool step_add(StepWriter &writer, const Shape &shape) {
  return writer.writer.Transfer(shape.shape, STEPControl_AsIs, Standard_True) == IFSelect_RetDone;
}

rust::String step_finish(StepWriter &writer) {
  std::ostringstream text;
  if (writer.writer.WriteStream(text) != IFSelect_RetDone) throw std::runtime_error("STEP write not done");
  return rust::String(text.str());
}

}  // namespace llull
