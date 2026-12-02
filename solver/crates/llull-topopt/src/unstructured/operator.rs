//! Matrix-free element-by-element operator on a tetrahedral mesh (UNSTRUCTURED_SPEC D4) and its preconditioned CG (Jacobi here, AMG in [`super::amg`]).
//!
//! The unit-E element matrices are cached packed-symmetric (upper triangle, row-major) in f64: an f32 cache moved the compliance of a slender
//! C3D10 cantilever by 1 % (UNSTRUCTURED_SPEC §11), because rounding breaks the near-null bending modes of the stiffness.
//! `y = K x` runs in two parallel passes: every element writes `s_e Ke x_e` into its own slot, then every node sums the slots of
//! its incident elements in ascending element order (a CSR gather built once). No two threads add into the same word and the
//! summation order is fixed, so the result is bit-identical for any thread count.

use super::ke::{element_matrix, InvertedElement};
use super::ElementType;
use crate::simp::TopError;
use llull_gpu::reduce::dot;
use llull_voxfe::MIN_LEN;
use rayon::prelude::*;

/// Largest element DOF count (C3D10): size of the stack buffers of one element.
const MAX_ELEMENT_DOFS: usize = 30;

/// The mesh operator: connectivity, packed element matrices, per-element scales and the free-DOF mask.
pub struct MeshOperator {
    kind: ElementType,
    connectivity: Vec<u32>,
    /// `elements × stride` packed upper triangles of the unit-E element matrices.
    ke: Vec<f64>,
    scale: Vec<f64>,
    /// DOF-length: false = fixed or not attached to any element.
    free: Vec<bool>,
    /// Per node, the incident `(element · nodes + local)` slots in ascending element order.
    incident_offsets: Vec<usize>,
    incident: Vec<u32>,
    row_start: Vec<usize>,
    volumes: Vec<f64>,
}

/// Packed length of an `n × n` symmetric matrix.
fn packed_len(n: usize) -> usize {
    n * (n + 1) / 2
}

impl MeshOperator {
    /// Builds the element matrices (parallel) and the node → element gather. Errors name the first inverted element.
    pub fn new(kind: ElementType, nodes: &[[f64; 3]], connectivity: Vec<u32>, nu: f64, fixed: &[bool]) -> Result<MeshOperator, TopError> {
        let (npe, edofs) = (kind.nodes(), kind.dofs());
        let elements = connectivity.len() / npe;
        let stride = packed_len(edofs);
        let row_start: Vec<usize> = (0..edofs).map(|i| i * edofs - i * i.saturating_sub(1) / 2).collect();
        let mut ke = vec![0.0f64; elements * stride];
        let mut volumes = vec![0.0f64; elements];
        let faults: Vec<Option<InvertedElement>> = ke
            .par_chunks_mut(stride)
            .zip(volumes.par_iter_mut())
            .zip(connectivity.par_chunks(npe))
            .map(|((packed, volume), conn)| {
                let coords: Vec<[f64; 3]> = conn.iter().map(|&n| nodes[n as usize]).collect();
                match element_matrix(kind, nu, &coords) {
                    Ok(m) => {
                        *volume = m.volume;
                        for i in 0..edofs {
                            for j in i..edofs {
                                packed[row_start[i] + j - i] = m.ke[i * edofs + j];
                            }
                        }
                        None
                    }
                    Err(fault) => Some(fault),
                }
            })
            .collect();
        if let Some((e, fault)) = faults.iter().enumerate().find_map(|(e, f)| f.map(|f| (e, f))) {
            return Err(TopError {
                code: "NATIVE_JOB_INPUT",
                message: format!(
                    "element {e} is inverted or has zero volume (Jacobian determinant {:.3e}); check the node order",
                    fault.determinant
                ),
            });
        }
        let mut counts = vec![0usize; nodes.len() + 1];
        for &n in &connectivity {
            counts[n as usize + 1] += 1;
        }
        for i in 0..nodes.len() {
            counts[i + 1] += counts[i];
        }
        let mut incident = vec![0u32; connectivity.len()];
        let mut cursor = counts.clone();
        for (slot, &n) in connectivity.iter().enumerate() {
            incident[cursor[n as usize]] = slot as u32;
            cursor[n as usize] += 1;
        }
        let mut attached = vec![false; nodes.len()];
        for &n in &connectivity {
            attached[n as usize] = true;
        }
        let free = (0..3 * nodes.len()).map(|d| attached[d / 3] && !fixed[d]).collect();
        Ok(MeshOperator {
            kind,
            connectivity,
            ke,
            scale: vec![0.0; elements],
            free,
            incident_offsets: counts,
            incident,
            row_start,
            volumes,
        })
    }

    pub fn elements(&self) -> usize {
        self.volumes.len()
    }

    pub fn dofs(&self) -> usize {
        self.free.len()
    }

    pub fn volumes(&self) -> &[f64] {
        &self.volumes
    }

