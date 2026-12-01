//! Compressed sparse rows (f64 values, u32 columns sorted within a row) and the deterministic parallel products of the AMG setup.
//!
//! Every row of a product is accumulated by ONE thread in a fixed order (columns ascending, then the stored order), and the
//! rows are stitched in row order: the result is bit-identical for any thread count.

use llull_voxfe::MIN_LEN;
use rayon::prelude::*;
use std::sync::Arc;

/// Rows per parallel task of [`build_csr`].
const ROW_CHUNK: usize = 2048;

#[derive(Debug, Clone, Default)]
pub struct Csr {
    pub rows: usize,
    pub cols: usize,
    /// Shared (never copied per design) when the pattern is the fine one.
    pub row_ptr: Arc<Vec<usize>>,
    pub col_idx: Arc<Vec<u32>>,
    pub values: Vec<f64>,
}

impl Csr {
    pub fn nnz(&self) -> usize {
        self.col_idx.len()
    }

    pub fn row(&self, i: usize) -> (&[u32], &[f64]) {
        let range = self.row_ptr[i]..self.row_ptr[i + 1];
        (&self.col_idx[range.clone()], &self.values[range])
    }

    /// `y = A x`.
    pub fn apply(&self, x: &[f64], y: &mut [f64]) {
        y.par_iter_mut().with_min_len(MIN_LEN / 8).enumerate().for_each(|(i, out)| {
            let (cols, values) = self.row(i);
            let mut sum = 0.0;
            for (c, v) in cols.iter().zip(values) {
                sum += v * x[*c as usize];
            }
            *out = sum;
        });
    }

    /// `r = b - A x`.
    pub fn residual(&self, b: &[f64], x: &[f64], r: &mut [f64]) {
        r.par_iter_mut().with_min_len(MIN_LEN / 8).enumerate().for_each(|(i, out)| {
            let (cols, values) = self.row(i);
            let mut sum = 0.0;
            for (c, v) in cols.iter().zip(values) {
                sum += v * x[*c as usize];
            }
            *out = b[i] - sum;
        });
    }

    /// The diagonal (0 where a row stores none).
    pub fn diagonal(&self) -> Vec<f64> {
        (0..self.rows)
            .into_par_iter()
            .with_min_len(MIN_LEN)
            .map(|i| {
                let (cols, values) = self.row(i);
                cols.binary_search(&(i as u32)).map_or(0.0, |k| values[k])
            })
            .collect()
    }

    /// `Aᵀ` (counting sort: rows of the result list their columns in ascending order).
    pub fn transpose(&self) -> Csr {
        let mut row_ptr = vec![0usize; self.cols + 1];
        for &c in self.col_idx.iter() {
            row_ptr[c as usize + 1] += 1;
        }
        for c in 0..self.cols {
            row_ptr[c + 1] += row_ptr[c];
        }
        let mut cursor = row_ptr.clone();
        let mut col_idx = vec![0u32; self.nnz()];
        let mut values = vec![0.0; self.nnz()];
        for i in 0..self.rows {
            let (cols, vals) = self.row(i);
            for (c, v) in cols.iter().zip(vals) {
                let slot = cursor[*c as usize];
                col_idx[slot] = i as u32;
                values[slot] = *v;
                cursor[*c as usize] += 1;
            }
        }
        Csr { rows: self.cols, cols: self.rows, row_ptr: Arc::new(row_ptr), col_idx: Arc::new(col_idx), values }
    }
}

/// A sparse accumulator over a row of `width` columns: stamped so a row costs only its own entries.
pub struct Accumulator {
    sum: Vec<f64>,
    stamp: Vec<u32>,
    epoch: u32,
    touched: Vec<u32>,
}

impl Accumulator {
    pub fn new(width: usize) -> Accumulator {
        Accumulator { sum: vec![0.0; width], stamp: vec![0; width], epoch: 0, touched: Vec::new() }
    }

    fn begin(&mut self) {
        self.epoch += 1;
        self.touched.clear();
    }

    pub fn add(&mut self, col: u32, value: f64) {
        let c = col as usize;
        if self.stamp[c] == self.epoch {
            self.sum[c] += value;
        } else {
            self.stamp[c] = self.epoch;
            self.sum[c] = value;
            self.touched.push(col);
        }
    }

