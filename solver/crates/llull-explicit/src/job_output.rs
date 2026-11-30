//! The output files of an explicit job (`result.json`, `fields.f64`, `histories.json`; contract in `job.rs`).

use crate::job::{io, JobError};
use crate::model::Model;
use crate::solver::Outcome;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ElementCounts {
    hex8: usize,
    tet4: usize,
    shell4: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WallOutput<'a> {
    name: &'a str,
    t: &'a [f64],
    force: &'a [f64],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResultFile<'a> {
    version: u32,
    termination: &'static str,
    message: &'a str,
    cycles: u64,
    final_time: f64,
    min_time_step: f64,
    initial_mass: f64,
    added_mass: f64,
    elements: ElementCounts,
    device: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    adapter: Option<&'a str>,
    deterministic: bool,
    energy: Vec<[f64; 7]>,
    walls: Vec<WallOutput<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    histories: Vec<HistoryManifest<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shell_thickness: Option<&'a [f64]>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryManifest<'a> {
    name: &'a str,
    quantity: &'static str,
    components: usize,
    samples: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistorySeries<'a> {
    name: &'a str,
    quantity: &'static str,
    components: usize,
    times: &'a [f64],
    /// `components` numbers per time.
    values: &'a [f64],
}

#[derive(Serialize)]
struct HistoriesFile<'a> {
    version: u32,
    series: Vec<HistorySeries<'a>>,
}

/// The files of a run: `result.json`, `fields.f64` and `histories.json` (only when requested).
pub struct OutputBytes {
    pub json: Vec<u8>,
    pub fields: Vec<u8>,
    pub histories: Option<Vec<u8>>,
}

/// The bytes of `result.json`, `fields.f64` and (only when histories were requested) `histories.json` for an outcome.
/// `adapter` is the GPU that ran the kernels, `None` for the CPU path. Both paths are deterministic (no atomics, fixed-order sums).
pub fn outputs(model: &Model, outcome: &Outcome, adapter: Option<&str>) -> Result<OutputBytes, JobError> {
    let result = ResultFile {
        version: 1,
        termination: if outcome.normal { "normal" } else { "abnormal" },
        message: &outcome.message,
        cycles: outcome.cycles,
        final_time: outcome.final_time,
        min_time_step: outcome.min_time_step,
        initial_mass: outcome.initial_mass,
        added_mass: outcome.added_mass,
        elements: ElementCounts { hex8: model.hex_count(), tet4: model.tet_count(), shell4: model.shell_count() },
        device: if adapter.is_some() { "gpu" } else { "cpu" },
        adapter,
        deterministic: true,
        energy: outcome
            .energy
            .iter()
            .map(|row| [row.time, row.kinetic, row.internal, row.hourglass, row.wall, row.contact, row.external_work])
            .collect(),
        walls: outcome.walls.iter().map(|wall| WallOutput { name: &wall.name, t: &wall.times, force: &wall.forces }).collect(),
        histories: outcome
            .histories
            .iter()
            .map(|series| HistoryManifest {
                name: &series.name,
                quantity: series.quantity.name(),
                components: series.components,
                samples: series.times.len(),
            })
            .collect(),
        shell_thickness: (model.shell_thickness_change && !outcome.shell_thickness.is_empty())
            .then_some(outcome.shell_thickness.as_slice()),
    };
    let histories = if outcome.histories.is_empty() {
        None
    } else {
        let file = HistoriesFile {
            version: 1,
            series: outcome
                .histories
                .iter()
                .map(|series| HistorySeries {
                    name: &series.name,
                    quantity: series.quantity.name(),
                    components: series.components,
                    times: &series.times,
                    values: &series.values,
                })
                .collect(),
        };
        Some(serde_json::to_vec(&file).map_err(|error| io(format!("histories.json: {error}")))?)
    };
    let json = serde_json::to_vec(&result).map_err(|error| io(format!("result.json: {error}")))?;
    let mut fields = Vec::with_capacity(model.element_count() * crate::solver::FIELD_STRIDE * 8);
    for value in &outcome.fields {
        fields.extend_from_slice(&value.to_le_bytes());
    }
    Ok(OutputBytes { json, fields, histories })
}
