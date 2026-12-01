//! Design-dependent gravity on a tetrahedral mesh (the mesh counterpart of `loads.rs`): element `e` weighs `xPhys_e ρ V_e g`, lumped on its
//! nodes with the consistent shape-function integrals (C3D4: `V/4` at every corner; C3D10: `−V/20` at the corners and `V/5` at the
//! mid-side nodes). So `F(x) = F_fixed + Σ_e xPhys_e f_e` and the compliance sensitivity gains `2 u_eᵀ f_e`.
//! Every sum runs in a fixed order (ascending incident slot): bit-identical for any thread count.

use super::operator::MeshOperator;
use super::ElementType;
use llull_voxfe::MIN_LEN;
use rayon::prelude::*;

/// Integral of each shape function over the element, as a fraction of its volume (they sum to 1).
pub fn nodal_weights(kind: ElementType) -> &'static [f64] {
    match kind {
        ElementType::C3D4 => &[0.25; 4],
        ElementType::C3D10 => &[-0.05, -0.05, -0.05, -0.05, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2],
    }
}

/// `Σ_e xPhys_e ρ V_e w_l g` gathered at every node (DOF-length).
pub fn body_forces(op: &MeshOperator, density: f64, g: [f64; 3], x_phys: &[f64]) -> Vec<f64> {
    let (npe, weights) = (op.kind().nodes(), nodal_weights(op.kind()));
    let volumes = op.volumes();
    let mut forces = vec![0.0; op.dofs()];
    forces.par_chunks_mut(3).enumerate().with_min_len(MIN_LEN / 3).for_each(|(node, out)| {
        let mut mass = 0.0;
        for &slot in op.incident(node) {
            let (element, local) = (slot as usize / npe, slot as usize % npe);
            mass += x_phys[element] * density * volumes[element] * weights[local];
        }
        for (c, value) in out.iter_mut().enumerate() {
            *value = mass * g[c];
        }
    });
    forces
}

/// Per element, `u_eᵀ f_e` at `xPhys_e = 1`: `ρ V_e Σ_l w_l (u_l · g)`.
pub fn gravity_work(op: &MeshOperator, density: f64, g: [f64; 3], u: &[f64]) -> Vec<f64> {
    let (npe, weights) = (op.kind().nodes(), nodal_weights(op.kind()));
    let connectivity = op.connectivity();
    (0..op.elements())
        .into_par_iter()
        .with_min_len(MIN_LEN / 8)
        .map(|element| {
            let mut work = 0.0;
            for (l, &node) in connectivity[element * npe..(element + 1) * npe].iter().enumerate() {
                let n = node as usize;
                work += weights[l] * (u[3 * n] * g[0] + u[3 * n + 1] * g[1] + u[3 * n + 2] * g[2]);
            }
            density * op.volumes()[element] * work
        })
        .collect()
}
