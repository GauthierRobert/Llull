//! Unstructured SIMP on a tetrahedral mesh (PHY-17 TOP-U, UNSTRUCTURED_SPEC): one density per C3D4 / C3D10 element.
//!
//! - [`ke`]: unit-E element stiffness (C3D4 closed form, C3D10 4-point Gauss).
//! - [`operator`]: matrix-free element-by-element `K x` with a deterministic gather, PCG with a [`operator::Preconditioner`] (Jacobi).
//! - [`amg`]: smoothed-aggregation AMG preconditioner (rigid-body near-null space, assembled CSR hierarchy, Chebyshev V-cycle).
//! - [`gravity`]: the design-dependent body force of a load case with `gravity` and its sensitivity term.
//! - [`filter`]: volume-weighted centroid filter (sparse matrix + transpose).
//! - [`simp`]: the loop over a [`crate::discretization::Discretization`] (OC / MMA, projection, checkpoint-resume).
//! - [`job`]: the `discretization: "mesh"` job of `llull-compute topopt`.

pub mod amg;
pub mod filter;
pub mod gravity;
pub mod groups;
pub mod job;
pub mod ke;
pub mod operator;
mod result;
pub mod simp;
mod spec;

use crate::discretization::{Analysis, Discretization, FieldFilter};
use crate::oc::Design;
use crate::simp::{Objective, TopError};
use amg::pattern::FinePattern;
use amg::{Amg, AmgSettings};
use filter::MeshFilter;
use groups::{DesignGroups, Manufacturing};
use operator::MeshOperator;
use rayon::prelude::*;

/// Largest DOF count of a mesh job (provisional, UNSTRUCTURED_SPEC §7; `dofCap` in the job overrides it).
pub const TOP_MESH_DOF_CAP: usize = 500_000;

/// Memory budget of the per-element data (packed f64 element matrix + one f64 result slot per element DOF), UNSTRUCTURED_SPEC §7.
pub const TOP_MESH_MEMORY_BUDGET: usize = 1 << 30;

/// Filter radius default: this many median element edges.
pub const DEFAULT_RADIUS_EDGES: f64 = 1.5;

/// How the AMG hierarchy is carried from one analysis of a run to the next (UNSTRUCTURED_SPEC §15.3).
///
/// The stiffness pattern never changes during a run, only its values. With reuse the aggregates and the tentative and smoothed
/// prolongators of a full build are kept and each later analysis recomputes only the Galerkin products `Pᵀ A P` (plus the diagonals, the
/// smoother's spectral bound and the coarse Cholesky). The prolongators go stale as the design moves; the **staleness test** is: a PCG
/// solve whose iteration count exceeds `stale_factor` times the fewest iterations any solve of that load case needed since the last
/// full build (or a solve that failed) makes the next analysis build a new hierarchy (re-aggregate, re-smooth).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AmgReuse {
    pub enabled: bool,
    pub stale_factor: f64,
}

impl Default for AmgReuse {
    fn default() -> AmgReuse {
        AmgReuse { enabled: true, stale_factor: 2.0 }
    }
}

/// Which preconditioner the mesh PCG uses (the job key `preconditioner`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PreconditionerKind {
    /// Diagonal scaling: no setup, iterations grow with the mesh and with the stiffness contrast.
    #[default]
    Jacobi,
    /// Smoothed-aggregation AMG ([`amg`]), rebuilt for every design; a failed setup or solve falls back to Jacobi with a warning.
    Amg,
}

/// Tetrahedron type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ElementType {
    C3D4,
    C3D10,
}

impl ElementType {
    pub fn nodes(self) -> usize {
        match self {
            ElementType::C3D4 => 4,
            ElementType::C3D10 => 10,
        }
    }

    pub fn dofs(self) -> usize {
        3 * self.nodes()
    }

    /// Bytes the operator keeps per element: the packed upper triangle and the mat-vec slot, both f64.
    pub fn cache_bytes(self) -> usize {
        let n = self.dofs();
        8 * (n * (n + 1) / 2) + 8 * n
    }

    pub fn name(self) -> &'static str {
        match self {
            ElementType::C3D4 => "C3D4",
            ElementType::C3D10 => "C3D10",
        }
    }
}

/// What an element is (the `designMask` byte).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// 0: solid, never filtered or counted in the volume.
    FixedSolid,
    /// 1: a design variable.
    Design,
    /// 2: pinned to 1, in the filter and the volume.
    KeepIn,
    /// 3: pinned to 0, in the filter and the volume.
    KeepOut,
}

