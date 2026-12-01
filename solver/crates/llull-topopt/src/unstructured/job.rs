//! `llull-compute topopt` with `"discretization": "mesh"` (UNSTRUCTURED_SPEC §5): SIMP on a C3D4 / C3D10 tetrahedral mesh.
//!
//! # Input: `job.json` (camelCase, unknown fields rejected)
//!
//! ```json
//! {
//!   "version": 1, "discretization": "mesh",
//!   "mesh": { "nodes": "nodes.f64", "elements": "elements.u32", "elementType": "C3D10", "designMask": "design_mask.u8" },
//!   "material": { "e0": 1.0, "nu": 0.3 }, "volumeFraction": 0.4,
//!   "objective": { "kind": "minCompliance" },
//!   "fixed": [0, 1, 2], "fixedDofs": "fixed.u8",
//!   "loadCases": [{ "name": "lc1", "weight": 1.0, "loads": [{ "dof": 14, "value": -1.0 }], "forces": "lc1.f64" }],
//!   "settings": { "filter": { "kind": "density", "radius": 0.3 }, "optimizer": "oc", "maxIterations": 100 },
//!   "startDesign": "start.f64", "startDisplacements": "start_u.f64", "startState": "state.json", "dofCap": 1500000
//! }
//! ```
//!
//! - `nodes.f64`: little-endian f64, x y z per node (the DOF of node `n`, component `c` is `3n + c`); `elements.u32`: little-endian
//!   u32, 4 (C3D4) or 10 (C3D10, Abaqus / CalculiX mid-side order) node indices per element; `designMask.u8`: one byte per element,
//!   0 fixed solid (never filtered, not counted in the volume), 1 design, 2 keep-in, 3 keep-out. Units are the caller's, consistent.
//! - Loads are nodal forces: `loads` `{ dof, value }` summed with an optional DOF-length `forces` f64 file (face pressure is integrated by
//!   the host). A load case may also carry `gravity: [gx, gy, gz]` (acceleration): with the top-level `density` ρ the element `e` adds the
//!   design-dependent body force `xPhys_e ρ V_e g` on its nodes (C3D4 `V/4`; C3D10 `−V/20` corners, `V/5` mid-side), and `dc` gains `2 u_eᵀ f_e`. Supports: DOF indices in `fixed`, OR-ed with the optional one-byte-per-DOF `fixedDofs`
//!   file. Nodes no element uses carry no stiffness and are held.
//! - `amgReuse` (default true): the AMG hierarchy of a full build keeps its aggregates and prolongators and later analyses recompute only the Galerkin
//!   products (§15.3). `state.json` then carries an `amg` key (the scales of the last full build, the staleness reference, the flags) so a resumed run is still
//!   bit-identical to the uninterrupted one; `false` rebuilds every analysis. `amgPrecision` (`f64` | `mixed`) is the storage of the AMG coarse operators and prolongators (UNSTRUCTURED_SPEC §18). `symmetry` (`XY`/`XZ`/`YZ`) and `settings.extrusion` (`x`/`y`/`z`) are the
//!   manufacturing constraints of §15 (refusals `TOP_SYMMETRY_UNPAIRED`, `TOP_EXTRUSION_COLUMN_MIXED`).
//! - `settings`: the voxel keys, with `filter.radius` in **document length units** (default 1.5 × the median element edge, reported
//!   as `filter.defaulted`). `device` is accepted but a mesh job always runs the CPU twin (`device: gpu` adds a
//!   `TOP_GPU_FALLBACK` warning); the PCG preconditioner is the top-level `preconditioner` (`"amg"` smoothed-aggregation AMG, `"jacobi"`; absent: `settings.solver`, whose default `multigrid` means AMG); a failed AMG setup or solve falls back to Jacobi with a `TOP_SOLVER_FALLBACK` warning (and the result's `solver.kind` then reads `jacobi`: the preconditioner of the final solves); `dofCap` overrides `TOP_MESH_DOF_CAP`.
//! - Refusals (`NATIVE_JOB_INPUT` naming the cause): inverted or zero-volume element, wrong node / element counts, a node index out of
//!   range, an unsupported element type or mask byte; `TOP_MESH_TOO_LARGE` above the DOF cap, the element-matrix memory budget or the filter budget (2 GiB: the neighbour cap is lowered to fit, refused when 64 neighbours do not) (both decided from the file sizes before anything is read),
//!   a filter radius outside 1e-6 to 1 times the mesh bounding-box diagonal, a non-finite force / start value. Warning `TOP_LOAD_ON_FIXED_DOF` when a load sits on a fixed or unattached DOF.
//!
//! # Outputs
//!
//! `x.f32` and `xPhys.f32` (per element, mesh order, little-endian f32), `design.f64`, `displacements.f64` (the warm start: the displacements of the
//! last loop solve, which belong to the design one step before the final `x` / `xPhys`, not `u(final xPhys)`), `state.json` (+ `mma.f64`):
//! the resume set of the voxel job, and `result.json` (`discretization: "mesh"`, the voxel result keys, `mesh`, `filter` and
//! `xPhysSha256`). Every output is byte-identical across runs and thread counts.

