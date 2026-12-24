// Face-query port (01 §5.9) of the native kernel, following occtFaceQuery.ts and occtFaceGraph.ts of the retired opencascade.js kernel
// (same OCC algorithms and sample grids; the edge convexity reads (u, v) off the pcurve of the edge, BLD 13.46, where the port projected the point). Index rule: queries.hxx.
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <limits>
#include <set>
#include <stdexcept>
#include <vector>

#include <BRepAdaptor_Curve.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <Geom2d_Curve.hxx>
#include <GeomConvert.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_RectangularTrimmedSurface.hxx>
#include <Poly_Triangulation.hxx>
#include <TopLoc_Location.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Cone.hxx>
#include <gp_Pnt2d.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>

#include "llull-kernel-occt/cpp/queries.hxx"
#include "llull-kernel-occt/cpp/query_support.hxx"
#include "llull-kernel-occt/src/queries.rs.h"

namespace llull {

using query::distinct;
using query::index_in;

namespace {

constexpr double kSmoothAngle = 1e-6;
constexpr int kMaxGridPoints = 4096;
constexpr double kFaceAngularDeflection = 0.5;
constexpr double kOccCurvatureSign = -1;  // occtFaceSurface.ts OCC_CURVATURE_SIGN

rust::String text_of(const JsonWriter &out) { return rust::String(out.text()); }

std::optional<TopoDS_Face> face_at(const TopoDS_Shape &shape, int32_t index) {
  if (index < 0) return std::nullopt;
  const TopTools_IndexedMapOfShape faces = distinct(shape, TopAbs_FACE);
  if (index >= faces.Extent()) return std::nullopt;
  return TopoDS::Face(faces(index + 1));
}

std::vector<gp_Pnt> points_of(rust::Slice<const double> flat) {
  if (flat.size() % 3 != 0) throw std::invalid_argument("points: need x, y, z triples");
  std::vector<gp_Pnt> points;
  for (size_t i = 0; i < flat.size(); i += 3) points.emplace_back(flat[i], flat[i + 1], flat[i + 2]);
  return points;
}

std::vector<std::array<double, 2>> pairs_of(rust::Slice<const double> flat) {
  if (flat.size() % 2 != 0) throw std::invalid_argument("uv: need u, v pairs");
  std::vector<std::array<double, 2>> pairs;
  for (size_t i = 0; i < flat.size(); i += 2) pairs.push_back({flat[i], flat[i + 1]});
  return pairs;
}

gp_Vec as_vec(const gp_Dir &d) { return gp_Vec(d.X(), d.Y(), d.Z()); }

// Up to `count` points inside the trimmed face: uv cell centres the classifier puts IN, thinned evenly (interiorSamples).
void write_interior_samples(JsonWriter &out, const TopoDS_Face &face, const BRepAdaptor_Surface &adaptor, int count) {
  const auto range = query::uv_range(adaptor);
  out.begin_array();
  if (count <= 0 || !query::all_finite(range)) {
    out.end_array();
    return;
  }
  const auto [u_min, u_max, v_min, v_max] = range;
  const int side = std::max(4, static_cast<int>(std::ceil(std::sqrt(static_cast<double>(count)) * 2)));
  BRepClass_FaceClassifier classifier;
  std::vector<std::array<double, 2>> inside;
  for (int i = 0; i < side; ++i) {
    for (int j = 0; j < side; ++j) {
      const std::array<double, 2> uv = {u_min + ((u_max - u_min) * (i + 0.5)) / side, v_min + ((v_max - v_min) * (j + 0.5)) / side};
      classifier.Perform(face, gp_Pnt2d(uv[0], uv[1]), 1e-7);
      if (classifier.State() == TopAbs_IN) inside.push_back(uv);
    }
  }
  const size_t kept = std::min(static_cast<size_t>(count), inside.size());
  const double step = static_cast<double>(inside.size()) / static_cast<double>(std::max<size_t>(kept, 1));
  for (size_t k = 0; k < kept; ++k) {
    const auto &uv = inside.size() <= static_cast<size_t>(count) ? inside[k] : inside[static_cast<size_t>(std::floor(k * step))];
    out.point(adaptor.Value(uv[0], uv[1]));
  }
  out.end_array();
}

void write_face_detail(JsonWriter &out, const Shape &shape, const TopoDS_Face &face, int index, int samples, bool refined) {
  const BRepAdaptor_Surface adaptor(face, Standard_True);
  double tripped = std::numeric_limits<double>::quiet_NaN();
  const query::FaceMetric metric = query::face_metric_of(shape, index, face, refined, &tripped);
  out.begin_object().key("index").integer(index).key("surface").string(query::surface_kind(adaptor.GetType()));
  out.key("area").number(metric.area).key("centroid").point(metric.centroid);
  switch (adaptor.GetType()) {
    case GeomAbs_Plane: {
      const gp_Dir normal = adaptor.Plane().Position().Direction();
      out.key("normal").direction(query::is_reversed(face) ? normal.Reversed() : normal);
      break;
    }
    case GeomAbs_Cylinder: {
      const gp_Cylinder cylinder = adaptor.Cylinder();
      out.key("axis").begin_object().key("origin").point(cylinder.Position().Location());
      out.key("dir").direction(cylinder.Position().Direction()).end_object().key("radius").number(cylinder.Radius());
      break;
    }
    case GeomAbs_Cone: {
      const gp_Cone cone = adaptor.Cone();
      const gp_Pnt apex = cone.Apex();
      const gp_Dir position_axis = cone.Position().Direction();
      const gp_Dir axis = cone.SemiAngle() < 0 ? position_axis.Reversed() : position_axis;
      const gp_Vec to_centroid(apex, metric.centroid);
      const double along = to_centroid.Dot(as_vec(axis));
      out.key("axis").begin_object().key("origin").point(apex).key("dir").direction(axis).end_object();
      out.key("radius").number((to_centroid - as_vec(axis) * along).Magnitude());
      break;
    }
    case GeomAbs_Sphere: {
      const gp_Sphere sphere = adaptor.Sphere();
      out.key("axis").begin_object().key("origin").point(sphere.Position().Location()).key("dir").vec3(0, 0, 1).end_object();
      out.key("radius").number(sphere.Radius());
      break;
    }
    case GeomAbs_Torus: {
      const gp_Torus torus = adaptor.Torus();
      out.key("axis").begin_object().key("origin").point(torus.Position().Location());
      out.key("dir").direction(torus.Position().Direction()).end_object().key("radius").number(torus.MinorRadius());
      break;
    }
    default:
      break;
  }
  out.key("samples");
  write_interior_samples(out, face, adaptor, samples);
  // a tripped adaptive guard is never silent: the face says that its area came from the fixed rule
  const std::string note = query::guard_note(tripped);
  if (!note.empty()) out.key("note").string(note);
  out.end_object();
}

void write_point_normal(JsonWriter &out, const query::PointNormal &local) {
  out.begin_object().key("point").point(local.point).key("normal").direction(local.normal).end_object();
}

// Curvature sample at (u, v), signs relative to the outward normal (occtFaceSurface.ts surfaceSample).
void write_surface_sample(JsonWriter &out, const BRepAdaptor_Surface &adaptor, bool reversed, double u, double v) {
  BRepLProp_SLProps props(adaptor, u, v, 2, 1e-9);
  const gp_Pnt point = props.Value();
  const auto degenerate = [&](const gp_Vec &normal) {
    out.begin_object().key("u").number(u).key("v").number(v).key("point").point(point).key("normal").vector(normal);
    out.key("k1").number(0).key("k2").number(0).key("dir1").vec3(0, 0, 0).key("dir2").vec3(0, 0, 0);
    out.key("gaussian").number(0).key("mean").number(0).key("degenerate").boolean(true).end_object();
  };
  if (!props.IsNormalDefined() || !props.IsCurvatureDefined()) return degenerate(gp_Vec(0, 0, 0));
  const gp_Dir surface_normal = props.Normal();
  const gp_Dir normal = reversed ? surface_normal.Reversed() : surface_normal;
  const double k_max = props.MaxCurvature();
  const double k_min = props.MinCurvature();
  gp_Vec dir_max;
  gp_Vec dir_min;
  if (props.IsUmbilic()) {
    if (!props.IsTangentUDefined()) return degenerate(as_vec(normal));
    gp_Dir tangent;
    props.TangentU(tangent);
    dir_max = as_vec(tangent);
    dir_min = as_vec(normal).Crossed(dir_max);
  } else {
    gp_Dir max_direction;
    gp_Dir min_direction;
    props.CurvatureDirections(max_direction, min_direction);
    dir_max = as_vec(max_direction);
    dir_min = as_vec(min_direction);
  }
  const bool flip = kOccCurvatureSign * (reversed ? -1 : 1) < 0;
  const double k1 = flip ? -k_min : k_max;
  const double k2 = flip ? -k_max : k_min;
  out.begin_object().key("u").number(u).key("v").number(v).key("point").point(point).key("normal").direction(normal);
  out.key("k1").number(k1).key("k2").number(k2).key("dir1").vector(flip ? dir_min : dir_max).key("dir2").vector(flip ? dir_max : dir_min);
  out.key("gaussian").number(k1 * k2).key("mean").number((k1 + k2) / 2).key("degenerate").boolean(false).end_object();
}

struct EdgeUse {
  int edge;
  bool reversed;
};

// Wires of `face`, outer first, as edge uses in explorer order (occtFaceGraph.ts faceLoops).
std::vector<std::vector<EdgeUse>> face_loops(const TopoDS_Face &face, const TopTools_IndexedMapOfShape &edges) {
  const TopoDS_Wire outer = BRepTools::OuterWire(face);
  std::vector<std::vector<EdgeUse>> outer_loops;
  std::vector<std::vector<EdgeUse>> inner_loops;
  for (TopExp_Explorer wires(face, TopAbs_WIRE); wires.More(); wires.Next()) {
    std::vector<EdgeUse> uses;
    for (TopExp_Explorer explorer(wires.Current(), TopAbs_EDGE); explorer.More(); explorer.Next()) {
      const int edge = index_in(edges, explorer.Current());
      if (edge >= 0) uses.push_back({edge, query::is_reversed(explorer.Current())});
    }
    (wires.Current().IsSame(outer) ? outer_loops : inner_loops).push_back(uses);
  }
  outer_loops.insert(outer_loops.end(), inner_loops.begin(), inner_loops.end());
  return outer_loops;
}

// (u, v) of `point` (a point of `edge` at its parameter `at`) on `face`: read off the pcurve of the edge when it lies on the surface there (a projection with ShapeAnalysis_Surface builds a search net
// of the whole surface per call, 0.1 s on the B-spline faces of a corner star, BLD 13.46), else projected.
std::atomic<bool> g_projection_only{false};  // test hook (set_face_graph_projection): never read the pcurve

std::array<double, 2> uv_of_edge_point(const TopoDS_Edge &edge, const TopoDS_Face &face, const BRepAdaptor_Surface &adaptor, double at, const gp_Pnt &point) {
  double first = 0, last = 0;
  const Handle(Geom2d_Curve) pcurve = BRep_Tool::CurveOnSurface(edge, face, first, last);
  if (!g_projection_only.load() && !pcurve.IsNull() && at >= first && at <= last) {
    const gp_Pnt2d uv = pcurve->Value(at);
    const auto range = query::uv_range(adaptor);
    const double slack = 1e-9 * std::max({1.0, std::fabs(range[1] - range[0]), std::fabs(range[3] - range[2])});
    const bool inside = uv.X() >= range[0] - slack && uv.X() <= range[1] + slack && uv.Y() >= range[2] - slack && uv.Y() <= range[3] + slack;
    if (inside && adaptor.Value(uv.X(), uv.Y()).Distance(point) <= 1e-6 * std::max(1.0, point.XYZ().Modulus())) return {uv.X(), uv.Y()};
  }
  return query::uv_of_point(face, adaptor, point);
}

const char *convexity_at(const TopoDS_Edge &edge, const TopoDS_Face &face_a, const TopoDS_Face &face_b, bool reversed_in_a) {
  if (BRep_Tool::Degenerated(edge)) return "unknown";
  const BRepAdaptor_Curve curve(edge);
  gp_Pnt mid;
  gp_Vec derivative;
  const double at = (curve.FirstParameter() + curve.LastParameter()) / 2;
  curve.D1(at, mid, derivative);
  const double length = derivative.Magnitude();
  if (!(length > 0)) return "unknown";
  const gp_Vec tangent = derivative * (1 / length);
  std::optional<gp_Vec> normals[2];
  const TopoDS_Face *faces[2] = {&face_a, &face_b};
  for (int k = 0; k < 2; ++k) {
    const BRepAdaptor_Surface adaptor(*faces[k], Standard_True);
    const auto uv = uv_of_edge_point(edge, *faces[k], adaptor, at, mid);
    const auto local = query::point_and_normal(adaptor, query::is_reversed(*faces[k]), uv[0], uv[1]);
    if (!local) return "unknown";
    normals[k] = as_vec(local->normal);
  }
  const gp_Vec &n_a = *normals[0];
  const gp_Vec &n_b = *normals[1];
  if (n_a.Dot(n_b) > 0 && n_a.Crossed(n_b).Magnitude() < kSmoothAngle) return "smooth";
  const gp_Vec inward = n_a.Crossed(tangent * (reversed_in_a ? -1 : 1));
  const double side = inward.Dot(n_b);
  if (std::fabs(side) < 1e-9) return "unknown";
  return side < 0 ? "convex" : "concave";
}

}  // namespace

rust::String face_details_json(const Shape &shape, int32_t samples) {
  const TopTools_IndexedMapOfShape faces = distinct(shape.shape, TopAbs_FACE);
  const bool adaptive = adaptive_rule(shape);
  JsonWriter out;
  out.begin_array();
  for (int f = 1; f <= faces.Extent(); ++f) write_face_detail(out, shape, TopoDS::Face(faces(f)), f - 1, std::max(0, samples), adaptive);
  out.end_array();
  return text_of(out);
}

rust::String face_contains_json(const Shape &shape, int32_t face, rust::Slice<const double> point, double tolerance) {
  const auto target = face_at(shape.shape, face);
  if (!target || point.size() != 3) return rust::String("null");
  const auto nearest = query::nearest_on(*target, gp_Pnt(point[0], point[1], point[2]));
  if (!nearest) return rust::String("null");
  return rust::String(nearest->distance <= tolerance ? "true" : "false");
}

// The surface of a face as one B-spline over the face's parameter box: a B-spline face is cut to the box, an elementary surface (plane, cylinder, cone, sphere, torus, revolution, extrusion)
// becomes its exact rational B-spline. `reversed`: the face's normal is the opposite of S_u x S_v.
rust::String face_bspline_json(const Shape &shape, int32_t face) {
  const auto target = face_at(shape.shape, face);
  if (!target) return rust::String("null");
  const Handle(Geom_Surface) surface = BRep_Tool::Surface(*target);
  if (surface.IsNull()) return rust::String("null");
  const BRepAdaptor_Surface adaptor(*target, Standard_True);
  const auto [u_min, u_max, v_min, v_max] = query::uv_range(adaptor);
  Handle(Geom_BSplineSurface) bspline;
  try {
    bspline = GeomConvert::SurfaceToBSplineSurface(new Geom_RectangularTrimmedSurface(surface, u_min, u_max, v_min, v_max));
  } catch (const Standard_Failure &) {
    return rust::String("null");
  }
  if (bspline.IsNull()) return rust::String("null");
  // the clamped, non-periodic form: a consumer needs no wrap-around knots (a cylinder's seam is then a doubled pole line)
  if (bspline->IsUPeriodic()) bspline->SetUNotPeriodic();
  if (bspline->IsVPeriodic()) bspline->SetVNotPeriodic();
  JsonWriter out;
  out.begin_object().key("degreeU").integer(bspline->UDegree()).key("degreeV").integer(bspline->VDegree());
  out.key("poles").begin_array();
  for (int i = 1; i <= bspline->NbUPoles(); ++i) {
    out.begin_array();
    for (int j = 1; j <= bspline->NbVPoles(); ++j) out.point(bspline->Pole(i, j));
    out.end_array();
  }
  out.end_array();
  if (bspline->IsURational() || bspline->IsVRational()) {
    out.key("weights").begin_array();
    for (int i = 1; i <= bspline->NbUPoles(); ++i) {
      out.begin_array();
      for (int j = 1; j <= bspline->NbVPoles(); ++j) out.number(bspline->Weight(i, j));
      out.end_array();
    }
    out.end_array();
  }
  const auto knots = [&out](const char *key_knots, const char *key_mults, const TColStd_Array1OfReal &knot_values, const TColStd_Array1OfInteger &mults) {
    out.key(key_knots).begin_array();
    for (int k = knot_values.Lower(); k <= knot_values.Upper(); ++k) out.number(knot_values(k));
    out.end_array().key(key_mults).begin_array();
    for (int k = mults.Lower(); k <= mults.Upper(); ++k) out.integer(mults(k));
    out.end_array();
  };
  knots("knotsU", "multsU", bspline->UKnots(), bspline->UMultiplicities());
  knots("knotsV", "multsV", bspline->VKnots(), bspline->VMultiplicities());
  out.key("periodicU").boolean(bspline->IsUPeriodic()).key("periodicV").boolean(bspline->IsVPeriodic());
  out.key("reversed").boolean(query::is_reversed(*target)).end_object();
  return text_of(out);
}

rust::String face_geometry_json(const Shape &shape, int32_t face) {
  const auto target = face_at(shape.shape, face);
  if (!target) return rust::String("null");
  const BRepAdaptor_Surface adaptor(*target, Standard_True);
  const auto [u_min, u_max, v_min, v_max] = query::uv_range(adaptor);
  JsonWriter out;
  out.begin_object().key("surface");
  query::write_surface_params(out, adaptor);
  out.key("uvBounds").begin_array().begin_array().number(u_min).number(v_min).end_array();
  out.begin_array().number(u_max).number(v_max).end_array().end_array().end_object();
  return text_of(out);
}

rust::String project_on_face_json(const Shape &shape, int32_t face, rust::Slice<const double> points) {
  const auto target = face_at(shape.shape, face);
  if (!target) return rust::String("null");
  const BRepAdaptor_Surface adaptor(*target, Standard_True);
  JsonWriter out;
  out.begin_array();
  for (const gp_Pnt &point : points_of(points)) {
    const auto nearest = query::nearest_on(*target, point);
    if (!nearest) {
      out.null();
      continue;
    }
    const auto uv = query::uv_of_point(*target, adaptor, nearest->point);
    const auto local = query::point_and_normal(adaptor, query::is_reversed(*target), uv[0], uv[1]);
    if (!local) {
      out.null();
      continue;
    }
    out.begin_object().key("point").point(nearest->point).key("normal").direction(local->normal);
    out.key("uv").begin_array().number(uv[0]).number(uv[1]).end_array().key("distance").number(nearest->distance).end_object();
  }
  out.end_array();
  return text_of(out);
}

rust::String tessellate_face_json(const Shape &shape, int32_t face, double deflection) {
  const auto target = face_at(shape.shape, face);
  if (!target || !std::isfinite(deflection) || deflection <= 0) return rust::String("null");
  // a copy without geometry duplication: meshing in place would replace the triangulation other calls read
  BRepBuilderAPI_Copy copier(*target, Standard_False, Standard_False);
  const TopoDS_Face copy = TopoDS::Face(copier.Shape());
  BRepMesh_IncrementalMesh mesher(copy, deflection, Standard_False, kFaceAngularDeflection, Standard_False);
  TopLoc_Location location;
  const Handle(Poly_Triangulation) triangulation = BRep_Tool::Triangulation(copy, location);
  if (triangulation.IsNull() || !triangulation->HasUVNodes()) return rust::String("null");
  const gp_Trsf transform = location.Transformation();
  JsonWriter out;
  out.begin_object().key("positions").begin_array();
  for (int i = 1; i <= triangulation->NbNodes(); ++i) {
    const gp_Pnt node = triangulation->Node(i).Transformed(transform);
    out.number(node.X()).number(node.Y()).number(node.Z());
  }
  out.end_array().key("indices").begin_array();
  const bool reversed = query::is_reversed(copy);
  for (int i = 1; i <= triangulation->NbTriangles(); ++i) {
    int first = 0, second = 0, third = 0;
    triangulation->Triangle(i).Get(first, second, third);
    out.integer(first - 1).integer((reversed ? third : second) - 1).integer((reversed ? second : third) - 1);
  }
  out.end_array().key("uv").begin_array();
  for (int i = 1; i <= triangulation->NbNodes(); ++i) {
    const gp_Pnt2d uv = triangulation->UVNode(i);
    out.number(uv.X()).number(uv.Y());
  }
  out.end_array().end_object();
  return text_of(out);
}

rust::String evaluate_face_json(const Shape &shape, int32_t face, rust::Slice<const double> uv) {
  const auto target = face_at(shape.shape, face);
  if (!target) return rust::String("null");
  const BRepAdaptor_Surface adaptor(*target, Standard_True);
  JsonWriter out;
  out.begin_array();
  for (const auto &[u, v] : pairs_of(uv)) {
    const auto local = query::point_and_normal(adaptor, query::is_reversed(*target), u, v);
    if (!local) return rust::String("null");
    write_point_normal(out, *local);
  }
  out.end_array();
  return text_of(out);
}

rust::String face_samples_json(const Shape &shape, int32_t face, rust::Slice<const double> uv, int32_t nu, int32_t nv) {
  const auto target = face_at(shape.shape, face);
  if (!target) return rust::String("null");
  const BRepAdaptor_Surface adaptor(*target, Standard_True);
  std::vector<std::array<double, 2>> list;
  if (nu == 0 && nv == 0) {
    list = pairs_of(uv);
    if (list.size() > static_cast<size_t>(kMaxGridPoints)) return rust::String("null");
  } else {
    if (nu < 1 || nv < 1 || static_cast<long long>(nu) * nv > kMaxGridPoints) return rust::String("null");
    const auto range = query::uv_range(adaptor);
    if (!query::all_finite(range)) return rust::String("null");
    const auto [u_min, u_max, v_min, v_max] = range;
    for (int i = 0; i < nu; ++i)
      for (int j = 0; j < nv; ++j) list.push_back({u_min + ((u_max - u_min) * (i + 0.5)) / nu, v_min + ((v_max - v_min) * (j + 0.5)) / nv});
  }
  JsonWriter out;
  out.begin_array();
  for (const auto &[u, v] : list) write_surface_sample(out, adaptor, query::is_reversed(*target), u, v);
  out.end_array();
  return text_of(out);
}

rust::String face_graph_json(const Shape &shape) {
  const TopTools_IndexedMapOfShape face_map = distinct(shape.shape, TopAbs_FACE);
  const TopTools_IndexedMapOfShape edge_map = distinct(shape.shape, TopAbs_EDGE);
  std::vector<TopoDS_Face> faces;
  for (int f = 1; f <= face_map.Extent(); ++f) faces.push_back(TopoDS::Face(face_map(f)));
  std::vector<std::vector<std::vector<EdgeUse>>> uses;
  for (const TopoDS_Face &face : faces) uses.push_back(face_loops(face, edge_map));
  const bool adaptive = adaptive_rule(shape);
  double tripped = std::numeric_limits<double>::quiet_NaN();
  JsonWriter out;
  out.begin_object().key("faces").begin_array();
  for (size_t f = 0; f < faces.size(); ++f) {
    const BRepAdaptor_Surface adaptor(faces[f], Standard_True);
    out.begin_object().key("index").integer(static_cast<long long>(f)).key("surface");
    query::write_surface_params(out, adaptor);
    out.key("reversed").boolean(query::is_reversed(faces[f])).key("area").number(query::face_metric_of(shape, static_cast<int>(f), faces[f], adaptive, &tripped).area);
    out.key("loops").begin_array();
    for (const auto &loop : uses[f]) {
      std::vector<int> seen;
      for (const EdgeUse &use : loop)
        if (std::find(seen.begin(), seen.end(), use.edge) == seen.end()) seen.push_back(use.edge);
      out.begin_array();
      for (int edge : seen) out.integer(edge);
      out.end_array();
    }
    const auto [u_min, u_max, v_min, v_max] = query::uv_range(adaptor);
    out.end_array().key("uvBounds").begin_array().number(u_min).number(u_max).number(v_min).number(v_max).end_array().end_object();
  }
  out.end_array();
  std::vector<std::vector<std::pair<int, bool>>> edge_uses(static_cast<size_t>(edge_map.Extent()));
  for (size_t f = 0; f < faces.size(); ++f)
    for (const auto &loop : uses[f])
      for (const EdgeUse &use : loop) edge_uses[static_cast<size_t>(use.edge)].push_back({static_cast<int>(f), use.reversed});
  std::vector<std::vector<int>> edge_faces;
  for (const auto &list : edge_uses) {
    std::set<int> unique;
    for (const auto &use : list) unique.insert(use.first);
    edge_faces.emplace_back(unique.begin(), unique.end());
  }
  out.key("edgeFaces").begin_array();
  for (const auto &list : edge_faces) {
    out.begin_array();
    for (int face : list) out.integer(face);
    out.end_array();
  }
  out.end_array().key("edgeConvexity").begin_array();
  for (size_t e = 0; e < edge_faces.size(); ++e) {
    const auto &list = edge_faces[e];
    if (list.size() == 1 && edge_uses[e].size() > 1) {
      out.string("smooth");
      continue;
    }
    if (list.size() != 2) {
      out.string("unknown");
      continue;
    }
    bool reversed = false;
    for (const auto &use : edge_uses[e]) {
      if (use.first == list[0]) {
        reversed = use.second;
        break;
      }
    }
    const TopoDS_Edge edge = TopoDS::Edge(edge_map(static_cast<int>(e) + 1));
    out.string(convexity_at(edge, faces[static_cast<size_t>(list[0])], faces[static_cast<size_t>(list[1])], reversed));
  }
  out.end_array();
  const std::string note = query::guard_note(tripped);
  if (!note.empty()) out.key("note").string(note);
  out.end_object();
  return text_of(out);
}

void set_face_graph_projection(bool on) { g_projection_only.store(on); }

}  // namespace llull