    pub fn connectivity(&self) -> &[u32] {
        &self.connectivity
    }

    pub fn free(&self) -> &[bool] {
        &self.free
    }

    pub fn set_scale(&mut self, scale: Vec<f64>) {
        self.scale = scale;
    }

    fn stride(&self) -> usize {
        packed_len(self.kind.dofs())
    }

    /// `out = Ke x` for one element's packed matrix (fixed loop order).
    fn local_product(&self, packed: &[f64], x: &[f64], out: &mut [f64]) {
        let n = self.kind.dofs();
        out.fill(0.0);
        for i in 0..n {
            let row = &packed[self.row_start[i]..self.row_start[i] + n - i];
            let xi = x[i];
            let mut acc = row[0] * xi;
            for j in i + 1..n {
                let a = row[j - i];
                acc += a * x[j];
                out[j] += a * xi;
            }
            out[i] += acc;
        }
    }

    fn gather_element(&self, element: usize, x: &[f64], local: &mut [f64]) {
        let npe = self.kind.nodes();
        for (l, &node) in self.connectivity[element * npe..(element + 1) * npe].iter().enumerate() {
            local[3 * l..3 * l + 3].copy_from_slice(&x[3 * node as usize..3 * node as usize + 3]);
        }
    }

    /// `y = K x` on the free DOFs (`x` must be 0 at the others; `y` is 0 there). `scratch` holds the per-element results.
    pub fn apply(&self, x: &[f64], y: &mut [f64], scratch: &mut Vec<f64>) {
        let (edofs, stride) = (self.kind.dofs(), self.stride());
        scratch.resize(self.elements() * edofs, 0.0);
        scratch.par_chunks_mut(edofs).zip(self.ke.par_chunks(stride)).zip(&self.scale).enumerate().for_each(
            |(element, ((out, packed), &s))| {
                let mut local = [0.0; MAX_ELEMENT_DOFS];
                self.gather_element(element, x, &mut local[..edofs]);
                self.local_product(packed, &local[..edofs], out);
                out.iter_mut().for_each(|v| *v *= s);
            },
        );
        let (offsets, incident, free) = (&self.incident_offsets, &self.incident, &self.free);
        y.par_chunks_mut(3).enumerate().for_each(|(node, out)| {
            for (c, value) in out.iter_mut().enumerate() {
                *value = if free[3 * node + c] {
                    let mut sum = 0.0;
                    for &slot in &incident[offsets[node]..offsets[node + 1]] {
                        sum += scratch[slot as usize * 3 + c];
                    }
                    sum
                } else {
                    0.0
                };
            }
        });
    }

    /// `diag(K)` on the free DOFs (0 elsewhere).
    pub fn diagonal(&self) -> Vec<f64> {
        let (npe, stride) = (self.kind.nodes(), self.stride());
        let mut diag = vec![0.0; self.dofs()];
        diag.par_chunks_mut(3).enumerate().for_each(|(node, out)| {
            for &slot in &self.incident[self.incident_offsets[node]..self.incident_offsets[node + 1]] {
                let (element, local) = (slot as usize / npe, slot as usize % npe);
                let packed = &self.ke[element * stride..(element + 1) * stride];
                for (c, value) in out.iter_mut().enumerate() {
                    let i = 3 * local + c;
                    *value += self.scale[element] * packed[self.row_start[i]];
                }
            }
            for (c, value) in out.iter_mut().enumerate() {
                if !self.free[3 * node + c] {
                    *value = 0.0;
                }
            }
        });
        diag
    }

    /// `u_eᵀ Ke u_e` per element (unit E, unscaled).
    pub fn element_energies(&self, u: &[f64]) -> Vec<f64> {
        let (edofs, stride) = (self.kind.dofs(), self.stride());
        self.ke
            .par_chunks(stride)
            .enumerate()
            .map(|(element, packed)| {
                let (mut local, mut product) = ([0.0; MAX_ELEMENT_DOFS], [0.0; MAX_ELEMENT_DOFS]);
                self.gather_element(element, u, &mut local[..edofs]);
                self.local_product(packed, &local[..edofs], &mut product[..edofs]);
                local[..edofs].iter().zip(&product[..edofs]).fold(0.0, |acc, (a, b)| acc + a * b)
            })
            .collect()
    }

    fn mask(&self, values: &mut [f64]) {
        values.iter_mut().zip(&self.free).for_each(|(v, &f)| {
            if !f {
                *v = 0.0;
            }
        });
    }

    /// Jacobi PCG on the free DOFs from `u` (warm start) to ‖r‖ / ‖b‖ ≤ `tolerance`. Returns the iteration count.
    pub fn solve(&self, b: &[f64], u: &mut [f64], tolerance: f64, max_iterations: usize) -> Result<usize, TopError> {
        self.solve_with(&Jacobi::new(self), b, u, tolerance, max_iterations)
    }