use super::amg::{AmgPrecision, AmgSettings};
use super::groups::{Manufacturing, Plane};
use super::result::{AmgInfo, FilterInfo, ManufacturingInfo, MeshInfo, MeshResultFile};
use super::spec::{MeshJobFile, PlaneName, PrecisionName, PreconditionerName};
use super::{
    AmgCheckpoint, AmgReuse, ElementType, MeshDiscretization, MeshLoadCase, MeshProblem, PreconditionerKind, Role, DEFAULT_RADIUS_EDGES,
    TOP_MESH_DOF_CAP, TOP_MESH_MEMORY_BUDGET,
};
use crate::filter::FilterKind;
use crate::job::{
    f64_bytes, input, progress_event, read_bytes, read_f64s, state_of, write, AxisName, ConstraintInfo, DeviceName, FileInfo, FilterName,
    HistoryEntry, MmaStateInfo, ObjectiveInfo, ObjectiveSpec, ProjectionInfo, SettingsSpec, SolverInfo, SolverName, StateFile,
    WarningEntry,
};
use crate::projection::Projection;
use crate::simp::{HistoryRow, Objective, Optimizer, Settings, Start, Status, TopError};
use crate::solver::{BACKTRACK_PREFIX, SOLVER_FALLBACK_PREFIX};
use llull_protocol::{emit, sha256_hex, Event, Output};
use std::io::Write;
use std::path::Path;

/// Whether `job.json` asks for the mesh discretisation (so the voxel reader never sees it).
pub fn is_mesh_job(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text).is_ok_and(|v| v.get("discretization").and_then(|d| d.as_str()) == Some("mesh"))
}

/// The filter radius must be at least this fraction of the mesh bounding-box diagonal (a smaller one is a cell-key overflow, a larger one is O(n²)).
const RADIUS_MIN_FRACTION: f64 = 1e-6;

fn bounding_diagonal(nodes: &[[f64; 3]]) -> f64 {
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in nodes {
        for k in 0..3 {
            low[k] = low[k].min(p[k]);
            high[k] = high[k].max(p[k]);
        }
    }
    (0..3).map(|k| (high[k] - low[k]).powi(2)).sum::<f64>().sqrt()
}

/// Length of a job file, read from the metadata only (same path rule as `read_bytes`).
fn file_len(folder: &Path, name: &str) -> Result<usize, TopError> {
    if name.contains("..") || Path::new(name).is_absolute() {
        return Err(input(format!("{name}: file names must stay inside the job folder")));
    }
    let path = folder.join(name);
    std::fs::metadata(&path)
        .map(|m| usize::try_from(m.len()).unwrap_or(usize::MAX))
        .map_err(|error| TopError { code: "NATIVE_JOB_IO", message: format!("{}: {error}", path.display()) })
}

