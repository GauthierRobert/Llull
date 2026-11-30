//! The feature stage of global registration: voxel downsample, PCA normals, sign-invariant FPFH-style features and the feature matches
//! (strict mutual + ratio pass, and the loose two-nearest pairs of the ambiguity pass).

use crate::cloud::Vec3;
use crate::error::{CloudError, CloudResult};
use crate::kdtree::{median_spacing, KdTree};
use crate::linalg::{distance, dot, mean, norm, sub};
use crate::normals::pca_normals_within;
use rayon::prelude::*;
use std::collections::BTreeMap;

const BINS: usize = 8;
const DIM: usize = 3 * BINS;
/// Feature points kept per cloud: bounds the brute-force matching (2 × MAX² × DIM flops).
pub(super) const MAX_FEATURE_POINTS: usize = 6000;
/// A match is kept when the best feature distance is below `RATIO` × the second best (a featureless or repeated region fails it).
const RATIO: f64 = 0.9;
/// A point is on a flat patch when at least this fraction of its neighbour pairs have nearly parallel normals (|n . n'| > 7/8).
const PLANAR_MASS: f64 = 0.85;

type Key = (i64, i64, i64);

/// One centroid per occupied voxel, in key order.
pub(super) fn voxel_downsample(points: &[Vec3], voxel: f64) -> Vec<Vec3> {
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

pub(super) fn diagonal(points: &[Vec3]) -> f64 {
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
pub(super) fn downsample_both(fixed: &[Vec3], moving: &[Vec3], requested: Option<f64>) -> CloudResult<(f64, Vec<Vec3>, Vec<Vec3>)> {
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

pub(super) struct Features {
    pub(super) points: Vec<Vec3>,
    values: Vec<[f64; DIM]>,
    /// Per point: not on a flat patch (an edge, corner or curved surface), where a shifted pose shows.
    pub(super) distinctive: Vec<bool>,
}

pub(super) fn bin(v: f64) -> usize {
    ((v * BINS as f64) as usize).min(BINS - 1)
}

/// Sign-invariant pair features of (point, normal) pairs: the two |normal · d| sorted, and |n_s · n_t|.
pub(super) fn pair_features(ps: &Vec3, ns: &Vec3, pt: &Vec3, nt: &Vec3) -> Option<[f64; 3]> {
    let d = sub(pt, ps);
    let length = norm(&d);
    if length < 1e-12 {
        return None;
    }
    let d = [d[0] / length, d[1] / length, d[2] / length];
    let (a, b) = (dot(ns, &d).abs(), dot(nt, &d).abs());
    Some([a.min(b), a.max(b), dot(ns, nt).abs()])
}

pub(super) fn spfh(i: usize, points: &[Vec3], normals: &[Vec3], neighbours: &[usize]) -> [f64; DIM] {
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
pub(super) fn fpfh(points: &[Vec3], normals: &[Vec3], radius: f64) -> (Vec<[f64; DIM]>, Vec<bool>) {
    let tree = KdTree::build(points);
    let neighbours: Vec<Vec<usize>> = (0..points.len()).into_par_iter().map(|i| tree.within(&points[i], radius)).collect();
    let simple: Vec<[f64; DIM]> = (0..points.len()).into_par_iter().map(|i| spfh(i, points, normals, &neighbours[i])).collect();
    let values: Vec<[f64; DIM]> = (0..points.len())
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
        .collect();
    let distinctive = simple.iter().map(|h| h[3 * BINS - 1] < PLANAR_MASS * 100.0).collect();
    (values, distinctive)
}

pub(super) fn features(points: &[Vec3], voxel: f64) -> Features {
    let tree = KdTree::build(points);
    let viewpoint = mean(points);
    let normals = pca_normals_within(&tree, 2.0 * voxel, 5, &viewpoint);
    let kept: Vec<(Vec3, Vec3)> = points.iter().zip(&normals).filter_map(|(p, n)| n.map(|n| (*p, n))).collect();
    let (points, normals): (Vec<Vec3>, Vec<Vec3>) = kept.into_iter().unzip();
    let (values, distinctive) = fpfh(&points, &normals, 5.0 * voxel);
    Features { points, values, distinctive }
}

pub(super) fn squared_distance(a: &[f64; DIM], b: &[f64; DIM]) -> f64 {
    a.iter().zip(b).map(|(x, y)| (x - y) * (x - y)).sum()
}

/// For each row of `from`: its two nearest rows of `to` with their squared feature distances.
pub(super) fn nearest_two(from: &[[f64; DIM]], to: &[[f64; DIM]]) -> Vec<[(usize, f64); 2]> {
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
pub(super) fn nearest_rows(from: &[[f64; DIM]], to: &[[f64; DIM]]) -> Vec<(usize, bool)> {
    nearest_two(from, to).into_iter().map(|[(best, d1), (_, d2)]| (best, d1 <= RATIO * RATIO * d2)).collect()
}

/// The two nearest fixed features of every moving feature, no ratio test and no mutual check (the ambiguity pass: the copy of a symmetric
/// scene that the strict matching dropped is among them), as pairs of positions (moving, fixed).
pub(super) fn loose_pairs(moving: &Features, fixed: &Features) -> Vec<(Vec3, Vec3)> {
    nearest_two(&moving.values, &fixed.values)
        .iter()
        .enumerate()
        .flat_map(|(i, two)| two.iter().filter(|(_, d)| d.is_finite()).map(move |(j, _)| (i, *j)))
        .map(|(i, j)| (moving.points[i], fixed.points[j]))
        .collect()
}

/// Mutual nearest feature matches whose moving → fixed direction passes the ratio test: (moving index, fixed index).
pub(super) fn correspondences(moving: &Features, fixed: &Features) -> Vec<(usize, usize)> {
    let forward = nearest_rows(&moving.values, &fixed.values);
    let backward = nearest_rows(&fixed.values, &moving.values);
    forward.iter().enumerate().filter(|(i, (j, ok))| *ok && backward[*j].0 == *i).map(|(i, (j, _))| (i, *j)).collect()
}
