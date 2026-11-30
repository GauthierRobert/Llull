//! Global registration without targets (FR-SCN-24, TECHNICAL_SPEC §13.13): voxel downsample, sign-invariant FPFH-style features
//! (Rusu 2009, with unsigned normals), mutual + ratio-tested feature matches, seeded RANSAC over triples with Horn 1987, inlier refit,
//! and an ambiguity check against other distinct hypotheses of nearly the same support. Deterministic: ordered voxel keys, a seeded
//! xorshift generator, strict-greater hypothesis replacement. The result is a COARSE alignment (accuracy of the order of the voxel):
//! it is meant to start the ICP, and `ambiguous` / the refusals name the cases where it must not be trusted.

use crate::cloud::Vec3;
use crate::error::{CloudError, CloudResult};
use crate::kdtree::{median_spacing, KdTree, Rng};
use crate::linalg::{self, cross, distance, dot, invert_affine, mean, multiply, norm, rotation_angle_deg, sub, Mat4};
use crate::normals::pca_normals_within;
use crate::register::horn;
use rayon::prelude::*;
use std::collections::BTreeMap;

const BINS: usize = 8;
const DIM: usize = 3 * BINS;
/// Feature points kept per cloud: bounds the brute-force matching (2 × MAX² × DIM flops).
const MAX_FEATURE_POINTS: usize = 6000;
/// A match is kept when the best feature distance is below `RATIO` × the second best (a featureless or repeated region fails it).
const RATIO: f64 = 0.9;
const MIN_INLIERS: usize = 6;
/// The best hypothesis must explain this fraction of the matches, else the matches are noise (a featureless or repeated scene).
const MIN_INLIER_RATIO: f64 = 0.1;
/// Two hypotheses are the same alignment below these differences (rotation degrees, translation in inlier bands).
const SAME_ROTATION_DEG: f64 = 5.0;
const SAME_TRANSLATION_BANDS: f64 = 3.0;
/// An alternative this close to the best support makes the answer ambiguous.
const AMBIGUITY_SUPPORT: f64 = 0.9;
/// A sampled triple is used when its edges agree within this ratio and it is not near-collinear.
const EDGE_AGREEMENT: f64 = 0.9;
const MIN_SIN: f64 = 0.2;
/// Hypotheses refit when checking ambiguity (strongest first; the sort is stable, so ties keep the sampling order).
const MAX_RIVALS: usize = 256;

