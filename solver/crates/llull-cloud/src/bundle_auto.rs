//! Automatic edge discovery for the bundle (TECHNICAL_SPEC §13.16): from N stations alone, the pairs worth testing are ranked by the overlap
//! of the stations' bounding boxes as placed (ties: nearer centres, then index), the first `max_candidate_pairs` run the global registration
//! of §13.13 (FPFH + seeded RANSAC + the barrier ambiguity test) and a pair becomes a bundle edge, its transform the edge's `initial`, only
//! when the alignment is unambiguous, its overlap reaches `min_overlap` and it closes the triangles it sits on (`consistency`). Every other tested pair is dropped WITH its verdict (reported,
//! never silently used). Deterministic: a fixed pair order, the same seed per pair, sequential pairs; bounded: `MAX_CANDIDATE_PAIRS` pairs
//! and `MAX_TOTAL_SAMPLES` RANSAC samples over all of them.

mod consistency;

pub use consistency::Unresolved;

use crate::bundle::{check_stations, reduced_stations, BundleEdge, BundleSettings, StationSource};
use crate::cloud::Vec3;
use crate::error::{CloudError, CloudResult};
use crate::global::{register_global, GlobalSettings, Rival, MAX_ITERATIONS};
use crate::linalg::{self, multiply, Mat4};
use serde::Serialize;

/// Most station pairs one discovery tests (the global registration is the cost: ~seconds per pair).
pub const MAX_CANDIDATE_PAIRS: usize = 190;
pub const DEFAULT_CANDIDATE_PAIRS: usize = 45;
/// Default fraction of the moving feature points that must lie on the fixed station at the global alignment.
pub const DEFAULT_MIN_OVERLAP: f64 = 0.15;
pub const DEFAULT_ITERATIONS: u32 = 10_000;
/// Tested pairs x RANSAC samples per pair above this is refused before any point is read.
pub const MAX_TOTAL_SAMPLES: u64 = 5_000_000;
/// A reduced station under this many points cannot be matched (the global registration needs 100).
const MIN_GLOBAL_POINTS: usize = 100;
/// Dropped pairs spelled out in a refusal message.
const LISTED_DROPS: usize = 12;

#[derive(Debug, Clone)]
pub struct DiscoverySettings {
    pub max_candidate_pairs: usize,
    pub min_overlap: f64,
    /// RANSAC samples per pair.
    pub iterations: u32,
    pub seed: u64,
    /// Voxel of the global registration (metres); None = its automatic voxel.
    pub voxel: Option<f64>,
}

/// One tested pair: `a` is the fixed side, `b` the moving one (the edge's `initial` maps b's document frame onto a's).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairReport {
    pub a: usize,
    pub b: usize,
    /// Overlap of the two bounding boxes as placed, 0 to 1 (the ranking key).
    pub bounds_overlap: f64,
    /// `kept`, `ambiguous`, `low_overlap`, `no_match`, `too_few_points` or `inconsistent` (a kept pair that closes no triangle of kept pairs).
    pub verdict: &'static str,
    pub inlier_ratio: Option<f64>,
    pub overlap: Option<f64>,
    pub core_overlap: Option<f64>,
    pub rms: Option<f64>,
    pub alternatives: usize,
    pub strongest_alternative: Option<Rival>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    /// Pairs of distinct stations, and how many were tested (the first `tested` of the ranking).
    pub candidates: usize,
    pub tested: usize,
    pub truncated: bool,
    pub max_candidate_pairs: usize,
    pub min_overlap: f64,
    /// The triangle closure limits applied to the kept pairs (degrees; translation as a fraction below).
    pub loop_tolerance_deg: f64,
    /// Translation limit of a triangle closure, as a fraction of the largest bounding-box diagonal of its three stations.
    pub loop_tolerance_fraction: f64,
    pub seed: u64,
    pub ransac_iterations: u32,
    /// Drops decided only by the tie-break (several edges equally inconsistent): the surviving edges of the tie are unverified.
    pub unresolved: Vec<Unresolved>,
    /// The pairs that became edges, in edge order (a, b ascending), and the others in test order.
    pub edges: Vec<PairReport>,
    pub dropped: Vec<PairReport>,
}

