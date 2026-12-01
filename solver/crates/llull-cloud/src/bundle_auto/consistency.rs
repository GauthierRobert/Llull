//! Gross loop-consistency of the kept pairs. The global registration has no ground truth: a wrong alignment can pass its own overlap and
//! ambiguity tests (a flat floor and walls slide onto themselves). Three stations pairwise linked must close: `C = E_ik⁻¹ E_ij E_jk` maps
//! station k's frame onto itself and is the identity within the coarse accuracy of the alignments. The closure is measured where the data is:
//! the largest displacement `|C c - c|` over the corners of station k's bounding box (never the displacement of the document origin, which
//! grows with the distance from it). Every triangle of kept edges votes consistent / inconsistent on its three edges; the edge with the most
//! net inconsistent votes (ties: the lower RANSAC inlier ratio, then the lower distinctive overlap, then the higher index) is dropped and the
//! votes recounted, until none is net inconsistent. A drop that won only on the tie-break is reported as `Unresolved` with the edges that
//! survived it. An edge on no triangle is not judged here (the bundle's own cycle report measures longer loops).

use super::PairReport;
use crate::bundle::BundleEdge;
use crate::cloud::Vec3;
use crate::linalg::{apply, distance, invert_affine, multiply, norm, rotation_angle_deg, sub, Mat4};
use serde::Serialize;
use std::collections::BTreeMap;

/// A closure beyond this rotation (degrees) is a wrong alignment, not coarseness: kept edges are each good to about 5 degrees on weakly
/// featured rooms, and a closure sums three of them.
pub(super) const LOOP_ROTATION_DEG: f64 = 30.0;
/// ... or beyond this fraction of the largest bounding-box diagonal of the triangle's three stations in displacement.
pub(super) const LOOP_TRANSLATION_FRACTION: f64 = 0.1;

type Kept = Vec<(PairReport, BundleEdge)>;
type Bounds = [(Vec3, Vec3)];

/// A drop decided only by the tie-break: every listed pair was equally inconsistent, `dropped` went and `surviving` stayed (unproven).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unresolved {
    pub dropped: [usize; 2],
    pub surviving: Vec<[usize; 2]>,
}

pub(super) struct Judged {
    pub dropped: Vec<PairReport>,
    pub unresolved: Vec<Unresolved>,
}

fn corners(b: &(Vec3, Vec3)) -> impl Iterator<Item = Vec3> + '_ {
    (0..8).map(move |c| [0, 1, 2].map(|k| if c >> k & 1 == 1 { b.1[k] } else { b.0[k] }))
}

/// Whether the triangle i < j < k closes: rotation and the displacement of station k's box corners within the limits.
fn closes(e_ij: &Mat4, e_jk: &Mat4, e_ik: &Mat4, bounds: &Bounds, (i, j, k): (usize, usize, usize)) -> bool {
    let Some(inverse) = invert_affine(e_ik) else { return false };
    let closure = multiply(&inverse, &multiply(e_ij, e_jk));
    let diagonal = [i, j, k].iter().map(|&s| norm(&sub(&bounds[s].1, &bounds[s].0))).fold(0.0, f64::max);
    let displacement = corners(&bounds[k]).map(|c| distance(&apply(&closure, &c), &c)).fold(0.0, f64::max);
    rotation_angle_deg(&closure) <= LOOP_ROTATION_DEG && displacement <= LOOP_TRANSLATION_FRACTION * diagonal
}

/// Net votes `inconsistent - consistent` of every kept edge over the triangles it sits on.
fn net_votes(kept: &Kept, bounds: &Bounds) -> Vec<i64> {
    let index: BTreeMap<(usize, usize), usize> = kept.iter().enumerate().map(|(i, (_, e))| ((e.a, e.b), i)).collect();
    let mut net = vec![0_i64; kept.len()];
    for i in 0..bounds.len() {
        for j in (i + 1)..bounds.len() {
            for k in (j + 1)..bounds.len() {
                let (Some(&ij), Some(&jk), Some(&ik)) = (index.get(&(i, j)), index.get(&(j, k)), index.get(&(i, k))) else { continue };
                let consistent = closes(&kept[ij].1.initial, &kept[jk].1.initial, &kept[ik].1.initial, bounds, (i, j, k));
                for edge in [ij, jk, ik] {
                    net[edge] += if consistent { -1 } else { 1 };
                }
            }
        }
    }
    net
}