#[derive(Debug, Clone)]
pub struct GlobalSettings {
    /// Voxel edge in metres; None = diagonal / 60, at least twice the median spacing, grown until both clouds fit the feature cap.
    pub voxel: Option<f64>,
    pub iterations: u32,
    pub seed: u64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalResult {
    /// Moving document frame → fixed document frame.
    pub transform: Mat4,
    pub rms: f64,
    /// Fraction of the moving feature points with a fixed point within the inlier band at the result.
    pub overlap: f64,
    pub inlier_ratio: f64,
    pub correspondences: usize,
    pub inliers: usize,
    pub voxel: f64,
    pub inlier_band: f64,
    pub iterations: u32,
    pub ambiguous: bool,
    pub alternatives: usize,
    /// The strongest distinct alternative: (inliers, rotation degrees, translation metres) relative to the result.
    pub strongest_alternative: Option<(usize, f64, f64)>,
    pub fixed_points: usize,
    pub moving_points: usize,
    pub converged: bool,
    /// The voxel: the RMS gate of the host compares against it.
    pub fixed_spacing: f64,
}

type Key = (i64, i64, i64);

/// One centroid per occupied voxel, in key order.
fn voxel_downsample(points: &[Vec3], voxel: f64) -> Vec<Vec3> {
    let mut cells: BTreeMap<Key, (Vec3, usize)> = BTreeMap::new();
    for p in points {
        let key = ((p[0] / voxel).floor() as i64, (p[1] / voxel).floor() as i64, (p[2] / voxel).floor() as i64);
        let cell = cells.entry(key).or_insert(([0.0; 3], 0));
        for (sum, value) in cell.0.iter_mut().zip(p) {
            *sum += value;
        }
        cell.1 += 1;
    }
    cells.values().map(|(sum, n)| [sum[0] / *n as f64, sum[1] / *n as f64, sum[2] / *n as f64]).collect()
}

fn diagonal(points: &[Vec3]) -> f64 {
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in points {
        for k in 0..3 {
            low[k] = low[k].min(p[k]);
            high[k] = high[k].max(p[k]);
        }
    }
    norm(&sub(&high, &low))
}

/// The voxel and both downsampled clouds.
fn downsample_both(fixed: &[Vec3], moving: &[Vec3], requested: Option<f64>) -> CloudResult<(f64, Vec<Vec3>, Vec<Vec3>)> {
    let spacing = median_spacing(&KdTree::build(fixed), 2000);
    let extent = diagonal(fixed).max(diagonal(moving));
    let mut voxel = requested.unwrap_or_else(|| (extent / 60.0).max(2.0 * spacing));
    if !(voxel.is_finite() && voxel > 0.0) {
        return Err(CloudError::input("params.voxelSize must be a positive number"));
    }
    for _ in 0..16 {
        let (f, m) = (voxel_downsample(fixed, voxel), voxel_downsample(moving, voxel));
        if (f.len() <= MAX_FEATURE_POINTS && m.len() <= MAX_FEATURE_POINTS) || requested.is_some() {
            if f.len() > MAX_FEATURE_POINTS || m.len() > MAX_FEATURE_POINTS {
                return Err(CloudError::input(format!(
                    "voxelSize {voxel} leaves {} / {} points; the feature stage takes {MAX_FEATURE_POINTS}: raise it",
                    f.len(),
                    m.len()
                )));
            }
            return Ok((voxel, f, m));
        }
        voxel *= 1.3;
    }
    Err(CloudError::input("the clouds cannot be reduced to the feature point cap"))
}

struct Features {
    points: Vec<Vec3>,
    values: Vec<[f64; DIM]>,
}

fn bin(v: f64) -> usize {
    ((v * BINS as f64) as usize).min(BINS - 1)
}

/// Sign-invariant pair features of (point, normal) pairs: the two |normal · d| sorted, and |n_s · n_t|.
fn pair_features(ps: &Vec3, ns: &Vec3, pt: &Vec3, nt: &Vec3) -> Option<[f64; 3]> {
    let d = sub(pt, ps);
    let length = norm(&d);
    if length < 1e-12 {
        return None;
    }
    let d = [d[0] / length, d[1] / length, d[2] / length];
    let (a, b) = (dot(ns, &d).abs(), dot(nt, &d).abs());
    Some([a.min(b), a.max(b), dot(ns, nt).abs()])
}

fn spfh(i: usize, points: &[Vec3], normals: &[Vec3], neighbours: &[usize]) -> [f64; DIM] {
    let mut h = [0.0; DIM];
    let mut count = 0.0;
    for &j in neighbours.iter().filter(|&&j| j != i) {
        if let Some(f) = pair_features(&points[i], &normals[i], &points[j], &normals[j]) {
            for (k, v) in f.iter().enumerate() {
                h[k * BINS + bin(*v)] += 1.0;
            }
            count += 1.0;
        }
    }
    if count > 0.0 {
        h.iter_mut().for_each(|v| *v *= 100.0 / count);
    }
    h
}

/// FPFH of every point: its own SPFH plus the distance-weighted SPFH of its neighbours, normalised to unit length.
fn fpfh(points: &[Vec3], normals: &[Vec3], radius: f64) -> Vec<[f64; DIM]> {
    let tree = KdTree::build(points);
    let neighbours: Vec<Vec<usize>> = (0..points.len()).into_par_iter().map(|i| tree.within(&points[i], radius)).collect();
    let simple: Vec<[f64; DIM]> = (0..points.len()).into_par_iter().map(|i| spfh(i, points, normals, &neighbours[i])).collect();
    (0..points.len())
        .into_par_iter()
        .map(|i| {
            let mut h = simple[i];
            let others: Vec<usize> = neighbours[i].iter().copied().filter(|&j| j != i).collect();
            for &j in &others {
                let w = 1.0 / distance(&points[i], &points[j]).max(1e-12) / others.len() as f64;
                for k in 0..DIM {
                    h[k] += w * simple[j][k] * radius;
                }
            }
            let length = h.iter().map(|v| v * v).sum::<f64>().sqrt();
            if length > 0.0 {
                h.iter_mut().for_each(|v| *v /= length);
            }
            h
        })
        .collect()
}

fn features(points: &[Vec3], voxel: f64) -> Features {
    let tree = KdTree::build(points);
    let viewpoint = mean(points);
    let normals = pca_normals_within(&tree, 2.0 * voxel, 5, &viewpoint);
    let kept: Vec<(Vec3, Vec3)> = points.iter().zip(&normals).filter_map(|(p, n)| n.map(|n| (*p, n))).collect();
    let (points, normals): (Vec<Vec3>, Vec<Vec3>) = kept.into_iter().unzip();
    let values = fpfh(&points, &normals, 5.0 * voxel);
    Features { points, values }
}

fn squared_distance(a: &[f64; DIM], b: &[f64; DIM]) -> f64 {
    a.iter().zip(b).map(|(x, y)| (x - y) * (x - y)).sum()
}

/// For each row of `from`: the nearest row of `to`, and whether it beats the second nearest by `RATIO` (squared distances compare squared).
fn nearest_rows(from: &[[f64; DIM]], to: &[[f64; DIM]]) -> Vec<(usize, bool)> {
    from.par_iter()
        .map(|row| {
            let (mut best, mut best_d, mut second_d) = (0, f64::INFINITY, f64::INFINITY);
            for (j, other) in to.iter().enumerate() {
                let d = squared_distance(row, other);
                if d < best_d {
                    second_d = best_d;
                    (best, best_d) = (j, d);
                } else if d < second_d {
                    second_d = d;
                }
            }
            (best, best_d <= RATIO * RATIO * second_d)
        })
        .collect()
}

/// Mutual nearest feature matches whose moving → fixed direction passes the ratio test: (moving index, fixed index).
fn correspondences(moving: &Features, fixed: &Features) -> Vec<(usize, usize)> {
    let forward = nearest_rows(&moving.values, &fixed.values);
    let backward = nearest_rows(&fixed.values, &moving.values);
    forward.iter().enumerate().filter(|(i, (j, ok))| *ok && backward[*j].0 == *i).map(|(i, (j, _))| (i, *j)).collect()
}

struct Hypothesis {
    inliers: usize,
    transform: Mat4,
}

fn count_inliers(transform: &Mat4, pairs: &[(Vec3, Vec3)], band: f64) -> usize {
    pairs.iter().filter(|(m, f)| distance(&linalg::apply(transform, m), f) < band).count()
}

/// A sampled triple is usable when the edges agree between the clouds and the triangle is not near-collinear.
fn usable_triple(m: &[Vec3; 3], f: &[Vec3; 3], min_edge: f64) -> bool {
    let edges = [(0, 1), (1, 2), (0, 2)];
    let consistent = edges.iter().all(|&(a, b)| {
        let (dm, df) = (distance(&m[a], &m[b]), distance(&f[a], &f[b]));
        dm >= min_edge && df >= min_edge && dm.min(df) >= EDGE_AGREEMENT * dm.max(df)
    });
    let sin = |p: &[Vec3; 3]| norm(&cross(&sub(&p[1], &p[0]), &sub(&p[2], &p[0]))) / (distance(&p[0], &p[1]) * distance(&p[0], &p[2]));
    consistent && sin(m) >= MIN_SIN && sin(f) >= MIN_SIN
}

/// The best hypothesis over `iterations` seeded samples, and every hypothesis with at least MIN_INLIERS of the running best's half.
fn ransac(pairs: &[(Vec3, Vec3)], band: f64, settings: &GlobalSettings) -> (Option<Hypothesis>, Vec<Hypothesis>) {
    let mut rng = Rng::new(settings.seed);
    let mut best: Option<Hypothesis> = None;
    let mut kept = Vec::new();
    for _ in 0..settings.iterations {
        let pick = [rng.below(pairs.len()), rng.below(pairs.len()), rng.below(pairs.len())];
        if pick[0] == pick[1] || pick[1] == pick[2] || pick[0] == pick[2] {
            continue;
        }
        let m = pick.map(|i| pairs[i].0);
        let f = pick.map(|i| pairs[i].1);
        if !usable_triple(&m, &f, 3.0 * band) {
            continue;
        }
        let transform = horn(&m, &f);
        let inliers = count_inliers(&transform, pairs, band);
        let running = best.as_ref().map_or(0, |b| b.inliers);
        if inliers >= MIN_INLIERS && inliers * 2 >= running {
            kept.push(Hypothesis { inliers, transform });
        }
        if inliers > running {
            best = Some(Hypothesis { inliers, transform });
        }
    }
    (best, kept)
}

/// Refit on the inliers of `start`, twice (the inlier set follows the refit).
fn refine(start: &Mat4, pairs: &[(Vec3, Vec3)], band: f64) -> Mat4 {
    let mut transform = *start;
    for _ in 0..2 {
        let inliers: Vec<&(Vec3, Vec3)> = pairs.iter().filter(|(m, f)| distance(&linalg::apply(&transform, m), f) < band).collect();
        if inliers.len() < 3 {
            break;
        }
        let (m, f): (Vec<Vec3>, Vec<Vec3>) = inliers.iter().map(|p| (p.0, p.1)).unzip();
        transform = horn(&m, &f);
    }
    transform
}

/// Whether `other` is a different alignment from `best` (rotation or translation beyond the sameness limits).
fn is_distinct(best: &Mat4, other: &Mat4, band: f64) -> bool {
    let Some(inverse) = invert_affine(best) else { return true };
    let relative = multiply(&inverse, other);
    rotation_angle_deg(&relative) > SAME_ROTATION_DEG || norm(&[relative[3], relative[7], relative[11]]) > SAME_TRANSLATION_BANDS * band
}

/// The sampled hypotheses with at least AMBIGUITY_SUPPORT of the best support that, once refit on their own inliers, are still a
/// different alignment from `transform` (a noisy 3-point copy of the best converges onto it and drops out): (inliers, transform).
fn distinct_rivals(kept: &[Hypothesis], transform: &Mat4, pairs: &[(Vec3, Vec3)], best_inliers: usize, band: f64) -> Vec<(usize, Mat4)> {
    let mut strong: Vec<&Hypothesis> = kept.iter().filter(|h| h.inliers as f64 >= AMBIGUITY_SUPPORT * best_inliers as f64).collect();
    strong.sort_by_key(|h| std::cmp::Reverse(h.inliers));
    strong
        .iter()
        .take(MAX_RIVALS)
        .map(|h| refine(&h.transform, pairs, band))
        .map(|t| (count_inliers(&t, pairs, band), t))
        .filter(|(inliers, t)| *inliers as f64 >= AMBIGUITY_SUPPORT * best_inliers as f64 && is_distinct(transform, t, band))
        .collect()
}

/// Overlap and RMS of the moving feature points against the fixed cloud at `transform`, within `band`.
fn overlap_rms(transform: &Mat4, moving: &[Vec3], fixed: &KdTree, band: f64) -> (f64, f64) {
    let near: Vec<f64> =
        moving.iter().filter_map(|p| fixed.nearest(&linalg::apply(transform, p), None)).map(|(_, d)| d).filter(|d| *d <= band).collect();
    let rms = if near.is_empty() { 0.0 } else { (near.iter().map(|d| d * d).sum::<f64>() / near.len() as f64).sqrt() };
    (near.len() as f64 / moving.len().max(1) as f64, rms)
}

/// Registers `moving` onto `fixed` (both in the document frame).
/// @failure < 3 matches or no hypothesis with MIN_INLIERS consistent matches -> SCN_REG_GLOBAL_NO_MATCH (featureless, too little overlap,
///   or no shared geometry); `ambiguous` true when a distinct alignment has >= 90 % of the best support (symmetric scene)
pub fn register_global(fixed: &[Vec3], moving: &[Vec3], settings: &GlobalSettings) -> CloudResult<GlobalResult> {
    let (voxel, fixed_cells, moving_cells) = downsample_both(fixed, moving, settings.voxel)?;
    let (fixed_features, moving_features) = (features(&fixed_cells, voxel), features(&moving_cells, voxel));
    let matches = correspondences(&moving_features, &fixed_features);
    let no_match = |detail: String| {
        CloudError::new(
            "SCN_REG_GLOBAL_NO_MATCH",
            format!("{detail} (voxel {voxel:.4} m, {} / {} feature points)", fixed_features.points.len(), moving_features.points.len()),
        )
    };
    if matches.len() < 3 {
        return Err(no_match(format!(
            "only {} distinctive feature matches: the clouds are featureless, symmetric or barely overlap",
            matches.len()
        )));
    }
    let pairs: Vec<(Vec3, Vec3)> = matches.iter().map(|&(m, f)| (moving_features.points[m], fixed_features.points[f])).collect();
    let band = 1.5 * voxel;
    let (best, kept) = ransac(&pairs, band, settings);
    let best = best.filter(|b| b.inliers >= MIN_INLIERS && b.inliers as f64 >= MIN_INLIER_RATIO * pairs.len() as f64).ok_or_else(|| {
        no_match(format!(
            "no alignment explains {MIN_INLIERS} matches and {} % of the {} feature matches",
            MIN_INLIER_RATIO * 100.0,
            pairs.len()
        ))
    })?;
    let transform = refine(&best.transform, &pairs, band);
    let rivals = distinct_rivals(&kept, &transform, &pairs, best.inliers, band);
    let alternatives = rivals.len();
    let strongest_alternative = rivals.iter().max_by_key(|r| r.0).and_then(|(inliers, other)| {
        let relative = multiply(&invert_affine(&transform)?, other);
        Some((*inliers, rotation_angle_deg(&relative), norm(&[relative[3], relative[7], relative[11]])))
    });
    let (overlap, rms) = overlap_rms(&transform, &moving_features.points, &KdTree::build(&fixed_features.points), band);
    Ok(GlobalResult {
        transform,
        rms,
        overlap,
        inlier_ratio: best.inliers as f64 / pairs.len() as f64,
        correspondences: pairs.len(),
        inliers: count_inliers(&transform, &pairs, band),
        voxel,
        inlier_band: band,
        iterations: settings.iterations,
        ambiguous: alternatives > 0,
        alternatives,
        strongest_alternative,
        fixed_points: fixed_features.points.len(),
        moving_points: moving_features.points.len(),
        converged: true,
        fixed_spacing: voxel,
    })
}
