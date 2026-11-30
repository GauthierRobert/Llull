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
/// A distinct alignment whose geometric overlap is at least this fraction of the chosen one's makes the answer ambiguous.
const AMBIGUITY_OVERLAP: f64 = 0.9;
/// A sampled hypothesis is remembered as a candidate when it explains this fraction of the running best's matches (the true rival of a
/// symmetric scene splits the matches with the best, so this is far below AMBIGUITY_OVERLAP).
const CANDIDATE_SUPPORT: f64 = 0.15;
/// While sampling, two candidates closer than this multiple of the sameness limits are one alignment (noisy 3-point copies of one pose).
const LOOSE_FACTOR: f64 = 2.0;
/// Most RANSAC samples one call accepts.
pub const MAX_ITERATIONS: u32 = 1_000_000;
/// A sampled triple is used when its edges agree within this ratio and it is not near-collinear.
const EDGE_AGREEMENT: f64 = 0.9;
const MIN_SIN: f64 = 0.2;
/// Distinct candidate alignments kept while sampling (the weakest is evicted).
const MAX_CANDIDATES: usize = 512;
/// Distinct refit candidates polished and scored (strongest first).
const MAX_SCORED: usize = 64;
const POLISH_STEPS: usize = 6;

#[derive(Debug, Clone)]
pub struct GlobalSettings {
    /// Voxel edge in metres; None = diagonal / 60, at least twice the median spacing, grown until both clouds fit the feature cap.
    pub voxel: Option<f64>,
    pub iterations: u32,
    pub seed: u64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rival {
    /// Geometric overlap of the moving feature points at the rival alignment.
    pub overlap: f64,
    pub rotation_deg: f64,
    pub translation_m: f64,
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
    /// The strongest distinct alternative alignment, relative to the result.
    pub strongest_alternative: Option<Rival>,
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

/// For each row of `from`: its two nearest rows of `to` with their squared feature distances.
fn nearest_two(from: &[[f64; DIM]], to: &[[f64; DIM]]) -> Vec<[(usize, f64); 2]> {
    from.par_iter()
        .map(|row| {
            let mut found = [(0, f64::INFINITY); 2];
            for (j, other) in to.iter().enumerate() {
                let d = squared_distance(row, other);
                if d < found[0].1 {
                    found = [(j, d), found[0]];
                } else if d < found[1].1 {
                    found[1] = (j, d);
                }
            }
            found
        })
        .collect()
}

/// For each row of `from`: the nearest row of `to`, and whether it beats the second nearest by `RATIO` (squared distances compare squared).
fn nearest_rows(from: &[[f64; DIM]], to: &[[f64; DIM]]) -> Vec<(usize, bool)> {
    nearest_two(from, to).into_iter().map(|[(best, d1), (_, d2)]| (best, d1 <= RATIO * RATIO * d2)).collect()
}

/// The two nearest fixed features of every moving feature, no ratio test and no mutual check (the ambiguity pass: the copy of a symmetric
/// scene that the strict matching dropped is among them), as pairs of positions (moving, fixed).
fn loose_pairs(moving: &Features, fixed: &Features) -> Vec<(Vec3, Vec3)> {
    nearest_two(&moving.values, &fixed.values)
        .iter()
        .enumerate()
        .flat_map(|(i, two)| two.iter().filter(|(_, d)| d.is_finite()).map(move |(j, _)| (i, *j)))
        .map(|(i, j)| (moving.points[i], fixed.points[j]))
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

/// Whether `other` differs from `reference` by more than `factor` times the sameness limits (rotation or translation).
fn is_distinct(reference: &Mat4, other: &Mat4, band: f64, factor: f64) -> bool {
    let Some(inverse) = invert_affine(reference) else { return true };
    let relative = multiply(&inverse, other);
    rotation_angle_deg(&relative) > factor * SAME_ROTATION_DEG
        || norm(&[relative[3], relative[7], relative[11]]) > factor * SAME_TRANSLATION_BANDS * band
}

/// Keeps `candidate` unless it is a noisy copy of a stronger one: one slot per loosely distinct alignment, at most MAX_CANDIDATES.
fn remember(candidates: &mut Vec<Hypothesis>, candidate: Hypothesis, band: f64) {
    if let Some(same) = candidates.iter_mut().find(|c| !is_distinct(&c.transform, &candidate.transform, band, LOOSE_FACTOR)) {
        if candidate.inliers > same.inliers {
            *same = candidate;
        }
    } else if candidates.len() < MAX_CANDIDATES {
        candidates.push(candidate);
    } else if let Some((weakest, _)) = candidates.iter().enumerate().min_by_key(|(_, c)| c.inliers) {
        if candidates[weakest].inliers < candidate.inliers {
            candidates[weakest] = candidate;
        }
    }
}

/// The best hypothesis over `iterations` seeded samples, and the distinct candidate alignments with at least CANDIDATE_SUPPORT of its matches.
fn ransac(pairs: &[(Vec3, Vec3)], band: f64, settings: &GlobalSettings) -> (Option<Hypothesis>, Vec<Hypothesis>) {
    let mut rng = Rng::new(settings.seed);
    let mut best: Option<Hypothesis> = None;
    let mut candidates: Vec<Hypothesis> = Vec::new();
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
        if inliers >= MIN_INLIERS && inliers as f64 >= CANDIDATE_SUPPORT * running as f64 {
            remember(&mut candidates, Hypothesis { inliers, transform }, band);
        }
        if inliers > running {
            best = Some(Hypothesis { inliers, transform });
            candidates.retain(|c| c.inliers as f64 >= CANDIDATE_SUPPORT * inliers as f64);
        }
    }
    (best, candidates)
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

/// A candidate alignment with its geometric score.
struct Scored {
    transform: Mat4,
    inliers: usize,
    overlap: f64,
    rms: f64,
}

/// A few closest-point steps on the feature points (within `band`): candidates that are noisy copies of one pose converge onto it, so the
/// distinctness test below compares poses and not sampling noise.
fn polish(start: &Mat4, moving: &[Vec3], fixed: &KdTree, band: f64) -> Mat4 {
    let mut transform = *start;
    for _ in 0..POLISH_STEPS {
        let (m, f): (Vec<Vec3>, Vec<Vec3>) = moving
            .iter()
            .filter_map(|p| {
                let moved = linalg::apply(&transform, p);
                fixed.nearest(&moved, None).filter(|(_, d)| *d <= band).map(|(j, _)| (*p, *fixed.point(j)))
            })
            .unzip();
        if m.len() < 3 {
            break;
        }
        transform = horn(&m, &f);
    }
    transform
}

/// Candidates refit on their own inliers (match count order), tight duplicates dropped, then polished and scored by the geometric overlap of
/// the moving feature points against the fixed cloud (not by match count: a symmetric scene splits the matches between its copies).
fn score_candidates(candidates: &[Hypothesis], pairs: &[(Vec3, Vec3)], moving: &[Vec3], fixed: &KdTree, band: f64) -> Vec<Scored> {
    let mut ordered: Vec<&Hypothesis> = candidates.iter().collect();
    ordered.sort_by_key(|c| std::cmp::Reverse(c.inliers));
    let mut refit: Vec<Mat4> = Vec::new();
    for candidate in ordered {
        let transform = refine(&candidate.transform, pairs, band);
        if refit.len() < MAX_SCORED && refit.iter().all(|t| is_distinct(t, &transform, band, 1.0)) {
            refit.push(transform);
        }
    }
    let polished: Vec<Mat4> = refit.par_iter().map(|t| polish(t, moving, fixed, band)).collect();
    let mut scored: Vec<Scored> = Vec::new();
    for transform in polished {
        if scored.iter().any(|s| !is_distinct(&s.transform, &transform, band, 1.0)) {
            continue;
        }
        let (overlap, rms) = overlap_rms(&transform, moving, fixed, band);
        scored.push(Scored { transform, inliers: count_inliers(&transform, pairs, band), overlap, rms });
    }
    scored
}

/// The distinct alignments (beyond LOOSE_FACTOR times the sameness limits from `chosen`) that explain the moving cloud almost as well:
/// among the strict-pass candidates, and among a second RANSAC over the loose pairs NOT explained by `chosen` (the copy of a symmetric scene
/// loses the strict mutual / ratio matching to its twin).
fn find_rivals(
    chosen: &Scored,
    scored: &[Scored],
    features: (&Features, &Features),
    fixed: &KdTree,
    band: f64,
    settings: &GlobalSettings,
) -> Vec<Scored> {
    let (moving, fixed_features) = features;
    let unexplained: Vec<(Vec3, Vec3)> = loose_pairs(moving, fixed_features)
        .into_iter()
        .filter(|(m, f)| distance(&linalg::apply(&chosen.transform, m), f) >= band)
        .collect();
    let mut pool: Vec<Scored> =
        scored.iter().map(|s| Scored { transform: s.transform, inliers: s.inliers, overlap: s.overlap, rms: s.rms }).collect();
    if unexplained.len() >= MIN_INLIERS {
        let (_, candidates) = ransac(&unexplained, band, settings);
        pool.extend(score_candidates(&candidates, &unexplained, &moving.points, fixed, band));
    }
    let mut rivals: Vec<Scored> = Vec::new();
    for s in pool {
        let far = is_distinct(&chosen.transform, &s.transform, band, LOOSE_FACTOR);
        if far
            && s.overlap >= AMBIGUITY_OVERLAP * chosen.overlap
            && rivals.iter().all(|r| is_distinct(&r.transform, &s.transform, band, LOOSE_FACTOR))
        {
            rivals.push(s);
        }
    }
    rivals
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
///   or no shared geometry); `ambiguous` true when a distinct alignment reaches >= 90 % of the chosen alignment's geometric overlap (symmetric scene)
pub fn register_global(fixed: &[Vec3], moving: &[Vec3], settings: &GlobalSettings) -> CloudResult<GlobalResult> {
    if settings.iterations == 0 || settings.iterations > MAX_ITERATIONS {
        return Err(CloudError::input(format!("params.iterations must be 1 to {MAX_ITERATIONS}")));
    }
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
    let (best, candidates) = ransac(&pairs, band, settings);
    best.filter(|b| b.inliers >= MIN_INLIERS && b.inliers as f64 >= MIN_INLIER_RATIO * pairs.len() as f64).ok_or_else(|| {
        no_match(format!(
            "no alignment explains {MIN_INLIERS} matches and {} % of the {} feature matches",
            MIN_INLIER_RATIO * 100.0,
            pairs.len()
        ))
    })?;
    let fixed_tree = KdTree::build(&fixed_features.points);
    let scored = score_candidates(&candidates, &pairs, &moving_features.points, &fixed_tree, band);
    let chosen = scored
        .iter()
        .max_by(|a, b| a.overlap.total_cmp(&b.overlap).then(a.inliers.cmp(&b.inliers)))
        .ok_or_else(|| no_match("no candidate alignment survived the refit".to_string()))?;
    let rivals = find_rivals(chosen, &scored, (&moving_features, &fixed_features), &fixed_tree, band, settings);
    let strongest_alternative = rivals.iter().max_by(|a, b| a.overlap.total_cmp(&b.overlap)).and_then(|r| {
        let relative = multiply(&invert_affine(&chosen.transform)?, &r.transform);
        Some(Rival {
            overlap: r.overlap,
            rotation_deg: rotation_angle_deg(&relative),
            translation_m: norm(&[relative[3], relative[7], relative[11]]),
        })
    });
    Ok(GlobalResult {
        transform: chosen.transform,
        rms: chosen.rms,
        overlap: chosen.overlap,
        inlier_ratio: chosen.inliers as f64 / pairs.len() as f64,
        correspondences: pairs.len(),
        inliers: chosen.inliers,
        voxel,
        inlier_band: band,
        iterations: settings.iterations,
        ambiguous: !rivals.is_empty(),
        alternatives: rivals.len(),
        strongest_alternative,
        fixed_points: fixed_features.points.len(),
        moving_points: moving_features.points.len(),
        converged: true,
        fixed_spacing: voxel,
    })
}
