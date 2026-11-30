//! What a reduced tile is measured against: one closest-point tree over the whole (welded) input, and the input's connected components
//! (triangles sharing a vertex). `measure` gives a tile's colours (each tile triangle takes the colour of the input triangle nearest its
//! centroid) and its two-sided geometric error, the largest of three terms:
//!
//! - tile to input: the distance to the input of every tile triangle centroid and of the tile vertices (strided down to
//!   [`MAX_SAMPLES`]);
//! - input to tile: the distance to the tile of the input triangles under it, sampled at their corners and centroids (strided down to
//!   [`MAX_SAMPLES`]);
//! - vanished parts: a component under the tile is covered when a tile sample lands nearest to it, within the component's own box
//!   diagonal. Each component that is not (dropped, e.g. a small part vertex clustering merged into a cell or collapsed to nothing)
//!   counts `max(d, c + d / 2)`, `d` the diagonal of the box of its triangles under the tile and `c` the distance from that box's centre
//!   to the tile: an upper bound of its distance to the tile (distance is 1-Lipschitz), so a part lost far from the kept surface is not
//!   left to the strided samples, and one lost on it still counts its size. A tile without triangles counts the diagonal of the box of
//!   everything under it.
//!
//! So the error is a sampled symmetric Hausdorff distance, raised to a bound for geometry that vanished. Deterministic (evenly strided
//! samples, no random sampling; maxima do not depend on the order) and bounded: at most `2 * MAX_SAMPLES` queries plus one per tile
//! triangle and one per vanished component, a closest-point tree over the tile, and one pass over the input triangles under the tile.
//! The coverage test can still be fooled by a component that coincides with another one (an exact duplicate): the tile samples land on
//! one copy, so the other counts as vanished and the error is over-estimated (the viewer refines sooner), never under-estimated.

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

/// A measured tile: one colour per triangle, one member id per triangle (empty without a member channel) and the two-sided geometric error.
pub struct Measured {
    pub colors: Vec<u32>,
    pub members: Vec<u32>,
    pub error: f64,
}

/// The input surface the tiles are measured against.
pub struct Reference<'a> {
    index: SurfaceIndex,
    positions: &'a [f64],
    triangles: &'a [u32],
    colors: &'a [u32],
    members: &'a [u32],
    component: Vec<u32>,
    /// Box diagonal of every component (the coverage tolerance).
    size: Vec<f64>,
}

const EMPTY_BOX: [f64; 6] = [f64::INFINITY, f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];

fn grow(b: &mut [f64; 6], p: [f64; 3]) {
    for axis in 0..3 {
        b[axis] = b[axis].min(p[axis]);
        b[axis + 3] = b[axis + 3].max(p[axis]);
    }
}

fn diagonal(b: &[f64; 6]) -> f64 {
    if b[0] > b[3] {
        return 0.0;
    }
    ((b[3] - b[0]).powi(2) + (b[4] - b[1]).powi(2) + (b[5] - b[2]).powi(2)).sqrt()
}

fn centre(b: &[f64; 6]) -> [f64; 3] {
    [0.5 * (b[0] + b[3]), 0.5 * (b[1] + b[4]), 0.5 * (b[2] + b[5])]
}

impl<'a> Reference<'a> {
    pub fn new(positions: &'a [f64], triangles: &'a [u32], colors: &'a [u32]) -> Self {
        let component = components(positions.len() / 3, triangles);
        let mut boxes = vec![EMPTY_BOX; component.iter().map(|c| *c as usize + 1).max().unwrap_or(0)];
        for (t, c) in triangles.chunks_exact(3).zip(&component) {
            for &v in t {
                let v = v as usize * 3;
                grow(&mut boxes[*c as usize], [positions[v], positions[v + 1], positions[v + 2]]);
            }
        }
        let size = boxes.iter().map(diagonal).collect();
        Self { index: SurfaceIndex::new(positions, triangles), positions, triangles, colors, members: &[], component, size }
    }

    /// This reference with a member id per input triangle (tiles then get the member of the nearest input triangle).
    pub fn with_members(mut self, members: &'a [u32]) -> Self {
        self.members = members;
        self
    }

    fn corner(&self, t: u32, k: usize) -> [f64; 3] {
        let v = self.triangles[t as usize * 3 + k] as usize * 3;
        [self.positions[v], self.positions[v + 1], self.positions[v + 2]]
    }