    /// `row += factor · other_row`.
    pub fn add_row(&mut self, factor: f64, (cols, values): (&[u32], &[f64])) {
        for (c, v) in cols.iter().zip(values) {
            self.add(*c, factor * v);
        }
    }

    fn drain(&mut self, cols: &mut Vec<u32>, values: &mut Vec<f64>) -> u32 {
        self.touched.sort_unstable();
        for &c in &self.touched {
            cols.push(c);
            values.push(self.sum[c as usize]);
        }
        self.touched.len() as u32
    }
}

/// Builds a `rows × cols` matrix whose row `i` is whatever `row_fn(i, accumulator)` adds (parallel, deterministic).
pub fn build_csr(rows: usize, cols: usize, row_fn: impl Fn(usize, &mut Accumulator) + Sync) -> Csr {
    let chunks = rows.div_ceil(ROW_CHUNK);
    let parts: Vec<(Vec<u32>, Vec<u32>, Vec<f64>)> = (0..chunks)
        .into_par_iter()
        .map_init(
            || Accumulator::new(cols),
            |accumulator, chunk| {
                let (mut counts, mut col_idx, mut values) = (Vec::new(), Vec::new(), Vec::new());
                for i in chunk * ROW_CHUNK..((chunk + 1) * ROW_CHUNK).min(rows) {
                    accumulator.begin();
                    row_fn(i, accumulator);
                    counts.push(accumulator.drain(&mut col_idx, &mut values));
                }
                (counts, col_idx, values)
            },
        )
        .collect();
    let nnz: usize = parts.iter().map(|p| p.1.len()).sum();
    let (mut row_ptr, mut col_idx, mut values) = (Vec::with_capacity(rows + 1), Vec::with_capacity(nnz), Vec::with_capacity(nnz));
    row_ptr.push(0);
    for (counts, cols_part, values_part) in parts {
        for count in counts {
            row_ptr.push(row_ptr[row_ptr.len() - 1] + count as usize);
        }
        col_idx.extend(cols_part);
        values.extend(values_part);
    }
    Csr { rows, cols, row_ptr: Arc::new(row_ptr), col_idx: Arc::new(col_idx), values }
}

/// `A B`.
pub fn product(a: &Csr, b: &Csr) -> Csr {
    build_csr(a.rows, b.cols, |i, acc| {
        let (cols, values) = a.row(i);
        for (c, v) in cols.iter().zip(values) {
            acc.add_row(*v, b.row(*c as usize));
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn small() -> Csr {
        // [[2, 0, 1], [0, 3, 0], [1, 0, 4]]
        Csr {
            rows: 3,
            cols: 3,
            row_ptr: Arc::new(vec![0, 2, 3, 5]),
            col_idx: Arc::new(vec![0, 2, 1, 0, 2]),
            values: vec![2.0, 1.0, 3.0, 1.0, 4.0],
        }
    }

    #[test]
    fn products_transposes_and_applies_agree_with_dense() {
        let a = small();
        let sq = product(&a, &a);
        let dense = [[5.0, 0.0, 6.0], [0.0, 9.0, 0.0], [6.0, 0.0, 17.0]];
        for (i, expected) in dense.iter().enumerate() {
            let (cols, values) = sq.row(i);
            for (c, v) in cols.iter().zip(values) {
                assert_eq!(*v, expected[*c as usize]);
            }
        }
        let t = a.transpose();
        assert_eq!((t.col_idx.clone(), t.values.clone()), (a.col_idx.clone(), a.values.clone()));
        let mut y = vec![0.0; 3];
        a.apply(&[1.0, 2.0, 3.0], &mut y);
        assert_eq!(y, vec![5.0, 6.0, 13.0]);
        let mut r = vec![0.0; 3];
        a.residual(&[5.0, 6.0, 13.0], &[1.0, 2.0, 3.0], &mut r);
        assert_eq!(r, vec![0.0; 3]);
        assert_eq!(a.diagonal(), vec![2.0, 3.0, 4.0]);
    }
}
