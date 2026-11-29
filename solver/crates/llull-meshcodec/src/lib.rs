//! `llull-compute meshcodec <job-folder>`: decodes the compressed geometry of one glTF file (RV1 RV-M6; wire contract RV1 §5d).
//!
//! - `job.json` `{ version: 1, meshopt: [{ file, count, byteStride, mode, filter }], draco: [{ file, attributes: { SEMANTIC: uniqueId } }] }`
//!   plus one input file per request (the compressed bytes of the buffer view).
//! - `meshopt-<i>.bin`: exactly `count * byteStride` bytes, the filter applied, the layout the buffer view declares (`meshopt`).
//! - `draco-<i>.bin`: `u32 indexCount, u32 attributeCount`, the u32 indices, then per attribute in ascending semantic order
//!   `u32 nameLength, name utf8, u32 components, u32 vertexCount, f32 values` (`draco`).
//!
//! Every request is bounded ([`MAX_TRIANGLES`], [`MAX_REQUEST_BYTES`] in and out: `MESH_CODEC_LIMIT`); a bad stream or a request that
//! contradicts its stream is `MESH_CODEC_CORRUPT`, never a panic (the decoders are bounds-checked safe Rust, and the crate's tests feed them
//! truncated and garbled streams). A failure message starts with `meshopt[i]` / `draco[i]`, the request it belongs to.
//!
//! Decoder choice (rule C7, 2026-11-28):
//! - Draco: `draco-core` 2.3.3 (Apache-2.0, pure Rust, no `unsafe`, caller-set `DecodeLimits`). The newest release older than two weeks
//!   (supply-chain pin); the C++ `draco` FFI crates would need a CMake build of Google's library in the desktop bundle.
//! - meshopt: `meshopt-pure` 1.3.0 (MIT, a 1:1 port of meshoptimizer v1.3 whose decoders are bit-identical to the C++ library, vertex
//!   codec v0 and v1, index codec, index sequence codec, the octahedral / quaternion / exponential filters). Built without its default
//!   `simd` feature so the decode path has no `unsafe` code at all (the SIMD block decoders are `unsafe` intrinsics): input here is
//!   untrusted. `meshopt-rs` (2022) has no v1 vertex codec and no filters; the `meshopt` FFI crate compiles C++ in the build.

pub mod draco;
pub mod job;
pub mod meshopt;

use llull_protocol::{sha256_hex, Output};
use std::path::Path;

/// Most triangles one request may decode (RV1 §5d).
pub const MAX_TRIANGLES: u64 = 2_000_000;
/// Most bytes one request may read or write (RV1 §5d: 64 MiB).
pub const MAX_REQUEST_BYTES: u64 = 64 * 1024 * 1024;

/// A job failure: stable code + message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodecError {
    pub code: &'static str,
    pub message: String,
}

pub(crate) fn corrupt(message: impl Into<String>) -> CodecError {
    CodecError { code: "MESH_CODEC_CORRUPT", message: message.into() }
}

pub(crate) fn limit(message: impl Into<String>) -> CodecError {
    CodecError { code: "MESH_CODEC_LIMIT", message: message.into() }
}

pub(crate) fn invalid(message: impl Into<String>) -> CodecError {
    CodecError { code: "MESH_CODEC_JOB_INVALID", message: message.into() }
}

/// Prefixes `error` with the request it belongs to (`meshopt[2]: ...`).
fn tagged(list: &str, index: usize, error: CodecError) -> CodecError {
    CodecError { code: error.code, message: format!("{list}[{index}]: {}", error.message) }
}

/// A request's input file: a plain file name inside the job folder, at most [`MAX_REQUEST_BYTES`].
fn read_input(folder: &Path, name: &str) -> Result<Vec<u8>, CodecError> {
    let plain = !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', ':', '\0']);
    if !plain {
        return Err(invalid(format!("input file '{name}' is not a plain file name")));
    }
    let path = folder.join(name);
    let size = std::fs::metadata(&path).map_err(|error| invalid(format!("{name}: {error}")))?.len();
    if size > MAX_REQUEST_BYTES {
        return Err(limit(format!("{name} is {size} bytes, over the {MAX_REQUEST_BYTES}-byte request limit")));
    }
    std::fs::read(&path).map_err(|error| invalid(format!("{name}: {error}")))
}

fn write_output(folder: &Path, name: String, bytes: &[u8]) -> Result<Output, CodecError> {
    std::fs::write(folder.join(&name), bytes).map_err(|error| CodecError { code: "NATIVE_IO", message: format!("{name}: {error}") })?;
    Ok(Output { path: name, sha256: sha256_hex(bytes) })
}

/// Runs the job in `folder`; returns the written outputs in request order (meshopt first, then draco).
pub fn run(folder: &Path) -> Result<Vec<Output>, CodecError> {
    let text = std::fs::read_to_string(folder.join("job.json")).map_err(|error| invalid(format!("job.json: {error}")))?;
    let job = job::parse(&text)?;
    let mut outputs = Vec::with_capacity(job.meshopt.len() + job.draco.len());
    for (index, request) in job.meshopt.iter().enumerate() {
        let decoded = read_input(folder, &request.file)
            .and_then(|data| meshopt::decode(&data, request))
            .map_err(|error| tagged("meshopt", index, error))?;
        outputs.push(write_output(folder, format!("meshopt-{index}.bin"), &decoded)?);
    }
    for (index, request) in job.draco.iter().enumerate() {
        let decoded = read_input(folder, &request.file)
            .and_then(|data| draco::decode(&data, &request.attributes))
            .map_err(|error| tagged("draco", index, error))?;
        outputs.push(write_output(folder, format!("draco-{index}.bin"), &draco::encode_output(&decoded))?);
    }
    Ok(outputs)
}
