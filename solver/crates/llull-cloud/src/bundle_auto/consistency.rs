//! Gross loop-consistency of the kept pairs. The global registration has no ground truth: a wrong alignment can pass its own overlap and
//! ambiguity tests (a flat floor and walls slide onto themselves). Three stations pairwise linked must close: `E_ik⁻¹ E_ij E_jk` is the identity
//! within the coarse accuracy of the alignments. Every triangle of kept edges votes consistent / inconsistent on its three edges; the edge with
//! the most net inconsistent votes (ties: the lower RANSAC inlier ratio, then the lower distinctive overlap, then the higher index) is dropped and the votes recounted, until none is net
//! inconsistent. An edge on no triangle is not judged here (the bundle's own cycle report measures longer loops).

use super::PairReport;
use crate::bundle::BundleEdge;
use crate::linalg::{invert_affine, multiply, norm, rotation_angle_deg};
use std::collections::BTreeMap;

/// A closure beyond this rotation (degrees) is a wrong alignment, not coarseness (the global result is good to a few degrees).
pub(super) const LOOP_ROTATION_DEG: f64 = 15.0;
/// ... or beyond this fraction of the largest station's bounding-box diagonal in translation.
pub(super) const LOOP_TRANSLATION_FRACTION: f64 = 0.1;

type Kept = Vec<(PairReport, BundleEdge)>;

/// Net votes `inconsistent - consistent` of every kept edge over the triangles it sits on.
fn net_votes(kept: &Kept, tolerance_m: f64) -> Vec<i64> {
    let index: BTreeMap<(usize, usize), usize> = kept.iter().enumerate().map(|(i, (_, e))| ((e.a, e.b), i)).collect();
    let count = kept.iter().map(|(_, e)| e.b).max().map_or(0, |m| m + 1);
    let mut net = vec![0_i64; kept.len()];
    for i in 0..count {
        for j in (i + 1)..count {
            for k in (j + 1)..count {
                let (Some(&ij), Some(&jk), Some(&ik)) = (index.get(&(i, j)), index.get(&(j, k)), index.get(&(i, k))) else { continue };
                let closure = invert_affine(&kept[ik].1.initial)
                    .map(|inverse| multiply(&inverse, &multiply(&kept[ij].1.initial, &kept[jk].1.initial)));
                let consistent =
                    closure.is_some_and(|c| rotation_angle_deg(&c) <= LOOP_ROTATION_DEG && norm(&[c[3], c[7], c[11]]) <= tolerance_m);
                for edge in [ij, jk, ik] {
                    net[edge] += if consistent { -1 } else { 1 };
                }
            }
        }
    }
    net
}

/// Drops the net-inconsistent edges one at a time; the dropped pairs come back with verdict `inconsistent` (in drop order).
pub(super) fn drop_inconsistent(kept: &mut Kept, tolerance_m: f64) -> Vec<PairReport> {
    let mut dropped = Vec::new();
    loop {
        let net = net_votes(kept, tolerance_m);
        let strength = |i: usize| (kept[i].0.inlier_ratio.unwrap_or(0.0), kept[i].0.core_overlap.unwrap_or(0.0));
        let worst = (0..kept.len()).filter(|&i| net[i] > 0).max_by(|&x, &y| {
            net[x].cmp(&net[y]).then(strength(y).0.total_cmp(&strength(x).0)).then(strength(y).1.total_cmp(&strength(x).1)).then(x.cmp(&y))
        });
        let Some(worst) = worst else { return dropped };
        let (mut report, _) = kept.remove(worst);
        report.verdict = "inconsistent";
        report.detail = Some(format!(
            "closes no triangle of kept pairs within {LOOP_ROTATION_DEG} degrees / {tolerance_m:.3} m ({} net inconsistent triangle vote(s))",
            net[worst]
        ));
        dropped.push(report);
    }
}
