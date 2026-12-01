//! Global registration without targets (FR-SCN-24, TECHNICAL_SPEC §13.13). `features`: voxel downsample, PCA normals, sign-invariant FPFH-style
//! features (Rusu 2009 structure, unsigned normals) and the matches. Here: seeded RANSAC over triples with Horn 1987, a bounded set of
//! distinct candidate alignments, their refit and polish, and the CHOICE by geometric overlap (of the distinctive points first), not by match
//! count. Ambiguity: a second RANSAC over the loose two-nearest-feature pairs the chosen pose does not explain finds a symmetric twin that the
//! strict matching lost; a rival is a polished pose more than a band or 3 degrees from the chosen one that keeps >= 90 % of its overlap on the
//! distinctive points AND has a BARRIER: a pose interpolated between the two scores under 90 % of the lower endpoint at half the band (a one-bay
//! shift along repeated pillars crosses a dip, a noisy near-copy of the chosen pose does not).
//! Deterministic: ordered voxel keys, a seeded xorshift generator, strict-greater replacement. The result is a COARSE alignment (accuracy of the
//! order of the voxel) meant to start the ICP.

pub(crate) mod features;

use crate::cloud::Vec3;
use crate::error::{CloudError, CloudResult};
use crate::kdtree::{KdTree, Rng};
use crate::linalg::{self, cross, distance, invert_affine, multiply, norm, rotation_angle_deg, sub, Mat4};
use crate::register::horn;
use features::{correspondences, downsample_both, features, loose_pairs, Features};
use rayon::prelude::*;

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
/// Fewer distinctive moving points than this and the core overlap uses every point.
const MIN_CORE_POINTS: usize = 20;
/// Alignments closer than this (bands, degrees) are not even tested for a barrier: the same pose.
const CONVERGED_BANDS: f64 = 1.0;
const CONVERGED_DEG: f64 = 3.0;
/// Poses interpolated between the chosen and a rival alignment for the barrier test.
const BARRIER_SAMPLES: usize = 5;
/// Two alignments are one pose unless some pose between them scores below this fraction of the lower endpoint (a one-bay shift crosses a dip,
/// a noisy near-copy does not).
const BARRIER_DROP: f64 = 0.9;
/// The barrier scores use this fraction of the inlier band: the full band forgives a shift of a pillar width, so no dip shows.
const BARRIER_BAND: f64 = 0.5;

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
    /// Overlap of the distinctive moving points at the rival alignment (compare with the chosen one's, same measure).
    pub overlap: f64,
    pub rotation_deg: f64,
    /// How far the moving cloud's centroid lands from where the chosen alignment puts it (frame independent, unlike the translation of a turn about the origin).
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
    /// The same on the DISTINCTIVE moving points only (edges, corners, curved surfaces; every point when there are too few): a flat floor or
    /// wall slides onto itself, so a wrong alignment keeps `overlap` high and loses this.
    pub core_overlap: f64,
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