pub struct Discovered {
    pub edges: Vec<BundleEdge>,
    pub discovery: Discovery,
}

fn axis_overlap(a: &(Vec3, Vec3), b: &(Vec3, Vec3), k: usize) -> f64 {
    let shared = a.1[k].min(b.1[k]) - a.0[k].max(b.0[k]);
    if shared < 0.0 {
        return 0.0;
    }
    let small = (a.1[k] - a.0[k]).min(b.1[k] - b.0[k]);
    if small <= 1e-9 {
        1.0
    } else {
        (shared / small).min(1.0)
    }
}

/// Product over the axes of the shared extent / the smaller box's extent.
fn bounds_overlap(a: &(Vec3, Vec3), b: &(Vec3, Vec3)) -> f64 {
    (0..3).map(|k| axis_overlap(a, b, k)).product()
}

fn centre_distance(a: &(Vec3, Vec3), b: &(Vec3, Vec3)) -> f64 {
    (0..3).map(|k| ((a.0[k] + a.1[k]) - (b.0[k] + b.1[k])) / 2.0).map(|d| d * d).sum::<f64>().sqrt()
}

/// Every pair `a < b`, best bounding-box overlap first.
fn ranked_pairs(bounds: &[(Vec3, Vec3)]) -> Vec<(usize, usize, f64)> {
    let mut pairs: Vec<(usize, usize, f64, f64)> = (0..bounds.len())
        .flat_map(|a| ((a + 1)..bounds.len()).map(move |b| (a, b)))
        .map(|(a, b)| (a, b, bounds_overlap(&bounds[a], &bounds[b]), centre_distance(&bounds[a], &bounds[b])))
        .collect();
    pairs.sort_by(|x, y| y.2.total_cmp(&x.2).then(x.3.total_cmp(&y.3)).then((x.0, x.1).cmp(&(y.0, y.1))));
    pairs.into_iter().map(|(a, b, overlap, _)| (a, b, overlap)).collect()
}

/// The discovery settings and the cost bound, before any point is read. @failure SCN_REG_BUNDLE_LIMIT
fn check_discovery(stations: usize, d: &DiscoverySettings) -> CloudResult<usize> {
    if d.max_candidate_pairs == 0 || d.max_candidate_pairs > MAX_CANDIDATE_PAIRS {
        return Err(CloudError::new(
            "SCN_REG_BUNDLE_LIMIT",
            format!("maxCandidatePairs {} is outside 1..{MAX_CANDIDATE_PAIRS}", d.max_candidate_pairs),
        ));
    }
    if d.iterations == 0 || d.iterations > MAX_ITERATIONS {
        return Err(CloudError::new("SCN_REG_BUNDLE_LIMIT", format!("ransacIterations {} is outside 1..{MAX_ITERATIONS}", d.iterations)));
    }
    if !(d.min_overlap > 0.0 && d.min_overlap <= 1.0) {
        return Err(CloudError::input("params.minOverlap must be in (0, 1]"));
    }
    if d.voxel.is_some_and(|v| !(v.is_finite() && v > 0.0)) {
        return Err(CloudError::input("params.globalVoxelSize must be a positive number"));
    }
    let tested = (stations * (stations - 1) / 2).min(d.max_candidate_pairs);
    if tested as u64 * u64::from(d.iterations) > MAX_TOTAL_SAMPLES {
        return Err(CloudError::new(
            "SCN_REG_BUNDLE_LIMIT",
            format!(
                "{tested} pairs x {} RANSAC samples exceeds {MAX_TOTAL_SAMPLES}: lower maxCandidatePairs or ransacIterations",
                d.iterations
            ),
        ));
    }
    Ok(tested)
}

fn verdict_of(overlap: f64, ambiguous: bool, d: &DiscoverySettings) -> &'static str {
    if ambiguous {
        "ambiguous"
    } else if overlap < d.min_overlap {
        "low_overlap"
    } else {
        "kept"
    }
}

/// `T` found between stations shifted by `-centre` (the global registration rotates about the origin: far from it a fraction of a degree reads
/// as metres of translation and every pair would look ambiguous), back in the document frame: `U T S`.
fn unshift(transform: &Mat4, centre: &Vec3) -> Mat4 {
    let shift = |t: Vec3| linalg::rigid(&[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], &t);
    multiply(&shift(*centre), &multiply(transform, &shift(centre.map(|v| -v))))
}

