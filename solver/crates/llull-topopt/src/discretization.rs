//! The seam between the SIMP loop and a discretisation (UNSTRUCTURED_SPEC D3).
//!
//! [`FieldFilter`] is the filter contract both discretisations meet: the voxel [`crate::filter::Filter`] implements it by delegation
//! (its code and results are untouched) and the tetrahedral `MeshFilter` natively. [`Discretization`] is what the unstructured loop
//! (`unstructured::simp`) needs from a mesh: element count, design roles, volume weights, the filter, and one analysis per design.
//! The voxel loop (`simp::optimise`) keeps its own code path on purpose: it is the pinned oracle and stays bit for bit as it was.

use crate::filter::Filter;
use crate::oc::Design;
use crate::simp::TopError;
use crate::unstructured::groups::DesignGroups;

/// Density / sensitivity filtering over element fields.
pub trait FieldFilter: Sync {
    /// `x̃ = F x`.
    fn density(&self, x: &[f64]) -> Vec<f64>;
    /// `Fᵀ d`: the chain rule of [`FieldFilter::density`].
    fn density_adjoint(&self, d: &[f64]) -> Vec<f64>;
    /// Sigmund's sensitivity filter of `dc` at the design `x`.
    fn sensitivity(&self, x: &[f64], dc: &[f64]) -> Vec<f64>;
}

impl FieldFilter for Filter {
    fn density(&self, x: &[f64]) -> Vec<f64> {
        Filter::density(self, x)
    }

    fn density_adjoint(&self, d: &[f64]) -> Vec<f64> {
        Filter::density_adjoint(self, d)
    }

    fn sensitivity(&self, x: &[f64], dc: &[f64]) -> Vec<f64> {
        Filter::sensitivity(self, x, dc)
    }
}

/// What one analysis of a design returns (weighted over the load cases).
pub struct Analysis {
    pub compliance: f64,
    /// Unweighted compliance of each load case.
    pub per_case: Vec<f64>,
    /// `Σ_lc w_lc u_eᵀ Ke u_e` per element (unit E).
    pub energy: Vec<f64>,
    /// `Σ_lc w_lc u_eᵀ f_e` at `xPhys_e = 1` of the cases with gravity (empty without gravity): the sensitivity gains twice this.
    pub gravity: Vec<f64>,
}

/// A discretised design domain for the SIMP loop.
pub trait Discretization {
    fn elements(&self) -> usize;
    /// Free elements are design variables; pinned ones keep their value (keep-in 1, keep-out 0, fixed solid 1).
    fn design(&self) -> &[Design];
    /// Volume weight per element (0 outside the volume count): `V = Σ w xPhys / Σ w`.
    fn weights(&self) -> &[f64];
    fn filter(&self) -> &dyn FieldFilter;
    /// Solves every load case for the element stiffness scales `s_e` (of the physical densities `x_phys`, which weigh the body
    /// forces), warm-started from the previous call.
    fn analyse(&mut self, scales: &[f64], x_phys: &[f64]) -> Result<Analysis, TopError>;
    /// Per load case the displacements of the last solve (the warm start of a resumed run).
    fn warm(&self) -> &[Vec<f64>];
    fn pcg_iterations(&self) -> usize;
    /// Free elements that share one design variable (symmetry orbits, extrusion columns); `None` = one variable per free element.
    fn groups(&self) -> Option<&DesignGroups> {
        None
    }
    /// Solver warnings of the run so far (`solver-fallback: …`).
    fn warnings(&self) -> Vec<String> {
        Vec::new()
    }
}
