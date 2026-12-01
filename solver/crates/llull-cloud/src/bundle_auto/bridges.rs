//! Bridges of the kept graph (edges on no cycle) and their verification at the adjusted poses (TECHNICAL_SPEC §13.18). A bridge has no cycle
//! to pull against: the bundle cannot correct it, and the triangle gate (`consistency`) never judged it. After the adjustment the pair is
//! therefore re-measured at the final poses and compared with the same measure before the adjustment and with the job's OTHER edges. A failing bridge is FLAGGED,
//! never dropped (dropping a bridge disconnects the graph); the stations behind it are reported so their records can be marked unverified.

use super::consistency::{LOOP_ROTATION_DEG, LOOP_TRANSLATION_FRACTION};
use super::PairReport;
use crate::bundle::{BundleEdge, BundleResult};
use crate::cloud::Vec3;
use crate::error::{CloudError, CloudResult};
use crate::linalg::{apply, distance, invert_affine, multiply, norm, rotation_angle_deg, sub, Mat4};
use serde::Serialize;

/// A bridge whose supported fraction at the final poses is below this fraction of the same measure at its start (same rule, same points) lost its overlap.
pub(super) const SUPPORT_FRACTION: f64 = 0.5;
/// ... or whose point-to-plane RMS at the final poses exceeds this multiple of the median RMS of the OTHER kept edges (a bridge cannot be its own
/// reference); with no other edge, this multiple of the larger raw point spacing of its two stations (a data-scale floor, much weaker: a bridge
/// that passes it is reported unverified as `not verifiable`, never as verified).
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
    /// Fraction of station b's points within 2 voxels of station a at the final poses and at the start, and the overlap the discovery measured.
    pub support: f64,
    pub support_before: f64,
    pub discovery_overlap: Option<f64>,
    /// Point-to-plane RMS (metres) at the final poses and the reference it is held against: `other_edges` (their median) or `point_spacing`.
    pub rms_after: f64,
    pub rms_reference: f64,
    pub rms_reference_kind: &'static str,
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

fn mismatch(what: &str) -> CloudError {
    CloudError::input(format!("bridge verification: {what}"))
}

/// Every bridge of the kept graph measured at the adjusted poses; `reports` are the kept pairs in edge order and `bounds` the stations as placed.
/// @failure NATIVE_JOB_INPUT (edges, reports, the bundle's edges or poses disagree in length, or a pose is not invertible)
pub(super) fn verify(
    count: usize,
    edges: &[BundleEdge],
    reports: &[PairReport],
    result: &BundleResult,
    bounds: &[(Vec3, Vec3)],
) -> CloudResult<Vec<Bridge>> {
    if reports.len() != edges.len() || result.edges.len() != edges.len() {
        return Err(mismatch("edges, reports and the bundle's edges differ in length"));
    }
    if result.poses.len() != count || bounds.len() != count || result.station_spacing.len() != count {
        return Err(mismatch("poses, bounds and spacings do not match the station count"));
    }
    let pairs: Vec<(usize, usize)> = edges.iter().map(|e| (e.a, e.b)).collect();
    let invert = |m: &Mat4| invert_affine(m).ok_or_else(|| mismatch("a pose is not invertible"));
    bridge_indices(count, &pairs)
        .into_iter()
        .map(|index| {
            let (edge, measured, report) = (&edges[index], &result.edges[index], &reports[index]);
            let others: Vec<f64> = result.edges.iter().enumerate().filter(|(i, _)| *i != index).map(|(_, e)| e.rms_after).collect();
            let (reference, kind) = if others.is_empty() {
                (RMS_FACTOR * result.station_spacing[edge.a].max(result.station_spacing[edge.b]), "point_spacing")
            } else {
                (RMS_FACTOR * median(&others), "other_edges")
            };
            // D = E^-1 T_a^-1 T_b maps station b onto itself: the identity when the bundle kept the discovered relative pose
            let adjusted = multiply(&invert(&result.poses[edge.a])?, &result.poses[edge.b]);
            let moved = multiply(&invert(&edge.initial)?, &adjusted);
            let (low, high) = bounds[edge.b];
            let displacement = (0..8)
                .map(|c| [0, 1, 2].map(|k| if c >> k & 1 == 1 { high[k] } else { low[k] }))
                .map(|corner| distance(&apply(&moved, &corner), &corner))
                .fold(0.0, f64::max);
            let diagonal = [edge.a, edge.b].iter().map(|&s| norm(&sub(&bounds[s].1, &bounds[s].0))).fold(0.0, f64::max);
            let rotation = rotation_angle_deg(&moved);
            let mut reasons = Vec::new();
            if measured.support < SUPPORT_FRACTION * measured.support_before {
                reasons.push(format!(
                    "overlap collapsed at the adjusted poses: {:.3} of its points are supported against {:.3} before the adjustment",
                    measured.support, measured.support_before
                ));
            }
            if measured.rms_after > reference {
                reasons.push(format!(
                    "point-to-plane RMS {:.2e} m is above {reference:.2e} m ({RMS_FACTOR} x the {})",
                    measured.rms_after,
                    if kind == "other_edges" { "median of the other kept edges" } else { "raw point spacing: it has no other edge to be held against" }
                ));
            }
            if rotation > LOOP_ROTATION_DEG || displacement > LOOP_TRANSLATION_FRACTION * diagonal {
                reasons.push(format!(
                    "the adjustment moved the pair {rotation:.1} degrees / {displacement:.3} m from its discovered pose (limits {LOOP_ROTATION_DEG} degrees / {} % of the diagonal)",
                    LOOP_TRANSLATION_FRACTION * 100.0
                ));
            }
            if kind == "point_spacing" && reasons.is_empty() {
                reasons.push(
                    "not verifiable: it is the only edge, so its RMS has no peer to be held against and a polished wrong alignment reads like a right one"
                        .to_string(),
                );
            }
            let near_a = side(count, &pairs, index, edge.a);
            let behind = if near_a.contains(&result.fixed) { side(count, &pairs, index, edge.b) } else { near_a };
            Ok(Bridge {
                a: edge.a,
                b: edge.b,
                verified: reasons.is_empty(),
                reasons,
                support: measured.support,
                support_before: measured.support_before,
                discovery_overlap: report.overlap,
                rms_after: measured.rms_after,
                rms_reference: reference,
                rms_reference_kind: kind,
                discovery_rms: report.rms,
                rotation_deg: rotation,
                displacement_m: displacement,
                behind,
            })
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
        // parallel edges are no bridge, a self-loop never is
        assert_eq!(bridge_indices(3, &[(0, 1), (0, 1), (1, 2)]), vec![2]);
        assert_eq!(bridge_indices(3, &[(0, 0), (0, 1), (1, 2)]), vec![1, 2]);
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
