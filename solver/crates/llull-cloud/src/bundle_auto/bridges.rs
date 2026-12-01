//! Bridges of the kept graph (edges on no cycle) and their verification at the adjusted poses (TECHNICAL_SPEC §13.18). A bridge has no cycle
//! to pull against: the bundle cannot correct it, and the triangle gate (`consistency`) never judged it. After the adjustment the pair is
//! therefore re-measured at the final poses and compared with its own discovery and with the job's other edges. A failing bridge is FLAGGED,
//! never dropped (dropping a bridge disconnects the graph); the stations behind it are reported so their records can be marked unverified.

use super::PairReport;
use crate::bundle::{BundleEdge, BundleResult};
use crate::cloud::Vec3;
use crate::linalg::{apply, distance, invert_affine, multiply, norm, rotation_angle_deg, sub};
use serde::Serialize;

/// A bridge whose supported fraction at the final poses is below this fraction of its discovery-time overlap lost its overlap.
pub(super) const SUPPORT_FRACTION: f64 = 0.5;
/// ... or whose point-to-plane RMS at the final poses exceeds this multiple of the median RMS of every kept edge.
pub(super) const RMS_FACTOR: f64 = 3.0;

/// One bridge of the kept graph with its measurements at the adjusted poses.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bridge {
    pub a: usize,
    pub b: usize,
    pub verified: bool,
    /// Why it failed (empty when verified).
    pub reasons: Vec<String>,
    /// Fraction of station b's points within 2 voxels of station a at the final poses, and the overlap the discovery measured.
    pub support: f64,
    pub discovery_overlap: Option<f64>,
    /// Point-to-plane RMS (metres) at the final poses, the median over every kept edge, and the discovery's own RMS.
    pub rms_after: f64,
    pub median_rms: f64,
    pub discovery_rms: Option<f64>,
    /// How far the adjusted relative pose moved from the discovered one: rotation (degrees) and the largest displacement of station b's box corners (metres).
    pub rotation_deg: f64,
    pub displacement_m: f64,
    /// The stations cut off from the gauge by this edge.
    pub behind: Vec<usize>,
}

/// Indices (into `edges`, ascending) of the edges on no cycle of the graph over `count` stations (Tarjan low-links, iterative).
pub(super) fn bridge_indices(count: usize, edges: &[(usize, usize)]) -> Vec<usize> {
    let mut adjacent: Vec<Vec<(usize, usize)>> = vec![Vec::new(); count];
    for (index, &(a, b)) in edges.iter().enumerate() {
        adjacent[a].push((b, index));
        adjacent[b].push((a, index));
    }
    let (mut order, mut low, mut clock) = (vec![usize::MAX; count], vec![0; count], 0);
    let mut found = Vec::new();
    for root in 0..count {
        if order[root] != usize::MAX {
            continue;
        }
        order[root] = clock;
        low[root] = clock;
        clock += 1;
        // (station, edge used to arrive, next neighbour to visit)
        let mut stack = vec![(root, usize::MAX, 0_usize)];
        while let Some(&(station, via, next)) = stack.last() {
            if let Some(&(to, edge)) = adjacent[station].get(next) {
                if let Some(top) = stack.last_mut() {
                    top.2 += 1;
                }
                if edge == via {
                    continue;
                }
                if order[to] == usize::MAX {
                    order[to] = clock;
                    low[to] = clock;
                    clock += 1;
                    stack.push((to, edge, 0));
                } else {
                    low[station] = low[station].min(order[to]);
                }
            } else {
                stack.pop();
                if let Some(&(parent, _, _)) = stack.last() {
                    low[parent] = low[parent].min(low[station]);
                    if low[station] > order[parent] {
                        found.push(via);
                    }
                }
            }
        }
    }
    found.sort_unstable();
    found
}

/// Stations reachable from `start` without using edge `skip`.
fn side(count: usize, edges: &[(usize, usize)], skip: usize, start: usize) -> Vec<usize> {
    let mut seen = vec![false; count];
    let mut todo = vec![start];
    seen[start] = true;
    while let Some(s) = todo.pop() {
        for &(a, b) in edges.iter().enumerate().filter(|(i, _)| *i != skip).map(|(_, e)| e) {
            let other = if a == s {
                b
            } else if b == s {
                a
            } else {
                continue;
            };
            if !seen[other] {
                seen[other] = true;
                todo.push(other);
            }
        }
    }
    (0..count).filter(|&i| seen[i]).collect()
}

fn median(values: &[f64]) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    match sorted.len() {
        0 => 0.0,
        n if n % 2 == 1 => sorted[n / 2],
        n => (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0,
    }
}