/// One pair through the global registration. @failure only a real input error propagates: no match / too few points drop the pair.
fn test_pair(
    a: usize,
    b: usize,
    bounds_overlap: f64,
    scene: (&[Vec<Vec3>], &Vec3),
    d: &DiscoverySettings,
) -> CloudResult<(PairReport, Option<BundleEdge>)> {
    let (stations, centre) = scene;
    let mut report = PairReport {
        a,
        b,
        bounds_overlap,
        verdict: "too_few_points",
        inlier_ratio: None,
        overlap: None,
        core_overlap: None,
        rms: None,
        alternatives: 0,
        strongest_alternative: None,
        detail: None,
    };
    if stations[a].len() < MIN_GLOBAL_POINTS || stations[b].len() < MIN_GLOBAL_POINTS {
        report.detail = Some(format!(
            "{} / {} points after the voxel (the global registration needs {MIN_GLOBAL_POINTS})",
            stations[a].len(),
            stations[b].len()
        ));
        return Ok((report, None));
    }
    let settings = GlobalSettings { voxel: d.voxel, iterations: d.iterations, seed: d.seed };
    match register_global(&stations[a], &stations[b], &settings) {
        Ok(found) => {
            report.verdict = verdict_of(found.overlap, found.ambiguous, d);
            report.inlier_ratio = Some(found.inlier_ratio);
            report.overlap = Some(found.overlap);
            report.core_overlap = Some(found.core_overlap);
            report.rms = Some(found.rms);
            report.alternatives = found.alternatives;
            report.strongest_alternative = found.strongest_alternative;
            let edge = (report.verdict == "kept").then_some(BundleEdge { a, b, initial: unshift(&found.transform, centre) });
            Ok((report, edge))
        }
        Err(error) if error.code == "SCN_REG_GLOBAL_NO_MATCH" => {
            report.verdict = "no_match";
            report.detail = Some(error.message);
            Ok((report, None))
        }
        Err(error) if error.message.contains("voxelSize") => Err(CloudError::new(
            error.code,
            error.message.replace("params.voxelSize", "params.globalVoxelSize").replace("voxelSize", "globalVoxelSize"),
        )),
        Err(error) => Err(error),
    }
}

/// Connected components of the stations over `edges`, each ascending, ordered by first station.
fn components(count: usize, edges: &[BundleEdge]) -> Vec<Vec<usize>> {
    let mut label: Vec<usize> = (0..count).collect();
    for edge in edges {
        let (from, to) = (label[edge.a].max(label[edge.b]), label[edge.a].min(label[edge.b]));
        for l in label.iter_mut().filter(|l| **l == from) {
            *l = to;
        }
    }
    (0..count).filter(|&s| label[s] == s).map(|root| (0..count).filter(|&s| label[s] == root).collect()).collect()
}

fn drops_text(dropped: &[PairReport]) -> String {
    let listed: Vec<String> = dropped.iter().take(LISTED_DROPS).map(|p| format!("{}-{} {}", p.a, p.b, p.verdict)).collect();
    let more = dropped.len().saturating_sub(LISTED_DROPS);
    if dropped.is_empty() {
        "no pair was tested away".to_string()
    } else if more > 0 {
        format!("dropped pairs: {} (+{more} more)", listed.join(", "))
    } else {
        format!("dropped pairs: {}", listed.join(", "))
    }
}

fn kept_text(edges: &[BundleEdge]) -> String {
    if edges.is_empty() {
        return "none".to_string();
    }
    edges.iter().map(|e| format!("{}-{}", e.a, e.b)).collect::<Vec<_>>().join(", ")
}