impl Role {
    pub fn from_byte(byte: u8) -> Option<Role> {
        match byte {
            0 => Some(Role::FixedSolid),
            1 => Some(Role::Design),
            2 => Some(Role::KeepIn),
            3 => Some(Role::KeepOut),
            _ => None,
        }
    }

    /// Part of the design domain: filtered and counted in the volume.
    pub fn in_domain(self) -> bool {
        self != Role::FixedSolid
    }
}

/// One load case: nodal forces (DOF-length) and its objective weight.
#[derive(Debug, Clone, PartialEq)]
pub struct MeshLoadCase {
    pub name: String,
    pub weight: f64,
    pub forces: Vec<f64>,
    /// Acceleration `[gx, gy, gz]` acting on the design-dependent mass `xPhys_e ρ V_e` (see [`gravity`]); needs [`MeshProblem::density`].
    pub gravity: Option<[f64; 3]>,
}

/// A topology optimisation problem on a tetrahedral mesh (consistent units; the job does not convert).
#[derive(Debug, Clone, PartialEq)]
pub struct MeshProblem {
    pub nodes: Vec<[f64; 3]>,
    /// `elements × nodes-per-element` node indices.
    pub connectivity: Vec<u32>,
    pub element_type: ElementType,
    pub roles: Vec<Role>,
    /// DOF-length Dirichlet mask (`node · 3 + c`).
    pub fixed: Vec<bool>,
    pub load_cases: Vec<MeshLoadCase>,
    pub e0: f64,
    pub nu: f64,
    /// Mass density of the solid (consistent units); weighs the elements of a load case with `gravity`.
    pub density: f64,
    pub volume_fraction: f64,
    pub objective: Objective,
}

impl MeshProblem {
    pub fn elements(&self) -> usize {
        self.roles.len()
    }

    /// Checks the array sizes and the node indices (the job reports these as `NATIVE_JOB_INPUT`).
    pub fn check(&self) -> Result<(), TopError> {
        let npe = self.element_type.nodes();
        let elements = self.roles.len();
        let dofs = 3 * self.nodes.len();
        if self.connectivity.len() != elements * npe {
            return Err(input(format!(
                "{} connectivity entries for {elements} {} elements (expected {})",
                self.connectivity.len(),
                self.element_type.name(),
                elements * npe
            )));
        }
        if let Some(bad) = self.connectivity.iter().find(|&&n| n as usize >= self.nodes.len()) {
            return Err(input(format!("connectivity names node {bad} but the mesh has {} nodes", self.nodes.len())));
        }
        for (e, conn) in self.connectivity.chunks(npe).enumerate() {
            if let Some(i) = (1..npe).find(|&i| conn[..i].contains(&conn[i])) {
                return Err(input(format!("element {e} repeats node {}", conn[i])));
            }
        }
        if self.load_cases.iter().any(|c| c.gravity.is_some_and(|g| g.iter().any(|v| !v.is_finite()))) {
            return Err(input("gravity needs three finite components"));
        }
        if self.load_cases.iter().any(|c| c.gravity.is_some()) && !(self.density.is_finite() && self.density > 0.0) {
            return Err(input("a load case with gravity needs a positive density"));
        }
        if self.fixed.len() != dofs || self.load_cases.iter().any(|c| c.forces.len() != dofs) {
            return Err(input(format!("fixed / force arrays must have {dofs} entries (3 per node)")));
        }
        Ok(())
    }

