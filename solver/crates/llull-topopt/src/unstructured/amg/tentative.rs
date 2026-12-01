//! The tentative prolongator: per aggregate, an orthonormal basis `Q` of the restriction of the near-null space `B` (the six rigid-body
//! modes) to the aggregate's rows (`B|_a = Q R`). `P_t` holds the `Q`s, the coarse near-null space is `R`.

use super::aggregate::{Blocks, NO_AGGREGATE};
use super::csr::Csr;
use rayon::prelude::*;

/// Number of near-null vectors (3 translations + 3 rotations).
pub const MODES: usize = 6;

/// A mode is rank-deficient on an aggregate when what is left after orthogonalisation is below this fraction of its norm.
const RANK_TOLERANCE: f64 = 1e-8;

/// What the coarse level inherits.
pub struct Tentative {
    pub p: Csr,
    /// `coarse_dofs × MODES`, row-major.
    pub coarse_modes: Vec<f64>,
    /// Coarse blocks: one per aggregate, `rank` rows each.
    pub coarse_blocks: Blocks,
}

struct AggregateBasis {
    rank: usize,
    /// `rows × rank`, row-major.
    q: Vec<f64>,
    /// `rank × MODES`, row-major.
    r: Vec<f64>,
}

/// Modified Gram-Schmidt (two passes) of the `rows × MODES` block `b`, dropping rank-deficient modes.
fn orthonormalise(rows: usize, b: &[f64]) -> AggregateBasis {
    let column = |j: usize| -> Vec<f64> { (0..rows).map(|i| b[i * MODES + j]).collect() };
    let mut basis: Vec<Vec<f64>> = Vec::new();
    let mut r = [[0.0f64; MODES]; MODES];
    for j in 0..MODES {
        let mut v = column(j);
        let original = v.iter().map(|x| x * x).sum::<f64>().sqrt();
        let mut coefficient = [0.0f64; MODES];
        for _ in 0..2 {
            for (k, q) in basis.iter().enumerate() {
                let c: f64 = q.iter().zip(&v).map(|(a, b)| a * b).sum();
                v.iter_mut().zip(q).for_each(|(v, q)| *v -= c * q);
                coefficient[k] += c;
            }
        }
        let norm = v.iter().map(|x| x * x).sum::<f64>().sqrt();
        if norm > RANK_TOLERANCE * original && norm > 0.0 {
            coefficient[basis.len()] = norm;
            basis.push(v.iter().map(|x| x / norm).collect());
        }
        for (row, value) in r.iter_mut().zip(coefficient) {
            row[j] = value;
        }
    }
    let rank = basis.len();
    let mut q = vec![0.0; rows * rank];
    for (k, vector) in basis.iter().enumerate() {
        for i in 0..rows {
            q[i * rank + k] = vector[i];
        }
    }
    AggregateBasis { rank, q, r: r[..rank].iter().flatten().copied().collect() }
}

/// Builds `P_t` for `aggregate_of` (per block) over `fine_blocks` from the fine near-null space `modes` (`rows × MODES`, row-major).
pub fn tentative(fine_blocks: &Blocks, aggregate_of: &[u32], aggregates: usize, modes: &[f64]) -> Tentative {
    let rows = fine_blocks.rows();
    let mut member_ptr = vec![0usize; aggregates + 1];
    for &g in aggregate_of.iter().filter(|&&g| g != NO_AGGREGATE) {
        member_ptr[g as usize + 1] += 1;
    }
    for g in 0..aggregates {
        member_ptr[g + 1] += member_ptr[g];
    }
    let mut cursor = member_ptr.clone();
    let mut members = vec![0u32; member_ptr[aggregates]];
    for (b, &g) in aggregate_of.iter().enumerate() {
        if g != NO_AGGREGATE {
            members[cursor[g as usize]] = b as u32;
            cursor[g as usize] += 1;
        }
    }
    let bases: Vec<(Vec<usize>, AggregateBasis)> = (0..aggregates)
        .into_par_iter()
        .map(|g| {
            let dof_rows: Vec<usize> = members[member_ptr[g]..member_ptr[g + 1]]
                .iter()
                .flat_map(|&b| fine_blocks.ptr[b as usize]..fine_blocks.ptr[b as usize + 1])
                .collect();
            let gathered: Vec<f64> = dof_rows.iter().flat_map(|&row| modes[row * MODES..(row + 1) * MODES].iter().copied()).collect();
            let basis = orthonormalise(dof_rows.len(), &gathered);
            (dof_rows, basis)
        })
        .collect();
    let mut offsets = vec![0usize; aggregates + 1];
    for (g, (_, basis)) in bases.iter().enumerate() {
        offsets[g + 1] = offsets[g] + basis.rank;
    }
    let coarse = offsets[aggregates];
    let mut slot = vec![(NO_AGGREGATE, 0u32); rows];
    for (g, (dof_rows, _)) in bases.iter().enumerate() {
        for (local, &row) in dof_rows.iter().enumerate() {
            slot[row] = (g as u32, local as u32);
        }
    }
    let (mut row_ptr, mut col_idx, mut values) = (vec![0usize], Vec::new(), Vec::new());
    for &(g, local) in &slot {
        if g != NO_AGGREGATE {
            let basis = &bases[g as usize].1;
            for k in 0..basis.rank {
                col_idx.push((offsets[g as usize] + k) as u32);
                values.push(basis.q[local as usize * basis.rank + k]);
            }
        }
        row_ptr.push(col_idx.len());
    }
    let coarse_modes: Vec<f64> = bases.iter().flat_map(|(_, basis)| basis.r.iter().copied()).collect();
    Tentative {
        p: Csr { rows, cols: coarse, row_ptr: row_ptr.into(), col_idx: col_idx.into(), values },
        coarse_modes,
        coarse_blocks: Blocks { ptr: offsets },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_basis_spans_the_modes_and_reproduces_them() {
        // 4 points on a line (x = 0..3) with 3 DOFs each: rotations about the line are not independent of translations everywhere.
        let rows = 12;
        let mut b = vec![0.0; rows * MODES];
        for node in 0..4 {
            let (x, y, z) = (node as f64, 0.0, 0.0);
            let local = [[1.0, 0.0, 0.0, 0.0, z, -y], [0.0, 1.0, 0.0, -z, 0.0, x], [0.0, 0.0, 1.0, y, -x, 0.0]];
            for c in 0..3 {
                b[(3 * node + c) * MODES..(3 * node + c + 1) * MODES].copy_from_slice(&local[c]);
            }
        }
        let basis = orthonormalise(rows, &b);
        assert_eq!(basis.rank, 5, "rotation about the line is a null vector of the geometry");
        for i in 0..rows {
            for j in 0..MODES {
                let rebuilt: f64 = (0..basis.rank).map(|k| basis.q[i * basis.rank + k] * basis.r[k * MODES + j]).sum();
                assert!((rebuilt - b[i * MODES + j]).abs() < 1e-12);
            }
        }
    }
}
