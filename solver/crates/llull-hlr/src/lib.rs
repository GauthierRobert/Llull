//! `llull-compute hlr <job-folder>`: the hidden-line trace of a drawing view (gap 12 S3P-M7; contract in `packages/core/src/geometry/drawingTracePort.ts`).
//!
//! In: `job.json` `{ version: 1, view, bodies: [{ triangles, wantHidden }] }` and `positions.f64` (the world triangles of every body one after the other, 9 numbers per
//! triangle, little endian). `view` = `{ viewer, uAxis, uSign, vAxis, depthAxis, rect: [u0, v0, u1, v1], low, high, viewerPlane }`: the sheet reads `u = uSign * p[uAxis]`
//! and `v = p[vAxis]`, depth grows toward the viewer, only `low <= p[depthAxis] <= high` is shown and the plane `viewerPlane` draws cut lines.
//! Out: `visible.f64` and `hidden.f64` (u0, v0, u1, v1 per piece, bodies in order, each snapped to 1/1000) and `result.json`
//! `{ bodies: [{ visible, hidden, produced }] }` (counts of numbers). The algorithm is the TypeScript one of `outlines.ts` / `occlusion.ts` step for step (welded on a
//! 1/1000 grid, edges in first-seen order, a grid of cells over the front-facing triangles of every body), so both give the same lines; bodies and edges run in parallel and
//! are collected in order, so the output does not depend on the thread count.

/// Wire version of the job and the result: the host refuses an answer of another version (a stale binary).
pub const ALGORITHM: &str = "llull-hlr/2 weld-i64 grid-occluders snap-1000";

pub mod occlusion;
pub mod trace;

use llull_protocol::{emit, Event, Output};
use serde::Deserialize;
use std::io::Write;
use std::path::Path;

/// A job failure: stable code + message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HlrError {
    pub code: &'static str,
    pub message: String,
}

fn input_error(message: impl Into<String>) -> HlrError {
    HlrError { code: "HLR_INPUT", message: message.into() }
}

/// The view of a trace.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct View {
    pub viewer: [f64; 3],
    pub u_axis: usize,
    pub u_sign: f64,
    pub v_axis: usize,
    pub depth_axis: usize,
    pub rect: [f64; 4],
    pub low: f64,
    pub high: f64,
    pub viewer_plane: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BodyHeader {
    triangles: usize,
    want_hidden: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct JobFile {
    version: u32,
    algorithm: String,
    view: View,
    bodies: Vec<BodyHeader>,
}

/// One body: its triangles (9 numbers each) and whether its hidden pieces are wanted.
pub struct Body<'a> {
    pub positions: &'a [f64],
    pub want_hidden: bool,
}

/// The lines of one body: pieces as u0, v0, u1, v1, and the edges it produced before hiding.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Lines {
    pub visible: Vec<f64>,
    pub hidden: Vec<f64>,
    pub produced: u32,
}

/// Snaps to 1/1000 (JavaScript `Math.round` semantics: half up), so every path writes the same digits.
pub fn snap(value: f64) -> f64 {
    (value * 1000.0 + 0.5).floor() / 1000.0
}

fn bytes_f64(bytes: &[u8], name: &str) -> Result<Vec<f64>, HlrError> {
    if !bytes.len().is_multiple_of(8) {
        return Err(input_error(format!("{name} is not a whole number of 8-byte values")));
    }
    Ok(bytes.chunks_exact(8).map(|b| f64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]])).collect())
}

fn f64_bytes(values: &[f64]) -> Vec<u8> {
    values.iter().flat_map(|v| v.to_le_bytes()).collect()
}

/// Runs a job folder.
pub fn run(folder: &Path, out: &mut dyn Write) -> Result<Vec<Output>, HlrError> {
    let _ = emit(&mut &mut *out, &Event::Progress { step: 0, total: 1, message: "read", detail: None });
    let text = std::fs::read_to_string(folder.join("job.json")).map_err(|error| input_error(format!("job.json: {error}")))?;
    let job: JobFile = serde_json::from_str(&text).map_err(|error| input_error(format!("job.json: {error}")))?;
    if job.version != 1 || job.algorithm != ALGORITHM {
        return Err(input_error(format!("unsupported job version {} / algorithm {}", job.version, job.algorithm)));
    }
    let positions = bytes_f64(
        &std::fs::read(folder.join("positions.f64")).map_err(|error| input_error(format!("positions.f64: {error}")))?,
        "positions.f64",
    )?;
    let expected: usize = job.bodies.iter().map(|b| b.triangles * 9).sum();
    if positions.len() != expected {
        return Err(input_error(format!("positions.f64 holds {} numbers, the bodies need {expected}", positions.len())));
    }
    if positions.iter().any(|v| !v.is_finite()) {
        return Err(input_error("positions.f64 holds a value that is not finite"));
    }
    if job.view.u_axis > 2 || job.view.v_axis > 2 || job.view.depth_axis > 2 {
        return Err(input_error("axes must be 0, 1 or 2"));
    }
    let mut cursor = 0;
    let bodies: Vec<Body> = job
        .bodies
        .iter()
        .map(|header| {
            let body = Body { positions: &positions[cursor..cursor + header.triangles * 9], want_hidden: header.want_hidden };
            cursor += header.triangles * 9;
            body
        })
        .collect();
    let lines = trace::trace(&job.view, &bodies);
    let (mut visible, mut hidden, mut counts) = (Vec::new(), Vec::new(), Vec::new());
    for body in &lines {
        visible.extend_from_slice(&body.visible);
        hidden.extend_from_slice(&body.hidden);
        counts.push(serde_json::json!({ "visible": body.visible.len(), "hidden": body.hidden.len(), "produced": body.produced }));
    }
    let mut outputs = Vec::new();
    for (name, bytes) in [
        ("visible.f64", f64_bytes(&visible)),
        ("hidden.f64", f64_bytes(&hidden)),
        (
            "result.json",
            serde_json::to_vec(&serde_json::json!({ "algorithm": ALGORITHM, "bodies": counts }))
                .map_err(|error| input_error(error.to_string()))?,
        ),
    ] {
        std::fs::write(folder.join(name), &bytes).map_err(|error| input_error(format!("{name}: {error}")))?;
        outputs.push(Output { path: name.to_string(), sha256: llull_protocol::sha256_hex(&bytes) });
    }
    Ok(outputs)
}
