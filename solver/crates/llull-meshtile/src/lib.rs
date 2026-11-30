//! `llull-compute meshtiles <job-folder>`: a streamed level-of-detail tile tree of a large triangle set (RV1 RV-M5; wire contract RV1 §5d).
//!
//! In: `job.json` `{ version: 1, maxTrianglesPerTile, store }`, `positions.f32`, `indices.u32`, `colors.u32`, optional `members.u32` (`input`). The input is welded
//! at bit-identical positions, then an octree over the triangle centroids splits it until a leaf holds at most `maxTrianglesPerTile`
//! triangles (`octree`: the leaves are the input triangles, assigned whole by centroid, never re-meshed). Bottom up, each inner tile is its
//! children merged and reduced to the budget (`simplify`: `llull-meshops` quadric decimation, vertex clustering where the merge is not
//! manifold), its colours taken from the nearest input triangle and its `geometricError` measured two-sided against the input
//! triangles under it (`measure`: sampled symmetric Hausdorff distance, at least the size of any input part that vanished from the
//! tile), raised to its children's largest so the error never grows with the level. Out: the set in the tile
//! store, `<store>/<key>/manifest.json` + `<id>.bin` (`store`, `tile`), and `result.json` in the job folder: `{ key, tiles, levels,
//! triangles, bounds, rootError, cached }` (the host's `MeshTileSetRef`). Key = sha256 of the canonical input + options, so a rebuild of
//! the same input is a cache hit that reads the manifest and writes nothing. Deterministic: every parallel step (tiles of one level,
//! sample distances, colour lookups) is collected in order or reduced by `max`, and the decimator does not depend on the thread count.

pub mod input;
pub mod measure;
pub mod octree;
pub mod simplify;
pub mod store;
pub mod tile;

use llull_protocol::{emit, sha256_hex, Event, Output};
use rayon::prelude::*;
use serde::Serialize;
use simplify::TileMesh;
use std::io::Write;
use std::path::Path;
use store::{Bounds, Manifest, TileEntry};

/// A job failure: stable code + message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TileError {
    pub code: &'static str,
    pub message: String,
}

pub(crate) fn input_error(message: impl Into<String>) -> TileError {
    TileError { code: "MESH_TILES_INPUT", message: message.into() }
}

pub(crate) fn io_error(message: impl Into<String>) -> TileError {
    TileError { code: "MESH_TILES_IO", message: message.into() }
}

/// `result.json`: the tile set reference the host stores in the document.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TileSetRef {
    pub key: String,
    pub tiles: u32,
    pub levels: u32,
    pub triangles: u64,
    pub bounds: Bounds,
    pub root_error: f64,
    /// Whether the tiles carry the per-vertex member id channel.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub members: bool,
    pub cached: bool,
}

impl TileSetRef {
    fn of(manifest: &Manifest, cached: bool) -> Self {
        TileSetRef {
            key: manifest.key.clone(),
            tiles: manifest.tiles.len() as u32,
            levels: manifest.levels(),
            triangles: manifest.triangles,
            bounds: manifest.bounds,
            root_error: manifest.root_error,
            members: manifest.members,
            cached,
        }
    }
}

/// A built set before it is written: the manifest and the tile files.
pub struct Built {
    pub manifest: Manifest,
    pub files: Vec<(String, Vec<u8>)>,
}

fn centroids(positions: &[f64], triangles: &[u32]) -> Vec<[f64; 3]> {
    triangles
        .chunks_exact(3)
        .map(|t| {
            let at = |k: usize, axis: usize| positions[t[k] as usize * 3 + axis];
            [(at(0, 0) + at(1, 0) + at(2, 0)) / 3.0, (at(0, 1) + at(1, 1) + at(2, 1)) / 3.0, (at(0, 2) + at(1, 2) + at(2, 2)) / 3.0]
        })
        .collect()
}

/// The leaf mesh of `triangles` (input triangle numbers): their vertices renumbered in first-use order.
fn leaf_mesh(positions: &[f64], indices: &[u32], colors: &[u32], members: &[u32], triangles: &[u32]) -> TileMesh {
    let mut local = std::collections::HashMap::new();
    let mut mesh = TileMesh::default();
    for &t in triangles {
        for k in 0..3 {
            let v = indices[t as usize * 3 + k];
            let id = *local.entry(v).or_insert_with(|| {
                mesh.positions.extend_from_slice(&positions[v as usize * 3..v as usize * 3 + 3]);
                (mesh.positions.len() / 3 - 1) as u32
            });
            mesh.triangles.push(id);
        }
        mesh.colors.push(colors[t as usize]);
        if let Some(member) = members.get(t as usize) {
            mesh.members.push(*member);
        }
    }
    mesh
}

/// The input triangles under every node: `order` lists them so that each node's subtree is the contiguous run `spans[node]`.
fn subtree_spans(nodes: &[octree::Node]) -> (Vec<u32>, Vec<std::ops::Range<usize>>) {
    fn visit(nodes: &[octree::Node], id: usize, order: &mut Vec<u32>, spans: &mut [std::ops::Range<usize>]) {
        let start = order.len();
        order.extend_from_slice(&nodes[id].triangles);
        for &child in &nodes[id].children {
            visit(nodes, child, order, spans);
        }
        spans[id] = start..order.len();
    }
    let mut order = Vec::new();
    let mut spans = vec![0..0; nodes.len()];
    if !nodes.is_empty() {
        visit(nodes, 0, &mut order, &mut spans);
    }
    (order, spans)
}

