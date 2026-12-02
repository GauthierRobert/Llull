//! `llull-compute cloud op <job-folder>`: the heavy queries behind `PointCloudPort.compute` (TECHNICAL_SPEC §2.A).
//!
//! # `job.json`
//!
//! ```json
//! { "version": 1, "kind": "icp", "clouds": [{ "assetKey": "<hex>", "dir": "/store/<hex>", "toDocument": [16 numbers] }], "params": { … } }
//! ```
//!
//! Every coordinate is metres in the DOCUMENT frame: each cloud's points are mapped by its `toDocument` affine transform before the op,
//! so results need only a unit conversion. `result.json` holds the op's fields plus `device` and `deterministic`. Kinds: `register_global` ([fixed, moving], coarse FPFH + RANSAC), `register_bundle` (N stations + pairwise edges, or `edges: "auto"` to discover them with the global registration; joint pose adjustment, `bundle_op` / `bundle_auto`), `register_targets`
//! (clouds = [fixed, moving]), `icp` ([fixed, moving]), `fit`, `steel` ([cloud]; outlines + region, §5.7), `slice`, `extract_pipes` ([cloud]), `trace` ([cloud]; seedPoint + optional region, §5.6), `deviation`, `clash` ([cloud]).
//! Errors: `SCN_*` codes of the op, `SCN_ASSET_MISSING`, `SCN_QUERY_LIMIT` (a region above `maxPoints`), `NATIVE_JOB_INPUT`.

use crate::cloud::Vec3;
use crate::error::{CloudError, CloudResult};
use crate::fit::trace::{trace, TraceSettings};
use crate::fit::{self, FitSettings};
use crate::global::{register_global, GlobalSettings};
use crate::job::read_json;
use crate::kdtree::KdTree;
use crate::linalg::{self, Mat4};
use crate::register::{icp, register_targets, IcpMethod, TargetPair};
use crate::slice::{slice, SliceParams};
use crate::store::Asset;
use llull_protocol::{sha256_hex, Output};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OpCloud {
    asset_key: String,
    dir: PathBuf,
    to_document: Vec<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OpJob {
    version: u32,
    kind: String,
    clouds: Vec<OpCloud>,
    #[serde(default)]
    params: Value,
}

/// A region in the document frame (metres).
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Region {
    #[default]
    All,
    Box {
        min: Vec3,
        max: Vec3,
    },
    Seed {
        point: Vec3,
        radius: f64,
    },
}

impl Region {
    pub fn contains(&self, p: &Vec3) -> bool {
        match self {
            Region::All => true,
            Region::Box { min, max } => (0..3).all(|a| p[a] >= min[a] && p[a] <= max[a]),
            Region::Seed { point, radius } => linalg::distance(p, point) <= *radius,
        }
    }

    /// Document-frame box around the region (None = unbounded).
    fn bounds(&self) -> Option<(Vec3, Vec3)> {
        match self {
            Region::All => None,
            Region::Box { min, max } => Some((*min, *max)),
            Region::Seed { point, radius } => Some((point.map(|v| v - radius), point.map(|v| v + radius))),
        }
    }
}

/// An opened cloud with its asset → document transform.
pub struct PlacedCloud {
    pub asset: Asset,
    pub to_document: Mat4,
}

/// Default cap on the points an op loads (a larger region is refused with SCN_QUERY_LIMIT).
pub const DEFAULT_OP_MAX_POINTS: usize = 5_000_000;

impl PlacedCloud {
    /// Points of the region in the document frame (metres), canonical order; refused above `max_points`.
    pub fn points(&self, region: &Region, max_points: usize) -> CloudResult<Vec<Vec3>> {
        let inverse = linalg::invert_affine(&self.to_document).ok_or_else(|| CloudError::input("toDocument is not invertible"))?;
        let (low, high) = match region.bounds() {
            None => (self.asset.manifest.bounds.min, self.asset.manifest.bounds.max),
            Some((a, b)) => {
                let mut low = [f64::INFINITY; 3];
                let mut high = [f64::NEG_INFINITY; 3];
                for corner in 0..8 {
                    let c = [
                        if corner & 1 != 0 { b[0] } else { a[0] },
                        if corner & 2 != 0 { b[1] } else { a[1] },
                        if corner & 4 != 0 { b[2] } else { a[2] },
                    ];
                    let p = linalg::apply(&inverse, &c);
                    for k in 0..3 {
                        low[k] = low[k].min(p[k]);
                        high[k] = high[k].max(p[k]);
                    }
                }
                (low, high)
            }
        };
        let raw = self.asset.points_in_box(&low, &high)?;
        let mut out = Vec::new();
        for p in &raw.positions {
            let q = linalg::apply(&self.to_document, p);
            if region.contains(&q) {
                if out.len() >= max_points {
                    return Err(CloudError::new("SCN_QUERY_LIMIT", format!("the region holds more than {max_points} points; narrow it")));
                }
                out.push(q);
            }
        }
        Ok(out)
    }
}

fn mat4(values: &[f64]) -> CloudResult<Mat4> {
    <[f64; 16]>::try_from(values).map_err(|_| CloudError::input("a transform needs 16 numbers"))
}

fn open(clouds: &[OpCloud], count: usize) -> CloudResult<Vec<PlacedCloud>> {
    if clouds.len() != count {
        return Err(CloudError::input(format!("this op takes {count} cloud(s), got {}", clouds.len())));
    }
    clouds.iter().map(|c| Ok(PlacedCloud { asset: Asset::open(&c.dir, Some(&c.asset_key))?, to_document: mat4(&c.to_document)? })).collect()
}

pub fn param<T: for<'de> Deserialize<'de>>(params: &Value, name: &str) -> CloudResult<T> {
    serde_json::from_value(params.get(name).cloned().unwrap_or(Value::Null)).map_err(|e| CloudError::input(format!("params.{name}: {e}")))
}

pub fn optional<T: for<'de> Deserialize<'de>>(params: &Value, name: &str, default: T) -> CloudResult<T> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(default),
        Some(_) => param(params, name),
    }
}

