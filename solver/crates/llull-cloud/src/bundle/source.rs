//! Where the stations come from and how each is reduced: ONE station at a time is loaded, its raw point spacing measured (the quality gate
//! compares the RMS with it, as ICP does), voxel-downsampled and dropped, so peak memory is one raw station plus the downsampled ones.

use super::{BundleSettings, MAX_ITERATIONS, MAX_POINTS_PER_STATION, MIN_STATION_POINTS, VOXEL_DIVISOR, VOXEL_GROWTH};
use crate::cloud::Vec3;
use crate::error::{CloudError, CloudResult};
use crate::global::features::voxel_downsample;
use crate::kdtree::{median_spacing, KdTree};
use crate::linalg::{norm, sub};

/// The stations of a bundle: counted, bounded cheaply, loaded one at a time (document frame as placed, metres).
pub trait StationSource {
    fn count(&self) -> usize;
    /// Axis-aligned bounds of station `i` (from the asset manifest: no point is read).
    fn bounds(&self, i: usize) -> CloudResult<(Vec3, Vec3)>;
    fn load(&self, i: usize) -> CloudResult<Vec<Vec3>>;
}

/// Stations already in memory.
pub struct Points<'a>(pub &'a [Vec<Vec3>]);

impl StationSource for Points<'_> {
    fn count(&self) -> usize {
        self.0.len()
    }

    fn bounds(&self, i: usize) -> CloudResult<(Vec3, Vec3)> {
        let points = &self.0[i];
        if points.is_empty() {
            return Ok(([0.0; 3], [0.0; 3]));
        }
        let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for p in points {
            for k in 0..3 {
                low[k] = low[k].min(p[k]);
                high[k] = high[k].max(p[k]);
            }
        }
        Ok((low, high))
    }

    fn load(&self, i: usize) -> CloudResult<Vec<Vec3>> {
        Ok(self.0[i].clone())
    }
}

/// A station after the voxel downsample.
pub(super) struct Reduced {
    pub points: Vec<Vec3>,
    pub voxel: f64,
    /// Median nearest-neighbour distance of the RAW station.
    pub raw_spacing: f64,
}

/// The settings that need no point. @failure SCN_REG_BUNDLE_LIMIT, NATIVE_JOB_INPUT
pub(super) fn check_settings(settings: &BundleSettings) -> CloudResult<()> {
    if settings.max_points_per_station < MIN_STATION_POINTS || settings.max_points_per_station > MAX_POINTS_PER_STATION {
        return Err(CloudError::new(
            "SCN_REG_BUNDLE_LIMIT",
            format!("maxPointsPerStation {} is outside {MIN_STATION_POINTS}..{MAX_POINTS_PER_STATION}", settings.max_points_per_station),
        ));
    }
    if settings.max_iterations == 0 || settings.max_iterations > MAX_ITERATIONS {
        return Err(CloudError::new(
            "SCN_REG_BUNDLE_LIMIT",
            format!("maxIterations {} is outside 1..{MAX_ITERATIONS}", settings.max_iterations),
        ));
    }
    match settings.voxel {
        Some(v) if !(v.is_finite() && v > 0.0) => Err(CloudError::input("params.voxelSize must be a positive number")),
        _ => Ok(()),
    }
}

/// One station: raw spacing, then the voxel centroids; over the cap the centroids are re-downsampled at x1.3 (never re-read).
fn reduce(raw: &[Vec3], first_voxel: f64, fixed_voxel: bool, cap: usize) -> CloudResult<Reduced> {
    let raw_spacing = median_spacing(&KdTree::build(raw), 2000);
    let mut voxel = first_voxel;
    let mut points = voxel_downsample(raw, voxel);
    for _ in 0..64 {
        if points.len() <= cap {
            return Ok(Reduced { points, voxel, raw_spacing });
        }
        if fixed_voxel {
            return Err(CloudError::new(
                "SCN_REG_BUNDLE_LIMIT",
                format!("voxelSize {voxel} leaves {} points in a station; the cap is {cap}: raise the voxel", points.len()),
            ));
        }
        voxel *= VOXEL_GROWTH;
        points = voxel_downsample(&points, voxel);
    }
    Err(CloudError::new("SCN_REG_BUNDLE_LIMIT", "a station cannot be reduced to the point cap"))
}

/// Every station reduced, one at a time. The automatic voxel is the largest station diagonal (manifest bounds) / VOXEL_DIVISOR.
/// @failure SCN_REG_BUNDLE_TOO_FEW_POINTS (an empty / single-point scene or a station under MIN_STATION_POINTS), SCN_REG_BUNDLE_LIMIT
pub(super) fn reduce_all(source: &dyn StationSource, settings: &BundleSettings) -> CloudResult<Vec<Reduced>> {
    let mut extent: f64 = 0.0;
    for i in 0..source.count() {
        let (low, high) = source.bounds(i)?;
        extent = extent.max(norm(&sub(&high, &low)));
    }
    let voxel = settings.voxel.unwrap_or(extent / VOXEL_DIVISOR);
    if !(voxel.is_finite() && voxel > 0.0) {
        return Err(CloudError::new("SCN_REG_BUNDLE_TOO_FEW_POINTS", "the stations are empty or a single point"));
    }
    let mut out = Vec::with_capacity(source.count());
    for i in 0..source.count() {
        let reduced = reduce(&source.load(i)?, voxel, settings.voxel.is_some(), settings.max_points_per_station)?;
        if reduced.points.len() < MIN_STATION_POINTS {
            return Err(CloudError::new(
                "SCN_REG_BUNDLE_TOO_FEW_POINTS",
                format!("station {i} keeps {} points after the voxel {}", reduced.points.len(), reduced.voxel),
            ));
        }
        out.push(reduced);
    }
    Ok(out)
}