    /// PCG on the free DOFs with `preconditioner` (an SPD `z = M⁻¹ r`, zero on the fixed DOFs) from `u` (warm start).
    pub fn solve_with(
        &self,
        preconditioner: &dyn Preconditioner,
        b: &[f64],
        u: &mut [f64],
        tolerance: f64,
        max_iterations: usize,
    ) -> Result<usize, TopError> {
        self.solve_measured(preconditioner, b, u, tolerance, max_iterations).map(|(iterations, _)| iterations)
    }

    /// [`MeshOperator::solve_with`] that also returns the decades of residual reduction `log10(r0 / r_end)` (0 when the start already met the tolerance).
    pub fn solve_measured(
        &self,
        preconditioner: &dyn Preconditioner,
        b: &[f64],
        u: &mut [f64],
        tolerance: f64,
        max_iterations: usize,
    ) -> Result<(usize, f64), TopError> {
        let fail = |message: String| TopError { code: "TOP_SOLVER_FAILED", message };
        let n = b.len();
        let mut scratch = Vec::new();
        let mut rhs = b.to_vec();
        self.mask(&mut rhs);
        self.mask(u);
        let b_norm = dot(&rhs, &rhs).sqrt();
        if b_norm == 0.0 {
            u.fill(0.0);
            return Ok((0, 0.0));
        }
        let mut q = vec![0.0; n];
        self.apply(u, &mut q, &mut scratch);
        let mut r: Vec<f64> = rhs.par_iter().with_min_len(MIN_LEN).zip(&q).map(|(b, q)| b - q).collect();
        let mut residual = dot(&r, &r).sqrt() / b_norm;
        let initial = residual;
        if residual <= tolerance {
            return Ok((0, 0.0));
        }
        let mut z = vec![0.0; n];
        preconditioner.apply(&r, &mut z);
        let mut p = z.clone();
        let mut rz = dot(&r, &z);
        for iteration in 1..=max_iterations {
            self.apply(&p, &mut q, &mut scratch);
            let pq = dot(&p, &q);
            if !pq.is_finite() || !rz.is_finite() {
                return Err(fail(format!("PCG produced a non-finite value at iteration {iteration}")));
            }
            if pq <= 0.0 {
                return Err(fail(format!(
                    "PCG breakdown at iteration {iteration} (relative residual {residual:.3e}): the system is singular; check the supports"
                )));
            }
            let alpha = rz / pq;
            u.par_iter_mut().with_min_len(MIN_LEN).zip(&p).for_each(|(u, p)| *u += alpha * p);
            r.par_iter_mut().with_min_len(MIN_LEN).zip(&q).for_each(|(r, q)| *r -= alpha * q);
            residual = dot(&r, &r).sqrt() / b_norm;
            if residual <= tolerance {
                return Ok((iteration, (initial / residual).log10()));
            }
            preconditioner.apply(&r, &mut z);
            let rz_new = dot(&r, &z);
            let beta = rz_new / rz;
            rz = rz_new;
            p.par_iter_mut().with_min_len(MIN_LEN).zip(&z).for_each(|(p, z)| *p = z + beta * *p);
        }
        Err(fail(format!("PCG did not converge in {max_iterations} iterations (relative residual {residual:.3e})")))
    }

    pub(super) fn kind(&self) -> ElementType {
        self.kind
    }

    /// The `(element · nodes + local)` slots of the elements around `node`, ascending.
    pub(super) fn incident(&self, node: usize) -> &[u32] {
        &self.incident[self.incident_offsets[node]..self.incident_offsets[node + 1]]
    }

    /// `s_e Ke(i, j)` of `element` for the local DOFs `i`, `j` (the packed matrix is symmetric).
    pub(super) fn entry(&self, element: usize, i: usize, j: usize) -> f64 {
        let packed = &self.ke[element * self.stride()..(element + 1) * self.stride()];
        let (lo, hi) = if i <= j { (i, j) } else { (j, i) };
        self.scale[element] * packed[self.row_start[lo] + hi - lo]
    }
}

/// `z = M⁻¹ r` of a PCG preconditioner: symmetric positive definite, zero on the fixed DOFs.
pub trait Preconditioner: Sync {
    fn apply(&self, r: &[f64], z: &mut [f64]);
}

/// `M = diag(K)` on the free DOFs.
pub struct Jacobi {
    inverse: Vec<f64>,
}

impl Jacobi {
    pub fn new(operator: &MeshOperator) -> Jacobi {
        Jacobi { inverse: operator.diagonal().into_iter().map(|d| if d > 0.0 { 1.0 / d } else { 0.0 }).collect() }
    }
}

impl Preconditioner for Jacobi {
    fn apply(&self, r: &[f64], z: &mut [f64]) {
        z.par_iter_mut().with_min_len(MIN_LEN).zip(r).zip(&self.inverse).for_each(|((z, r), d)| *z = r * d);
    }
}