    /// Input to tile: the largest distance from a sample of the input triangles `under` (corners, then centroid) to the tile `index`.
    fn input_to_tile(&self, index: &SurfaceIndex, under: &[u32]) -> f64 {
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

    /// The vanished term: over the components with triangles in `under` that are not in `covered` (sorted), the largest
    /// `max(d, c + d / 2)` (`d` the diagonal of their box under the tile, `c` its centre's distance to the tile `index`); with no tile
    /// (`None`: no triangle kept) the diagonal of the box of all of `under`.
    fn vanished(&self, under: &[u32], covered: &[u32], index: Option<&SurfaceIndex>) -> f64 {
        let Some(index) = index else {
            let mut all = EMPTY_BOX;
            for &t in under {
                (0..3).for_each(|k| grow(&mut all, self.corner(t, k)));
            }
            return diagonal(&all);
        };
        let mut boxes: HashMap<u32, [f64; 6]> = HashMap::new();
        for &t in under {
            let c = self.component[t as usize];
            if covered.binary_search(&c).is_err() {
                let b = boxes.entry(c).or_insert(EMPTY_BOX);
                (0..3).for_each(|k| grow(b, self.corner(t, k)));
            }
        }
        let lost: Vec<[f64; 6]> = boxes.into_values().collect();
        lost.par_iter()
            .map(|b| {
                let d = diagonal(b);
                d.max(index.closest_distance(centre(b)) + 0.5 * d)
            })
            .reduce(|| 0.0, f64::max)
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
        let members = if self.members.is_empty() {
            Vec::new()
        } else {
            centroid_hits.iter().map(|(_, face)| face.and_then(|face| self.members.get(face).copied()).unwrap_or(u32::MAX)).collect()
        };
        let hits = || centroid_hits.iter().chain(&vertex_hits);
        let tile_to_input = hits().map(|(distance, _)| *distance).fold(0.0, f64::max);
        // a sample covers the component it lands nearest to only within that component's size
        let mut covered: Vec<u32> = hits()
            .filter_map(|(distance, face)| face.map(|face| self.component[face]).filter(|c| *distance <= self.size[*c as usize]))
            .collect();
        covered.sort_unstable();
        covered.dedup();
        let index = (!tile.triangles.is_empty()).then(|| SurfaceIndex::new(&tile.positions, &tile.triangles));
        let input_to_tile = index.as_ref().map_or(0.0, |index| self.input_to_tile(index, under));
        let error = tile_to_input.max(input_to_tile).max(self.vanished(under, &covered, index.as_ref()));
        Measured { colors, members, error }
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
            members: Vec::new(),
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
        // the second square vanished: its box centre (2.5, 0.5, 0) is 1.5 from the tile and its size is sqrt(2), so every point of it is
        // within 1.5 + sqrt(2) / 2 (above its far corner's 2)
        let bound = 1.5 + 0.5 * 2.0f64.sqrt();
        assert!((one.error - bound).abs() < 1e-12, "{}", one.error);
        let index = SurfaceIndex::new(&square(0.0).positions, &square(0.0).triangles);
        assert!((reference.vanished(&all, &[0], Some(&index)) - bound).abs() < 1e-12);
        assert_eq!(reference.vanished(&all, &[0, 1], Some(&index)), 0.0);
        let both = TileMesh {
            positions: [square(0.0).positions, square(2.0).positions].concat(),
            triangles: vec![0, 1, 2, 1, 3, 2, 4, 5, 6, 5, 7, 6],
            colors: Vec::new(),
            members: Vec::new(),
        };
        assert!(reference.measure(&both, &all).error < 1e-12);
        // nothing kept: the box of everything under the tile, 3 x 1
        assert_eq!(reference.measure(&TileMesh::default(), &all).error, 10.0f64.sqrt());
        // only the first square is under the tile: the second one is no other tile's loss
        assert!(reference.measure(&square(0.0), &[0, 1]).error < 1e-12);
    }

    #[test]
    fn a_sample_farther_than_the_component_size_does_not_cover_it() {
        let (positions, triangles, colors) = two_squares();
        let reference = Reference::new(&positions, &triangles, &colors);
        let mut lifted = square(0.0);
        lifted.positions.chunks_exact_mut(3).for_each(|p| p[2] = 5.0);
        // every sample is 5 above the first square (size sqrt(2)): not covered, so it counts 5 + sqrt(2) / 2
        let error = reference.measure(&lifted, &[0, 1]).error;
        assert!((error - (5.0 + 0.5 * 2.0f64.sqrt())).abs() < 1e-12, "{error}");
    }

    #[test]
    fn the_error_is_at_least_each_one_sided_distance() {
        let (positions, triangles, colors) = two_squares();
        let reference = Reference::new(&positions, &triangles, &colors);
        // the first square's lower half triangle at half size, lifted by 0.25: every tile point is 0.25 from the input, while the
        // input corner (1, 1, 0) is 0.75 * sqrt(2) across and 0.25 below the tile's hypotenuse
        let tile = TileMesh {
            positions: vec![0.0, 0.0, 0.25, 0.5, 0.0, 0.25, 0.0, 0.5, 0.25],
            triangles: vec![0, 1, 2],
            colors: Vec::new(),
            members: Vec::new(),
        };
        let under = [0, 1];
        let forward = 0.25;
        let backward = reference.input_to_tile(&SurfaceIndex::new(&tile.positions, &tile.triangles), &under);
        assert!((backward - (2.0 * 0.75f64.powi(2) + 0.25f64.powi(2)).sqrt()).abs() < 1e-12, "input to tile {backward}");
        let error = reference.measure(&tile, &under).error;
        assert!(error >= forward && error >= backward);
        assert_eq!(error, backward);
    }

    /// A `side` x `side` plate of unit cells at z = 0 and, after it, one triangle (edge 0.05) at `height` above its middle.
    fn plate_and_a_floating_triangle(side: u32, height: f64) -> (Vec<f64>, Vec<u32>, Vec<u32>) {
        let mut positions = Vec::new();
        for y in 0..=side {
            for x in 0..=side {
                positions.extend_from_slice(&[f64::from(x), f64::from(y), 0.0]);
            }
        }
        let mut triangles = Vec::new();
        for y in 0..side {
            for x in 0..side {
                let a = y * (side + 1) + x;
                triangles.extend_from_slice(&[a, a + 1, a + side + 1, a + 1, a + side + 2, a + side + 1]);
            }
        }
        let base = (positions.len() / 3) as u32;
        let c = f64::from(side) * 0.5 + 0.3;
        positions.extend_from_slice(&[c, c, height, c + 0.05, c, height, c, c + 0.05, height]);
        triangles.extend_from_slice(&[base, base + 1, base + 2]);
        let colors = vec![0; triangles.len() / 3];
        (positions, triangles, colors)
    }

    #[test]
    fn a_part_lost_between_the_strided_samples_still_counts_its_distance() {
        let (side, height) = (200, 5.0);
        let (positions, triangles, colors) = plate_and_a_floating_triangle(side, height);
        let reference = Reference::new(&positions, &triangles, &colors);
        let plate = side * side * 2;
        // the floating triangle (input triangle `plate`) goes at a place in `under` no strided sample index falls on
        let sampled: Vec<usize> = strided((plate as usize + 1) * 4).collect();
        let slot = (0..=plate as usize).find(|k| !sampled.iter().any(|i| i / 4 == *k)).unwrap();
        let mut under: Vec<u32> = (0..plate).collect();
        under.insert(slot, plate);
        let n = f64::from(side);
        let tile = TileMesh {
            positions: vec![0.0, 0.0, 0.0, n, 0.0, 0.0, 0.0, n, 0.0, n, n, 0.0],
            triangles: vec![0, 1, 2, 1, 3, 2],
            colors: Vec::new(),
            members: Vec::new(),
        };
        let index = SurfaceIndex::new(&tile.positions, &tile.triangles);
        assert!(reference.input_to_tile(&index, &under) < 1e-9, "the samples miss the floating triangle");
        let error = reference.measure(&tile, &under).error;
        assert!(error >= height, "error {error} is below the lost part's distance {height}");
    }

    #[test]
    fn samples_are_strided_evenly_and_bounded() {
        assert_eq!(strided(10).collect::<Vec<_>>(), (0..10).collect::<Vec<_>>());
        let thinned: Vec<usize> = strided(MAX_SAMPLES * 3).collect();
        assert_eq!(thinned.len(), MAX_SAMPLES);
        assert_eq!((thinned[0], thinned[1], thinned[MAX_SAMPLES - 1]), (0, 3, MAX_SAMPLES * 3 - 3));
    }
}
