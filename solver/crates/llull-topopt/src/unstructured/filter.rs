//! Centroid filter of UNSTRUCTURED_SPEC D6 as a row-normalised sparse matrix `A` (`x̃ = A x`) and its explicit transpose.
//!
//! `A_ij = w_ij v_j / Σ_k w_ik v_k` with cone weights `w_ij = max(0, r − |c_i − c_j|)` between design-domain element centroids and the
//! element volumes `v_j` (Bourdin / Bruns–Tortorelli form for non-uniform elements). Neighbours come from a uniform hash grid of cell
//! size `r`, are sorted by element index, and are capped at [`derived_cap`] per element: beyond that the row's radius is cut to the
//! distance of the first dropped neighbour (`clipped` counts those rows). The adjoint (`Aᵀ g`) uses the stored transpose, so both
//! directions are fixed-order gathers: bit-identical for any thread count.

use crate::discretization::FieldFilter;
use rayon::prelude::*;
use std::collections::HashMap;

/// Lower bound of the per-run neighbour cap (UNSTRUCTURED_SPEC §7).
pub const MIN_NEIGHBOURS: usize = 64;
/// Upper bound of the per-run neighbour cap (1024 entries of 12 B per row, matrix and transpose: about 24 KB per element at the bound).
pub const MAX_NEIGHBOURS: usize = 1024;
/// Bytes of one filter entry: a column index and a weight (12 B), kept in the matrix and in its transpose.
const ENTRY_BYTES: usize = 24;
/// Memory the filter matrix and its transpose may take (refused / the cap lowered beyond it).
pub const FILTER_MEMORY_BUDGET: usize = 2 << 30;
/// Safety factor over the neighbours the filter sphere holds at the median element volume.
const CAP_MARGIN: f64 = 1.5;

/// The neighbour cap lowered so that `members` rows of at most that many entries fit in `budget` bytes; `None` when even [`MIN_NEIGHBOURS`] do not fit.
pub fn fitted_cap(wanted: usize, members: usize, budget: usize) -> Option<usize> {
    let fit = budget / (members.max(1) * ENTRY_BYTES);
    (fit >= MIN_NEIGHBOURS).then_some(wanted.min(fit))
}

/// Neighbour cap of a run: `ceil(1.5 · (4/3)π r³ / median filter-member (design-domain) element volume)` clamped to [`MIN_NEIGHBOURS`, `MAX_NEIGHBOURS`].
pub fn derived_cap(volumes: &[f64], member: &[bool], radius: f64) -> usize {
    let mut design: Vec<f64> = volumes.iter().zip(member).filter(|&(_, &m)| m).map(|(&v, _)| v).collect();
    if design.is_empty() {
        return MIN_NEIGHBOURS;
    }
    design.sort_by(f64::total_cmp);
    let median = design[design.len() / 2];
    let wanted = (CAP_MARGIN * (4.0 / 3.0) * std::f64::consts::PI * radius * radius * radius / median).ceil();
    if wanted.is_nan() {
        return MIN_NEIGHBOURS;
    }
    (wanted.clamp(MIN_NEIGHBOURS as f64, MAX_NEIGHBOURS as f64)) as usize
}

/// Sparse matrix in CSR form.
#[derive(Debug, Clone, Default)]
struct Csr {
    offsets: Vec<usize>,
    columns: Vec<u32>,
    values: Vec<f64>,
}

impl Csr {
    fn apply(&self, x: &[f64]) -> Vec<f64> {
        (0..self.offsets.len() - 1)
            .into_par_iter()
            .with_min_len(llull_voxfe::MIN_LEN)
            .map(|row| {
                let mut sum = 0.0;
                for k in self.offsets[row]..self.offsets[row + 1] {
                    sum += self.values[k] * x[self.columns[k] as usize];
                }
                sum
            })
            .collect()
    }

    fn transposed(&self, columns: usize) -> Csr {
        let mut offsets = vec![0usize; columns + 1];
        for &c in &self.columns {
            offsets[c as usize + 1] += 1;
        }
        for i in 0..columns {
            offsets[i + 1] += offsets[i];
        }
        let mut cursor = offsets.clone();
        let (mut cols, mut values) = (vec![0u32; self.columns.len()], vec![0.0; self.values.len()]);
        for row in 0..self.offsets.len() - 1 {
            for k in self.offsets[row]..self.offsets[row + 1] {
                let c = self.columns[k] as usize;
                (cols[cursor[c]], values[cursor[c]]) = (row as u32, self.values[k]);
                cursor[c] += 1;
            }
        }
        Csr { offsets, columns: cols, values }
    }
}

/// The centroid filter over the design-domain elements (`member[e]`); other elements have empty rows (x̃ = 0).
pub struct MeshFilter {
    matrix: Csr,
    transpose: Csr,
    volumes: Vec<f64>,
    /// Rows whose neighbour list was cut to the neighbour cap.
    pub clipped: usize,
    /// The neighbour cap in force.
    pub cap: usize,
    pub radius: f64,
}

type Cell = (i64, i64, i64);

fn cell_of(point: [f64; 3], size: f64) -> Cell {
    ((point[0] / size).floor() as i64, (point[1] / size).floor() as i64, (point[2] / size).floor() as i64)
}

