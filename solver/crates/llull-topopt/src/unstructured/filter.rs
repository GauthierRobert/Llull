//! Centroid filter of UNSTRUCTURED_SPEC D6 as a row-normalised sparse matrix `A` (`x̃ = A x`) and its explicit transpose.
//!
//! `A_ij = w_ij v_j / Σ_k w_ik v_k` with cone weights `w_ij = max(0, r − |c_i − c_j|)` between design-domain element centroids and the
//! element volumes `v_j` (Bourdin / Bruns–Tortorelli form for non-uniform elements). Neighbours come from a uniform hash grid of cell
//! size `r`, are sorted by element index, and are capped at [`MAX_NEIGHBOURS`] per element: beyond that the row's radius is cut to the
//! distance of the first dropped neighbour (`clipped` counts those rows). The adjoint (`Aᵀ g`) uses the stored transpose, so both
//! directions are fixed-order gathers: bit-identical for any thread count.

use crate::discretization::FieldFilter;
use rayon::prelude::*;
use std::collections::HashMap;

/// Neighbours kept per element (UNSTRUCTURED_SPEC §7).
pub const MAX_NEIGHBOURS: usize = 64;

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
    /// Rows whose neighbour list was cut to [`MAX_NEIGHBOURS`].
    pub clipped: usize,
    pub radius: f64,
}

type Cell = (i64, i64, i64);

fn cell_of(point: [f64; 3], size: f64) -> Cell {
    ((point[0] / size).floor() as i64, (point[1] / size).floor() as i64, (point[2] / size).floor() as i64)
}

impl MeshFilter {
    /// `cap` neighbours at most per element ([`MAX_NEIGHBOURS`] in a job).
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
        MeshFilter { matrix, transpose, volumes: volumes.to_vec(), clipped, radius }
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