/// Whether `other` differs from `reference` by more than `degrees` of rotation or `bands` inlier bands of translation.
fn differs(reference: &Mat4, other: &Mat4, band: f64, degrees: f64, bands: f64) -> bool {
    let Some(inverse) = invert_affine(reference) else { return true };
    let relative = multiply(&inverse, other);
    rotation_angle_deg(&relative) > degrees || norm(&[relative[3], relative[7], relative[11]]) > bands * band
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
    /// Overlap of the distinctive moving points only (edges, corners, curved surfaces): a pose shifted along a repeated structure keeps
    /// the flat floor and walls on themselves but misplaces what is distinctive.
    core: f64,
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
fn score_candidates(candidates: &[Hypothesis], pairs: &[(Vec3, Vec3)], moving: &Features, fixed: &KdTree, band: f64) -> Vec<Scored> {
    let mut ordered: Vec<&Hypothesis> = candidates.iter().collect();
    ordered.sort_by_key(|c| std::cmp::Reverse(c.inliers));
    let mut refit: Vec<Mat4> = Vec::new();
    for candidate in ordered {
        let transform = refine(&candidate.transform, pairs, band);
        if refit.len() < MAX_SCORED && refit.iter().all(|t| is_distinct(t, &transform, band, 1.0)) {
            refit.push(transform);
        }
    }
    let polished: Vec<Mat4> = refit.par_iter().map(|t| polish(t, &moving.points, fixed, band)).collect();
    let mut scored: Vec<Scored> = Vec::new();
    for transform in polished {
        if scored.iter().any(|s| !is_distinct(&s.transform, &transform, band, 1.0)) {
            continue;
        }
        let (overlap, rms) = overlap_rms(&transform, &moving.points, fixed, band);
        let core = core_overlap(&transform, moving, fixed, band);
        scored.push(Scored { transform, inliers: count_inliers(&transform, pairs, band), overlap, core, rms });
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
    let mut pool: Vec<Scored> = scored
        .iter()
        .map(|s| Scored { transform: s.transform, inliers: s.inliers, overlap: s.overlap, core: s.core, rms: s.rms })
        .collect();
    if unexplained.len() >= MIN_INLIERS {
        let (_, candidates) = ransac(&unexplained, band, settings);
        pool.extend(score_candidates(&candidates, &unexplained, moving, fixed, band));
    }
    let mut rivals: Vec<Scored> = Vec::new();
    for s in pool {
        let apart = |other: &Mat4| differs(other, &s.transform, band, CONVERGED_DEG, CONVERGED_BANDS);
        if apart(&chosen.transform)
            && s.core >= AMBIGUITY_OVERLAP * chosen.core
            && rivals.iter().all(|r| apart(&r.transform))
            && has_barrier(&chosen.transform, &s.transform, moving, fixed, band)
        {
            rivals.push(s);
        }
    }
    rivals
}

/// The pose `t` of the way from `from` to `to`: the rotation slerped about the relative axis, the translation interpolated linearly.
fn interpolate(from: &Mat4, to: &Mat4, t: f64) -> Mat4 {
    let Some(inverse) = invert_affine(from) else { return *to };
    let relative = multiply(&inverse, to);
    let angle = rotation_angle_deg(&relative).to_radians();
    let r = |i: usize, j: usize| relative[i * 4 + j];
    let mut axis = [r(2, 1) - r(1, 2), r(0, 2) - r(2, 0), r(1, 0) - r(0, 1)];
    if norm(&axis) < 1e-6 {
        // half a turn (or none): the axis is the column of R + I with the largest norm
        let columns = [0, 1, 2]
            .map(|j| [r(0, j) + f64::from(u8::from(j == 0)), r(1, j) + f64::from(u8::from(j == 1)), r(2, j) + f64::from(u8::from(j == 2))]);
        axis = columns.into_iter().max_by(|a, b| norm(a).total_cmp(&norm(b))).unwrap_or([0.0, 0.0, 1.0]);
    }
    let length = norm(&axis).max(1e-12);
    let half = 0.5 * t * angle;
    let q = [half.cos(), half.sin() * axis[0] / length, half.sin() * axis[1] / length, half.sin() * axis[2] / length];
    let step = linalg::rigid(&crate::register::quaternion_matrix(q), &[t * relative[3], t * relative[7], t * relative[11]]);
    multiply(from, &step)
}

/// Whether a pose between `a` and `b` scores below BARRIER_DROP of the lower endpoint's distinctive overlap (both at BARRIER_BAND of the band): then they are two
/// alignments with a dip between them, not one pose seen through noise.
fn has_barrier(a: &Mat4, b: &Mat4, moving: &Features, fixed: &KdTree, band: f64) -> bool {
    let tight = BARRIER_BAND * band;
    let lower = core_overlap(a, moving, fixed, tight).min(core_overlap(b, moving, fixed, tight));
    (1..=BARRIER_SAMPLES).any(|k| {
        let pose = interpolate(a, b, k as f64 / (BARRIER_SAMPLES + 1) as f64);
        core_overlap(&pose, moving, fixed, tight) < BARRIER_DROP * lower
    })
}

/// Overlap of the distinctive moving points (every point when there are too few) against the fixed cloud at `transform`, within `band`.
fn core_overlap(transform: &Mat4, moving: &Features, fixed: &KdTree, band: f64) -> f64 {
    let flagged: Vec<&Vec3> = moving.points.iter().zip(&moving.distinctive).filter(|(_, d)| **d).map(|(p, _)| p).collect();
    let points: Vec<&Vec3> = if flagged.len() >= MIN_CORE_POINTS { flagged } else { moving.points.iter().collect() };
    let near = points.iter().filter(|p| fixed.nearest(&linalg::apply(transform, p), None).is_some_and(|(_, d)| d <= band)).count();
    near as f64 / points.len().max(1) as f64
}

/// Overlap and RMS of the moving feature points against the fixed cloud at `transform`, within `band`.
fn overlap_rms(transform: &Mat4, moving: &[Vec3], fixed: &KdTree, band: f64) -> (f64, f64) {
    let near: Vec<f64> =
        moving.iter().filter_map(|p| fixed.nearest(&linalg::apply(transform, p), None)).map(|(_, d)| d).filter(|d| *d <= band).collect();
    let rms = if near.is_empty() { 0.0 } else { (near.iter().map(|d| d * d).sum::<f64>() / near.len() as f64).sqrt() };
    (near.len() as f64 / moving.len().max(1) as f64, rms)
}

/// Registers `moving` onto `fixed` (both in the document frame).
/// @failure < 3 strict matches, or no hypothesis explaining 6 matches and 10 % of them -> SCN_REG_GLOBAL_NO_MATCH (featureless, too little
///   overlap, or unlucky sampling: retry with more iterations or another seed); `ambiguous` true when another polished alignment keeps >= 90 %
///   of the chosen one's overlap on the distinctive points AND a pose between the two scores below 80 % of the lower endpoint (a repeated
///   structure or a symmetric scene); a bad voxel or iterations outside 1..=MAX_ITERATIONS -> NATIVE_JOB_INPUT
pub fn register_global(fixed: &[Vec3], moving: &[Vec3], settings: &GlobalSettings) -> CloudResult<GlobalResult> {
    if settings.iterations == 0 || settings.iterations > MAX_ITERATIONS {
        return Err(CloudError::input(format!("params.iterations must be 1 to {MAX_ITERATIONS}")));
    }
    let (fixed_centre, moving_centre) = (box_centre(fixed), box_centre(moving));
    let shift = |points: &[Vec3], c: &Vec3| -> Vec<Vec3> { points.iter().map(|p| [p[0] - c[0], p[1] - c[1], p[2] - c[2]]).collect() };
    let (voxel, fixed_cells, moving_cells) = downsample_both(&shift(fixed, &fixed_centre), &shift(moving, &moving_centre), settings.voxel)?;
    let mut result = register_cells(&fixed_cells, &moving_cells, voxel, settings)?;
    result.transform = unshift(&result.transform, &fixed_centre, &moving_centre);
    Ok(result)
}

/// Centre of the bounding box of `points` (the origin of an empty cloud).
fn box_centre(points: &[Vec3]) -> Vec3 {
    if points.is_empty() {
        return [0.0; 3];
    }
    [0, 1, 2].map(|k| {
        let (low, high) = points.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), p| (l.min(p[k]), h.max(p[k])));
        (low + high) / 2.0
    })
}