fn finite(name: &str, values: Vec<f64>) -> Result<Vec<f64>, TopError> {
    match values.iter().position(|v| !v.is_finite()) {
        Some(i) => Err(input(format!("{name}: value {i} is not finite"))),
        None => Ok(values),
    }
}

fn element_type_of(name: &str) -> Result<ElementType, TopError> {
    match name {
        "C3D4" => Ok(ElementType::C3D4),
        "C3D10" => Ok(ElementType::C3D10),
        other => Err(input(format!("elementType '{other}' is not supported (TOP_MESH_UNSUPPORTED: C3D4 and C3D10 only)"))),
    }
}

fn read_nodes(folder: &Path, name: &str) -> Result<Vec<[f64; 3]>, TopError> {
    let bytes = read_bytes(folder, name)?;
    if bytes.len() % 24 != 0 {
        return Err(input(format!("{name}: {} bytes is not a whole number of x y z f64 nodes", bytes.len())));
    }
    let values: Vec<f64> = bytes.chunks_exact(8).map(|c| f64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]])).collect();
    if values.iter().any(|v| !v.is_finite()) {
        return Err(input(format!("{name}: non-finite coordinate")));
    }
    Ok(values.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect())
}

/// Reads the arrays of a mesh job into a [`MeshProblem`] (no element matrix is built here).
fn problem_of(folder: &Path, job: &MeshJobFile) -> Result<(MeshProblem, Settings, MeshStart), TopError> {
    if job.version != 1 {
        return Err(input(format!("job version {} is not supported (expected 1)", job.version)));
    }
    let kind = element_type_of(&job.mesh.element_type)?;
    let npe = kind.nodes();
    // sizes first: nothing is read (or allocated) for a mesh over the DOF cap or the memory budget
    let cap = job.dof_cap.unwrap_or(TOP_MESH_DOF_CAP);
    let declared_dofs = 3 * (file_len(folder, &job.mesh.nodes)? / 24);
    let declared_elements = file_len(folder, &job.mesh.elements)? / (4 * npe);
    if declared_dofs > cap {
        return Err(TopError {
            code: "TOP_MESH_TOO_LARGE",
            message: format!("{declared_dofs} DOFs exceed the mesh cap of {cap}; use a coarser mesh or a voxel study"),
        });
    }
    if declared_elements.saturating_mul(kind.cache_bytes()) > TOP_MESH_MEMORY_BUDGET {
        return Err(TopError {
            code: "TOP_MESH_TOO_LARGE",
            message: format!(
                "{declared_elements} {} elements need more than the {} MiB element-matrix budget; use a coarser mesh or a voxel study",
                kind.name(),
                TOP_MESH_MEMORY_BUDGET >> 20
            ),
        });
    }
    let nodes = read_nodes(folder, &job.mesh.nodes)?;
    let raw = read_bytes(folder, &job.mesh.elements)?;
    if raw.len() % (4 * npe) != 0 {
        return Err(input(format!(
            "{}: {} bytes is not a whole number of {npe}-node {} elements",
            job.mesh.elements,
            raw.len(),
            kind.name()
        )));
    }
    let connectivity: Vec<u32> = raw.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let elements = connectivity.len() / npe;
    let dofs = 3 * nodes.len();
    if elements == 0 {
        return Err(input("the mesh has no element"));
    }
    let mask = read_bytes(folder, &job.mesh.design_mask)?;
    if mask.len() != elements {
        return Err(input(format!("{}: {} bytes, expected one per element ({elements})", job.mesh.design_mask, mask.len())));
    }
    let mut roles = Vec::with_capacity(elements);
    for (e, &byte) in mask.iter().enumerate() {
        roles.push(Role::from_byte(byte).ok_or_else(|| input(format!("designMask of element {e} is {byte} (expected 0 to 3)")))?);
    }
    let mut fixed = match &job.fixed_dofs {
        Some(name) => {
            let bytes = read_bytes(folder, name)?;
            if bytes.len() != dofs {
                return Err(input(format!("{name}: {} bytes, expected {dofs}", bytes.len())));
            }
            bytes.iter().map(|&b| b != 0).collect()
        }
        None => vec![false; dofs],
    };
    for &dof in &job.fixed {
        *fixed.get_mut(dof).ok_or_else(|| input(format!("fixed DOF {dof} is outside the {dofs} DOFs")))? = true;
    }
    let mut load_cases: Vec<MeshLoadCase> = Vec::with_capacity(job.load_cases.len());
    for spec in &job.load_cases {
        if load_cases.iter().any(|c| c.name == spec.name) {
            return Err(input(format!("duplicate load case name '{}'", spec.name)));
        }
        if !(spec.weight.is_finite() && spec.weight >= 0.0) {
            return Err(input(format!("load case '{}': weight must be ≥ 0", spec.name)));
        }
        let mut forces = match &spec.forces {
            Some(name) => finite(name, read_f64s(folder, name, dofs)?)?,
            None => vec![0.0; dofs],
        };
        for load in &spec.loads {
            if load.dof >= dofs || !load.value.is_finite() {
                return Err(input(format!("load case '{}': load on DOF {} is out of range or not finite", spec.name, load.dof)));
            }
            forces[load.dof] += load.value;
        }
        let gravity = match &spec.gravity {
            None => None,
            Some(values) if values.len() == 3 && values.iter().all(|v| v.is_finite()) => Some([values[0], values[1], values[2]]),
            Some(_) => return Err(input(format!("load case '{}': gravity needs three finite components", spec.name))),
        };
        load_cases.push(MeshLoadCase { name: spec.name.clone(), weight: spec.weight, forces, gravity });
    }
    if load_cases.is_empty() {
        return Err(input("need at least one load case"));
    }
    let objective = match job.objective {
        ObjectiveSpec::MinCompliance => Objective::MinCompliance,
        ObjectiveSpec::MinVolume { max_compliance } => Objective::MinVolume { max_compliance },
    };
    let problem = MeshProblem {
        nodes,
        connectivity,
        element_type: kind,
        roles,
        fixed,
        load_cases,
        e0: job.material.e0,
        nu: job.material.nu,
        density: job.density.unwrap_or(0.0),
        volume_fraction: job.volume_fraction,
        objective,
    };
    let load_cases_len = problem.load_cases.len();
    let start = MeshStart {
        design: match &job.start_design {
            Some(name) => Some(finite(name, read_f64s(folder, name, elements)?)?),
            None => None,
        },
        displacements: match &job.start_displacements {
            Some(name) => Some(finite(name, read_f64s(folder, name, dofs * problem.load_cases.len())?)?),
            None => None,
        },
        state: match &job.start_state {
            Some(name) => Some(state_of(folder, name)?),
            None => None,
        },
        amg: match &job.start_state {
            Some(name) => amg_checkpoint_of(folder, name, elements, load_cases_len)?,
            None => None,
        },
    };
    Ok((problem, settings_of(&job.settings), start))
}

