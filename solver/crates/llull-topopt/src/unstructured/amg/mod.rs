//! Smoothed-aggregation algebraic multigrid for the mesh PCG (UNSTRUCTURED_SPEC §13): aggregation on the nodal graph with 3 DOFs per
//! node, the six rigid-body modes as near-null space, Jacobi-smoothed prolongators, Galerkin coarse operators, a symmetric V-cycle with a
//! Chebyshev smoother and a dense coarse solve. Every product runs one row per thread in a fixed order: bit-identical for any thread count.
//!
//! The fine matrix is assembled in CSR f64 over the free DOFs for each design (the pattern is built once); it is bounded by
//! [`pattern::AMG_FINE_MATRIX_BUDGET`]. A failed setup is the caller's cue to fall back to Jacobi.

mod aggregate;
mod csr;
mod dense;
mod hierarchy;
mod mixed;
pub mod pattern;
mod tentative;

use super::operator::{MeshOperator, Preconditioner};
use hierarchy::Hierarchy;
pub use hierarchy::{AmgSettings, LevelBytes};
pub use mixed::AmgPrecision;
use pattern::FinePattern;

/// The AMG preconditioner of one assembled design.
pub struct Amg {
    hierarchy: Hierarchy,
    free_dofs: Vec<u32>,
}

impl Amg {
    /// Assembles `op` (at its current scales) over `pattern` and builds the hierarchy.
    pub fn new(op: &MeshOperator, pattern: &FinePattern, settings: AmgSettings) -> Result<Amg, String> {
        let matrix = pattern.assemble(op);
        let hierarchy = Hierarchy::build(matrix, pattern.blocks.clone(), pattern.modes(), settings)?;
        Ok(Amg { hierarchy, free_dofs: pattern.free_dofs.clone() })
    }

    /// Re-assembles `op` (at its current scales) and re-derives the coarse operators over the aggregates and prolongators of the first build
    /// ([`Hierarchy::refresh`]); an error means the caller must build a new [`Amg`].
    pub fn refresh(&mut self, op: &MeshOperator, pattern: &FinePattern) -> Result<(), String> {
        self.hierarchy.refresh(pattern.assemble(op))
    }

    /// DOFs per level, finest first (the coarse direct level excluded).
    pub fn level_sizes(&self) -> Vec<usize> {
        self.hierarchy.level_sizes()
    }

    /// Bytes per level, finest first (the fine matrix is level 0 and always f64).
    pub fn level_bytes(&self) -> Vec<LevelBytes> {
        self.hierarchy.level_bytes()
    }

    /// Bytes held by the whole hierarchy: every level, the dense coarsest factor and the free-DOF map.
    pub fn memory_bytes(&self) -> usize {
        let levels: usize = self.hierarchy.level_bytes().iter().map(|l| l.operator + l.transfer + l.diagonal).sum();
        levels + self.hierarchy.coarse_bytes() + self.free_dofs.len() * 4
    }
}

impl Preconditioner for Amg {
    fn apply(&self, r: &[f64], z: &mut [f64]) {
        let restricted: Vec<f64> = self.free_dofs.iter().map(|&d| r[d as usize]).collect();
        let solved = self.hierarchy.apply(&restricted);
        z.fill(0.0);
        for (&d, v) in self.free_dofs.iter().zip(solved) {
            z[d as usize] = v;
        }
    }
}
