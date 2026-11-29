//! What a reduced tile is measured against: one closest-point tree over the whole (welded) input, and the input's connected components
//! (triangles sharing a vertex). `measure` gives a tile's colours (each tile triangle takes the colour of the input triangle nearest its
//! centroid) and its two-sided geometric error, the largest of three terms:
//!
//! - tile to input: the distance to the input of every tile triangle centroid and of the tile vertices (strided down to
//!   [`MAX_SAMPLES`]);
//! - input to tile: the distance to the tile of the input triangles under it, sampled at their corners and centroids (strided down to
//!   [`MAX_SAMPLES`]);
//! - vanished parts: a component under the tile that no tile sample lands nearest to (dropped, e.g. a small part vertex clustering
//!   merged into a cell of a bigger one) counts its size, the diagonal of the box of its triangles under the tile, which the sampled
//!   input-to-tile distance misses when the part lies close to other surface or between the strided samples.
//!
//! So the error is a sampled symmetric Hausdorff distance, raised for geometry that vanished. Deterministic (evenly strided samples, no
//! random sampling; maxima do not depend on the order) and bounded: at most `2 * MAX_SAMPLES` queries plus one per tile triangle, a
//! closest-point tree over the tile, and one pass over the input triangles under the tile.

use crate::simplify::TileMesh;
use llull_meshops::surface::SurfaceIndex;
use rayon::prelude::*;
use std::collections::HashMap;

/// Most sample points measured per tile and direction (the tile triangle centroids are all measured: they also carry the colours).
pub const MAX_SAMPLES: usize = 32_768;

fn centroid(positions: &[f64], t: &[u32]) -> [f64; 3] {
    let at = |k: usize, axis: usize| positions[t[k] as usize * 3 + axis];
    [(at(0, 0) + at(1, 0) + at(2, 0)) / 3.0, (at(0, 1) + at(1, 1) + at(2, 1)) / 3.0, (at(0, 2) + at(1, 2) + at(2, 2)) / 3.0]
}

/// `count` candidates evenly strided down to at most [`MAX_SAMPLES`] (all of them when they fit).
fn strided(count: usize) -> impl IndexedParallelIterator<Item = usize> {
    let stride = count as f64 / MAX_SAMPLES as f64;
    let thinned = count > MAX_SAMPLES;
    (0..count.min(MAX_SAMPLES)).into_par_iter().map(move |i| if thinned { (i as f64 * stride).floor() as usize } else { i })
}

fn find(parent: &mut [u32], mut v: u32) -> u32 {
    while parent[v as usize] != v {
        parent[v as usize] = parent[parent[v as usize] as usize];
        v = parent[v as usize];
    }
    v
}

/// The component of every triangle (union-find over shared vertices), numbered in order of first appearance.
fn components(vertex_count: usize, triangles: &[u32]) -> Vec<u32> {
    let mut parent: Vec<u32> = (0..vertex_count as u32).collect();
    for t in triangles.chunks_exact(3) {
        for &v in &t[1..] {
            let (a, b) = (find(&mut parent, t[0]), find(&mut parent, v));
            if a != b {
                parent[a.max(b) as usize] = a.min(b);
            }
        }
    }
    let mut label = vec![u32::MAX; vertex_count];
    let mut next = 0;
    triangles
        .chunks_exact(3)
        .map(|t| {
            let slot = &mut label[find(&mut parent, t[0]) as usize];
            if *slot == u32::MAX {
                *slot = next;
                next += 1;
            }
            *slot
        })
        .collect()
}

/// A measured tile: one colour per triangle and the two-sided geometric error.
pub struct Measured {
    pub colors: Vec<u32>,
    pub error: f64,
}

/// The input surface the tiles are measured against.
pub struct Reference<'a> {
    index: SurfaceIndex,
    positions: &'a [f64],
    triangles: &'a [u32],
    colors: &'a [u32],
    component: Vec<u32>,
}

