// Solids of the shells a sewing produced (make_sewn_solid): every shell is oriented by the sign of the volume it encloses, an outer shell
// (even nesting depth) becomes its own solid, a void shell (odd depth) is added reversed to the outer shell that immediately holds it.
#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

#include <TopoDS_Shape.hxx>

#include "rust/cxx.h"

namespace llull {

// One solid when the shells make one body, a compound of solids for several disjoint bodies, a null shape when `sewn` holds no shell.
TopoDS_Shape solids_of_shells(const TopoDS_Shape &sewn);

// The connected component of every triangle of `indices` (3 per triangle): triangles meet through vertices closer than `tolerance`. Two
// bodies that only overlap (two posts, one sliding into the other) share no vertex: sewing them apart keeps the edges they overlap along
// from being stitched into one shell.
std::vector<int> triangle_components(rust::Slice<const double> positions, rust::Slice<const uint32_t> indices, double tolerance);

}  // namespace llull
