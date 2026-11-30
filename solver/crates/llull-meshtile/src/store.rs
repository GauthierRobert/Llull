//! The tile store (RV1 §5d, the content-addressed layout of the `llull-cloud` asset store): `<store>/<key>/manifest.json` + one
//! `<id>.bin` per tile. A set is written into a private temporary folder and renamed into place whole, so a reader never sees half a set;
//! a set whose manifest exists is a cache hit (the key hashes the input and the options).

use crate::{io_error, TileError};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Bounds {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

impl Bounds {
    pub const EMPTY: Bounds = Bounds { min: [f64::INFINITY; 3], max: [f64::NEG_INFINITY; 3] };

    pub fn union(self, other: Bounds) -> Bounds {
        let pick = |a: [f64; 3], b: [f64; 3], f: fn(f64, f64) -> f64| [f(a[0], b[0]), f(a[1], b[1]), f(a[2], b[2])];
        Bounds { min: pick(self.min, other.min, f64::min), max: pick(self.max, other.max, f64::max) }
    }

    pub fn contains(&self, inner: &Bounds) -> bool {
        (0..3).all(|axis| self.min[axis] <= inner.min[axis] && inner.max[axis] <= self.max[axis])
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TileEntry {
    pub id: u32,
    pub level: u32,
    pub parent: Option<u32>,
    pub children: Vec<u32>,
    pub bounds: Bounds,
    pub geometric_error: f64,
    pub triangles: u64,
    pub file: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub version: u32,
    pub key: String,
    pub triangles: u64,
    pub bounds: Bounds,
    pub root_error: f64,
    /// Whether the tiles carry the per-vertex member id channel (tile version 2); absent in sets built before the channel.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub members: bool,
    pub tiles: Vec<TileEntry>,
}

impl Manifest {
    pub fn levels(&self) -> u32 {
        self.tiles.iter().map(|tile| tile.level + 1).max().unwrap_or(0)
    }
}

pub fn set_dir(store: &Path, key: &str) -> PathBuf {
    store.join(key)
}

/// The manifest of an existing set with this key, or None (absent, unreadable, or naming another key: rebuilt).
pub fn cached(store: &Path, key: &str) -> Option<Manifest> {
    let text = std::fs::read_to_string(set_dir(store, key).join("manifest.json")).ok()?;
    let manifest: Manifest = serde_json::from_str(&text).ok()?;
    (manifest.key == key && manifest.version == 1).then_some(manifest)
}

static SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Writes `files` and the manifest as `<store>/<key>/`, atomically. Another process that finished the same key first wins (same bytes).
/// @failure the store cannot be created or written -> MESH_TILES_IO
pub fn write_set(store: &Path, manifest: &Manifest, files: &[(String, Vec<u8>)]) -> Result<(), TileError> {
    let io = |what: &str, error: std::io::Error| io_error(format!("{what}: {error}"));
    std::fs::create_dir_all(store).map_err(|e| io(&store.display().to_string(), e))?;
    let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let temporary = store.join(format!(".{}.{}.{sequence}.tmp", manifest.key, std::process::id()));
    let _ = std::fs::remove_dir_all(&temporary);
    std::fs::create_dir(&temporary).map_err(|e| io(&temporary.display().to_string(), e))?;
    let written = (|| {
        for (name, bytes) in files {
            std::fs::write(temporary.join(name), bytes).map_err(|e| io(name, e))?;
        }
        let text = serde_json::to_string(manifest).map_err(|e| io_error(e.to_string()))?;
        std::fs::write(temporary.join("manifest.json"), text).map_err(|e| io("manifest.json", e))
    })();
    if let Err(error) = written {
        let _ = std::fs::remove_dir_all(&temporary);
        return Err(error);
    }
    let target = set_dir(store, &manifest.key);
    if target.exists() && cached(store, &manifest.key).is_none() {
        // a damaged set of this key (not written by this crate's atomic rename): replace it
        let _ = std::fs::remove_dir_all(&target);
    }
    match std::fs::rename(&temporary, &target) {
        Ok(()) => Ok(()),
        Err(_) if cached(store, &manifest.key).is_some() => {
            let _ = std::fs::remove_dir_all(&temporary);
            Ok(())
        }
        Err(error) => {
            let _ = std::fs::remove_dir_all(&temporary);
            Err(io(&target.display().to_string(), error))
        }
    }
}