impl<'a> Reference<'a> {
    pub fn new(positions: &'a [f64], triangles: &'a [u32], colors: &'a [u32]) -> Self {
        let component = components(positions.len() / 3, triangles);
        Self { index: SurfaceIndex::new(positions, triangles), positions, triangles, colors, component }
    }

    fn corner(&self, t: u32, k: usize) -> [f64; 3] {
        let v = self.triangles[t as usize * 3 + k] as usize * 3;
        [self.positions[v], self.positions[v + 1], self.positions[v + 2]]
    }

    /// Input to tile: the largest distance from a sample of the input triangles `under` (corners, then centroid) to `tile` (0 for a tile
    /// without triangles: all of it vanished, which the vanished term counts).
    fn input_to_tile(&self, tile: &TileMesh, under: &[u32]) -> f64 {
        if tile.triangles.is_empty() {
            return 0.0;
        }
        let index = SurfaceIndex::new(&tile.positions, &tile.triangles);
        strided(under.len() * 4)
            .map(|k| {
                let t = under[k / 4];
                let point = match k % 4 {
                    3 => centroid(self.positions, &self.triangles[t as usize * 3..t as usize * 3 + 3]),
                    corner => self.corner(t, corner),
                };
                index.closest_distance(point)
            })
            .reduce(|| 0.0, f64::max)
    }