impl MeshFilter {
    /// `cap` neighbours at most per element ([`derived_cap`] in a job).
    pub fn new(centroids: &[[f64; 3]], volumes: &[f64], member: &[bool], radius: f64, cap: usize) -> MeshFilter {
        let mut grid: HashMap<Cell, Vec<u32>> = HashMap::new();
        for (e, &c) in centroids.iter().enumerate() {
            if member[e] {
                grid.entry(cell_of(c, radius)).or_default().push(e as u32);
            }
        }
        let rows: Vec<(Vec<(u32, f64)>, bool)> = (0..centroids.len())
            .into_par_iter()
            .map(|i| {
                if !member[i] {
                    return (Vec::new(), false);
                }
                let c = centroids[i];
                let (cx, cy, cz) = cell_of(c, radius);
                let mut near: Vec<(u32, f64)> = Vec::new();
                for dx in -1..=1 {
                    for dy in -1..=1 {
                        for dz in -1..=1 {
                            for &j in grid
                                .get(&(cx.saturating_add(dx), cy.saturating_add(dy), cz.saturating_add(dz)))
                                .map_or(&[][..], Vec::as_slice)
                            {
                                let p = centroids[j as usize];
                                let d = ((c[0] - p[0]).powi(2) + (c[1] - p[1]).powi(2) + (c[2] - p[2]).powi(2)).sqrt();
                                if d < radius {
                                    near.push((j, d));
                                }
                            }
                        }
                    }
                }
                near.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(&b.0)));
                let (cut, clipped) = if near.len() > cap { (near[cap].1, true) } else { (radius, false) };
                near.truncate(cap);
                near.sort_by_key(|&(j, _)| j);
                let weighted: Vec<(u32, f64)> =
                    near.into_iter().map(|(j, d)| (j, (cut - d).max(0.0) * volumes[j as usize])).filter(|&(_, w)| w > 0.0).collect();
                let total: f64 = weighted.iter().fold(0.0, |acc, (_, w)| acc + w);
                (weighted.into_iter().map(|(j, w)| (j, w / total)).collect(), clipped)
            })
            .collect();
        let clipped = rows.iter().filter(|(_, c)| *c).count();
        let mut matrix = Csr { offsets: vec![0], columns: Vec::new(), values: Vec::new() };
        for (row, _) in &rows {
            for &(j, a) in row {
                matrix.columns.push(j);
                matrix.values.push(a);
            }
            matrix.offsets.push(matrix.columns.len());
        }
        let transpose = matrix.transposed(centroids.len());
        MeshFilter { matrix, transpose, volumes: volumes.to_vec(), clipped, cap, radius }
    }
}

impl FieldFilter for MeshFilter {
    fn density(&self, x: &[f64]) -> Vec<f64> {
        self.matrix.apply(x)
    }

    fn density_adjoint(&self, d: &[f64]) -> Vec<f64> {
        self.transpose.apply(d)
    }

    /// `dc̃_i = v_i Σ_j A_ij x_j (dc_j / v_j) / max(1e-3, x_i)`: Sigmund's form on the per-volume sensitivity (identical to the voxel
    /// filter on a uniform mesh).
    fn sensitivity(&self, x: &[f64], dc: &[f64]) -> Vec<f64> {
        let weighted: Vec<f64> = x.iter().zip(dc).zip(&self.volumes).map(|((x, dc), v)| x * dc / v).collect();
        let sums = self.matrix.apply(&weighted);
        sums.iter()
            .zip(x)
            .zip(&self.volumes)
            .enumerate()
            .map(|(i, ((s, x), v))| if self.matrix.offsets[i + 1] > self.matrix.offsets[i] { v * s / x.max(1e-3) } else { 0.0 })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cap_is_lowered_to_the_memory_budget_or_refused() {
        assert_eq!(fitted_cap(1024, 1000, FILTER_MEMORY_BUDGET), Some(1024));
        // 1e6 members x 24 B x 100 entries = 2.4 GB > 2 GiB: lowered to the 89 entries that fit
        assert_eq!(fitted_cap(100, 1_000_000, FILTER_MEMORY_BUDGET), Some(89));
        assert_eq!(fitted_cap(1024, 100_000_000, FILTER_MEMORY_BUDGET), None);
        assert_eq!(fitted_cap(1024, 0, 24 * MIN_NEIGHBOURS), Some(MIN_NEIGHBOURS));
    }

    #[test]
    fn the_cap_follows_the_radius_and_is_clamped() {
        let member = vec![true; 3];
        assert_eq!(derived_cap(&[1.0; 3], &member, 1.0), MIN_NEIGHBOURS);
        // 1.5 * 4/3 pi * 3^3 / 1 = 169.6
        assert_eq!(derived_cap(&[1.0; 3], &member, 3.0), 170);
        assert_eq!(derived_cap(&[1e-9; 3], &member, 3.0), MAX_NEIGHBOURS);
        assert_eq!(derived_cap(&[1.0; 3], &[false; 3], 3.0), MIN_NEIGHBOURS);
        assert_eq!(derived_cap(&[0.0; 3], &member, 3.0), MAX_NEIGHBOURS);
    }
}