    /// Median corner-edge length of the design-domain elements (the default filter radius is 1.5 of it).
    pub fn median_edge(&self) -> f64 {
        let npe = self.element_type.nodes();
        let mut edges: Vec<f64> = Vec::new();
        for (conn, role) in self.connectivity.chunks(npe).zip(&self.roles) {
            if !role.in_domain() {
                continue;
            }
            for a in 0..4 {
                for b in a + 1..4 {
                    let (p, q) = (self.nodes[conn[a] as usize], self.nodes[conn[b] as usize]);
                    edges.push(((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt());
                }
            }
        }
        edges.sort_by(f64::total_cmp);
        edges.get(edges.len() / 2).copied().unwrap_or(0.0)
    }
}

/// The mesh as a [`Discretization`]: operator, filter, roles and the per-load-case warm starts.
pub struct MeshDiscretization<'a> {
    problem: &'a MeshProblem,
    operator: MeshOperator,
    filter: MeshFilter,
    design: Vec<Design>,
    weights: Vec<f64>,
    warm: Vec<Vec<f64>>,
    tolerance: f64,
    max_iterations: usize,
    pcg_iterations: usize,
    preconditioner: PreconditionerKind,
    amg_settings: AmgSettings,
    /// An AMG setup failed: the rest of the run uses Jacobi.
    amg_disabled: bool,
    /// The AMG fine pattern, built on the first AMG analysis (`Err` = declined for this run).
    pattern: Option<Result<FinePattern, String>>,
    /// The hierarchy kept between analyses (aggregates and prolongators of its last full build, see [`AmgReuse`]).
    amg: Option<Amg>,
    reuse: AmgReuse,
    /// The kept hierarchy failed the staleness test (or a solve): the next analysis builds a new one.
    amg_stale: bool,
    /// Per load case, the fewest PCG iterations of a solve since the last full build.
    amg_reference: Vec<usize>,
    amg_builds: usize,
    amg_refreshes: usize,
    groups: Option<DesignGroups>,
    warnings: Vec<String>,
    amg_setup_seconds: f64,
}

/// Centroid (mean of the four corner nodes) of every element.
fn element_centroids(problem: &MeshProblem) -> Vec<[f64; 3]> {
    problem
        .connectivity
        .par_chunks(problem.element_type.nodes())
        .map(|conn| std::array::from_fn(|k| conn[..4].iter().map(|&n| problem.nodes[n as usize][k]).sum::<f64>() / 4.0))
        .collect()
}

/// Solver warnings kept per run.
const MAX_WARNINGS: usize = 20;

fn input(message: impl Into<String>) -> TopError {
    TopError { code: "NATIVE_JOB_INPUT", message: message.into() }
}

impl<'a> MeshDiscretization<'a> {
    /// Checks the arrays, builds the element matrices (refusing an inverted element) and the filter of `radius`.
    pub fn new(
        problem: &'a MeshProblem,
        radius: f64,
        warm: Vec<Vec<f64>>,
        tolerance: f64,
        max_iterations: usize,
    ) -> Result<MeshDiscretization<'a>, TopError> {
        problem.check()?;
        let dofs = 3 * problem.nodes.len();
        let operator = MeshOperator::new(problem.element_type, &problem.nodes, problem.connectivity.clone(), problem.nu, &problem.fixed)?;
        let centroids = element_centroids(problem);
        let member: Vec<bool> = problem.roles.iter().map(|r| r.in_domain()).collect();
        let weights: Vec<f64> = operator.volumes().iter().zip(&member).map(|(v, &m)| if m { *v } else { 0.0 }).collect();
        let wanted = filter::derived_cap(operator.volumes(), &member, radius);
        let members = member.iter().filter(|&&m| m).count();
        let cap = filter::fitted_cap(wanted, members, filter::FILTER_MEMORY_BUDGET).ok_or_else(|| TopError {
            code: "TOP_MESH_TOO_LARGE",
            message: format!(
                "the filter of {members} elements needs at least {} neighbours each (radius {radius}) and exceeds its {} MiB budget; use a coarser mesh or a smaller radius",
                filter::MIN_NEIGHBOURS,
                filter::FILTER_MEMORY_BUDGET >> 20
            ),
        })?;
        let filter = MeshFilter::new(&centroids, operator.volumes(), &member, radius, cap);
        let design = problem
            .roles
            .iter()
            .map(|r| match r {
                Role::Design => Design::Free,
                Role::KeepIn | Role::FixedSolid => Design::Pinned(1.0),
                Role::KeepOut => Design::Pinned(0.0),
            })
            .collect();
        if !warm.is_empty() && (warm.len() != problem.load_cases.len() || warm.iter().any(|u| u.len() != dofs)) {
            return Err(input(format!("warm start needs {} load cases x {dofs} DOFs", problem.load_cases.len())));
        }
        let warm = if warm.is_empty() { vec![Vec::new(); problem.load_cases.len()] } else { warm };
        Ok(MeshDiscretization {
            problem,
            operator,
            filter,
            design,
            weights,
            warm,
            tolerance,
            max_iterations,
            pcg_iterations: 0,
            preconditioner: PreconditionerKind::Jacobi,
            amg_settings: AmgSettings::default(),
            amg_disabled: false,
            pattern: None,
            amg: None,
            reuse: AmgReuse::default(),
            amg_stale: false,
            amg_reference: Vec::new(),
            amg_builds: 0,
            amg_refreshes: 0,
            groups: None,
            warnings: Vec::new(),
            amg_setup_seconds: 0.0,
        })
    }

