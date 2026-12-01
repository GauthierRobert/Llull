//! Unstructured SIMP on a tetrahedral mesh (PHY-17 TOP-U, UNSTRUCTURED_SPEC): one density per C3D4 / C3D10 element.
//!
//! - [`ke`]: unit-E element stiffness (C3D4 closed form, C3D10 4-point Gauss).
//! - [`operator`]: matrix-free element-by-element `K x` with a deterministic gather, Jacobi PCG.
//! - [`filter`]: volume-weighted centroid filter (sparse matrix + transpose).
//! - [`simp`]: the loop over a [`crate::discretization::Discretization`] (OC / MMA, projection, checkpoint-resume).
//! - [`job`]: the `discretization: "mesh"` job of `llull-compute topopt`.

pub mod filter;
pub mod job;
pub mod ke;
pub mod operator;
mod result;
pub mod simp;

use crate::discretization::{Analysis, Discretization, FieldFilter};
use crate::oc::Design;
use crate::simp::{Objective, TopError};
use filter::MeshFilter;
use operator::MeshOperator;
use rayon::prelude::*;

/// Largest DOF count of a mesh job (provisional, UNSTRUCTURED_SPEC §7; `dofCap` in the job overrides it).
pub const TOP_MESH_DOF_CAP: usize = 1_500_000;

/// Memory budget of the per-element data (packed f64 element matrix + one f64 result slot per element DOF), UNSTRUCTURED_SPEC §7.
pub const TOP_MESH_MEMORY_BUDGET: usize = 1 << 30;

/// Filter radius default: this many median element edges.
pub const DEFAULT_RADIUS_EDGES: f64 = 1.5;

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
}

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
        let npe = problem.element_type.nodes();
        let dofs = 3 * problem.nodes.len();
        let operator = MeshOperator::new(problem.element_type, &problem.nodes, problem.connectivity.clone(), problem.nu, &problem.fixed)?;
        let centroids: Vec<[f64; 3]> = problem
            .connectivity
            .par_chunks(npe)
            .map(|conn| std::array::from_fn(|k| conn[..4].iter().map(|&n| problem.nodes[n as usize][k]).sum::<f64>() / 4.0))
            .collect();
        let member: Vec<bool> = problem.roles.iter().map(|r| r.in_domain()).collect();
        let weights: Vec<f64> = operator.volumes().iter().zip(&member).map(|(v, &m)| if m { *v } else { 0.0 }).collect();
        let filter = MeshFilter::new(&centroids, operator.volumes(), &member, radius);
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
        Ok(MeshDiscretization { problem, operator, filter, design, weights, warm, tolerance, max_iterations, pcg_iterations: 0 })
    }

    pub fn filter_clipped(&self) -> usize {
        self.filter.clipped
    }

    pub fn operator(&self) -> &MeshOperator {
        &self.operator
    }

    pub fn volumes(&self) -> &[f64] {
        self.operator.volumes()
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

    fn analyse(&mut self, scales: &[f64]) -> Result<Analysis, TopError> {
        self.operator.set_scale(scales.to_vec());
        let n = self.elements();
        let mut energy = vec![0.0; n];
        let mut per_case = Vec::with_capacity(self.problem.load_cases.len());
        let mut weighted = 0.0;
        for (index, case) in self.problem.load_cases.iter().enumerate() {
            let mut u = match self.warm.get(index) {
                Some(u) if u.len() == case.forces.len() => u.clone(),
                _ => vec![0.0; case.forces.len()],
            };
            self.pcg_iterations += self.operator.solve(&case.forces, &mut u, self.tolerance, self.max_iterations)?;
            let ce = self.operator.element_energies(&u);
            let scaled: Vec<f64> = ce.iter().zip(scales).map(|(c, s)| c * s).collect();
            let c = llull_gpu::reduce::sum(&scaled);
            per_case.push(c);
            weighted += case.weight * c;
            energy.iter_mut().zip(&ce).for_each(|(e, c)| *e += case.weight * c);
            self.warm[index] = u;
        }
        Ok(Analysis { compliance: weighted, per_case, energy })
    }

    fn warm(&self) -> &[Vec<f64>] {
        &self.warm
    }

    fn pcg_iterations(&self) -> usize {
        self.pcg_iterations
    }
}
