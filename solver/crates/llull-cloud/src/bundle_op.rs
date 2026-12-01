//! The `register_bundle` op of `llull-compute cloud op` (TECHNICAL_SPEC §13.15): clouds = the stations (document frame as placed),
//! `params.edges` = `[{ a, b, initial? }]` (indices into `clouds`; `initial` = 16 numbers mapping b's document frame onto a's, default as placed),
//! `params.fixed` (gauge station, default 0), optional `voxelSize`, `maxPointsPerStation`, `maxIterations`.

use crate::bundle::{register_bundle, BundleEdge, BundleSettings, DEFAULT_POINTS_PER_STATION};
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

/// Runs the bundle over the opened station clouds.
pub fn run(clouds: &[PlacedCloud], p: &Value, max_points: usize) -> CloudResult<Value> {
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
    let settings = BundleSettings {
        voxel: optional(p, "voxelSize", None)?,
        max_points_per_station: optional(p, "maxPointsPerStation", DEFAULT_POINTS_PER_STATION)?,
        max_iterations: optional(p, "maxIterations", 30)?,
        fixed: optional(p, "fixed", 0)?,
    };
    // Refuse a bad graph before reading any point.
    crate::bundle::check_graph(clouds.len(), &edges, settings.fixed)?;
    let stations = clouds.iter().map(|c| c.points(&Region::All, max_points)).collect::<CloudResult<Vec<_>>>()?;
    Ok(serde_json::to_value(register_bundle(&stations, &edges, &settings)?).unwrap_or(Value::Null))
}
