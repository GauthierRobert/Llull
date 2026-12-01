//! Multi-station bundle adjustment (FR-SCN-25, TECHNICAL_SPEC §13.15). N station clouds and the pairwise edges between them (each with an
//! initial relative transform) are adjusted JOINTLY: all station poses (6 DOF each, the fixed station is the gauge) minimise the stacked
//! point-to-plane residuals of every edge under a Huber loss, by Levenberg–Marquardt inside an outer ICP-style loop that re-finds the
//! correspondences. Pairwise chaining accumulates drift and a loop does not close; the joint solution spreads the misclosure over the loop.
//! Deterministic: ordered voxel keys, canonical point order, sequential accumulation in a fixed order, no randomness.

mod graph;
mod normal;
mod pairs;

use crate::cloud::Vec3;
use crate::error::{CloudError, CloudResult};
use crate::global::features::{diagonal, voxel_downsample};
use crate::linalg::{self, multiply, Mat4};
use pairs::{edge_rms, find_pairs, EdgePairs, Station};

/// Most stations and edges one call accepts (bounded cost: edges × points-per-station nearest-neighbour queries per iteration).
pub const MAX_STATIONS: usize = 64;
pub const MAX_EDGES: usize = 256;
/// Default and hard cap of the points kept per station after the voxel downsample.
pub const DEFAULT_POINTS_PER_STATION: usize = 30_000;
pub const MAX_POINTS_PER_STATION: usize = 200_000;
/// Fewer kept pairs on an edge than this and the edge does not overlap (named refusal).
const MIN_EDGE_PAIRS: usize = 30;
/// Fewer downsampled points than this and a station is too thin to register.
const MIN_STATION_POINTS: usize = 30;
/// Pair rejection: d > max(REJECT_FACTOR × median distance, REJECT_FLOOR_M); trimming keeps the closest TRIM_RATIO.
const REJECT_FACTOR: f64 = 3.0;
const REJECT_FLOOR_M: f64 = 1e-4;
const TRIM_RATIO: f64 = 0.9;
/// Huber threshold = HUBER_FACTOR × 1.4826 × the median absolute residual of the edge (95 % efficiency on normal noise), at least MIN_SCALE_M.
const HUBER_FACTOR: f64 = 1.345;
const MIN_SCALE_M: f64 = 1e-6;
/// Levenberg–Marquardt damping (Marquardt scaling by the diagonal): start, shrink on success, grow on failure, tries per step.
const LM_INITIAL: f64 = 1e-3;
const LM_DOWN: f64 = 0.3;
const LM_UP: f64 = 10.0;
const LM_MAX_TRIES: usize = 12;
/// The outer loop stops when the accepted increment moves the scene by less than this (metres) or the cost falls by less than this fraction.
const STEP_TOLERANCE_M: f64 = 1e-6;
const COST_TOLERANCE: f64 = 1e-6;
/// No correspondence is farther than this many voxels (a start further off needs register_global first).
const REACH_VOXELS: f64 = 20.0;
/// Automatic voxel: scene diagonal / VOXEL_DIVISOR, grown by VOXEL_GROWTH until every station fits the point cap.
const VOXEL_DIVISOR: f64 = 150.0;
const VOXEL_GROWTH: f64 = 1.3;

/// A station pair with overlap. `initial` maps b's document frame onto a's (the ICP `initial`: moving = b, fixed = a); identity = as placed.
#[derive(Debug, Clone)]
pub struct BundleEdge {
    pub a: usize,
    pub b: usize,
    pub initial: Mat4,
}

