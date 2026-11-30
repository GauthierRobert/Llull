//! The job folder of `llull-compute meshtiles` (RV1 §5d): `job.json` `{ version: 1, maxTrianglesPerTile, store }`, `positions.f32`,
//! `indices.u32`, `colors.u32` (one 0xRRGGBB per triangle) and optionally `members.u32` (one member id per triangle: the tiles then carry
//! a per-vertex member channel), checked here, and the content key of the build.

use crate::{input_error, TileError};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Smallest and largest accepted `maxTrianglesPerTile`.
pub const MIN_TILE_TRIANGLES: u32 = 64;
pub const MAX_TILE_TRIANGLES: u32 = 4_194_304;
/// Most input triangles one job tiles (memory guard: ~200 bytes per triangle while building).
pub const MAX_INPUT_TRIANGLES: usize = 100_000_000;
/// Bumped whenever the tile output of the same input changes, so an old store entry is never mistaken for a new build.
pub const ALGORITHM: &str = "llull-meshtile/1 octree-centroid quadric-or-cluster hausdorff-two-sided-vanished-bound";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct JobFile {
    version: u32,
    max_triangles_per_tile: u32,
    store: String,
}

/// A checked job: the input triangles (f64 copies of the f32 positions), their colours and the options.
#[derive(Debug, Clone)]
pub struct Input {
    pub positions: Vec<f64>,
    pub indices: Vec<u32>,
    pub colors: Vec<u32>,
    /// One member id per input triangle, or empty (no member channel).
    pub members: Vec<u32>,
    pub max_triangles_per_tile: u32,
    pub store: PathBuf,
    pub key: String,
}

fn read(folder: &Path, name: &str) -> Result<Vec<u8>, TileError> {
    std::fs::read(folder.join(name)).map_err(|error| input_error(format!("{name}: {error}")))
}

fn words(bytes: &[u8], name: &str) -> Result<Vec<u32>, TileError> {
    if !bytes.len().is_multiple_of(4) {
        return Err(input_error(format!("{name} is not a whole number of 4-byte values")));
    }
    Ok(bytes.chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect())
}

/// sha256 of the algorithm tag, the options and the input files, each length-prefixed (so no two inputs share a key). An empty member
/// channel adds nothing, so the key of a job without members is the one it had before the channel existed.
pub fn content_key(positions: &[u8], indices: &[u8], colors: &[u8], members: &[u8], max_triangles_per_tile: u32) -> String {
    let mut hash = Sha256::new();
    for part in [ALGORITHM.as_bytes(), &max_triangles_per_tile.to_le_bytes(), positions, indices, colors] {
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part);
    }
    if !members.is_empty() {
        hash.update(b"members");
        hash.update((members.len() as u64).to_le_bytes());
        hash.update(members);
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Reads and checks the job folder.
/// @failure a malformed job.json, ragged buffers, a non-finite coordinate, an index past the vertices, a colour or member count that is not one per
/// triangle, an option out of range, no triangle or too many -> MESH_TILES_INPUT
pub fn read_input(folder: &Path) -> Result<Input, TileError> {
    let text = String::from_utf8(read(folder, "job.json")?).map_err(|error| input_error(format!("job.json: {error}")))?;
    let job: JobFile = serde_json::from_str(&text).map_err(|error| input_error(format!("job.json: {error}")))?;
    if job.version != 1 {
        return Err(input_error(format!("job.json version {} is not 1", job.version)));
    }
    if !(MIN_TILE_TRIANGLES..=MAX_TILE_TRIANGLES).contains(&job.max_triangles_per_tile) {
        return Err(input_error(format!(
            "maxTrianglesPerTile {} is outside {MIN_TILE_TRIANGLES}..{MAX_TILE_TRIANGLES}",
            job.max_triangles_per_tile
        )));
    }
    if job.store.is_empty() {
        return Err(input_error("job.json store is empty"));
    }
    let (position_bytes, index_bytes, color_bytes) =
        (read(folder, "positions.f32")?, read(folder, "indices.u32")?, read(folder, "colors.u32")?);
    let raw = words(&position_bytes, "positions.f32")?;
    if !raw.len().is_multiple_of(3) {
        return Err(input_error("positions.f32 is not three values per vertex"));
    }
    let positions: Vec<f64> = raw.iter().map(|bits| f64::from(f32::from_bits(*bits))).collect();
    if let Some(at) = positions.iter().position(|v| !v.is_finite()) {
        return Err(input_error(format!("positions.f32 value {at} is not finite")));
    }
    let indices = words(&index_bytes, "indices.u32")?;
    if !indices.len().is_multiple_of(3) || indices.is_empty() {
        return Err(input_error("indices.u32 is not a non-empty list of triangles"));
    }
    let triangles = indices.len() / 3;
    if triangles > MAX_INPUT_TRIANGLES {
        return Err(input_error(format!("{triangles} triangles are over the {MAX_INPUT_TRIANGLES}-triangle job limit")));
    }
    let vertices = positions.len() / 3;
    if let Some(bad) = indices.iter().find(|index| **index as usize >= vertices) {
        return Err(input_error(format!("index {bad} is past the {vertices} vertices")));
    }
    let colors = words(&color_bytes, "colors.u32")?;
    if colors.len() != triangles {
        return Err(input_error(format!("colors.u32 holds {} colours for {triangles} triangles", colors.len())));
    }
    let member_bytes = if folder.join("members.u32").exists() { read(folder, "members.u32")? } else { Vec::new() };
    let members = words(&member_bytes, "members.u32")?;
    if !members.is_empty() && members.len() != triangles {
        return Err(input_error(format!("members.u32 holds {} member ids for {triangles} triangles", members.len())));
    }
    let key = content_key(&position_bytes, &index_bytes, &color_bytes, &member_bytes, job.max_triangles_per_tile);
    Ok(Input {
        positions,
        indices,
        colors,
        members,
        max_triangles_per_tile: job.max_triangles_per_tile,
        store: PathBuf::from(job.store),
        key,
    })
}