/// The `amg` key of a start `state.json` (absent from a state written with `amgReuse: false`, a Jacobi run or a voxel job), checked against the mesh.
fn amg_checkpoint_of(folder: &Path, name: &str, elements: usize, cases: usize) -> Result<Option<AmgCheckpoint>, TopError> {
    let text = String::from_utf8(read_bytes(folder, name)?).map_err(|error| input(format!("{name}: {error}")))?;
    let state: StateFile = serde_json::from_str(&text).map_err(|error| input(format!("{name}: {error}")))?;
    let Some(value) = state.amg else { return Ok(None) };
    let checkpoint: AmgCheckpoint = serde_json::from_value(value).map_err(|error| input(format!("{name}: amg: {error}")))?;
    let scales_ok = checkpoint.build_scales.as_ref().is_none_or(|s| s.len() == elements && s.iter().all(|v| v.is_finite() && *v > 0.0));
    let reference_ok = checkpoint.reference.is_empty() || checkpoint.reference.len() == cases;
    let rates_ok = checkpoint.reference.iter().flatten().all(|r| r.is_finite() && *r >= 0.0);
    if !(scales_ok && reference_ok && rates_ok) {
        return Err(input(format!("{name}: amg checkpoint does not match this mesh ({elements} elements, {cases} load cases)")));
    }
    Ok(Some(checkpoint))
}

