//! `job.json` of `llull-compute meshcodec` as written by the host (RV1 §5d).

use crate::{invalid, CodecError};
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobFile {
    pub version: u32,
    pub meshopt: Vec<MeshoptRequest>,
    pub draco: Vec<DracoRequest>,
}

/// EXT_meshopt_compression `mode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Mode {
    Attributes,
    Triangles,
    Indices,
}

/// EXT_meshopt_compression `filter`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Filter {
    None,
    Octahedral,
    Quaternion,
    Exponential,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshoptRequest {
    pub file: String,
    pub count: u64,
    pub byte_stride: u64,
    pub mode: Mode,
    pub filter: Filter,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DracoRequest {
    pub file: String,
    /// glTF attribute semantic -> Draco unique attribute id (ordered: the output lists attributes in ascending semantic order).
    pub attributes: BTreeMap<String, u32>,
}

/// Parses `job.json`; a malformed file or an unknown version is `MESH_CODEC_JOB_INVALID`.
pub fn parse(text: &str) -> Result<JobFile, CodecError> {
    let job: JobFile = serde_json::from_str(text).map_err(|error| invalid(format!("job.json: {error}")))?;
    if job.version != 1 {
        return Err(invalid(format!("job.json version {} is not 1", job.version)));
    }
    Ok(job)
}
