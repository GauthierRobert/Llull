// Batch pair check (ASC D7, TECHNICAL_SPEC 13.6): the narrow phase of `check_assembly` for many candidate pairs in ONE call, on a bounded thread pool.
// Per pair, in this order: the boxes (apart by more than clearance + epsTouch: clear), BRepExtrema_ShapeProximity on the part meshes (no sub-shapes within
// the threshold plus twice both mesh deflections: clear; skipped when one box lies in the other, since containment has no surface contact, and when a
// part has no complete mesh), BRepExtrema_DistShapeShape (the exact distance, closest points and the "one inside the other" flag, as `distance` answers), and for
// a pair that touches or has one part inside the other the common volume (BRepAlgoAPI_Common, then `analyze`) and a penetration depth estimate, exactly as the
// TypeScript `classifyPair` / `overlapOf` read them. The classes are those of `classifyPair`; the caller keeps the tolerances.
// @invariant the answer of a pair depends only on the pair: every shape the workers read is frozen (a deep copy made before they start) and a Common runs on a
//   private deep copy, so the output is bit-identical for every thread count and every order of execution
// @invariant a deadline / cancel (progress.hxx) is polled by every worker (own indicator, handed to Common and the extrema search) and between pairs: a pair not
//   finished answers `pending`, the finished ones keep their answers (the host caches them and marks only the pending ones not run)
// @failure a pair whose OCCT call throws or whose shape cannot be frozen answers null; the batch goes on
#include <algorithm>
#include <atomic>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <thread>

#include <BRepAlgoAPI_Common.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepExtrema_ShapeProximity.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <Poly_Triangulation.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>

#include "llull-kernel-occt/cpp/facade.hxx"
#include "llull-kernel-occt/cpp/json_writer.hxx"
#include "llull-kernel-occt/cpp/progress.hxx"
#include "llull-kernel-occt/cpp/queries.hxx"
#include "llull-kernel-occt/src/lib.rs.h"

