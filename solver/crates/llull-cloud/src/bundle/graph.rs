//! The station graph of a bundle: validation, the BFS spanning tree from the gauge, the initial poses chained along it and the loop
//! closure of every fundamental cycle (the non-tree edges), before any joint optimisation.

use super::{BundleEdge, CycleReport, MAX_EDGES, MAX_STATIONS};
use crate::error::{CloudError, CloudResult};
use crate::linalg::{self, invert_affine, multiply, norm, rotation_angle_deg, Mat4};
use std::collections::{BTreeSet, VecDeque};

/// Orthonormal rotation (within 1e-6), determinant +1, bottom row [0 0 0 1], all finite.
fn is_rigid(m: &Mat4) -> bool {
    if m.iter().any(|v| !v.is_finite()) || m[12..] != [0.0, 0.0, 0.0, 1.0] {
        return false;
    }
    let r = |i: usize, j: usize| m[i * 4 + j];
    let gram = |i: usize, j: usize| (0..3).map(|k| r(i, k) * r(j, k)).sum::<f64>();
    let orthonormal = (0..3).all(|i| (0..3).all(|j| (gram(i, j) - f64::from(u8::from(i == j))).abs() < 1e-6));
    let det = r(0, 0) * (r(1, 1) * r(2, 2) - r(1, 2) * r(2, 1)) - r(0, 1) * (r(1, 0) * r(2, 2) - r(1, 2) * r(2, 0))
        + r(0, 2) * (r(1, 0) * r(2, 1) - r(1, 1) * r(2, 0));
    orthonormal && det > 0.0
}

pub(super) struct Tree {
    /// Per station: the station it was reached from and the edge used (None for the gauge).
    pub parent: Vec<Option<(usize, usize)>>,
    pub tree_edges: BTreeSet<usize>,
}

/// The station count and the gauge index. @failure SCN_REG_BUNDLE_LIMIT, SCN_REG_BUNDLE_GRAPH
pub(super) fn validate_stations(stations: usize, gauge: usize) -> CloudResult<()> {
    if !(2..=MAX_STATIONS).contains(&stations) {
        return Err(CloudError::new("SCN_REG_BUNDLE_LIMIT", format!("{stations} stations; a bundle takes 2 to {MAX_STATIONS}")));
    }
    if gauge >= stations {
        return Err(CloudError::new("SCN_REG_BUNDLE_GRAPH", format!("the fixed station {gauge} is not one of the {stations} stations")));
    }
    Ok(())
}

/// Counts, indices, duplicates and the finite initial transforms. @failure SCN_REG_BUNDLE_LIMIT, SCN_REG_BUNDLE_GRAPH
pub(super) fn validate(stations: usize, edges: &[BundleEdge], gauge: usize) -> CloudResult<()> {
    validate_stations(stations, gauge)?;
    if edges.is_empty() || edges.len() > MAX_EDGES {
        return Err(CloudError::new("SCN_REG_BUNDLE_LIMIT", format!("{} edges; a bundle takes 1 to {MAX_EDGES}", edges.len())));
    }
    let mut seen = BTreeSet::new();
    for (index, edge) in edges.iter().enumerate() {
        if edge.a >= stations || edge.b >= stations || edge.a == edge.b {
            return Err(CloudError::new(
                "SCN_REG_BUNDLE_GRAPH",
                format!("edge {index} ({} - {}) is not a pair of distinct stations", edge.a, edge.b),
            ));
        }
        if !seen.insert((edge.a.min(edge.b), edge.a.max(edge.b))) {
            return Err(CloudError::new("SCN_REG_BUNDLE_GRAPH", format!("edge {index} repeats the pair {} - {}", edge.a, edge.b)));
        }
        if !is_rigid(&edge.initial) {
            return Err(CloudError::new("SCN_REG_BUNDLE_GRAPH", format!("edge {index}: the initial transform is not a rigid motion")));
        }
    }
    Ok(())
}