    /// Applies the manufacturing constraints (symmetry planes, extrusion axis): pairs the mirrored elements / bins the columns and makes
    /// every orbit / column one design variable ([`groups`]). A mesh that is not mirror-symmetric, or a column that mixes keep-in and
    /// keep-out elements, is refused with its code.
    pub fn with_manufacturing(mut self, manufacturing: &Manufacturing) -> Result<Self, TopError> {
        if !manufacturing.is_empty() {
            self.groups = groups::build_groups(self.problem, &element_centroids(self.problem), manufacturing)?;
        }
        Ok(self)
    }

    /// Symmetry orbits / extrusion columns of at least two free elements, when any.
    pub fn design_groups(&self) -> Option<&DesignGroups> {
        self.groups.as_ref()
    }

    /// Selects the preconditioner of the PCG solves (default Jacobi).
    pub fn with_preconditioner(mut self, preconditioner: PreconditionerKind) -> Self {
        self.preconditioner = preconditioner;
        self
    }

    /// Whether a failed AMG setup or solve switched the run to Jacobi.
    pub fn amg_disabled(&self) -> bool {
        self.amg_disabled
    }

    /// The neighbour cap in force.
    pub fn filter_cap(&self) -> usize {
        self.filter.cap
    }

    /// Rows whose filter neighbour list was cut to the cap.
    pub fn filter_clipped(&self) -> usize {
        self.filter.clipped
    }

    pub fn operator(&self) -> &MeshOperator {
        &self.operator
    }

    pub fn volumes(&self) -> &[f64] {
        self.operator.volumes()
    }

    /// Overrides the AMG tunables (tests and benchmarks; a job uses the defaults).
    pub fn with_amg_settings(mut self, settings: AmgSettings) -> Self {
        self.amg_settings = settings;
        self
    }

    /// Wall time spent assembling and building the AMG hierarchies so far (diagnostics; never written to a result).
    pub fn amg_setup_seconds(&self) -> f64 {
        self.amg_setup_seconds
    }

    fn warn(&mut self, message: String) {
        if self.warnings.len() < MAX_WARNINGS {
            self.warnings.push(format!("{}{message}", crate::solver::SOLVER_FALLBACK_PREFIX));
        }
    }

    /// Keeps (`enabled`) or drops the AMG hierarchy between analyses and sets the staleness factor (default: reuse, factor 2).
    pub fn with_amg_reuse(mut self, reuse: AmgReuse) -> Self {
        self.reuse = reuse;
        self
    }

    /// Full AMG builds and Galerkin-only refreshes so far.
    pub fn amg_builds(&self) -> (usize, usize) {
        (self.amg_builds, self.amg_refreshes)
    }

    /// The AMG preconditioner of the current scales: the kept hierarchy refreshed, or a new one; `None` when Jacobi was requested or a
    /// setup failed (reported once, the run then uses Jacobi). The caller hands it back through `self.amg`.
    fn prepare_amg(&mut self) -> Option<Amg> {
        if self.preconditioner != PreconditionerKind::Amg || self.amg_disabled {
            return None;
        }
        let started = std::time::Instant::now();
        let pattern = self.pattern.get_or_insert_with(|| FinePattern::new(&self.operator, &self.problem.nodes));
        let kept = if self.reuse.enabled && !self.amg_stale { self.amg.take() } else { None };
        self.amg = None;
        let mut refreshed = false;
        let built = match pattern {
            Ok(pattern) => {
                let reused = kept.and_then(|mut amg| amg.refresh(&self.operator, pattern).is_ok().then_some(amg));
                refreshed = reused.is_some();
                match reused {
                    Some(amg) => Ok(amg),
                    None => Amg::new(&self.operator, pattern, self.amg_settings),
                }
            }
            Err(reason) => Err(reason.clone()),
        };
        self.amg_setup_seconds += started.elapsed().as_secs_f64();
        match built {
            Ok(amg) => {
                if refreshed {
                    self.amg_refreshes += 1;
                } else {
                    self.amg_builds += 1;
                    self.amg_stale = false;
                    self.amg_reference = vec![usize::MAX; self.problem.load_cases.len()];
                }
                Some(amg)
            }
            Err(reason) => {
                self.amg_disabled = true;
                self.warn(format!("AMG setup failed ({reason}); the rest of the run uses the Jacobi preconditioner"));
                None
            }
        }
    }