    /// The largest box diagonal of a component's triangles in `under` for the components not in `covered` (sorted).
    fn vanished(&self, under: &[u32], covered: &[u32]) -> f64 {
        let mut boxes: HashMap<u32, [f64; 6]> = HashMap::new();
        for &t in under {
            let c = self.component[t as usize];
            if covered.binary_search(&c).is_ok() {
                continue;
            }
            let empty = [f64::INFINITY, f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
            let b = boxes.entry(c).or_insert(empty);
            for k in 0..3 {
                let p = self.corner(t, k);
                for axis in 0..3 {
                    b[axis] = b[axis].min(p[axis]);
                    b[axis + 3] = b[axis + 3].max(p[axis]);
                }
            }
        }
        boxes.values().map(|b| ((b[3] - b[0]).powi(2) + (b[4] - b[1]).powi(2) + (b[5] - b[2]).powi(2)).sqrt()).fold(0.0, f64::max)
    }

    /// The colours and the two-sided error of `tile`, the reduction of the input triangles `under` it.
    pub fn measure(&self, tile: &TileMesh, under: &[u32]) -> Measured {
        let hit = |p: [f64; 3]| {
            let hit = self.index.closest(p);
            (hit.distance, usize::try_from(hit.face).ok())
        };
        let centroid_hits: Vec<(f64, Option<usize>)> =
            tile.triangles.par_chunks_exact(3).map(|t| hit(centroid(&tile.positions, t))).collect();
        let p = &tile.positions;
        let vertex_hits: Vec<(f64, Option<usize>)> = strided(p.len() / 3).map(|v| hit([p[v * 3], p[v * 3 + 1], p[v * 3 + 2]])).collect();
        let colors =
            centroid_hits.iter().map(|(_, face)| face.and_then(|face| self.colors.get(face).copied()).unwrap_or(0x808080)).collect();
        let hits = || centroid_hits.iter().chain(&vertex_hits);
        let tile_to_input = hits().map(|(distance, _)| *distance).fold(0.0, f64::max);
        let mut covered: Vec<u32> = hits().filter_map(|(_, face)| face.map(|face| self.component[face])).collect();
        covered.sort_unstable();
        covered.dedup();
        let error = tile_to_input.max(self.input_to_tile(tile, under)).max(self.vanished(under, &covered));
        Measured { colors, error }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two unit squares at z = 0 (x 0..1 and 2..3, two triangles each, separate components).
    fn two_squares() -> (Vec<f64>, Vec<u32>, Vec<u32>) {
        let mut positions = Vec::new();
        for x0 in [0.0, 2.0] {
            positions.extend_from_slice(&[x0, 0.0, 0.0, x0 + 1.0, 0.0, 0.0, x0, 1.0, 0.0, x0 + 1.0, 1.0, 0.0]);
        }
        (positions, vec![0, 1, 2, 1, 3, 2, 4, 5, 6, 5, 7, 6], vec![0xff0000, 0xff0000, 0x00ff00, 0x00ff00])
    }

    fn square(x0: f64) -> TileMesh {
        TileMesh {
            positions: vec![x0, 0.0, 0.0, x0 + 1.0, 0.0, 0.0, x0, 1.0, 0.0, x0 + 1.0, 1.0, 0.0],
            triangles: vec![0, 1, 2, 1, 3, 2],
            colors: Vec::new(),
        }
    }

    #[test]
    fn the_input_has_one_component_per_connected_part() {
        let (positions, triangles, _) = two_squares();
        assert_eq!(components(positions.len() / 3, &triangles), [0, 0, 1, 1]);
    }

    #[test]
    fn a_vanished_component_counts_its_size_and_a_kept_one_does_not() {
        let (positions, triangles, colors) = two_squares();
        let reference = Reference::new(&positions, &triangles, &colors);
        let all = [0, 1, 2, 3];
        let one = reference.measure(&square(0.0), &all);
        assert_eq!(one.colors, [0xff0000, 0xff0000]);
        // the second square vanished: its far corner (3, 0, 0) is 2 from the tile, its size sqrt(2)
        assert_eq!(one.error, 2.0);
        assert_eq!(reference.vanished(&all, &[0]), 2.0f64.sqrt());
        assert_eq!(reference.vanished(&all, &[0, 1]), 0.0);
        let both = TileMesh {
            positions: [square(0.0).positions, square(2.0).positions].concat(),
            triangles: vec![0, 1, 2, 1, 3, 2, 4, 5, 6, 5, 7, 6],
            colors: Vec::new(),
        };
        assert!(reference.measure(&both, &all).error < 1e-12);
        assert_eq!(reference.measure(&TileMesh::default(), &all).error, 2.0f64.sqrt());
        // only the first square is under the tile: the second one is no other tile's loss
        assert!(reference.measure(&square(0.0), &[0, 1]).error < 1e-12);
    }

    #[test]
    fn the_error_is_at_least_each_one_sided_distance() {
        let (positions, triangles, colors) = two_squares();
        let reference = Reference::new(&positions, &triangles, &colors);
        // the first square's lower half triangle at half size, lifted by 0.25: every tile point is 0.25 from the input, while the
        // input corner (1, 1, 0) is 0.75 * sqrt(2) across and 0.25 below the tile's hypotenuse
        let tile =
            TileMesh { positions: vec![0.0, 0.0, 0.25, 0.5, 0.0, 0.25, 0.0, 0.5, 0.25], triangles: vec![0, 1, 2], colors: Vec::new() };
        let under = [0, 1];
        let forward = 0.25;
        let backward = reference.input_to_tile(&tile, &under);
        assert!((backward - (2.0 * 0.75f64.powi(2) + 0.25f64.powi(2)).sqrt()).abs() < 1e-12, "input to tile {backward}");
        let error = reference.measure(&tile, &under).error;
        assert!(error >= forward && error >= backward);
        assert_eq!(error, backward);
    }

    #[test]
    fn samples_are_strided_evenly_and_bounded() {
        assert_eq!(strided(10).collect::<Vec<_>>(), (0..10).collect::<Vec<_>>());
        let thinned: Vec<usize> = strided(MAX_SAMPLES * 3).collect();
        assert_eq!(thinned.len(), MAX_SAMPLES);
        assert_eq!((thinned[0], thinned[1], thinned[MAX_SAMPLES - 1]), (0, 3, MAX_SAMPLES * 3 - 3));
    }
}
