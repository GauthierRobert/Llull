//! The fine-level matrix of the free DOFs: its fixed sparsity pattern (built once per mesh), the numeric assembly from the cached element
//! matrices (per design), the node blocks and the rigid-body near-null space.

use super::aggregate::Blocks;
use super::csr::Csr;
use super::tentative::MODES;
use crate::unstructured::operator::MeshOperator;
use rayon::prelude::*;
use std::sync::Arc;

const NOT_FREE: u32 = u32::MAX;

/// Bytes the assembled FINE matrix alone may take (f64 value + u32 column per entry) before AMG is declined for the job; the coarse levels and the
/// element cache come on top (peak about 4.7 KB per DOF, UNSTRUCTURED_SPEC §13).
pub const AMG_FINE_MATRIX_BUDGET: usize = 1 << 30;

pub struct FinePattern {
    /// Compact index → DOF.
    pub free_dofs: Vec<u32>,
    compact: Vec<u32>,
    row_ptr: Arc<Vec<usize>>,
    cols: Arc<Vec<u32>>,
    /// One block per node with a free DOF.
    pub blocks: Blocks,
    block_node: Vec<u32>,
    modes: Vec<f64>,
}

impl FinePattern {
    pub fn new(op: &MeshOperator, nodes: &[[f64; 3]]) -> Result<FinePattern, String> {
        let free = op.free();
        let (mut compact, mut free_dofs) = (vec![NOT_FREE; free.len()], Vec::new());
        for (dof, &is_free) in free.iter().enumerate() {
            if is_free {
                compact[dof] = free_dofs.len() as u32;
                free_dofs.push(dof as u32);
            }
        }
        let npe = op.kind().nodes();
        let connectivity = op.connectivity();
        let lists: Vec<Vec<u32>> = (0..nodes.len())
            .into_par_iter()
            .map(|node| {
                let compact = &compact;
                if !free[3 * node..3 * node + 3].iter().any(|&f| f) {
                    return Vec::new();
                }
                let mut nbrs: Vec<u32> = op
                    .incident(node)
                    .iter()
                    .flat_map(|&slot| {
                        let element = slot as usize / npe;
                        connectivity[element * npe..(element + 1) * npe].iter().copied()
                    })
                    .collect();
                nbrs.sort_unstable();
                nbrs.dedup();
                nbrs.iter().flat_map(|&j| (0..3).map(move |c| compact[3 * j as usize + c])).filter(|&c| c != NOT_FREE).collect()
            })
            .collect();
        let mut nnz = 0usize;
        for (node, list) in lists.iter().enumerate() {
            nnz += list.len() * free[3 * node..3 * node + 3].iter().filter(|&&f| f).count();
        }
        if nnz.saturating_mul(12) > AMG_FINE_MATRIX_BUDGET {
            return Err(format!(
                "the assembled matrix would hold {nnz} entries (over the {} MiB AMG budget)",
                AMG_FINE_MATRIX_BUDGET >> 20
            ));
        }
        let (mut row_ptr, mut cols, mut block_ptr, mut block_node) = (vec![0usize], Vec::with_capacity(nnz), vec![0usize], Vec::new());
        for (node, list) in lists.iter().enumerate() {
            let rows = free[3 * node..3 * node + 3].iter().filter(|&&f| f).count();
            if rows == 0 {
                continue;
            }
            for _ in 0..rows {
                cols.extend_from_slice(list);
                row_ptr.push(cols.len());
            }
            block_ptr.push(block_ptr[block_ptr.len() - 1] + rows);
            block_node.push(node as u32);
        }
        let modes = rigid_modes(nodes, &free_dofs);
        Ok(FinePattern {
            free_dofs,
            compact,
            row_ptr: Arc::new(row_ptr),
            cols: Arc::new(cols),
            blocks: Blocks { ptr: block_ptr },
            block_node,
            modes,
        })
    }

    pub fn dofs(&self) -> usize {
        self.free_dofs.len()
    }

    pub fn modes(&self) -> Vec<f64> {
        self.modes.clone()
    }

    pub fn entries(&self) -> usize {
        self.cols.len()
    }

    /// The matrix of `op` at its current scales.
    pub fn assemble(&self, op: &MeshOperator) -> Csr {
        let n = self.dofs();
        let (kind, connectivity) = (op.kind(), op.connectivity());
        let (npe, edofs) = (kind.nodes(), kind.dofs());
        let mut values = vec![0.0; self.cols.len()];
        let mut slices: Vec<&mut [f64]> = Vec::with_capacity(self.blocks.count());
        let mut rest = values.as_mut_slice();
        for b in 0..self.blocks.count() {
            let (first, last) = (self.blocks.ptr[b], self.blocks.ptr[b + 1]);
            let (head, tail) = rest.split_at_mut(self.row_ptr[last] - self.row_ptr[first]);
            slices.push(head);
            rest = tail;
        }
        slices.into_par_iter().enumerate().for_each_init(
            || vec![0.0f64; n],
            |acc, (b, slice)| {
                let (first, last) = (self.blocks.ptr[b], self.blocks.ptr[b + 1]);
                let node = self.block_node[b] as usize;
                let width = self.row_ptr[first + 1] - self.row_ptr[first];
                let cols = &self.cols[self.row_ptr[first]..self.row_ptr[first + 1]];
                for row in first..last {
                    let component = self.free_dofs[row] as usize % 3;
                    for &slot in op.incident(node) {
                        let (element, local) = (slot as usize / npe, slot as usize % npe);
                        let i = 3 * local + component;
                        for j in 0..edofs {
                            let col = self.compact[3 * connectivity[element * npe + j / 3] as usize + j % 3];
                            if col != NOT_FREE {
                                acc[col as usize] += op.entry(element, i, j);
                            }
                        }
                    }
                    for (t, &col) in cols.iter().enumerate() {
                        slice[(row - first) * width + t] = acc[col as usize];
                        acc[col as usize] = 0.0;
                    }
                }
            },
        );
        Csr { rows: n, cols: n, row_ptr: Arc::clone(&self.row_ptr), col_idx: Arc::clone(&self.cols), values }
    }
}

/// The six rigid-body modes of every free DOF, about the centre of the attached nodes and scaled by their half extent (`rows × MODES`).
fn rigid_modes(nodes: &[[f64; 3]], free_dofs: &[u32]) -> Vec<f64> {
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for &dof in free_dofs {
        let p = nodes[dof as usize / 3];
        for k in 0..3 {
            low[k] = low[k].min(p[k]);
            high[k] = high[k].max(p[k]);
        }
    }
    let centre: [f64; 3] = std::array::from_fn(|k| 0.5 * (low[k] + high[k]));
    let half = (0..3).map(|k| 0.5 * (high[k] - low[k])).fold(0.0, f64::max).max(f64::MIN_POSITIVE);
    let mut modes = vec![0.0; free_dofs.len() * MODES];
    for (row, &dof) in free_dofs.iter().enumerate() {
        let p = nodes[dof as usize / 3];
        let [x, y, z] = std::array::from_fn(|k| (p[k] - centre[k]) / half);
        let local = match dof % 3 {
            0 => [1.0, 0.0, 0.0, 0.0, z, -y],
            1 => [0.0, 1.0, 0.0, -z, 0.0, x],
            _ => [0.0, 0.0, 1.0, y, -x, 0.0],
        };
        modes[row * MODES..(row + 1) * MODES].copy_from_slice(&local);
    }
    modes
}
