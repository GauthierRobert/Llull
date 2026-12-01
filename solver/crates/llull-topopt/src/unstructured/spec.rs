//! The `job.json` shape of a mesh job (camelCase, unknown fields rejected); the contract is documented in [`super::job`].

use super::amg::AmgPrecision;
use crate::job::{Material, ObjectiveSpec, SettingsSpec};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MeshFiles {
    pub(super) nodes: String,
    pub(super) elements: String,
    pub(super) element_type: String,
    pub(super) design_mask: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct DofLoad {
    pub(super) dof: usize,
    pub(super) value: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MeshLoadCaseSpec {
    pub(super) name: String,
    #[serde(default = "one")]
    pub(super) weight: f64,
    #[serde(default)]
    pub(super) loads: Vec<DofLoad>,
    pub(super) forces: Option<String>,
    pub(super) gravity: Option<Vec<f64>>,
}

pub(super) fn one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MeshJobFile {
    pub(super) version: u32,
    #[allow(dead_code)]
    pub(super) discretization: String,
    pub(super) mesh: MeshFiles,
    pub(super) material: Material,
    pub(super) volume_fraction: f64,
    #[serde(default = "min_compliance")]
    pub(super) objective: ObjectiveSpec,
    #[serde(default)]
    pub(super) fixed: Vec<usize>,
    pub(super) fixed_dofs: Option<String>,
    pub(super) load_cases: Vec<MeshLoadCaseSpec>,
    #[serde(default)]
    pub(super) settings: SettingsSpec,
    pub(super) start_design: Option<String>,
    pub(super) start_displacements: Option<String>,
    pub(super) start_state: Option<String>,
    pub(super) dof_cap: Option<usize>,
    pub(super) density: Option<f64>,
    pub(super) preconditioner: Option<PreconditionerName>,
    /// Keep the AMG aggregates / prolongators between iterations (default true; `false` rebuilds the hierarchy every analysis and writes no `amg` state).
    pub(super) amg_reuse: Option<bool>,
    /// Storage of the AMG coarse levels (`f64` | `mixed`: f32 values, f64 accumulation; absent: the default of `AmgPrecision`).
    pub(super) amg_precision: Option<PrecisionName>,
    /// Mirror planes of the design (`XY`, `XZ`, `YZ`), through the centre of the design-domain bounding box.
    #[serde(default)]
    pub(super) symmetry: Vec<PlaneName>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub(super) enum PlaneName {
    #[serde(rename = "XY")]
    Xy,
    #[serde(rename = "XZ")]
    Xz,
    #[serde(rename = "YZ")]
    Yz,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum PreconditionerName {
    Jacobi,
    Amg,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum PrecisionName {
    F64,
    Mixed,
}

impl From<PrecisionName> for AmgPrecision {
    fn from(name: PrecisionName) -> AmgPrecision {
        match name {
            PrecisionName::F64 => AmgPrecision::F64,
            PrecisionName::Mixed => AmgPrecision::Mixed,
        }
    }
}

pub(super) fn min_compliance() -> ObjectiveSpec {
    ObjectiveSpec::MinCompliance
}