/// `T'` found between the fixed cloud shifted by `-fixed_centre` and the moving cloud shifted by `-moving_centre`, back in the document frame:
/// `translate(fixed_centre) T' translate(-moving_centre)`. Every rotation of the solve (RANSAC, rival test, barrier poses) is then about the
/// middle of each cloud, whatever the coordinates' origin and however far apart the two frames sit.
fn unshift(transform: &Mat4, fixed_centre: &Vec3, moving_centre: &Vec3) -> Mat4 {
    let shift = |t: Vec3| linalg::rigid(&[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], &t);
    multiply(&shift(*fixed_centre), &multiply(transform, &shift(moving_centre.map(|v| -v))))
}

/// The registration of the voxel cells (each cloud already centred on its own box: the voxel grid is laid on the shifted points).
fn register_cells(fixed_cells: &[Vec3], moving_cells: &[Vec3], voxel: f64, settings: &GlobalSettings) -> CloudResult<GlobalResult> {
    let (fixed_features, moving_features) = (features(fixed_cells, voxel), features(moving_cells, voxel));
    let matches = correspondences(&moving_features, &fixed_features);
    let no_match = |detail: String| {
        CloudError::new(
            "SCN_REG_GLOBAL_NO_MATCH",
            format!("{detail} (voxel {voxel:.4} m, {} / {} feature points)", fixed_features.points.len(), moving_features.points.len()),
        )
    };
    if matches.len() < 3 {
        return Err(no_match(format!(
            "only {} distinctive feature matches: the clouds are featureless, symmetric or barely overlap; with enough shared geometry retry with more ransacIterations or another seed",
            matches.len()
        )));
    }
    let pairs: Vec<(Vec3, Vec3)> = matches.iter().map(|&(m, f)| (moving_features.points[m], fixed_features.points[f])).collect();
    let band = 1.5 * voxel;
    let (best, candidates) = ransac(&pairs, band, settings);
    best.filter(|b| b.inliers >= MIN_INLIERS && b.inliers as f64 >= MIN_INLIER_RATIO * pairs.len() as f64).ok_or_else(|| {
        no_match(format!(
            "no alignment explains {MIN_INLIERS} matches and {} % of the {} feature matches: retry with more ransacIterations or another seed",
            MIN_INLIER_RATIO * 100.0,
            pairs.len()
        ))
    })?;
    let fixed_tree = KdTree::build(&fixed_features.points);
    let scored = score_candidates(&candidates, &pairs, &moving_features, &fixed_tree, band);
    let chosen = scored
        .iter()
        .max_by(|a, b| a.core.total_cmp(&b.core).then(a.overlap.total_cmp(&b.overlap)).then(a.inliers.cmp(&b.inliers)))
        .ok_or_else(|| no_match("no candidate alignment survived the refit".to_string()))?;
    let rivals = find_rivals(chosen, &scored, (&moving_features, &fixed_features), &fixed_tree, band, settings);
    let strongest_alternative = rivals.iter().max_by(|a, b| a.core.total_cmp(&b.core)).and_then(|r| {
        let relative = multiply(&invert_affine(&chosen.transform)?, &r.transform);
        let points = &moving_features.points;
        let mean = points.iter().fold([0.0; 3], |m, p| [m[0] + p[0], m[1] + p[1], m[2] + p[2]]).map(|v| v / points.len().max(1) as f64);
        Some(Rival {
            overlap: r.core,
            rotation_deg: rotation_angle_deg(&relative),
            translation_m: distance(&linalg::apply(&chosen.transform, &mean), &linalg::apply(&r.transform, &mean)),
        })
    });
    Ok(GlobalResult {
        transform: chosen.transform,
        rms: chosen.rms,
        overlap: chosen.overlap,
        core_overlap: chosen.core,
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
