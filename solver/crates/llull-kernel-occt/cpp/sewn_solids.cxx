// Outer / void classification of sewn shells (see sewn_solids.hxx). One mesh entity can hold many disjoint closed bodies (a railing's 38
// posts) and hollow ones (a vessel with its cavity): putting every shell into one solid would let a wrongly oriented shell subtract its
// volume and fail BRepCheck.
#include "llull-kernel-occt/cpp/sewn_solids.hxx"

#include <algorithm>
#include <array>
#include <cmath>
#include <numeric>
#include <unordered_map>
#include <vector>

#include <BRepBndLib.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <BRepGProp.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <TopAbs_State.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>

namespace llull {

namespace {

struct Piece {
  TopoDS_Shell shell;  // oriented: encloses a positive volume on its own
  TopoDS_Solid alone;  // the shell as a solid, for point classification
  double volume = 0;   // |enclosed volume|
  Bnd_Box box;
  int depth = 0;
  int parent = -1;  // the smallest shell holding this one
};

TopoDS_Solid solid_of(const TopoDS_Shell &shell) {
  TopoDS_Solid solid;
  BRep_Builder builder;
  builder.MakeSolid(solid);
  builder.Add(solid, shell);
  return solid;
}

double signed_volume(const TopoDS_Shape &shape) {
  GProp_GProps props;
  BRepGProp::VolumeProperties(shape, props);
  return props.Mass();
}

// Whether `inner` lies inside `outer`: its first vertex that is not on `outer`'s boundary decides (disjoint shells never cross).
bool inside(const Piece &outer, const Piece &inner) {
  if (outer.box.IsOut(inner.box)) return false;
  const double tolerance = 1e-7;
  for (TopExp_Explorer vertices(inner.shell, TopAbs_VERTEX); vertices.More(); vertices.Next()) {
    BRepClass3d_SolidClassifier classifier(outer.alone, BRep_Tool::Pnt(TopoDS::Vertex(vertices.Current())), tolerance);
    const TopAbs_State state = classifier.State();
    if (state == TopAbs_IN) return true;
    if (state == TopAbs_OUT) return false;
  }
  return false;
}

int root_of(std::vector<int> &parent, int at) {
  while (parent[static_cast<size_t>(at)] != at) {
    parent[static_cast<size_t>(at)] = parent[static_cast<size_t>(parent[static_cast<size_t>(at)])];
    at = parent[static_cast<size_t>(at)];
  }
  return at;
}

void join(std::vector<int> &parent, int a, int b) {
  const int ra = root_of(parent, a), rb = root_of(parent, b);
  if (ra != rb) parent[static_cast<size_t>(std::max(ra, rb))] = std::min(ra, rb);
}

struct CellHash {
  size_t operator()(const std::array<int64_t, 3> &cell) const {
    return static_cast<size_t>(cell[0] * 73856093) ^ static_cast<size_t>(cell[1] * 19349663) ^ static_cast<size_t>(cell[2] * 83492791);
  }
};

}  // namespace

std::vector<int> triangle_components(rust::Slice<const double> positions, rust::Slice<const uint32_t> indices, double tolerance) {
  const size_t vertices = positions.size() / 3;
  std::vector<int> parent(vertices);
  std::iota(parent.begin(), parent.end(), 0);
  // vertices closer than `tolerance` are one point: a grid of cells `tolerance` wide, each vertex compared with its 27 neighbour cells
  std::unordered_map<std::array<int64_t, 3>, std::vector<int>, CellHash> grid;
  const auto cell_of = [&](size_t vertex) {
    std::array<int64_t, 3> cell{};
    for (int axis = 0; axis < 3; ++axis) cell[static_cast<size_t>(axis)] = static_cast<int64_t>(std::floor(positions[vertex * 3 + axis] / tolerance));
    return cell;
  };
  for (size_t vertex = 0; vertex < vertices; ++vertex) {
    const std::array<int64_t, 3> cell = cell_of(vertex);
    for (int64_t dx = -1; dx <= 1; ++dx)
      for (int64_t dy = -1; dy <= 1; ++dy)
        for (int64_t dz = -1; dz <= 1; ++dz) {
          const auto found = grid.find({cell[0] + dx, cell[1] + dy, cell[2] + dz});
          if (found == grid.end()) continue;
          for (const int other : found->second) {
            double gap = 0;
            for (int axis = 0; axis < 3; ++axis)
              gap = std::max(gap, std::abs(positions[vertex * 3 + axis] - positions[static_cast<size_t>(other) * 3 + axis]));
            if (gap <= tolerance) join(parent, static_cast<int>(vertex), other);
          }
        }
    grid[cell].push_back(static_cast<int>(vertex));
  }
  for (size_t t = 0; t + 2 < indices.size(); t += 3) {
    if (indices[t] >= vertices || indices[t + 1] >= vertices || indices[t + 2] >= vertices) continue;
    join(parent, static_cast<int>(indices[t]), static_cast<int>(indices[t + 1]));
    join(parent, static_cast<int>(indices[t]), static_cast<int>(indices[t + 2]));
  }
  std::vector<int> component(indices.size() / 3, -1);
  std::unordered_map<int, int> number;
  for (size_t t = 0; t < component.size(); ++t) {
    if (indices[t * 3] >= vertices) continue;
    const int root = root_of(parent, static_cast<int>(indices[t * 3]));
    const auto inserted = number.emplace(root, static_cast<int>(number.size()));
    component[t] = inserted.first->second;
  }
  return component;
}

TopoDS_Shape solids_of_shells(const TopoDS_Shape &sewn) {
  std::vector<Piece> pieces;
  for (TopExp_Explorer explorer(sewn, TopAbs_SHELL); explorer.More(); explorer.Next()) {
    Piece piece;
    piece.shell = TopoDS::Shell(explorer.Current());
    const double volume = signed_volume(solid_of(piece.shell));
    if (volume < 0) piece.shell.Reverse();
    piece.alone = solid_of(piece.shell);
    piece.volume = std::abs(volume);
    BRepBndLib::Add(piece.shell, piece.box);
    pieces.push_back(piece);
  }
  if (pieces.empty()) return TopoDS_Shape();
  // largest first: a shell can only lie inside a larger one; its parent is the smallest larger shell that holds it
  std::vector<size_t> order(pieces.size());
  std::iota(order.begin(), order.end(), 0);
  std::stable_sort(order.begin(), order.end(), [&](size_t a, size_t b) { return pieces[a].volume > pieces[b].volume; });
  for (size_t i = 0; i < order.size(); ++i) {
    Piece &piece = pieces[order[i]];
    for (size_t j = 0; j < i; ++j) {
      const Piece &holder = pieces[order[j]];
      if (!inside(holder, piece)) continue;
      ++piece.depth;
      if (piece.parent < 0 || holder.volume < pieces[static_cast<size_t>(piece.parent)].volume) piece.parent = static_cast<int>(order[j]);
    }
  }
  BRep_Builder builder;
  std::vector<TopoDS_Solid> solids;
  std::vector<int> solid_of_piece(pieces.size(), -1);
  for (size_t index : order) {
    const Piece &piece = pieces[index];
    if (piece.depth % 2 != 0) continue;
    TopoDS_Solid solid;
    builder.MakeSolid(solid);
    builder.Add(solid, piece.shell);
    solid_of_piece[index] = static_cast<int>(solids.size());
    solids.push_back(solid);
  }
  for (size_t index : order) {
    const Piece &piece = pieces[index];
    if (piece.depth % 2 == 0) continue;
    // a void: its parent is the outer shell one level up
    const int owner = piece.parent < 0 ? -1 : solid_of_piece[static_cast<size_t>(piece.parent)];
    if (owner < 0) continue;
    builder.Add(solids[static_cast<size_t>(owner)], TopoDS::Shell(piece.shell.Reversed()));
  }
  if (solids.size() == 1) return solids.front();
  TopoDS_Compound compound;
  builder.MakeCompound(compound);
  for (const TopoDS_Solid &solid : solids) builder.Add(compound, solid);
  return compound;
}

}  // namespace llull
