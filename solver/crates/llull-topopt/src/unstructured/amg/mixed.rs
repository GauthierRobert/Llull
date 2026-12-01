//! Mixed-precision storage of the AMG coarse levels: values held in f32, every product accumulated in f64 (upcast on load).
//!
//! Only the storage is narrower: the operator the cycle applies is a fixed matrix (the f32 values read back as f64), so the V-cycle stays a
//! fixed symmetric positive definite preconditioner and PCG stays valid. Index arrays are shared with the f64 matrix they came from.

use super::csr::Csr;
use llull_voxfe::MIN_LEN;
use rayon::prelude::*;
use std::borrow::Cow;
use std::sync::Arc;

/// Precision of the stored coarse operators and prolongators (the fine matrix, the PCG and the coarsest Cholesky are always f64).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AmgPrecision {
    /// Everything stored in f64 (the default: a projected MMA run keeps its trajectory, UNSTRUCTURED_SPEC §18).
    #[default]
    F64,
    /// Levels >= 1 and every prolongator / restrictor stored in f32, accumulated in f64 (`amgPrecision: "mixed"`).
    Mixed,
}

impl AmgPrecision {
    /// The `amgPrecision` job value.
    pub fn name(self) -> &'static str {
        match self {
            AmgPrecision::F64 => "f64",
            AmgPrecision::Mixed => "mixed",
        }
    }
}

/// Values rounded to f32 (and back to f64): what a mixed hierarchy actually applies.
pub fn round_f32(a: &mut Csr) {
    a.values.iter_mut().for_each(|v| *v = f64::from(*v as f32));
}

#[derive(Debug, Clone)]
pub struct Csr32 {
    pub rows: usize,
    pub row_ptr: Arc<Vec<usize>>,
    pub col_idx: Arc<Vec<u32>>,
    pub values: Vec<f32>,
}

impl Csr32 {
    /// Narrows `a`; the values must already be representable (see [`round_f32`]) for the conversion to be exact.
    pub fn from_csr(a: &Csr) -> Csr32 {
        Csr32 { rows: a.rows, row_ptr: a.row_ptr.clone(), col_idx: a.col_idx.clone(), values: a.values.iter().map(|v| *v as f32).collect() }
    }

    fn dot_row(&self, i: usize, x: &[f64]) -> f64 {
        let range = self.row_ptr[i]..self.row_ptr[i + 1];
        let mut sum = 0.0;
        for (c, v) in self.col_idx[range.clone()].iter().zip(&self.values[range]) {
            sum += f64::from(*v) * x[*c as usize];
        }
        sum
    }

    pub fn apply(&self, x: &[f64], y: &mut [f64]) {
        y.par_iter_mut().with_min_len(MIN_LEN / 8).enumerate().for_each(|(i, out)| *out = self.dot_row(i, x));
    }

    pub fn residual(&self, b: &[f64], x: &[f64], r: &mut [f64]) {
        r.par_iter_mut().with_min_len(MIN_LEN / 8).enumerate().for_each(|(i, out)| *out = b[i] - self.dot_row(i, x));
    }
}

impl Csr32 {
    /// The f64 matrix holding the same (f32-representable) values; a transient of the Galerkin refresh.
    pub fn to_csr(&self, cols: usize) -> Csr {
        Csr {
            rows: self.rows,
            cols,
            row_ptr: self.row_ptr.clone(),
            col_idx: self.col_idx.clone(),
            values: self.values.iter().map(|v| f64::from(*v)).collect(),
        }
    }
}

/// A stored hierarchy matrix in either precision.
pub enum Mat {
    F64(Csr),
    F32 { m: Csr32, cols: usize },
}

impl Mat {
    pub fn new(a: Csr, precision: AmgPrecision, narrow: bool) -> Mat {
        match (precision, narrow) {
            (AmgPrecision::Mixed, true) => Mat::F32 { cols: a.cols, m: Csr32::from_csr(&a) },
            _ => Mat::F64(a),
        }
    }

    pub fn rows(&self) -> usize {
        match self {
            Mat::F64(a) => a.rows,
            Mat::F32 { m, .. } => m.rows,
        }
    }

    pub fn nnz(&self) -> usize {
        match self {
            Mat::F64(a) => a.nnz(),
            Mat::F32 { m, .. } => m.col_idx.len(),
        }
    }

    /// The f64 matrix (borrowed, or a transient upcast of the f32 values).
    pub fn as_csr(&self) -> Cow<'_, Csr> {
        match self {
            Mat::F64(a) => Cow::Borrowed(a),
            Mat::F32 { m, cols } => Cow::Owned(m.to_csr(*cols)),
        }
    }

    pub fn apply(&self, x: &[f64], y: &mut [f64]) {
        match self {
            Mat::F64(a) => a.apply(x, y),
            Mat::F32 { m, .. } => m.apply(x, y),
        }
    }

    pub fn residual(&self, b: &[f64], x: &[f64], r: &mut [f64]) {
        match self {
            Mat::F64(a) => a.residual(b, x, r),
            Mat::F32 { m, .. } => m.residual(b, x, r),
        }
    }

    /// Bytes held: values at their stored width, 4 per column index, 8 per row pointer.
    pub fn bytes(&self) -> usize {
        let (rows, nnz, width) = match self {
            Mat::F64(a) => (a.rows, a.nnz(), 8),
            Mat::F32 { m, .. } => (m.rows, m.col_idx.len(), 4),
        };
        nnz * (width + 4) + (rows + 1) * 8
    }
}