fn fit_settings(p: &Value) -> CloudResult<FitSettings> {
    Ok(FitSettings {
        noise_sigma: optional(p, "noiseSigma", None)?,
        distance_threshold: optional(p, "distanceThreshold", None)?,
        normal_threshold_deg: optional(p, "normalThresholdDeg", 20.0)?,
        seed: optional(p, "seed", 1)?,
        min_radius: optional(p, "minRadius", FitSettings::default().min_radius)?,
        max_radius: optional(p, "maxRadius", FitSettings::default().max_radius)?,
    })
}

fn run_kind(job: &OpJob, warnings: &mut Vec<(String, String)>) -> CloudResult<Value> {
    let p = &job.params;
    let max_points: usize = optional(p, "maxLoadPoints", DEFAULT_OP_MAX_POINTS)?;
    match job.kind.as_str() {
        "register_targets" => {
            let clouds = open(&job.clouds, 2)?;
            let pairs: Vec<TargetPair> = param(p, "targets")?;
            let fixed = KdTree::build(&clouds[0].points(&Region::All, max_points)?);
            let moving = KdTree::build(&clouds[1].points(&Region::All, max_points)?);
            let result = register_targets(&fixed, &moving, &pairs)?;
            Ok(serde_json::to_value(result).unwrap_or(Value::Null))
        }
        "register_global" => {
            let clouds = open(&job.clouds, 2)?;
            let region: Region = optional(p, "region", Region::All)?;
            let settings = GlobalSettings {
                voxel: optional(p, "voxelSize", None)?,
                iterations: optional(p, "iterations", 20000)?,
                seed: optional(p, "seed", 1)?,
            };
            let fixed = clouds[0].points(&region, max_points)?;
            let moving = clouds[1].points(&region, max_points)?;
            if fixed.len() < 100 || moving.len() < 100 {
                return Err(CloudError::new(
                    "SCN_REG_GLOBAL_TOO_FEW_POINTS",
                    format!("global registration needs points in both clouds ({} fixed, {} moving)", fixed.len(), moving.len()),
                ));
            }
            Ok(serde_json::to_value(register_global(&fixed, &moving, &settings)?).unwrap_or(Value::Null))
        }
        "register_bundle" => {
            let clouds = open(&job.clouds, job.clouds.len())?;
            crate::bundle_op::run(&clouds, p, max_points)
        }
        "icp" => {
            let clouds = open(&job.clouds, 2)?;
            let region: Region = optional(p, "region", Region::All)?;
            let initial: Vec<f64> = optional(p, "initial", linalg::IDENTITY.to_vec())?;
            let method: IcpMethod = optional(p, "method", IcpMethod::PointToPoint)?;
            let max_iterations: u32 = optional(p, "maxIterations", 100)?;
            let trim_ratio: f64 = optional(p, "trimRatio", 0.9)?;
            let fixed_points = clouds[0].points(&region, max_points)?;
            let moving = clouds[1].points(&region, max_points)?;
            if fixed_points.len() < 10 || moving.len() < 10 {
                return Err(CloudError::new(
                    "SCN_FIT_TOO_FEW_POINTS",
                    format!("ICP needs points in both clouds ({} fixed, {} moving)", fixed_points.len(), moving.len()),
                ));
            }
            let result = icp(&KdTree::build(&fixed_points), &moving, &mat4(&initial)?, method, max_iterations, trim_ratio);
            Ok(serde_json::to_value(result).unwrap_or(Value::Null))
        }
        "fit" | "extract_pipes" => {
            let clouds = open(&job.clouds, 1)?;
            let region: Region = optional(p, "region", Region::All)?;
            let points = clouds[0].points(&region, max_points)?;
            let settings = fit_settings(p)?;
            if job.kind == "extract_pipes" {
                return extract_pipes(&points, &settings);
            }
            let kind: String = param(p, "kind")?;
            let value = match kind.as_str() {
                "cylinder" => serde_json::to_value(fit::cylinder::fit(&points, &settings)?),
                "plane" => serde_json::to_value(fit::plane::fit(&points, &settings)?),
                "sphere" => serde_json::to_value(fit::sphere::fit(&points, &settings)?),
                other => return Err(CloudError::input(format!("params.kind '{other}' is not plane, cylinder or sphere"))),
            };
            let mut value = value.unwrap_or(Value::Null);
            if let Value::Object(map) = &mut value {
                map.insert("kind".into(), json!(kind));
            }
            Ok(value)
        }
        "trace" => {
            let clouds = open(&job.clouds, 1)?;
            let seed: Vec3 = param(p, "seedPoint")?;
            let defaults = TraceSettings::default();
            let settings = TraceSettings {
                fit: fit_settings(p)?,
                step_length: optional(p, "stepLength", None)?,
                bend_detection_deg: optional(p, "bendDetectionDeg", defaults.bend_detection_deg)?,
                max_length: optional(p, "maxLength", defaults.max_length)?,
                seed_radius: optional(p, "seedRadius", defaults.seed_radius)?,
                skew_tolerance: optional(p, "skewTolerance", None)?,
                max_legs: optional(p, "maxLegs", defaults.max_legs)?,
                max_bend_radius_factor: optional(p, "maxBendRadiusFactor", defaults.max_bend_radius_factor)?,
            };
            let default_region = Region::Seed { point: seed, radius: settings.max_length };
            let points = clouds[0].points(&optional(p, "region", default_region)?, max_points)?;
            Ok(serde_json::to_value(trace(&points, &seed, &settings)?).unwrap_or(Value::Null))
        }
        "steel" => {
            let clouds = open(&job.clouds, 1)?;
            let region: Region = optional(p, "region", Region::All)?;
            let outlines: Vec<fit::steel::Outline> = param(p, "outlines")?;
            let axis_hint: Option<Vec3> = optional(p, "axisHint", None)?;
            let max_candidates: usize = optional(p, "maxCandidates", 5)?;
            let points = clouds[0].points(&region, max_points)?;
            Ok(serde_json::to_value(fit::steel::fit(&points, &outlines, axis_hint, max_candidates, &fit_settings(p)?)?)
                .unwrap_or(Value::Null))
        }
        "slice" => {
            let clouds = open(&job.clouds, 1)?;
            let params: SliceParams = serde_json::from_value(p.clone()).map_err(|e| CloudError::input(format!("params: {e}")))?;
            let points = clouds[0].points(&params.region, max_points)?;
            let result = slice(&points, &params).ok_or_else(|| CloudError::input("params.normal must not be zero"))?;
            Ok(serde_json::to_value(result).unwrap_or(Value::Null))
        }
        "deviation" | "clash" => {
            let clouds = open(&job.clouds, 1)?;
            crate::compare_op::run(&job.kind, &clouds[0], p, max_points, warnings)
        }
        other => Err(CloudError::input(format!("unknown op kind '{other}'"))),
    }
}