/// BFS from the gauge over the edges in input order. @failure a station not reached -> SCN_REG_BUNDLE_DISCONNECTED
pub(super) fn spanning_tree(stations: usize, edges: &[BundleEdge], gauge: usize) -> CloudResult<Tree> {
    let mut parent: Vec<Option<(usize, usize)>> = vec![None; stations];
    let mut reached = vec![false; stations];
    reached[gauge] = true;
    let mut tree_edges = BTreeSet::new();
    let mut queue = VecDeque::from([gauge]);
    while let Some(s) = queue.pop_front() {
        for (index, edge) in edges.iter().enumerate() {
            let other = if edge.a == s {
                edge.b
            } else if edge.b == s {
                edge.a
            } else {
                continue;
            };
            if !reached[other] {
                reached[other] = true;
                parent[other] = Some((s, index));
                tree_edges.insert(index);
                queue.push_back(other);
            }
        }
    }
    let lost: Vec<usize> = (0..stations).filter(|&s| !reached[s]).collect();
    if lost.is_empty() {
        Ok(Tree { parent, tree_edges })
    } else {
        Err(CloudError::new(
            "SCN_REG_BUNDLE_DISCONNECTED",
            format!("the edge graph does not connect the stations {lost:?} to the fixed station {gauge}"),
        ))
    }
}

/// Poses chained along the tree: `T_b = T_a E` for an edge a -> b with `E` mapping b's frame onto a's.
pub(super) fn tree_poses(edges: &[BundleEdge], tree: &Tree, gauge: usize) -> Vec<Mat4> {
    let mut poses: Vec<Option<Mat4>> = vec![None; tree.parent.len()];
    poses[gauge] = Some(linalg::IDENTITY);
    fn pose(s: usize, edges: &[BundleEdge], tree: &Tree, poses: &mut Vec<Option<Mat4>>) -> Mat4 {
        if let Some(done) = poses[s] {
            return done;
        }
        let Some((p, e)) = tree.parent[s] else { return linalg::IDENTITY };
        let parent_pose = pose(p, edges, tree, poses);
        let edge = &edges[e];
        let relative = if edge.b == s { edge.initial } else { invert_affine(&edge.initial).unwrap_or(linalg::IDENTITY) };
        let result = multiply(&parent_pose, &relative);
        poses[s] = Some(result);
        result
    }
    (0..tree.parent.len()).map(|s| pose(s, edges, tree, &mut poses)).collect()
}

fn path_to_gauge(tree: &Tree, from: usize) -> Vec<usize> {
    let mut path = vec![from];
    while let Some((p, _)) = tree.parent[*path.last().unwrap_or(&from)] {
        path.push(p);
    }
    path
}

/// The fundamental cycle of every non-tree edge with the closure `T_b⁻¹ T_a E` of the supplied transforms (identity when they agree).
pub(super) fn cycles(edges: &[BundleEdge], tree: &Tree, poses: &[Mat4]) -> Vec<CycleReport> {
    (0..edges.len())
        .filter(|e| !tree.tree_edges.contains(e))
        .map(|index| {
            let edge = &edges[index];
            let (mut up_a, mut up_b) = (path_to_gauge(tree, edge.a), path_to_gauge(tree, edge.b));
            let mut apex = edge.a;
            while let (Some(&x), Some(&y)) = (up_a.last(), up_b.last()) {
                if x != y {
                    break;
                }
                apex = x;
                up_a.pop();
                up_b.pop();
            }
            let mut stations: Vec<usize> = up_b;
            stations.push(apex);
            stations.extend(up_a.into_iter().rev());
            let inverse_b = invert_affine(&poses[edge.b]).unwrap_or(linalg::IDENTITY);
            let closure = multiply(&inverse_b, &multiply(&poses[edge.a], &edge.initial));
            CycleReport {
                stations,
                closing_edge: index,
                rotation_deg_before: rotation_angle_deg(&closure),
                translation_m_before: norm(&[closure[3], closure[7], closure[11]]),
                closing_rms_before: 0.0,
                closing_rms_after: 0.0,
            }
        })
        .collect()
}