namespace llull {

namespace {

constexpr double kZeroDistance = 1e-12;
constexpr int kMaxThreads = 8;
constexpr double kMeshDeflectionOfDiagonal = 5e-3;

struct Frozen {
  bool usable = false;
  TopoDS_Shape shape;
  Bnd_Box box;
  bool refined = false;
  // The mesh the proximity test reads: complete (every face has a triangulation) and its largest deflection.
  bool meshed = false;
  double deflection = 0.0;
};

struct Tolerances {
  double clearance;
  double eps_touch;
  double volume_relative;
  double containment_ratio;
};

enum class Kind { Pending, Unknown, Clear, Touch, Clearance, Hard, Containment };

struct Outcome {
  Kind kind = Kind::Pending;
  double distance = 0.0;
  double volume = 0.0;
  double penetration = 0.0;
  gp_Pnt point_a;
  gp_Pnt point_b;
};

// The mesh the proximity test reads: the display mesh the shape already carries (the host tessellated every part before it checks pairs), else a coarse one
// built on the frozen copy only, so the caller's shape is not touched. `deflection` = the largest deflection of the faces' meshes.
bool read_mesh(Frozen &frozen) {
  double deflection = 0.0;
  bool complete = false;
  for (TopExp_Explorer faces(frozen.shape, TopAbs_FACE); faces.More(); faces.Next()) {
    TopLoc_Location location;
    const Handle(Poly_Triangulation) &mesh = BRep_Tool::Triangulation(TopoDS::Face(faces.Current()), location);
    if (mesh.IsNull()) return false;
    deflection = std::max(deflection, mesh->Deflection());
    complete = true;
  }
  frozen.meshed = complete;
  frozen.deflection = deflection;
  return complete;
}

void mesh_frozen(Frozen &frozen) {
  if (frozen.box.IsVoid() || frozen.box.IsOpen() || read_mesh(frozen)) return;
  const double diagonal = frozen.box.CornerMin().Distance(frozen.box.CornerMax());
  BRepMesh_IncrementalMesh mesher(frozen.shape, std::max(kMeshDeflectionOfDiagonal * diagonal, 1e-9), Standard_False, 0.5, Standard_False);
  read_mesh(frozen);
}

Frozen freeze(const Shape &source, bool proximity) {
  Frozen frozen;
  try {
    BRepBuilderAPI_Copy copy(source.shape, Standard_True, Standard_True);
    frozen.shape = copy.Shape();
    frozen.box = tight_bounds(frozen.shape);
    frozen.refined = source.refined_mass;
    frozen.usable = !frozen.shape.IsNull();
    if (frozen.usable && proximity) mesh_frozen(frozen);
  } catch (...) {
    frozen.usable = false;
  }
  return frozen;
}

bool within(const Bnd_Box &inner, const Bnd_Box &outer, double slack) {
  double i0, i1, i2, i3, i4, i5, o0, o1, o2, o3, o4, o5;
  inner.Get(i0, i1, i2, i3, i4, i5);
  outer.Get(o0, o1, o2, o3, o4, o5);
  return i0 >= o0 - slack && i1 >= o1 - slack && i2 >= o2 - slack && i3 <= o3 + slack && i4 <= o4 + slack && i5 <= o5 + slack;
}

// No sub-shape of one mesh within `reach` of the other: the shapes are further apart than the threshold the reach was grown from.
bool meshes_apart(const Frozen &a, const Frozen &b, double reach) {
  BRepExtrema_ShapeProximity proximity(reach);
  proximity.LoadShape1(a.shape);
  proximity.LoadShape2(b.shape);
  proximity.Perform();
  return proximity.IsDone() && proximity.OverlapSubShapes1().IsEmpty();
}

struct Overlap {
  bool found = false;
  double volume = 0.0;
  double depth = 0.0;
};

// `overlapOf` of the TypeScript path: the common volume of the pair and the smallest of volume / (the other two extents of its box).
Overlap common_of(const Frozen &a, const Frozen &b, OpProgress &progress) {
  Overlap out;
  BRepBuilderAPI_Copy copy_a(a.shape, Standard_True, Standard_False);
  BRepBuilderAPI_Copy copy_b(b.shape, Standard_True, Standard_False);
  TopTools_ListOfShape arguments, tools;
  arguments.Append(copy_a.Shape());
  tools.Append(copy_b.Shape());
  BRepAlgoAPI_Common builder;
  builder.SetArguments(arguments);
  builder.SetTools(tools);
  builder.Build(progress.Start());
  if (progress.broke() || !builder.IsDone() || builder.Shape().IsNull()) return out;
  Shape made(builder.Shape());
  made.refined_mass = a.refined || b.refined;
  const AnalysisOut analysis = analyze(made);
  if (!analysis.valid) return out;
  double volume = 0.0;
  double lo[3] = {std::numeric_limits<double>::infinity(), std::numeric_limits<double>::infinity(), std::numeric_limits<double>::infinity()};
  double hi[3] = {-lo[0], -lo[1], -lo[2]};
  for (size_t at = 0; at + 8 <= analysis.lumps.size(); at += 8) {
    volume += analysis.lumps[at];
    for (int k = 0; k < 3; ++k) {
      lo[k] = std::min(lo[k], analysis.lumps[at + 2 + k]);
      hi[k] = std::max(hi[k], analysis.lumps[at + 5 + k]);
    }
  }
  double extent[3];
  for (int k = 0; k < 3; ++k) extent[k] = std::max(hi[k] - lo[k], 0.0);
  double depth = std::numeric_limits<double>::infinity();
  for (int k = 0; k < 3; ++k) {
    const double cross = extent[(k + 1) % 3] * extent[(k + 2) % 3];
    depth = std::min(depth, cross > 0 ? volume / cross : std::numeric_limits<double>::infinity());
  }
  out.found = true;
  out.volume = volume;
  out.depth = depth;
  return out;
}

Outcome unknown() {
  Outcome out;
  out.kind = Kind::Unknown;
  return out;
}

Outcome classify(const Frozen &a, const Frozen &b, double volume_a, double volume_b, const Tolerances &tol, bool proximity, OpProgress &progress) {
  const double threshold = tol.clearance + tol.eps_touch;
  Outcome out;
  if (a.box.Distance(b.box) > threshold) {
    out.kind = Kind::Clear;
    return out;
  }
  if (proximity && a.meshed && b.meshed) {
    const double reach = 2.0 * (a.deflection + b.deflection);
    const double slack = threshold + reach;
    // a part nested in the other has no surface within reach: the box test is a quick exemption, the exact test (the box of a curved part is only as tight as its poles) decides
    if (!within(a.box, b.box, slack) && !within(b.box, a.box, slack) && meshes_apart(a, b, threshold + reach) && !shapes_nested(a.shape, b.shape)) {
      out.kind = Kind::Clear;
      return out;
    }
  }
  ShapeExtrema found;
  if (!shape_extrema(a.shape, b.shape, found, progress.Start())) return progress.broke() ? Outcome() : unknown();
  if (progress.broke()) return Outcome();
  out.point_a = found.point_a;
  out.point_b = found.point_b;
  if (found.inside || found.distance <= kZeroDistance) {
    const Overlap overlap = common_of(a, b, progress);
    if (progress.broke()) return Outcome();
    if (!overlap.found) return unknown();
    const double smaller = std::min(volume_a, volume_b);
    out.volume = overlap.volume;
    if (overlap.volume >= tol.containment_ratio * smaller) {
      out.kind = Kind::Containment;
    } else if (overlap.volume > tol.volume_relative * smaller) {
      out.kind = Kind::Hard;
      out.penetration = overlap.depth;
    } else {
      out.kind = Kind::Touch;
      out.volume = 0.0;
    }
    return out;
  }
  out.distance = found.distance;
  if (found.distance <= tol.eps_touch) out.kind = Kind::Touch;
  else if (found.distance < tol.clearance) out.kind = Kind::Clearance;
  else out.kind = Kind::Clear;
  return out;
}

const char *name_of(Kind kind) {
  switch (kind) {
    case Kind::Clear: return "clear";
    case Kind::Touch: return "touch";
    case Kind::Clearance: return "clearance";
    case Kind::Hard: return "hard";
    case Kind::Containment: return "containment";
    case Kind::Pending: return "pending";
    case Kind::Unknown: break;
  }
  return "";
}

void write_outcome(JsonWriter &out, const Outcome &outcome) {
  if (outcome.kind == Kind::Unknown) {
    out.null();
    return;
  }
  out.begin_object().key("kind").string(name_of(outcome.kind));
  if (outcome.kind != Kind::Clear) {
    out.key("distance").number(outcome.distance).key("volume").number(outcome.volume).key("penetration").number(outcome.penetration);
    out.key("pointA").point(outcome.point_a).key("pointB").point(outcome.point_b);
  }
  out.end_object();
}

}  // namespace

rust::String check_pairs_json(const ToolList &shapes, rust::Slice<const int32_t> pairs, rust::Slice<const double> volumes,
                              rust::Slice<const double> tolerances, int32_t threads, bool proximity) {
  if (pairs.size() % 2 != 0 || volumes.size() != pairs.size() || tolerances.size() != 4)
    throw std::invalid_argument("check_pairs: pairs and volumes are 2 numbers per pair, tolerances 4 numbers");
  const size_t count = pairs.size() / 2;
  const size_t hardware = std::max(1u, std::thread::hardware_concurrency());
  const size_t wanted = threads > 0 ? static_cast<size_t>(threads) : std::min<size_t>(hardware, kMaxThreads);
  const size_t workers = std::max<size_t>(1, std::min({wanted, static_cast<size_t>(kMaxThreads * 8), count}));
  // One indicator per worker, made here: the deadline belongs to the request thread (progress.cxx).
  std::vector<Handle(OpProgress)> indicators;
  for (size_t k = 0; k <= workers; ++k) indicators.push_back(new OpProgress);
  OpProgress &own = *indicators[workers];
  std::vector<Frozen> frozen;
  frozen.reserve(shapes.items.size());
  for (const Shape *shape : shapes.items) {
    if (own.expired()) {
      frozen.emplace_back();
      continue;
    }
    frozen.push_back(freeze(*shape, proximity));
  }
  const Tolerances tol{tolerances[0], tolerances[1], tolerances[2], tolerances[3]};
  std::vector<Outcome> outcomes(count);
  std::atomic<size_t> next{0};
  const auto work = [&](size_t index) {
    OpProgress &progress = *indicators[index];
    for (;;) {
      const size_t at = next.fetch_add(1);
      if (at >= count || progress.expired()) return;
      const int32_t first = pairs[2 * at];
      const int32_t second = pairs[2 * at + 1];
      const size_t limit = frozen.size();
      const bool named = first >= 0 && second >= 0 && static_cast<size_t>(first) < limit && static_cast<size_t>(second) < limit;
      if (!named || first == second) {
        outcomes[at] = unknown();
      } else if (frozen[first].usable && frozen[second].usable) {
        try {
          outcomes[at] = classify(frozen[first], frozen[second], volumes[2 * at], volumes[2 * at + 1], tol, proximity, progress);
        } catch (...) {
          outcomes[at] = progress.broke() ? Outcome() : unknown();
        }
      } else if (!progress.expired()) {
        outcomes[at] = unknown();
      }
    }
  };
  std::vector<std::thread> pool;
  pool.reserve(workers);
  try {
    for (size_t k = 1; k < workers; ++k) pool.emplace_back(work, k);
  } catch (...) {
    // no thread or memory for another worker: the ones running finish the batch
  }
  work(0);
  for (std::thread &worker : pool) worker.join();
  JsonWriter out;
  out.begin_array();
  for (const Outcome &outcome : outcomes) write_outcome(out, outcome);
  out.end_array();
  return rust::String(out.text());
}

}  // namespace llull