/// `extract_pipes` (§5.6): one cylinder per call (MVP), accepted when its radius is within [minRadius, maxRadius], else listed in
/// `rejected` with the reason. The DN snap and the commit are the plugin's (the size table lives there).
fn extract_pipes(points: &[Vec3], settings: &FitSettings) -> CloudResult<Value> {
    match fit::cylinder::fit(points, settings) {
        Ok(found) if found.radius >= settings.min_radius && found.radius <= settings.max_radius => {
            Ok(json!({ "extractions": [found], "rejected": [] }))
        }
        Ok(found) => Ok(json!({
            "extractions": [],
            "rejected": [{ "reason": format!("radius {:.6} m outside [{}, {}] m", found.radius, settings.min_radius, settings.max_radius), "fit": found }]
        })),
        Err(error) if error.code == "SCN_FIT_NO_MODEL" => {
            Ok(json!({ "extractions": [], "rejected": [{ "reason": error.message, "code": error.code }] }))
        }
        Err(error) => Err(error),
    }
}

/// Runs one op job and writes `result.json`.
pub fn run(folder: &Path, out: &mut impl Write) -> CloudResult<Vec<Output>> {
    let job: OpJob = read_json(&folder.join("job.json"))?;
    if job.version != 1 {
        return Err(CloudError::input(format!("job version {} is not 1", job.version)));
    }
    let mut warnings = Vec::new();
    let outcome = run_kind(&job, &mut warnings);
    for (code, message) in &warnings {
        let _ = llull_protocol::emit(out, &llull_protocol::Event::Warning { code, message });
    }
    let mut result = outcome?;
    if let Value::Object(map) = &mut result {
        map.entry("device").or_insert(json!("cpu"));
        map.entry("deterministic").or_insert(json!(true));
    }
    let bytes = result.to_string().into_bytes();
    let path = folder.join("result.json");
    std::fs::write(&path, &bytes).map_err(|error| CloudError::io(&path, &error))?;
    Ok(vec![Output { path: "result.json".to_string(), sha256: sha256_hex(&bytes) }])
}
