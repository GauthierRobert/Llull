//! What a reduced tile is measured against: one closest-point tree over the whole (welded) input. `geometric_error` is the one-sided
//! Hausdorff distance from the tile to the input, sampled at the tile's vertices and triangle centroids (evenly strided down to
//! [`MAX_SAMPLES`]: deterministic, no random sampling); `transfer_colors` gives each tile triangle the colour of the input triangle
//! nearest its centroid.

use crate::simplify::TileMesh;
use llull_meshops::surface::SurfaceIndex;
use rayon::prelude::*;

/// Most sample points measured per tile.
pub const MAX_SAMPLES: usize = 32_768;

fn centroid(positions: &[f64], t: &[u32]) -> [f64; 3] {
    let at = |k: usize, axis: usize| positions[t[k] as usize * 3 + axis];
    [(at(0, 0) + at(1, 0) + at(2, 0)) / 3.0, (at(0, 1) + at(1, 1) + at(2, 1)) / 3.0, (at(0, 2) + at(1, 2) + at(2, 2)) / 3.0]
}

/// The sample points of `mesh`: its vertices, then its triangle centroids, strided down to `MAX_SAMPLES`.
fn samples(mesh: &TileMesh) -> Vec<[f64; 3]> {
    let mut points: Vec<[f64; 3]> = mesh.positions.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect();
    points.extend(mesh.triangles.chunks_exact(3).map(|t| centroid(&mesh.positions, t)));
    if points.len() <= MAX_SAMPLES {
        return points;
    }
    let stride = points.len() as f64 / MAX_SAMPLES as f64;
    (0..MAX_SAMPLES).map(|i| points[(i as f64 * stride).floor() as usize]).collect()
}

/// The input surface the tiles are measured against.
pub struct Reference<'a> {
    index: SurfaceIndex,
    colors: &'a [u32],
}

impl<'a> Reference<'a> {
    pub fn new(positions: &[f64], triangles: &[u32], colors: &'a [u32]) -> Self {
        Self { index: SurfaceIndex::new(positions, triangles), colors }
    }

    /// The largest distance of a sample of `mesh` to the input (0 for a mesh without vertices). The maximum does not depend on the order
    /// the threads finish in.
    pub fn geometric_error(&self, mesh: &TileMesh) -> f64 {
        samples(mesh).par_iter().map(|p| self.index.closest_distance(*p)).reduce(|| 0.0, f64::max)
    }

    /// One colour per triangle of `mesh`: the colour of the input triangle nearest its centroid.
    pub fn transfer_colors(&self, mesh: &TileMesh) -> Vec<u32> {
        mesh.triangles
            .par_chunks_exact(3)
            .map(|t| {
                let hit = self.index.closest(centroid(&mesh.positions, t));
                usize::try_from(hit.face).ok().and_then(|face| self.colors.get(face).copied()).unwrap_or(0x808080)
            })
            .collect()
    }
}