/// Builds the tile set of `input` (no files written). `on_level` is told each level as it is reduced (deepest first).
pub fn build(input: &input::Input, on_level: &mut dyn FnMut(u32, u32)) -> Built {
    let budget = input.max_triangles_per_tile as usize;
    let welded = llull_meshops::weld::weld_exact(&input.positions, &input.indices);
    let (positions, indices, colors, members) = (&welded.positions, &welded.triangles, &input.colors, &input.members);
    let nodes = octree::build(&centroids(positions, indices), budget);
    let reference = measure::Reference::new(positions, indices, colors).with_members(members);
    let (order, spans) = subtree_spans(&nodes);
    let deepest = nodes.iter().map(|node| node.level).max().unwrap_or(0);
    let mut meshes: Vec<Option<TileMesh>> = vec![None; nodes.len()];
    let mut errors = vec![0.0f64; nodes.len()];
    let mut encoded: Vec<Option<tile::Encoded>> = (0..nodes.len()).map(|_| None).collect();
    for level in (0..=deepest).rev() {
        on_level(level, deepest);
        let ids: Vec<usize> = (0..nodes.len()).filter(|id| nodes[*id].level == level).collect();
        let done: Vec<(usize, TileMesh, f64)> = ids
            .par_iter()
            .map(|&id| {
                let node = &nodes[id];
                if node.children.is_empty() {
                    return (id, leaf_mesh(positions, indices, colors, members, &node.triangles), 0.0);
                }
                let children: Vec<&TileMesh> = node.children.iter().filter_map(|child| meshes[*child].as_ref()).collect();
                let merged = simplify::without_degenerate(&simplify::merge(&children));
                let (mut mesh, _) = simplify::simplify(&merged, budget);
                let measured = reference.measure(&mesh, &order[spans[id].clone()]);
                mesh.colors = measured.colors;
                mesh.members = measured.members;
                let below = node.children.iter().map(|child| errors[*child]).fold(0.0, f64::max);
                let error = measured.error.max(below);
                (id, mesh, error)
            })
            .collect();
        for (id, mesh, error) in done {
            encoded[id] = Some(tile::encode(&mesh));
            meshes[id] = Some(mesh);
            errors[id] = error;
        }
        // a level's meshes are only read by the level above
        for (id, node) in nodes.iter().enumerate() {
            if node.level == level + 1 {
                meshes[id] = None;
            }
        }
    }
    let mut bounds = vec![Bounds::EMPTY; nodes.len()];
    for id in (0..nodes.len()).rev() {
        let own = encoded[id].as_ref().map_or(Bounds::EMPTY, |e| Bounds { min: e.min, max: e.max });
        bounds[id] = nodes[id].children.iter().fold(own, |acc, child| acc.union(bounds[*child]));
    }
    let mut tiles = Vec::with_capacity(nodes.len());
    let mut files = Vec::with_capacity(nodes.len());
    for (id, node) in nodes.iter().enumerate() {
        let bytes = encoded[id].take().map(|e| e.bytes).unwrap_or_default();
        let triangles = u64::from(u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]));
        let file = format!("{id}.bin");
        tiles.push(TileEntry {
            id: id as u32,
            level: node.level,
            parent: node.parent.map(|p| p as u32),
            children: node.children.iter().map(|c| *c as u32).collect(),
            bounds: bounds[id],
            geometric_error: errors[id],
            triangles,
            file: file.clone(),
        });
        files.push((file, bytes));
    }
    let manifest = Manifest {
        version: 1,
        key: input.key.clone(),
        triangles: (input.indices.len() / 3) as u64,
        bounds: bounds[0],
        root_error: errors[0],
        members: !input.members.is_empty(),
        tiles,
    };
    Built { manifest, files }
}

/// Runs the job in `folder`: a cache hit or a build written to the store, then `result.json`. Progress events: `read`, one per level, `write`.
pub fn run(folder: &Path, out: &mut dyn Write) -> Result<Vec<Output>, TileError> {
    let mut progress = |step: u64, total: u64, message: &str| {
        let _ = emit(&mut &mut *out, &Event::Progress { step, total, message, detail: None });
    };
    progress(0, 1, "read");
    let input = input::read_input(folder)?;
    let (manifest, cached) = match store::cached(&input.store, &input.key) {
        Some(manifest) => (manifest, true),
        None => {
            let built = build(&input, &mut |level, deepest| {
                let total = u64::from(deepest) + 2;
                progress(u64::from(deepest - level) + 1, total, &format!("level {level}"));
            });
            store::write_set(&input.store, &built.manifest, &built.files)?;
            (built.manifest, false)
        }
    };
    let text = serde_json::to_string(&TileSetRef::of(&manifest, cached)).map_err(|error| io_error(error.to_string()))?;
    std::fs::write(folder.join("result.json"), &text).map_err(|error| io_error(format!("result.json: {error}")))?;
    Ok(vec![Output { path: "result.json".to_string(), sha256: sha256_hex(text.as_bytes()) }])
}
