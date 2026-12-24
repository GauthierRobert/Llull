// Narrow C++ facade over OCCT for the llull native kernel (RS-1). Rust sees only these coarse operations, never OCCT classes.
// Every function either returns a shape (null = OCC refused the input) or throws; the trycatch below turns any throw, including
// OCCT's Standard_Failure (not a std::exception), into a Rust Err instead of std::terminate.
#pragma once

#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <STEPControl_Writer.hxx>
#include <Standard_Failure.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Pnt.hxx>

#include "rust/cxx.h"

namespace rust {
namespace behavior {
template <typename Try, typename Fail>
static void trycatch(Try &&func, Fail &&fail) noexcept try {
  func();
} catch (const Standard_Failure &error) {
  std::string message = std::string(error.DynamicType()->Name()) + ": " +
                        (error.GetMessageString() != nullptr ? error.GetMessageString() : "");
  fail(message.c_str());
} catch (const std::exception &error) {
  fail(error.what());
} catch (...) {
  fail("unknown C++ exception");
}
}  // namespace behavior
}  // namespace rust

namespace llull {

struct MeshOut;
struct MassOut;
struct AnalysisOut;

class Shape {
 public:
  explicit Shape(TopoDS_Shape shape) : shape(std::move(shape)) {}
  TopoDS_Shape shape;
  // Persistent face names (SC-N1, naming.hxx), aligned with the distinct faces of `shape`; empty = unnamed.
  std::vector<std::string> names;
  // Built by a deformation (gtransform, warp): its B-spline faces are integrated with the adaptive rule (mass_properties), and so are the shapes
  // derived from it by placement, scaling, naming or a boolean.
  bool refined_mass = false;
  // What the builder of this shape reports about how it was made (a JSON object; blend builders: builder, measured gap, fallback, corner setbacks).
  std::string notes;
  // Per-face area and centre already integrated for this shape, by face number (query_support.hxx `face_metric_of`); filled by the read-only queries.
  struct FaceMetricEntry {
    TopoDS_Face face;
    bool refined;
    double area;
    gp_Pnt centroid;
    double worst;
  };
  mutable std::map<int, FaceMetricEntry> face_metrics;
  // The box of the shape (bounds_of), computed once: mass_properties, analyze, shape_bounds and bounding_diagonal all read it (a Shape is never edited after it is built).
  mutable std::optional<Bnd_Box> bounds_cache;
  // Volume integrals of this shape under the fixed rule (not for a refined shape), by piece: `topology` and `analyze` integrate the same solid (volume_props).
  struct VolumeEntry {
    TopoDS_Shape piece;
    bool only_closed;
    GProp_GProps props;
  };
  mutable std::vector<VolumeEntry> volumes;
};

class StepWriter {
 public:
  STEPControl_Writer writer;
};

// Volume / surface properties of `piece` (the shape or one solid of it) by the rule `shape` asks for: the default Gauss rule, and for a deformed
// shape the adaptive rule wherever the two differ (see mass_properties). `rel_error` (may be null) receives the adaptive estimate when it was used.
// `tripped` (may be null) is raised to the adaptive estimate when its error guard rejected the adaptive rule and the Gauss rule was used instead.
GProp_GProps volume_props(const Shape &shape, const TopoDS_Shape &piece, bool only_closed, double *rel_error, double *tripped = nullptr);
GProp_GProps surface_props(const Shape &shape, const TopoDS_Shape &piece, double *tripped = nullptr);

// Whether the per-face areas of `shape` use the adaptive rule: the same condition as its totals (a refined shape with a freeform face).
bool adaptive_rule(const Shape &shape);
// `shape.refined_mass`, for the test-only view in src/test_bridge.rs.
bool refined_mass_flag(const Shape &shape);
// Test-only hook: the number of threads the setback corner fills run on (0: the environment / hardware default, blend_corner.cxx).
void set_corner_threads(int32_t count);
int32_t last_corner_threads();
void set_corner_fault(int32_t corner);
void set_corner_spawn_limit(int32_t workers);
void set_corner_exact_patch(int32_t mode);
double last_corner_crease();
void set_corner_crease_gate(bool on);
void set_corner_c0_knots(bool on);
void set_corner_g2_star(bool on);
void set_corner_spoke_gate(double scale);
void set_corner_fan(int32_t mode);
// Test-only hook: the face graph projects the midpoint of an edge on each face instead of reading the pcurve (face_queries.cxx).
void set_face_graph_projection(bool on);
// Test-only hook (law_fillet.cxx): every arc length inversion of a radius law on an uneven edge after the first `after` fails (-1: off).
void set_law_inversion_fault(int32_t after);
void set_law_node_cap(int32_t nodes);
void set_corner_trim(bool on);
// Test-only hooks (features.cxx): the pole count from which a sealed shell of a solid with corner-star faces refuses, and the most poles of a star face seen by the last sealed shell.
void set_shell_star_pole_limit(int32_t limit);
void set_shell_fault(int32_t fault);
int32_t last_shell_star_poles();
// Test-only view of the mass rule by knot span (mass_spans.hxx): how many faces of the shape the area rule cuts into pieces.
int32_t span_cut_count(const Shape &shape);
// Test-only: the strip integrator (mass_patch.hxx) against BRepGProp's fixed rule on the whole shape, area (0) or volume (1): [faces taken, 10 numbers, 10 numbers]; empty when no face is taken.
rust::Vec<double> patch_properties_probe(const Shape &shape, int32_t mode);
rust::Vec<double> patch_synthetic_probe(int32_t kind, int32_t volume);
void set_patch_integrator(bool on);
void set_patch_order(int32_t order);
void set_patch_agreement(double tolerance);
void set_patch_sampling_cap(int32_t samples);
void set_patch_refuse_every(int32_t n);
// Test-only: [the area of synthetic face `kind` by the helper production uses (strips when taken, else BRepGProp), BRepGProp alone].
rust::Vec<double> patch_synthetic_helper_probe(int32_t kind);
int32_t last_patch_refusal();
double last_domain_gap();
// Test-only seams of the mixed corner guards (blend_corner.cxx): the oriented patch angle of face `face` (optionally reversed in a rebuilt shell) and the boundary angle against its neighbours (-1: not measured).
double oriented_angle_probe(const Shape &shape, int32_t face, bool reverse);
double oriented_angle_creased_probe(const Shape &shape, int32_t face, bool reverse, int32_t sharp_edge);
bool crease_fade_probe(rust::Slice<const double> angles, bool first_on_sharp, bool last_on_sharp);
double boundary_angle_probe(const Shape &shape, int32_t face, bool drop_one);

// Test-only probe of surface_bounds.hxx: [Bezier-patch box, AddOptimal box, dense sample box] of a synthetic many-patch B-spline face (cpp/surface_bounds_probe.cxx).
rust::Vec<double> spline_bounds_probe(int32_t kind);
// Test-only: shape_bounds and AddOptimal of a compound with a trimmed face whose rectangle box is contained (1) or not (0) in the others' box (cpp/surface_bounds_probe.cxx).
rust::Vec<double> trimmed_shape_bounds_probe(int32_t contained);

// Tight box of a raw shape (the box `shape_bounds` reads).
Bnd_Box tight_bounds(const TopoDS_Shape &shape);

void init_runtime();
rust::String occt_version();

std::unique_ptr<Shape> make_box(rust::Slice<const double> origin, rust::Slice<const double> size);
std::unique_ptr<Shape> make_cylinder(double radius, double height);
std::unique_ptr<Shape> make_sphere(double radius);
std::unique_ptr<Shape> make_cone(double base_radius, double top_radius, double height);
std::unique_ptr<Shape> make_torus(double ring_radius, double tube_radius);
std::unique_ptr<Shape> make_prism(rust::Slice<const double> polygon, rust::Slice<const double> direction);
std::unique_ptr<Shape> make_revolution(rust::Slice<const double> polygon, rust::Slice<const double> axis, double angle);
std::unique_ptr<Shape> make_sewn_solid(rust::Slice<const double> positions, rust::Slice<const uint32_t> indices);

std::unique_ptr<Shape> placed(const Shape &shape, rust::Slice<const double> rotation, rust::Slice<const double> position,
                              rust::Slice<const double> anchor_shift);
std::unique_ptr<Shape> scaled(const Shape &shape, double factor);
// General affine map p -> M p + t (matrix: 9 numbers by rows, translation: 3) via BRepBuilderAPI_GTransform (01 DEF); null when the map is singular.
std::unique_ptr<Shape> gtransformed(const Shape &shape, rust::Slice<const double> matrix, rust::Slice<const double> translation);
std::unique_ptr<Shape> boolean_op(const Shape &a, const Shape &b, int32_t operation, bool unify);
// `boolean_op`; `check` false (a dry run for a ghost) takes the merged result without the BRepCheck.
std::unique_ptr<Shape> checked_boolean(const Shape &a, const Shape &b, int32_t operation, bool unify, bool check);

// Tools of one multi-tool boolean (ASC TR-ASC-03): borrowed shapes, valid for the call; `note` is the fallback reason after boolean_many.
class ToolList {
 public:
  std::vector<const Shape *> items;
  mutable std::string note;
};
std::unique_ptr<ToolList> new_tool_list();
void tool_list_push(ToolList &list, const Shape &shape);
// One General Fuse (operation 0) or Cut (1) of `a` with every tool (boolean_many.cxx); null with `tools.note` set when the result is invalid.
std::unique_ptr<Shape> boolean_many(const Shape &a, const ToolList &tools, int32_t operation, bool unify);
// Test-only hook: the next boolean_many results count as invalid (the fallback path).
void set_many_fault(bool on);
rust::String tool_list_note(const ToolList &list);
// Deadline (milliseconds from now; 0 = none) and cancel of the running request (progress.cxx).
void set_deadline_ms(double milliseconds);
void clear_deadline();
void request_cancel(int64_t id);
void set_request_id(int64_t id);
// Batch pair check (ASC D7, cpp/check_pairs.cxx): `pairs` = (a, b) indices into `shapes`, `volumes` = the two solid volumes of each pair, `tolerances` =
// [clearance, eps_touch, volume_relative, containment_ratio]; JSON array, one entry per pair: null (cannot tell) or { kind, distance, volume, penetration, pointA, pointB }.
// `threads` <= 0 = the hardware default (at most 8); a deadline / cancel raises KRN_TIMEOUT.
rust::String check_pairs_json(const ToolList &shapes, rust::Slice<const int32_t> pairs, rust::Slice<const double> volumes,
                              rust::Slice<const double> tolerances, int32_t threads, bool proximity);
// The same shape with every face name prefixed "<prefix>:" (a leaf entity id).
std::unique_ptr<Shape> prefixed(const Shape &shape, rust::Str prefix);

MeshOut tessellate(const Shape &shape, double linear_deflection, double angular_deflection);
double bounding_diagonal(const Shape &shape);
// Tight box (BRepBndLib::AddOptimal, no enlargement) as [xmin, ymin, zmin, xmax, ymax, zmax]; empty for an empty or unbounded shape.
rust::Vec<double> shape_bounds(const Shape &shape);
MassOut mass_properties(const Shape &shape);
AnalysisOut analyze(const Shape &shape);

std::unique_ptr<StepWriter> new_step_writer();
bool step_add(StepWriter &writer, const Shape &shape);
rust::String step_finish(StepWriter &writer);

}  // namespace llull