struct MeshStart {
    amg: Option<AmgCheckpoint>,
    design: Option<Vec<f64>>,
    displacements: Option<Vec<f64>>,
    state: Option<crate::simp::OptimizerState>,
}

fn settings_of(s: &SettingsSpec) -> Settings {
    Settings {
        penal: s.penal,
        emin_ratio: s.emin_ratio,
        move_limit: s.move_limit,
        change_tol: s.change_tol,
        max_iterations: s.max_iterations,
        filter: match s.filter.kind {
            FilterName::Sensitivity => FilterKind::Sensitivity,
            FilterName::Density => FilterKind::Density,
        },
        radius: s.filter.radius,
        oc_tolerance: s.oc_tolerance,
        pcg_tolerance: s.pcg_tolerance,
        pcg_max_iterations: s.pcg_max_iterations,
        optimizer: match s.optimizer {
            crate::job::OptimizerName::Oc => Optimizer::Oc,
            crate::job::OptimizerName::Mma => Optimizer::Mma,
        },
        projection: s.projection.map(|p| Projection { beta: p.beta, eta: p.eta, beta_start: p.beta_start, beta_every: p.beta_every }),
        deadline_s: s.deadline_s,
        start_iteration: s.start_iteration,
        ..Settings::default()
    }
}

/// Runs a mesh job folder (`text` is its `job.json`): streams progress and warnings to `out`, writes the outputs and returns them.
pub fn run(folder: &Path, text: &str, out: &mut impl Write) -> Result<Vec<Output>, TopError> {
    let job: MeshJobFile = serde_json::from_str(text).map_err(|error| input(format!("job.json: {error}")))?;
    if job.density.is_some_and(|d| !(d.is_finite() && d > 0.0)) {
        return Err(input("density must be finite and > 0"));
    }
    let (problem, mut settings, start) = problem_of(folder, &job)?;
    let radius_given = serde_json::from_str::<serde_json::Value>(text).is_ok_and(|v| v["settings"]["filter"].get("radius").is_some());
    problem.check()?;
    let default_radius = DEFAULT_RADIUS_EDGES * problem.median_edge();
    if !radius_given {
        settings.radius = default_radius;
    }
    super::simp::validate(&settings, problem.e0, problem.nu, problem.volume_fraction, problem.objective).map_err(input)?;
    let diagonal = bounding_diagonal(&problem.nodes);
    if !(settings.radius >= RADIUS_MIN_FRACTION * diagonal && settings.radius <= diagonal) {
        return Err(input(format!(
            "filter radius {} must lie in [{}, {}] (1e-6 to 1 times the {diagonal} bounding-box diagonal of the mesh)",
            settings.radius,
            RADIUS_MIN_FRACTION * diagonal,
            diagonal
        )));
    }
    let warm = match &start.displacements {
        Some(values) => {
            let dofs = 3 * problem.nodes.len();
            values.chunks_exact(dofs).map(<[f64]>::to_vec).collect()
        }
        None => Vec::new(),
    };
    let preconditioner = match (job.preconditioner, job.settings.solver) {
        (Some(PreconditionerName::Jacobi), _) | (None, SolverName::Jacobi) => PreconditionerKind::Jacobi,
        (Some(PreconditionerName::Amg), _) | (None, SolverName::Multigrid) => PreconditionerKind::Amg,
    };
    let manufacturing = Manufacturing {
        planes: job
            .symmetry
            .iter()
            .map(|plane| match plane {
                PlaneName::Xy => Plane::Xy,
                PlaneName::Xz => Plane::Xz,
                PlaneName::Yz => Plane::Yz,
            })
            .collect(),
        extrusion: job.settings.extrusion.map(|axis| match axis {
            AxisName::X => 0,
            AxisName::Y => 1,
            AxisName::Z => 2,
        }),
    };
    let precision = match job.amg_precision {
        Some(PrecisionName::F64) => AmgPrecision::F64,
        Some(PrecisionName::Mixed) => AmgPrecision::Mixed,
        None => AmgPrecision::default(),
    };
    let reuse = AmgReuse { enabled: job.amg_reuse.unwrap_or(true), ..AmgReuse::default() };
    let mut disc = MeshDiscretization::new(&problem, settings.radius, warm, settings.pcg_tolerance, settings.pcg_max_iterations)?
        .with_preconditioner(preconditioner)
        .with_amg_reuse(reuse)
        .with_amg_settings(AmgSettings { precision, ..AmgSettings::default() })
        .with_manufacturing(&manufacturing)?;
    if let (Some(checkpoint), true) = (start.amg.clone(), reuse.enabled) {
        disc = disc.with_amg_checkpoint(checkpoint);
    }
    let groups = disc.design_groups().map(|g| (g.count(), g.grouped_elements()));
    let clipped = disc.filter_clipped();
    let filter_cap = disc.filter_cap();
    let loaded_fixed: Vec<usize> = problem
        .load_cases
        .iter()
        .map(|case| (0..case.forces.len()).filter(|&d| case.forces[d] != 0.0 && !disc.operator().free()[d]).count())
        .collect();
    let total = settings.max_iterations;
    let begin = Start { design: start.design.as_deref(), displacements: None, state: start.state.as_ref() };
    let (sender, receiver) = std::sync::mpsc::channel::<HistoryRow>();
    let outcome = std::thread::scope(|scope| {
        let worker = scope.spawn(|| {
            let sender = sender;
            rayon::scope(|_| {
                super::simp::optimise(&mut disc, &settings, (problem.e0, problem.volume_fraction, problem.objective), begin, &mut |row| {
                    let _ = sender.send(*row);
                })
            })
        });
        for row in receiver {
            progress_event(out, &row, total);
        }
        worker.join().unwrap_or_else(|_| Err(TopError { code: "TOP_SOLVER_FAILED", message: "the solver thread panicked".to_string() }))
    })?;
    let mut warnings: Vec<WarningEntry> = outcome
        .warnings
        .iter()
        .map(|message| match message.strip_prefix(BACKTRACK_PREFIX) {
            Some(rest) => WarningEntry { code: "TOP_DESIGN_BACKTRACK", message: rest.to_string() },
            None => match message.strip_prefix(SOLVER_FALLBACK_PREFIX) {
                Some(rest) => WarningEntry { code: "TOP_SOLVER_FALLBACK", message: rest.to_string() },
                None => WarningEntry { code: "TOP_GPU_FALLBACK", message: message.clone() },
            },
        })
        .collect();
    if job.settings.device != DeviceName::Cpu {
        warnings.insert(
            0,
            WarningEntry { code: "TOP_GPU_FALLBACK", message: "GPU not used (mesh jobs run the CPU twin); solved on the CPU".to_string() },
        );
    }
    if problem.load_cases.iter().any(|c| c.gravity.is_some()) && settings.optimizer == Optimizer::Oc {
        warnings.push(WarningEntry {
            code: "TOP_OC_GRAVITY",
            message: "gravity with the OC optimizer: OC assumes non-positive sensitivities and clamps the positive ones (the weight term), so the volume constraint may stay inactive; use optimizer mma".to_string(),
        });
    }
    if loaded_fixed.iter().any(|&count| count > 0) {
        warnings.push(WarningEntry {
            code: "TOP_LOAD_ON_FIXED_DOF",
            message: format!(
                "load cases carry force on {} fixed or unattached DOF(s) (per load case: {loaded_fixed:?}): the reaction takes it and it does no work",
                loaded_fixed.iter().sum::<usize>()
            ),
        });
    }
    if clipped > 0 {
        warnings.push(WarningEntry {
            code: "TOP_FILTER_CLIPPED",
            message: format!("{clipped} element(s) have more than {} filter neighbours: their radius was reduced locally", filter_cap),
        });
    }
    if outcome.status == Status::Checkpoint {
        warnings.push(WarningEntry {
            code: "TOP_DEADLINE",
            message: format!(
                "deadline of {} s reached after {} iteration(s): checkpoint written (resume with startDesign, startDisplacements and startState)",
                settings.deadline_s.unwrap_or(0.0),
                outcome.iterations
            ),
        });
    }
    if let Some(row) = outcome.constraints.iter().find(|c| !c.satisfied) {
        warnings.push(WarningEntry {
            code: "TOP_CONSTRAINT_UNSATISFIED",
            message: format!(
                "constraint '{}' ends at {} against its limit {} (the design stopped moving without meeting it)",
                row.label.as_deref().unwrap_or(row.name),
                row.value,
                row.limit
            ),
        });
    }
    for warning in &warnings {
        let _ = emit(out, &Event::Warning { code: warning.code, message: &warning.message });
    }
    let f32_bytes = |values: &[f64]| -> Vec<u8> { values.iter().flat_map(|&v| (v as f32).to_le_bytes()).collect() };
    let (x_bytes, phys_bytes) = (f32_bytes(&outcome.x), f32_bytes(&outcome.x_phys));
    let design = f64_bytes(outcome.x.iter().copied());
    let displacements = f64_bytes(outcome.displacements.iter().flatten().copied());
    let mma_values = outcome.state.mma.as_ref().map(|(values, _)| f64_bytes(values.iter().copied()));
    let state = StateFile {
        iteration: settings.start_iteration + outcome.iterations,
        projection_level: outcome.state.projection_level,
        objective_scale: outcome.state.objective_scale,
        mma: outcome.state.mma.as_ref().map(|(values, iteration)| MmaStateInfo {
            file: "mma.f64".to_string(),
            iteration: *iteration,
            length: values.len(),
        }),
        backtracks: outcome.state.backtracks,
        accepted_compliance: outcome.state.accepted_compliance,
        amg: disc.amg_checkpoint().and_then(|checkpoint| serde_json::to_value(checkpoint).ok()),
    };
    let mut state_json = serde_json::to_vec(&state).map_err(|error| input(format!("state.json: {error}")))?;
    state_json.push(b'\n');
    let count = |role: Role| problem.roles.iter().filter(|&&r| r == role).count();
    let n = problem.elements();
    let mut resolved = job.settings;
    resolved.filter.radius = settings.radius;
    resolved.solver =
        if preconditioner == PreconditionerKind::Amg && !disc.amg_disabled() { SolverName::Multigrid } else { SolverName::Jacobi };
    let result = MeshResultFile {
        version: env!("CARGO_PKG_VERSION"),
        discretization: "mesh",
        status: match outcome.status {
            Status::Converged => "converged",
            Status::MaxIterations => "max_iterations",
            Status::Checkpoint => "checkpoint",
        },
        iterations: outcome.iterations,
        compliance: outcome.compliance,
        last_iteration_compliance: outcome.history.last().map_or(outcome.compliance, |row| row.compliance),
        per_load_case: problem.load_cases.iter().zip(&outcome.per_load_case).map(|(case, c)| (case.name.clone(), *c)).collect(),
        volume_fraction: outcome.volume,
        grey: outcome.grey,
        objective: ObjectiveInfo {
            kind: match problem.objective {
                Objective::MinCompliance => "minCompliance",
                Objective::MinVolume { .. } => "minVolume",
            },
            value: outcome.objective_value,
        },
        constraints: outcome
            .constraints
            .iter()
            .map(|c| ConstraintInfo { name: c.name, label: c.label.clone(), value: c.value, limit: c.limit, satisfied: c.satisfied })
            .collect(),
        optimizer: job.settings.optimizer,
        projection: match (job.settings.projection, outcome.beta) {
            (Some(spec), Some(beta)) => Some(ProjectionInfo { beta, eta: spec.eta, final_beta: spec.beta }),
            _ => None,
        },
        history: outcome
            .history
            .iter()
            .map(|r| HistoryEntry { it: r.it, compliance: r.compliance, volume: r.volume, change: r.change })
            .collect(),
        device: "cpu",
        deterministic: true,
        precision: "f64",
        solver: SolverInfo { kind: resolved.solver, tolerance: settings.pcg_tolerance, pcg_iterations: outcome.pcg_iterations },
        mesh: MeshInfo {
            element_type: problem.element_type.name(),
            nodes: problem.nodes.len(),
            elements: n,
            design: count(Role::Design),
            keep_in: count(Role::KeepIn),
            keep_out: count(Role::KeepOut),
            fixed_solid: count(Role::FixedSolid),
            dofs: 3 * problem.nodes.len(),
            domain_volume: disc.volumes().iter().zip(&problem.roles).filter(|(_, r)| r.in_domain()).fold(0.0, |acc, (v, _)| acc + v),
        },
        filter: FilterInfo { kind: job.settings.filter.kind, radius: settings.radius, defaulted: !radius_given, clipped },
        amg: {
            let (builds, refreshes, refresh_failures) = disc.amg_builds();
            AmgInfo {
                builds,
                refreshes,
                refresh_failures,
                precision: match disc.amg_precision() {
                    AmgPrecision::F64 => "f64",
                    AmgPrecision::Mixed => "mixed",
                },
                memory_bytes: disc.amg_memory_bytes(),
            }
        },
        manufacturing: ManufacturingInfo {
            symmetry: manufacturing.planes.iter().map(|p| p.name()).collect::<std::collections::BTreeSet<_>>().into_iter().collect(),
            extrusion: job.settings.extrusion,
            groups: groups.map_or(0, |(count, _)| count),
            grouped_elements: groups.map_or(0, |(_, elements)| elements),
        },
        settings: resolved,
        x: FileInfo { path: "x.f32", format: "f32le", length: n },
        x_phys: FileInfo { path: "xPhys.f32", format: "f32le", length: n },
        design: FileInfo { path: "design.f64", format: "f64le", length: n },
        displacements: FileInfo { path: "displacements.f64", format: "f64le", length: displacements.len() / 8 },
        state: FileInfo { path: "state.json", format: "json", length: state_json.len() },
        x_phys_sha256: sha256_hex(&phys_bytes),
        warnings,
    };
    let mut json = serde_json::to_vec_pretty(&result).map_err(|error| input(format!("result.json: {error}")))?;
    json.push(b'\n');
    let mut outputs = vec![
        write(folder, "x.f32", &x_bytes)?,
        write(folder, "xPhys.f32", &phys_bytes)?,
        write(folder, "design.f64", &design)?,
        write(folder, "displacements.f64", &displacements)?,
        write(folder, "state.json", &state_json)?,
    ];
    if let Some(bytes) = mma_values {
        outputs.push(write(folder, "mma.f64", &bytes)?);
    }
    outputs.push(write(folder, "result.json", &json)?);
    Ok(outputs)
}
