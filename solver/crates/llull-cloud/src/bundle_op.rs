//! The `register_bundle` op of `llull-compute cloud op` (TECHNICAL_SPEC §13.15): clouds = the stations (document frame as placed),
//! `params.edges` = `[{ a, b, initial? }]` (indices into `clouds`; `initial` = 16 numbers mapping b's document frame onto a's, default as placed),
//! `params.fixed` (gauge station, default 0), optional `voxelSize`, `maxPointsPerStation`, `maxIterations`.

use crate::bundle::{check_graph, register_bundle_from, BundleEdge, BundleSettings, StationSource, DEFAULT_POINTS_PER_STATION};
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
    // Refuse a bad graph or setting before reading any point.
    check_graph(clouds.len(), &edges, &settings)?;
    let source = PlacedStations { clouds, max_points };
    Ok(serde_json::to_value(register_bundle_from(&source, &edges, &settings)?).unwrap_or(Value::Null))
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