/// Finds the bundle edges of `source` (the stations as placed) by testing the best-ranked pairs with the global registration.
/// A kept pair that closes no triangle of kept pairs is dropped `inconsistent` (`consistency`).
/// @failure SCN_REG_BUNDLE_LIMIT (counts, caps, the sample budget), SCN_REG_BUNDLE_DISCONNECTED (the kept pairs leave several groups of stations:
///   the message lists the groups and the dropped pairs with their verdicts), SCN_REG_BUNDLE_TOO_FEW_POINTS, NATIVE_JOB_INPUT (bad settings)
pub fn discover(source: &dyn StationSource, settings: &BundleSettings, d: &DiscoverySettings) -> CloudResult<Discovered> {
    let count = source.count();
    check_stations(count, settings)?;
    let tested = check_discovery(count, d)?;
    let bounds = (0..count).map(|i| source.bounds(i)).collect::<CloudResult<Vec<_>>>()?;
    let ranked = ranked_pairs(&bounds);
    let centre = [0, 1, 2].map(|k| bounds.iter().map(|b| (b.0[k] + b.1[k]) / 2.0).sum::<f64>() / count as f64);
    let stations: Vec<Vec<Vec3>> = reduced_stations(source, settings)?
        .iter()
        .map(|s| s.iter().map(|p| [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]]).collect())
        .collect();
    let (mut kept, mut dropped): (Vec<(PairReport, BundleEdge)>, Vec<PairReport>) = (Vec::new(), Vec::new());
    for &(a, b, score) in ranked.iter().take(tested) {
        match test_pair(a, b, score, (&stations, &centre), d)? {
            (report, Some(edge)) => kept.push((report, edge)),
            (report, None) => dropped.push(report),
        }
    }
    let judged = consistency::drop_inconsistent(&mut kept, &bounds);
    dropped.extend(judged.dropped);
    kept.sort_by_key(|(report, _)| (report.a, report.b));
    let (reports, edges): (Vec<PairReport>, Vec<BundleEdge>) = kept.into_iter().unzip();
    let groups = components(count, &edges);
    if groups.len() > 1 {
        return Err(CloudError::new(
            "SCN_REG_BUNDLE_DISCONNECTED",
            format!(
                "automatic discovery kept {} of {tested} tested pair(s) and leaves {} separate groups of stations {groups:?} (numbers are positions in `stations`); {}; kept pairs: {}",
                edges.len(),
                groups.len(),
                drops_text(&dropped),
                kept_text(&edges)
            ),
        ));
    }
    let candidates = ranked.len();
    Ok(Discovered {
        edges,
        discovery: Discovery {
            candidates,
            tested,
            truncated: tested < candidates,
            max_candidate_pairs: d.max_candidate_pairs,
            min_overlap: d.min_overlap,
            loop_tolerance_deg: consistency::LOOP_ROTATION_DEG,
            loop_tolerance_fraction: consistency::LOOP_TRANSLATION_FRACTION,
            seed: d.seed,
            ransac_iterations: d.iterations,
            unresolved: judged.unresolved,
            edges: reports,
            dropped,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boxes_are_ranked_by_shared_extent_then_by_nearer_centres_then_by_index() {
        let unit = |x: f64| ([x, 0.0, 0.0], [x + 1.0, 1.0, 1.0]);
        // 0 and 1 share half the extent along x, 2 is disjoint, 3 coincides with 0
        let bounds = [unit(0.0), unit(0.5), unit(5.0), unit(0.0)];
        let ranked = ranked_pairs(&bounds);
        assert_eq!(ranked.iter().map(|&(a, b, _)| (a, b)).collect::<Vec<_>>(), vec![(0, 3), (0, 1), (1, 3), (1, 2), (0, 2), (2, 3)]);
        assert_eq!(ranked[0].2, 1.0);
        assert!((ranked[1].2 - 0.5).abs() < 1e-12);
        assert_eq!(ranked[3].2, 0.0);
        // a flat box (zero extent along z) still overlaps what it lies within
        assert_eq!(bounds_overlap(&([0.0, 0.0, 0.5], [1.0, 1.0, 0.5]), &unit(0.0)), 1.0);
    }

    #[test]
    fn components_group_the_stations_linked_by_edges() {
        let edge = |a, b| BundleEdge { a, b, initial: crate::linalg::IDENTITY };
        assert_eq!(components(5, &[edge(0, 1), edge(3, 4)]), vec![vec![0, 1], vec![2], vec![3, 4]]);
        assert_eq!(components(3, &[edge(0, 1), edge(1, 2)]), vec![vec![0, 1, 2]]);
    }
}