/// Drops the net-inconsistent edges one at a time; the dropped pairs come back with verdict `inconsistent` (in drop order).
pub(super) fn drop_inconsistent(kept: &mut Kept, bounds: &Bounds) -> Judged {
    let mut judged = Judged { dropped: Vec::new(), unresolved: Vec::new() };
    loop {
        let net = net_votes(kept, bounds);
        let strength = |i: usize| (kept[i].0.inlier_ratio.unwrap_or(0.0), kept[i].0.core_overlap.unwrap_or(0.0));
        let candidates: Vec<usize> = (0..kept.len()).filter(|&i| net[i] > 0).collect();
        let worst = candidates.iter().copied().max_by(|&x, &y| {
            net[x].cmp(&net[y]).then(strength(y).0.total_cmp(&strength(x).0)).then(strength(y).1.total_cmp(&strength(x).1)).then(x.cmp(&y))
        });
        let Some(worst) = worst else { return judged };
        let tied: Vec<[usize; 2]> =
            candidates.iter().filter(|&&i| i != worst && net[i] == net[worst]).map(|&i| [kept[i].1.a, kept[i].1.b]).collect();
        let (mut report, edge) = kept.remove(worst);
        report.verdict = "inconsistent";
        report.detail = Some(format!(
            "closes no triangle of kept pairs within {LOOP_ROTATION_DEG} degrees / {} % of the stations' diagonal ({} net inconsistent triangle vote(s)){}",
            LOOP_TRANSLATION_FRACTION * 100.0,
            net[worst],
            if tied.is_empty() { "" } else { "; chosen among equally inconsistent pairs by the lower inlier ratio: unproven" }
        ));
        if !tied.is_empty() {
            judged.unresolved.push(Unresolved { dropped: [edge.a, edge.b], surviving: tied });
        }
        judged.dropped.push(report);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::linalg::{rigid, IDENTITY};

    fn rot_z(degrees: f64, t: Vec3) -> Mat4 {
        let (s, c) = degrees.to_radians().sin_cos();
        rigid(&[[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], &t)
    }

    fn report(a: usize, b: usize, inlier: f64) -> PairReport {
        PairReport {
            a,
            b,
            bounds_overlap: 1.0,
            verdict: "kept",
            inlier_ratio: Some(inlier),
            overlap: Some(0.9),
            core_overlap: Some(0.9),
            rms: Some(0.01),
            alternatives: 0,
            strongest_alternative: None,
            detail: None,
        }
    }

    fn kept_from(edges: &[(usize, usize, Mat4, f64)]) -> Kept {
        edges.iter().map(|&(a, b, initial, inlier)| (report(a, b, inlier), BundleEdge { a, b, initial })).collect()
    }

    fn boxes(n: usize) -> Vec<(Vec3, Vec3)> {
        vec![([0.0; 3], [4.0, 4.0, 3.0]); n]
    }

    fn truth() -> [Mat4; 4] {
        [IDENTITY, rot_z(40.0, [1.0, 0.5, 0.0]), rot_z(75.0, [-2.0, 1.0, 0.3]), rot_z(-20.0, [0.5, -2.0, 0.1])]
    }

    fn relative(t: &[Mat4; 4], a: usize, b: usize) -> Mat4 {
        multiply(&invert_affine(&t[a]).unwrap(), &t[b])
    }

    #[test]
    fn a_closing_triangle_votes_consistent_on_all_three_edges() {
        let t = truth();
        let kept = kept_from(&[(0, 1, relative(&t, 0, 1), 0.3), (1, 2, relative(&t, 1, 2), 0.3), (0, 2, relative(&t, 0, 2), 0.3)]);
        assert_eq!(net_votes(&kept, &boxes(3)), vec![-1, -1, -1]);
    }

    #[test]
    fn an_inverted_or_turned_closing_edge_votes_inconsistent_on_all_three() {
        let t = truth();
        let ij = relative(&t, 0, 1);
        let jk = relative(&t, 1, 2);
        let inverted = invert_affine(&relative(&t, 0, 2)).unwrap();
        let turned = multiply(&relative(&t, 0, 2), &rot_z(90.0, [0.0; 3]));
        for bad in [inverted, turned] {
            let kept = kept_from(&[(0, 1, ij, 0.3), (1, 2, jk, 0.3), (0, 2, bad, 0.3)]);
            assert_eq!(net_votes(&kept, &boxes(3)), vec![1, 1, 1]);
        }
    }

    #[test]
    fn the_closure_is_measured_at_the_station_not_at_the_document_origin() {
        // a 5 degree misclosure of stations 100 m from the origin: ~8.7 m at the origin, a few cm inside a 4 m box
        let shifted =
            |d: f64| boxes(3).iter().map(|b| ([b.0[0] + d, b.0[1] + d, b.0[2]], [b.1[0] + d, b.1[1] + d, b.1[2]])).collect::<Vec<_>>();
        let about_station = |deg: f64, d: f64| {
            let to_origin = rigid(&[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], &[-d, -d, 0.0]);
            multiply(&rot_z(0.0, [d, d, 0.0]), &multiply(&rot_z(deg, [0.0; 3]), &to_origin))
        };
        let near_origin = kept_from(&[(0, 1, IDENTITY, 0.3), (1, 2, IDENTITY, 0.3), (0, 2, about_station(1.0, 0.0), 0.3)]);
        assert_eq!(net_votes(&near_origin, &boxes(3)), vec![-1, -1, -1]);
        let far = kept_from(&[(0, 1, IDENTITY, 0.3), (1, 2, IDENTITY, 0.3), (0, 2, about_station(1.0, 100.0), 0.3)]);
        // E_ik = rotation by 1 degree about the station's own corner, 100 m from the origin: still consistent
        assert_eq!(net_votes(&far, &shifted(100.0)), vec![-1, -1, -1]);
    }

    #[test]
    fn one_bad_edge_shared_by_two_triangles_is_the_only_one_dropped() {
        let t = truth();
        let mut edges = Vec::new();
        for a in 0..4 {
            for b in (a + 1)..4 {
                let e = relative(&t, a, b);
                edges.push((a, b, if (a, b) == (1, 2) { multiply(&e, &rot_z(90.0, [0.0; 3])) } else { e }, 0.3));
            }
        }
        let mut kept = kept_from(&edges);
        let judged = drop_inconsistent(&mut kept, &boxes(4));
        assert_eq!(judged.dropped.iter().map(|p| (p.a, p.b, p.verdict)).collect::<Vec<_>>(), vec![(1, 2, "inconsistent")]);
        assert!(judged.unresolved.is_empty());
        assert_eq!(kept.len(), 5);
    }

    #[test]
    fn an_isolated_bad_triangle_is_a_tie_decided_by_the_inlier_ratio_and_reported_unresolved() {
        let t = truth();
        let kept_edges = [
            (0, 1, relative(&t, 0, 1), 0.4),
            (1, 2, multiply(&relative(&t, 1, 2), &rot_z(90.0, [0.0; 3])), 0.1),
            (0, 2, relative(&t, 0, 2), 0.3),
        ];
        let mut kept = kept_from(&kept_edges);
        let judged = drop_inconsistent(&mut kept, &boxes(3));
        assert_eq!(judged.dropped.len(), 1);
        assert_eq!((judged.dropped[0].a, judged.dropped[0].b), (1, 2));
        assert_eq!(judged.unresolved.len(), 1);
        assert_eq!(judged.unresolved[0].dropped, [1, 2]);
        assert_eq!(judged.unresolved[0].surviving, vec![[0, 1], [0, 2]]);
        // the right edge can lose: with the wrong one the strongest, the right weak edge goes and the wrong one survives
        let mut unlucky = kept_from(&[kept_edges[0], (1, 2, kept_edges[1].2, 0.9), kept_edges[2]]);
        let judged = drop_inconsistent(&mut unlucky, &boxes(3));
        assert_eq!((judged.dropped[0].a, judged.dropped[0].b), (0, 2));
        assert_eq!(judged.unresolved.len(), 1);
    }
}
