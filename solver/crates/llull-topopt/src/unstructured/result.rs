//! `result.json` of a mesh job.

use crate::job::{
    AxisName, ConstraintInfo, FileInfo, FilterName, HistoryEntry, ObjectiveInfo, OptimizerName, ProjectionInfo, SettingsSpec, SolverInfo,
    WarningEntry,
};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MeshInfo {
    pub(super) element_type: &'static str,
    pub(super) nodes: usize,
    pub(super) elements: usize,
    pub(super) design: usize,
    pub(super) keep_in: usize,
    pub(super) keep_out: usize,
    pub(super) fixed_solid: usize,
    pub(super) dofs: usize,
    /// Σ element volume of the design domain.
    pub(super) domain_volume: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FilterInfo {
    pub(super) kind: FilterName,
    pub(super) radius: f64,
    pub(super) defaulted: bool,
    /// Elements whose neighbour list was cut to 64.
    pub(super) clipped: usize,
}

/// The manufacturing constraints in force and what they did to the design variables.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ManufacturingInfo {
    /// Mirror planes, sorted and without duplicates.
    pub(super) symmetry: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) extrusion: Option<AxisName>,
    /// Orbits / columns of at least two design elements (one variable each).
    pub(super) groups: usize,
    /// Design elements inside those groups.
    pub(super) grouped_elements: usize,
}

/// What the AMG hierarchy did in this run (all zero with Jacobi).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AmgInfo {
    /// Full builds (aggregation, prolongator smoothing, Galerkin products).
    pub(super) builds: usize,
    /// Galerkin-only refreshes of the kept hierarchy.
    pub(super) refreshes: usize,
    /// Refreshes that errored and fell back to a full build.
    pub(super) refresh_failures: usize,
    /// Storage of the coarse levels (`f64` | `mixed`).
    pub(super) precision: &'static str,
    /// Bytes held by the last hierarchy of the run (0 with Jacobi).
    pub(super) memory_bytes: usize,
}

impl AmgInfo {
    pub(super) fn of(disc: &super::MeshDiscretization<'_>) -> AmgInfo {
        let (builds, refreshes, refresh_failures) = disc.amg_builds();
        AmgInfo { builds, refreshes, refresh_failures, precision: disc.amg_precision().name(), memory_bytes: disc.amg_memory_bytes() }
    }
}

/// `result.json` of a mesh job.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MeshResultFile {
    pub(super) version: &'static str,
    pub(super) discretization: &'static str,
    pub(super) status: &'static str,
    pub(super) iterations: usize,
    pub(super) compliance: f64,
    pub(super) last_iteration_compliance: f64,
    pub(super) per_load_case: BTreeMap<String, f64>,
    pub(super) volume_fraction: f64,
    pub(super) grey: f64,
    pub(super) objective: ObjectiveInfo,
    pub(super) constraints: Vec<ConstraintInfo>,
    pub(super) optimizer: OptimizerName,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) projection: Option<ProjectionInfo>,
    pub(super) history: Vec<HistoryEntry>,
    pub(super) device: &'static str,
    pub(super) deterministic: bool,
    pub(super) precision: &'static str,
    pub(super) solver: SolverInfo,
    pub(super) mesh: MeshInfo,
    pub(super) filter: FilterInfo,
    pub(super) manufacturing: ManufacturingInfo,
    pub(super) amg: AmgInfo,
    pub(super) settings: SettingsSpec,
    pub(super) x: FileInfo,
    pub(super) x_phys: FileInfo,
    pub(super) design: FileInfo,
    pub(super) displacements: FileInfo,
    pub(super) state: FileInfo,
    pub(super) x_phys_sha256: String,
    pub(super) warnings: Vec<WarningEntry>,
}