#[derive(Debug, Clone)]
pub struct BundleSettings {
    /// Voxel edge (metres); None = automatic.
    pub voxel: Option<f64>,
    pub max_points_per_station: usize,
    pub max_iterations: u32,
    /// The station held fixed (the gauge).
    pub fixed: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeReport {
    pub a: usize,
    pub b: usize,
    pub pairs: usize,
    /// Matched fraction of station b's downsampled points at the final poses.
    pub overlap: f64,
    /// Point-to-plane RMS (metres) of the edge at the initial poses and at the result.
    pub rms_before: f64,
    pub rms_after: f64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleReport {
    /// Stations around the cycle, the closing edge's `b` first.
    pub stations: Vec<usize>,
    /// The non-tree edge that closes the cycle (index into the input edges).
    pub closing_edge: usize,
    /// Misclosure of the supplied edge transforms around the cycle (`T_b⁻¹ T_a E`, identity when they agree).
    pub rotation_deg_before: f64,
    pub translation_m_before: f64,
    /// Point-to-plane RMS of the closing edge at the initial poses and at the result.
    pub closing_rms_before: f64,
    pub closing_rms_after: f64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleResult {
    /// Per station: document frame (as placed) -> corrected document frame; the fixed station is the identity.
    pub poses: Vec<Mat4>,
    pub fixed: usize,
    pub edges: Vec<EdgeReport>,
    pub cycles: Vec<CycleReport>,
    pub iterations: u32,
    pub converged: bool,
    pub voxel: f64,
    /// RMS over every kept pair of every edge before and after.
    pub rms_before: f64,
    pub rms_after: f64,
    pub station_points: Vec<usize>,
    /// Median point spacing of each downsampled station (about the voxel).
    pub station_spacing: Vec<f64>,
}

fn downsample(stations: &[Vec<Vec3>], settings: &BundleSettings) -> CloudResult<(f64, Vec<Vec<Vec3>>)> {
    if settings.max_points_per_station < MIN_STATION_POINTS || settings.max_points_per_station > MAX_POINTS_PER_STATION {
        return Err(CloudError::new(
            "SCN_REG_BUNDLE_LIMIT",
            format!("maxPointsPerStation {} is outside {MIN_STATION_POINTS}..{MAX_POINTS_PER_STATION}", settings.max_points_per_station),
        ));
    }
    let extent = stations.iter().map(|s| diagonal(s)).fold(0.0, f64::max);
    if let Some(v) = settings.voxel {
        if !(v.is_finite() && v > 0.0) {
            return Err(CloudError::input("params.voxelSize must be a positive number"));
        }
    }
    let mut voxel = settings.voxel.unwrap_or(extent / VOXEL_DIVISOR);
    if !(voxel.is_finite() && voxel > 0.0) {
        return Err(CloudError::new("SCN_REG_BUNDLE_TOO_FEW_POINTS", "the stations are empty or a single point"));
    }
    for _ in 0..64 {
        let reduced: Vec<Vec<Vec3>> = stations.iter().map(|s| voxel_downsample(s, voxel)).collect();
        let largest = reduced.iter().map(Vec::len).max().unwrap_or(0);
        if largest <= settings.max_points_per_station {
            return Ok((voxel, reduced));
        }
        if settings.voxel.is_some() {
            return Err(CloudError::new(
                "SCN_REG_BUNDLE_LIMIT",
                format!(
                    "voxelSize {voxel} leaves {largest} points in a station; the cap is {}: raise the voxel",
                    settings.max_points_per_station
                ),
            ));
        }
        voxel *= VOXEL_GROWTH;
    }
    Err(CloudError::new("SCN_REG_BUNDLE_LIMIT", "the stations cannot be reduced to the point cap"))
}

fn translate(offset: &Vec3) -> Mat4 {
    linalg::rigid(&[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], offset)
}

fn all_pairs(stations: &[Station], edges: &[BundleEdge], poses: &[Mat4], reach: f64) -> CloudResult<Vec<EdgePairs>> {
    edges
        .iter()
        .enumerate()
        .map(|(index, edge)| {
            let found = find_pairs(&stations[edge.a], &stations[edge.b], &poses[edge.a], &poses[edge.b], reach);
            if found.pairs.len() < MIN_EDGE_PAIRS {
                return Err(CloudError::new(
                    "SCN_REG_BUNDLE_NO_OVERLAP",
                    format!("edge {index} ({} - {}): {} matched pair(s) (at least {MIN_EDGE_PAIRS}); the stations do not overlap at their initial transform", edge.a, edge.b, found.pairs.len()),
                ));
            }
            Ok(found)
        })
        .collect()
}

fn rms_of(edges: &[BundleEdge], pairs: &[EdgePairs], poses: &[Mat4]) -> Vec<f64> {
    edges.iter().zip(pairs).map(|(e, p)| edge_rms(p, &poses[e.a], &poses[e.b])).collect()
}

fn overall_rms(pairs: &[EdgePairs], per_edge: &[f64]) -> f64 {
    let n: usize = pairs.iter().map(|p| p.pairs.len()).sum();
    (per_edge.iter().zip(pairs).map(|(r, p)| r * r * p.pairs.len() as f64).sum::<f64>() / n.max(1) as f64).sqrt()
}

/// The graph checks alone (counts, indices, duplicates, connectivity), so a host refuses before it loads any point.
pub fn check_graph(stations: usize, edges: &[BundleEdge], fixed: usize) -> CloudResult<()> {
    graph::validate(stations, edges, fixed)?;
    graph::spanning_tree(stations, edges, fixed).map(|_| ())
}

/// Jointly adjusts the station poses. `stations` are points in the document frame (as placed).
/// @failure SCN_REG_BUNDLE_LIMIT, SCN_REG_BUNDLE_GRAPH, SCN_REG_BUNDLE_DISCONNECTED, SCN_REG_BUNDLE_TOO_FEW_POINTS, SCN_REG_BUNDLE_NO_OVERLAP
pub fn register_bundle(stations: &[Vec<Vec3>], edges: &[BundleEdge], settings: &BundleSettings) -> CloudResult<BundleResult> {
    graph::validate(stations.len(), edges, settings.fixed)?;
    let tree = graph::spanning_tree(stations.len(), edges, settings.fixed)?;
    let initial = graph::tree_poses(edges, &tree, settings.fixed);
    let mut cycles = graph::cycles(edges, &tree, &initial);
    let (voxel, reduced) = downsample(stations, settings)?;
    if let Some(thin) = reduced.iter().position(|s| s.len() < MIN_STATION_POINTS) {
        return Err(CloudError::new(
            "SCN_REG_BUNDLE_TOO_FEW_POINTS",
            format!("station {thin} keeps {} points after the voxel {voxel}", reduced[thin].len()),
        ));
    }
    // Shift the scene centroid to the origin: rotations about the origin stay well conditioned far from it.
    let all: Vec<Vec3> = reduced.iter().flatten().copied().collect();
    let centre = linalg::mean(&all);
    let (shift, unshift) = (translate(&[-centre[0], -centre[1], -centre[2]]), translate(&centre));
    let shifted: Vec<Station> =
        reduced.iter().map(|s| Station::new(s.iter().map(|p| [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]]).collect())).collect();
    let mut poses: Vec<Mat4> = initial.iter().map(|t| multiply(&shift, &multiply(t, &unshift))).collect();
    let slot = normal::slots(stations.len(), settings.fixed);
    let unknowns = 6 * (stations.len() - 1);
    let radius = diagonal(&all) / 2.0;
    let reach = REACH_VOXELS * voxel;
    let start = all_pairs(&shifted, edges, &poses, reach)?;
    let rms_before = rms_of(edges, &start, &poses);
    let overall_before = overall_rms(&start, &rms_before);
    let mut current = start;
    let (mut cost, mut lambda, mut iterations, mut converged) = (normal::total_cost(edges, &current, &poses), LM_INITIAL, 0, false);
    while iterations < settings.max_iterations.max(1) {
        iterations += 1;
        let step = normal::lm_step(&normal::Problem { edges, pairs: &current, slot: &slot, unknowns, radius }, &poses, &mut lambda, cost);
        let fell = cost - step.cost;
        poses = step.poses;
        cost = step.cost;
        if !step.accepted || step.size < STEP_TOLERANCE_M || fell <= COST_TOLERANCE * cost.max(1e-300) {
            converged = true;
            break;
        }
        current = all_pairs(&shifted, edges, &poses, reach)?;
        cost = normal::total_cost(edges, &current, &poses);
    }
    let last = all_pairs(&shifted, edges, &poses, reach)?;
    let rms_after = rms_of(edges, &last, &poses);
    for cycle in &mut cycles {
        cycle.closing_rms_before = rms_before[cycle.closing_edge];
        cycle.closing_rms_after = rms_after[cycle.closing_edge];
    }
    let reports = edges
        .iter()
        .enumerate()
        .map(|(i, e)| EdgeReport {
            a: e.a,
            b: e.b,
            pairs: last[i].pairs.len(),
            overlap: last[i].points as f64 / shifted[e.b].points.len().max(1) as f64,
            rms_before: rms_before[i],
            rms_after: rms_after[i],
        })
        .collect();
    Ok(BundleResult {
        poses: poses.iter().map(|t| multiply(&unshift, &multiply(t, &shift))).collect(),
        fixed: settings.fixed,
        edges: reports,
        cycles,
        iterations,
        converged,
        voxel,
        rms_before: overall_before,
        rms_after: overall_rms(&last, &rms_after),
        station_points: shifted.iter().map(|s| s.points.len()).collect(),
        station_spacing: shifted.iter().map(Station::spacing).collect(),
    })
}