    /// The staleness test of [`AmgReuse`] after a solve of load case `case` that took `iterations` PCG iterations.
    fn note_iterations(&mut self, case: usize, iterations: usize) {
        if !self.reuse.enabled || self.amg_stale {
            return;
        }
        let Some(reference) = self.amg_reference.get_mut(case) else { return };
        if *reference != usize::MAX && iterations as f64 > self.reuse.stale_factor * (*reference).max(1) as f64 {
            self.amg_stale = true;
        }
        *reference = (*reference).min(iterations);
    }

    /// One PCG solve from `u`: AMG when built, Jacobi otherwise and after an AMG solve that failed.
    fn solve_case(&mut self, amg: Option<&Amg>, forces: &[f64], u: &mut Vec<f64>) -> Result<usize, TopError> {
        let (tolerance, cap) = (self.tolerance, self.max_iterations);
        let Some(amg) = amg else { return self.operator.solve(forces, u, tolerance, cap) };
        let start = u.clone();
        match self.operator.solve_with(amg, forces, u, tolerance, cap) {
            Ok(iterations) => Ok(iterations),
            Err(error) => {
                self.amg_stale = true;
                self.warn(format!("AMG PCG failed ({}); this solve used the Jacobi preconditioner", error.message));
                *u = start;
                self.operator.solve(forces, u, tolerance, cap)
            }
        }
    }
}

impl Discretization for MeshDiscretization<'_> {
    fn elements(&self) -> usize {
        self.problem.elements()
    }

    fn design(&self) -> &[Design] {
        &self.design
    }

    fn weights(&self) -> &[f64] {
        &self.weights
    }

    fn filter(&self) -> &dyn FieldFilter {
        &self.filter
    }

    fn analyse(&mut self, scales: &[f64], x_phys: &[f64]) -> Result<Analysis, TopError> {
        self.operator.set_scale(scales.to_vec());
        let amg = self.prepare_amg();
        let n = self.elements();
        let mut energy = vec![0.0; n];
        let has_gravity = self.problem.load_cases.iter().any(|case| case.gravity.is_some());
        let mut gravity_energy = if has_gravity { vec![0.0; n] } else { Vec::new() };
        let mut per_case = Vec::with_capacity(self.problem.load_cases.len());
        let mut weighted = 0.0;
        for (index, case) in self.problem.load_cases.iter().enumerate() {
            let mut u = match self.warm.get(index) {
                Some(u) if u.len() == case.forces.len() => u.clone(),
                _ => vec![0.0; case.forces.len()],
            };
            let loaded;
            let forces = match case.gravity {
                Some(g) => {
                    let mut total = gravity::body_forces(&self.operator, self.problem.density, g, x_phys);
                    total.iter_mut().zip(&case.forces).for_each(|(t, f)| *t += f);
                    loaded = total;
                    &loaded
                }
                None => &case.forces,
            };
            let iterations = self.solve_case(amg.as_ref(), forces, &mut u)?;
            self.pcg_iterations += iterations;
            if amg.is_some() {
                self.note_iterations(index, iterations);
            }
            let ce = self.operator.element_energies(&u);
            let scaled: Vec<f64> = ce.iter().zip(scales).map(|(c, s)| c * s).collect();
            let c = llull_gpu::reduce::sum(&scaled);
            per_case.push(c);
            weighted += case.weight * c;
            energy.iter_mut().zip(&ce).for_each(|(e, c)| *e += case.weight * c);
            if let Some(g) = case.gravity {
                let work = gravity::gravity_work(&self.operator, self.problem.density, g, &u);
                gravity_energy.iter_mut().zip(&work).for_each(|(e, w)| *e += case.weight * w);
            }
            self.warm[index] = u;
        }
        self.amg = amg;
        Ok(Analysis { compliance: weighted, per_case, energy, gravity: gravity_energy })
    }

    fn warm(&self) -> &[Vec<f64>] {
        &self.warm
    }

    fn pcg_iterations(&self) -> usize {
        self.pcg_iterations
    }

    fn groups(&self) -> Option<&DesignGroups> {
        self.groups.as_ref()
    }

    fn warnings(&self) -> Vec<String> {
        self.warnings.clone()
    }
}
