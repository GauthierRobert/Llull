//! Point-to-plane correspondences of one edge and the robust cost over them. Station `a` supplies the surface (kd-tree + PCA normals),
//! station `b` the points; both sit in the shifted document frame and are moved by their poses. Everything is deterministic: the nearest
//! neighbour of each point is independent of the others, ties break by index, kept pairs are in point order.

use super::{HUBER_FACTOR, MIN_SCALE_M, REJECT_FACTOR, REJECT_FLOOR_M, SUPPORT_REACH_FRACTION, TRIM_RATIO};
use crate::cloud::Vec3;
use crate::kdtree::KdTree;
use crate::linalg::{self, dot, invert_affine, multiply, Mat4};
use crate::normals::pca_normals;
use rayon::prelude::*;

/// A downsampled station with the surface data of a target.
pub(super) struct Station {
    pub points: Vec<Vec3>,
    tree: KdTree,
    normals: Vec<Vec3>,
}

impl Station {
    pub(super) fn new(points: Vec<Vec3>) -> Station {
        let tree = KdTree::build(&points);
        let viewpoint = linalg::mean(&points);
        let normals = pca_normals(&tree, 20, &viewpoint).into_iter().map(|(n, _)| n).collect();
        Station { points, tree, normals }
    }
}

/// One correspondence: `p` of station b, `q` and unit normal `n` of station a (each in its own frame).
pub(super) struct Pair {
    pub p: Vec3,
    pub q: Vec3,
    pub n: Vec3,
}

pub(super) struct EdgePairs {
    pub pairs: Vec<Pair>,
    /// Huber threshold (metres): HUBER_FACTOR × the robust scale of the point-to-plane residuals of the pairs.
    pub threshold: f64,
    /// Points of station b that were matched.
    pub points: usize,
    /// Points of station b whose nearest neighbour of station a lies within `SUPPORT_REACH_FRACTION` of `reach` (no median rejection, no trimming).
    pub supported: usize,
}

/// `M = T_a⁻¹ T_b` maps station b's local points into station a's local frame.
pub(super) fn relative(pose_a: &Mat4, pose_b: &Mat4) -> Mat4 {
    multiply(&invert_affine(pose_a).unwrap_or(linalg::IDENTITY), pose_b)
}

/// The pairs of an edge at the given poses: nearest neighbour, rejection d > max(REJECT_FACTOR × median, REJECT_FLOOR_M), trimming to the
/// closest TRIM_RATIO (no pair beyond `reach`), the Huber threshold from the median absolute residual.
pub(super) fn find_pairs(a: &Station, b: &Station, pose_a: &Mat4, pose_b: &Mat4, reach: f64) -> EdgePairs {
    let m = relative(pose_a, pose_b);
    let matches: Vec<(usize, f64)> = b
        .points
        .par_chunks(2048)
        .flat_map_iter(|chunk| chunk.iter().map(|p| a.tree.nearest(&linalg::apply(&m, p), None).unwrap_or((0, f64::INFINITY))))
        .collect();
    let supported = matches.iter().filter(|x| x.1 <= reach * SUPPORT_REACH_FRACTION).count();
    let mut sorted: Vec<f64> = matches.iter().map(|x| x.1).collect();
    sorted.sort_by(f64::total_cmp);
    let limit = (REJECT_FACTOR * sorted.get(sorted.len() / 2).copied().unwrap_or(0.0)).max(REJECT_FLOOR_M).min(reach);
    let mut kept: Vec<usize> = (0..matches.len()).filter(|&i| matches[i].1 <= limit).collect();
    kept.sort_by(|&x, &y| matches[x].1.total_cmp(&matches[y].1).then(x.cmp(&y)));
    kept.truncate((kept.len() as f64 * TRIM_RATIO).ceil() as usize);
    kept.sort_unstable();
    let pairs: Vec<Pair> =
        kept.iter().map(|&i| Pair { p: b.points[i], q: *a.tree.point(matches[i].0), n: a.normals[matches[i].0] }).collect();
    let mut magnitudes: Vec<f64> = pairs.iter().map(|pair| residual(&m, pair).abs()).collect();
    magnitudes.sort_by(f64::total_cmp);
    let median = magnitudes.get(magnitudes.len() / 2).copied().unwrap_or(0.0);
    EdgePairs { threshold: HUBER_FACTOR * (1.4826 * median).max(MIN_SCALE_M), points: pairs.len(), supported, pairs }
}

/// Signed point-to-plane distance `n · (M p − q)` of a pair under `M = T_a⁻¹ T_b`.
pub(super) fn residual(m: &Mat4, pair: &Pair) -> f64 {
    dot(&pair.n, &linalg::sub(&linalg::apply(m, &pair.p), &pair.q))
}

/// Huber loss ρ(r) and its IRLS weight ρ'(r) / r.
pub(super) fn huber(r: f64, threshold: f64) -> (f64, f64) {
    let a = r.abs();
    if a <= threshold {
        (0.5 * r * r, 1.0)
    } else {
        (threshold * (a - 0.5 * threshold), threshold / a)
    }
}

/// Robust cost of an edge's pairs at the poses.
pub(super) fn edge_cost(edge: &EdgePairs, pose_a: &Mat4, pose_b: &Mat4) -> f64 {
    let m = relative(pose_a, pose_b);
    edge.pairs.iter().map(|pair| huber(residual(&m, pair), edge.threshold).0).sum()
}

/// Root mean square of the point-to-plane residuals of an edge's pairs at the poses.
pub(super) fn edge_rms(edge: &EdgePairs, pose_a: &Mat4, pose_b: &Mat4) -> f64 {
    let m = relative(pose_a, pose_b);
    let sum: f64 = edge.pairs.iter().map(|pair| residual(&m, pair).powi(2)).sum();
    (sum / edge.pairs.len().max(1) as f64).sqrt()
}