/// Every bridge of the kept graph measured at the adjusted poses; `reports` are the kept pairs in edge order and `bounds` the stations as placed.
pub(super) fn verify(
    count: usize,
    edges: &[BundleEdge],
    reports: &[PairReport],
    result: &BundleResult,
    bounds: &[(Vec3, Vec3)],
) -> Vec<Bridge> {
    let pairs: Vec<(usize, usize)> = edges.iter().map(|e| (e.a, e.b)).collect();
    let typical = median(&result.edges.iter().map(|e| e.rms_after).collect::<Vec<_>>());
    bridge_indices(count, &pairs)
        .into_iter()
        .map(|index| {
            let (edge, measured, report) = (&edges[index], &result.edges[index], &reports[index]);
            // D = E^-1 T_a^-1 T_b maps station b onto itself: the identity when the bundle kept the discovered relative pose
            let adjusted = multiply(&invert_affine(&result.poses[edge.a]).unwrap_or(crate::linalg::IDENTITY), &result.poses[edge.b]);
            let moved = multiply(&invert_affine(&edge.initial).unwrap_or(crate::linalg::IDENTITY), &adjusted);
            let (low, high) = bounds[edge.b];
            let displacement = (0..8)
                .map(|c| [0, 1, 2].map(|k| if c >> k & 1 == 1 { high[k] } else { low[k] }))
                .map(|corner| distance(&apply(&moved, &corner), &corner))
                .fold(0.0, f64::max);
            let diagonal = [edge.a, edge.b].iter().map(|&s| norm(&sub(&bounds[s].1, &bounds[s].0))).fold(0.0, f64::max);
            let rotation = rotation_angle_deg(&moved);
            let mut reasons = Vec::new();
            if report.overlap.is_some_and(|o| measured.support < SUPPORT_FRACTION * o) {
                reasons.push(format!(
                    "overlap collapsed at the adjusted poses: {:.3} of its points are supported against {:.3} at discovery",
                    measured.support,
                    report.overlap.unwrap_or(0.0)
                ));
            }
            if measured.rms_after > RMS_FACTOR * typical {
                reasons.push(format!(
                    "point-to-plane RMS {:.2e} m is above {RMS_FACTOR} x the median {typical:.2e} m of the kept edges",
                    measured.rms_after
                ));
            }
            if rotation > super::consistency::LOOP_ROTATION_DEG
                || displacement > super::consistency::LOOP_TRANSLATION_FRACTION * diagonal
            {
                reasons.push(format!(
                    "the adjustment moved the pair {rotation:.1} degrees / {displacement:.3} m from its discovered pose (limits {} degrees / {} % of the diagonal)",
                    super::consistency::LOOP_ROTATION_DEG,
                    super::consistency::LOOP_TRANSLATION_FRACTION * 100.0
                ));
            }
            let near_a = side(count, &pairs, index, edge.a);
            let behind = if near_a.contains(&result.fixed) { side(count, &pairs, index, edge.b) } else { near_a };
            Bridge {
                a: edge.a,
                b: edge.b,
                verified: reasons.is_empty(),
                reasons,
                support: measured.support,
                discovery_overlap: report.overlap,
                rms_after: measured.rms_after,
                median_rms: typical,
                discovery_rms: report.rms,
                rotation_deg: rotation,
                displacement_m: displacement,
                behind,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridges_are_the_edges_on_no_cycle() {
        // 0-1-2 triangle, 2-3 and 3-4-5 triangle joined by the bridge 2-3, a pendant 5-6
        let edges = [(0, 1), (1, 2), (0, 2), (2, 3), (3, 4), (4, 5), (3, 5), (5, 6)];
        assert_eq!(bridge_indices(7, &edges), vec![3, 7]);
        // a chain is all bridges, a cycle has none, a forest of two components works, no edge no bridge
        assert_eq!(bridge_indices(4, &[(0, 1), (1, 2), (2, 3)]), vec![0, 1, 2]);
        assert!(bridge_indices(4, &[(0, 1), (1, 2), (2, 3), (3, 0)]).is_empty());
        assert_eq!(bridge_indices(5, &[(0, 1), (3, 4), (2, 3)]), vec![0, 1, 2]);
        assert!(bridge_indices(3, &[]).is_empty());
        // a long path does not overflow the stack: the walk is iterative
        let path: Vec<(usize, usize)> = (0..5000).map(|i| (i, i + 1)).collect();
        assert_eq!(bridge_indices(5001, &path).len(), 5000);
    }

    #[test]
    fn the_stations_behind_a_bridge_are_the_side_away_from_the_gauge() {
        let edges = [(0, 1), (1, 2), (2, 3), (3, 4)];
        assert_eq!(side(5, &edges, 1, 2), vec![2, 3, 4]);
        assert_eq!(side(5, &edges, 1, 1), vec![0, 1]);
    }

    #[test]
    fn the_median_is_the_middle_value() {
        assert_eq!(median(&[3.0, 1.0, 2.0]), 2.0);
        assert_eq!(median(&[4.0, 1.0]), 2.5);
        assert_eq!(median(&[]), 0.0);
    }
}
