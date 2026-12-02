//! The `register_bundle` op of `llull-compute cloud op` (TECHNICAL_SPEC §13.15): clouds = the stations (document frame as placed),
//! `params.edges` = `[{ a, b, initial? }]` (indices into `clouds`; `initial` = 16 numbers mapping b's document frame onto a's, default as placed),
//! `params.edges` = "auto" discovers them (`bundle_auto`), `params.fixed` (gauge station, default 0), optional `voxelSize`, `maxPointsPerStation`, `maxIterations`.

use crate::bundle::{check_graph, register_bundle_from, BundleEdge, BundleSettings, StationSource, DEFAULT_POINTS_PER_STATION};
use crate::bundle_auto::{discover, verify_bridges, DiscoverySettings, DEFAULT_CANDIDATE_PAIRS, DEFAULT_ITERATIONS, DEFAULT_MIN_OVERLAP};
use crate::cloud::Vec3;
use crate::error::{CloudError, CloudResult};
use crate::linalg::{self, Mat4};
use crate::ops::{optional, param, PlacedCloud, Region};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EdgeParam {
    a: usize,
    b: usize,
    #[serde(default)]
    initial: Option<Vec<f64>>,
}

/// Runs the bundle over the opened station clouds; `params.edges` = "auto" discovers the edges first (`bundle_auto`).
pub fn run(clouds: &[PlacedCloud], p: &Value, max_points: usize) -> CloudResult<Value> {
    let settings = BundleSettings {
        voxel: optional(p, "voxelSize", None)?,
        max_points_per_station: optional(p, "maxPointsPerStation", DEFAULT_POINTS_PER_STATION)?,
        max_iterations: optional(p, "maxIterations", 30)?,
        fixed: optional(p, "fixed", 0)?,
    };
    let source = PlacedStations { clouds, max_points };
    if p.get("edges").and_then(Value::as_str) == Some("auto") {
        return run_auto(&source, p, &settings);
    }
    let edge_params: Vec<EdgeParam> = param(p, "edges")?;
    let edges = edge_params
        .into_iter()
        .map(|e| {
            let initial: Mat4 = match e.initial {
                None => linalg::IDENTITY,
                Some(values) => <[f64; 16]>::try_from(values.as_slice())
                    .map_err(|_| CloudError::input("an edge's initial transform needs 16 numbers"))?,
            };
            Ok(BundleEdge { a: e.a, b: e.b, initial })
        })
        .collect::<CloudResult<Vec<_>>>()?;
    // Refuse a bad graph or setting before reading any point.
    check_graph(clouds.len(), &edges, &settings)?;
    Ok(serde_json::to_value(register_bundle_from(&source, &edges, &settings)?).unwrap_or(Value::Null))
}

/// `edges: "auto"`: optional `maxCandidatePairs`, `minOverlap`, `ransacIterations`, `seed`, `globalVoxelSize` steer the discovery; the answer is the bundle's
/// plus `discovery` (the kept and dropped pairs with their global quality).
fn run_auto(source: &PlacedStations, p: &Value, settings: &BundleSettings) -> CloudResult<Value> {
    let discovery = DiscoverySettings {
        max_candidate_pairs: optional(p, "maxCandidatePairs", DEFAULT_CANDIDATE_PAIRS)?,
        min_overlap: optional(p, "minOverlap", DEFAULT_MIN_OVERLAP)?,
        iterations: optional(p, "ransacIterations", DEFAULT_ITERATIONS)?,
        seed: optional(p, "seed", 1)?,
        voxel: optional(p, "globalVoxelSize", None)?,
    };
    let found = discover(source, settings, &discovery)?;
    let bundle = register_bundle_from(source, &found.edges, settings)?;
    let bridges = verify_bridges(source, &found.edges, &found.discovery.edges, &bundle)?;
    let mut result = serde_json::to_value(bundle).unwrap_or(Value::Null);
    if let Value::Object(map) = &mut result {
        let mut report = serde_json::to_value(&found.discovery).unwrap_or(Value::Null);
        if let Value::Object(fields) = &mut report {
            fields.insert("bridges".to_string(), serde_json::to_value(&bridges).unwrap_or(Value::Null));
        }
        map.insert("discovery".to_string(), report);
    }
    Ok(result)
}

/// The placed clouds as a station source: bounds from the manifests, one station read at a time.
struct PlacedStations<'a> {
    clouds: &'a [PlacedCloud],
    max_points: usize,
}

impl StationSource for PlacedStations<'_> {
    fn count(&self) -> usize {
        self.clouds.len()
    }

    fn bounds(&self, i: usize) -> CloudResult<(Vec3, Vec3)> {
        let cloud = &self.clouds[i];
        let (a, b) = (cloud.asset.manifest.bounds.min, cloud.asset.manifest.bounds.max);
        let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for corner in 0..8 {
            let c = [
                if corner & 1 != 0 { b[0] } else { a[0] },
                if corner & 2 != 0 { b[1] } else { a[1] },
                if corner & 4 != 0 { b[2] } else { a[2] },
            ];
            let p = linalg::apply(&cloud.to_document, &c);
            for k in 0..3 {
                low[k] = low[k].min(p[k]);
                high[k] = high[k].max(p[k]);
            }
        }
        Ok((low, high))
    }

    fn load(&self, i: usize) -> CloudResult<Vec<Vec3>> {
        self.clouds[i].points(&Region::All, self.max_points).map_err(|e| {
            if e.code == "SCN_QUERY_LIMIT" {
                CloudError::new(
                    "SCN_REG_BUNDLE_LIMIT",
                    format!("station {i} holds more than {} raw points (maxLoadPoints); crop it first", self.max_points),
                )
            } else {
                e
            }
        })
    }
}
