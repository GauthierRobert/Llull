//! The smoothed-aggregation hierarchy and its symmetric V-cycle (Chebyshev smoother, dense coarse solve).
//!
//! Level `l` owns its matrix `A_l`, the smoothed prolongator `P_l` (level `l + 1` to level `l`) and its transpose. `A_{l+1} = P_lᵀ A_l P_l`.
//! The cycle is `x = S b; x += P A_c⁻¹ Pᵀ (b − A x); x += S (b − A x)` with `S` the same Chebyshev polynomial in `D⁻¹ A` before and after, so
//! the preconditioner is symmetric positive definite for CG.

use super::aggregate::{aggregate, Blocks};
use super::csr::{build_csr, product, Csr};
use super::dense::Cholesky;
use super::mixed::{round_f32, AmgPrecision, Mat};
use super::tentative::{tentative, MODES};
use llull_voxfe::MIN_LEN;
use rayon::prelude::*;

/// Tunables of the hierarchy (the defaults are the measured ones, UNSTRUCTURED_SPEC §13).
#[derive(Debug, Clone, Copy)]
pub struct AmgSettings {
    /// Strength-of-connection threshold θ.
    pub theta: f64,
    /// Chebyshev polynomial degree (matrix products per smoothing: `degree - 1`).
    pub smoother_degree: usize,
    /// The smoother targets the eigenvalues of `D⁻¹A` in `[λmax / ratio, λmax]`.
    pub eigenvalue_ratio: f64,
    /// Coarsening stops at this many DOFs (dense Cholesky below it).
    pub coarse_dofs: usize,
    pub max_levels: usize,
    /// Storage of the coarse operators and prolongators (accumulation is f64 either way).
    pub precision: AmgPrecision,
}

impl AmgSettings {
    pub const DEFAULT: AmgSettings = AmgSettings {
        theta: 0.02,
        smoother_degree: 3,
        eigenvalue_ratio: 10.0,
        coarse_dofs: 500,
        max_levels: 12,
        precision: AmgPrecision::F64,
    };
}

impl Default for AmgSettings {
    fn default() -> AmgSettings {
        AmgSettings::DEFAULT
    }
}

/// A stalled coarsening may leave at most this many DOFs for the dense solve.
const COARSE_HARD_LIMIT: usize = 1500;

/// Power iterations of the spectral radius estimate, its safety factor, and the smoothing damping numerator (`ω = 4/3 / ρ`).
const POWER_ITERATIONS: usize = 12;
const POWER_SAFETY: f64 = 1.15;
const PROLONGATOR_DAMPING: f64 = 4.0 / 3.0;

struct Level {
    a: Mat,
    inv_diag: Vec<f64>,
    /// Upper end of the smoothed spectrum of `D⁻¹A`.
    lambda_max: f64,
    p: Mat,
    restrict: Mat,
}

/// Memory of one level of the hierarchy (bytes).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LevelBytes {
    pub operator: usize,
    pub transfer: usize,
    pub diagonal: usize,
}

pub struct Hierarchy {
    levels: Vec<Level>,
    coarse: Cholesky,
    degree: usize,
    ratio: f64,
    precision: AmgPrecision,
}

fn par_fill(out: &mut [f64], f: impl Fn(usize) -> f64 + Sync) {
    out.par_iter_mut().with_min_len(MIN_LEN).enumerate().for_each(|(i, v)| *v = f(i));
}

/// Estimate of `ρ(D⁻¹A)`: power iterations from a fixed start, scaled by a safety factor, never above the Gershgorin bound.
fn spectral_radius(a: &Csr, inv_diag: &[f64]) -> f64 {
    let n = a.rows;
    let gershgorin = (0..n)
        .into_par_iter()
        .with_min_len(MIN_LEN)
        .map(|i| {
            let (_, values) = a.row(i);
            inv_diag[i] * values.iter().map(|v| v.abs()).sum::<f64>()
        })
        .reduce(|| 0.0, f64::max);
    let mut v: Vec<f64> =
        (0..n).map(|i| 1.0 + 0.5 * (((i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 40) as f64 / (1u64 << 24) as f64 - 0.5)).collect();
    let mut w = vec![0.0; n];
    let mut quotient = 0.0;
    for _ in 0..POWER_ITERATIONS {
        a.apply(&v, &mut w);
        let numerator = llull_gpu::reduce::dot(&v, &w);
        let denominator =
            llull_gpu::reduce::dot(&v, &v.iter().zip(inv_diag).map(|(v, d)| if *d > 0.0 { v / d } else { 0.0 }).collect::<Vec<f64>>());
        quotient = numerator / denominator;
        par_fill(&mut v, |i| w[i] * inv_diag[i]);
        let norm = llull_gpu::reduce::dot(&v, &v).sqrt();
        if !(norm > 0.0 && norm.is_finite()) {
            return gershgorin;
        }
        v.par_iter_mut().with_min_len(MIN_LEN).for_each(|x| *x /= norm);
    }
    (POWER_SAFETY * quotient).min(gershgorin)
}

/// `P = (I − ω D⁻¹ A) P_t`.
fn smooth_prolongator(a: &Csr, inv_diag: &[f64], tentative: &Csr, omega: f64) -> Csr {
    build_csr(a.rows, tentative.cols, |i, acc| {
        acc.add_row(1.0, tentative.row(i));
        let (cols, values) = a.row(i);
        let factor = -omega * inv_diag[i];
        for (c, v) in cols.iter().zip(values) {
            acc.add_row(factor * v, tentative.row(*c as usize));
        }
    })
}

/// Dense Cholesky of the coarsest matrix.
fn factor_coarse(a: &Csr) -> Result<Cholesky, String> {
    let n = a.rows;
    let mut dense = vec![0.0; n * n];
    for i in 0..n {
        let (cols, values) = a.row(i);
        for (c, v) in cols.iter().zip(values) {
            dense[i * n + *c as usize] = *v;
        }
    }
    Cholesky::new(n, dense).ok_or_else(|| "the coarse matrix is not positive definite".to_string())
}

impl Hierarchy {
    /// Builds the hierarchy of `fine` (free-DOF matrix) with node `blocks` and the fine near-null space `modes` (`rows × MODES`).
    pub fn build(fine: Csr, blocks: Blocks, modes: Vec<f64>, settings: AmgSettings) -> Result<Hierarchy, String> {
        let (mut a, mut blocks, mut modes) = (fine, blocks, modes);
        let mut levels: Vec<Level> = Vec::new();
        loop {
            let mut inv_diag: Vec<f64> = a.diagonal().into_iter().map(|d| if d > 0.0 { 1.0 / d } else { 0.0 }).collect();
            if inv_diag.iter().any(|d| !d.is_finite()) || a.values.iter().any(|v| !v.is_finite()) {
                return Err("the stiffness matrix has a non-finite entry".to_string());
            }
            if a.rows <= settings.coarse_dofs || levels.len() + 1 >= settings.max_levels {
                return Self::finish(levels, &a, settings);
            }
            if settings.precision == AmgPrecision::Mixed && !levels.is_empty() {
                round_f32(&mut a);
                inv_diag = a.diagonal().into_iter().map(|d| if d > 0.0 { 1.0 / d } else { 0.0 }).collect();
            }
            let lambda_max = spectral_radius(&a, &inv_diag);
            let (aggregate_of, aggregates) = aggregate(&a, &blocks, settings.theta);
            let tent = tentative(&blocks, &aggregate_of, aggregates, &modes);
            if tent.p.cols == 0 || tent.p.cols * 5 > a.rows * 4 {
                return Self::finish(levels, &a, settings);
            }
            let mut p = smooth_prolongator(&a, &inv_diag, &tent.p, PROLONGATOR_DAMPING / lambda_max);
            if settings.precision == AmgPrecision::Mixed {
                round_f32(&mut p);
            }
            let restrict = p.transpose();
            let coarse = product(&restrict, &product(&a, &p));
            let narrow = !levels.is_empty();
            let precision = settings.precision;
            levels.push(Level {
                a: Mat::new(std::mem::take(&mut a), precision, narrow),
                inv_diag,
                lambda_max,
                p: Mat::new(p, precision, true),
                restrict: Mat::new(restrict, precision, true),
            });
            a = coarse;
            blocks = tent.coarse_blocks;
            modes = tent.coarse_modes;
            debug_assert_eq!(modes.len(), a.rows * MODES);
        }
    }

    fn finish(mut levels: Vec<Level>, a: &Csr, settings: AmgSettings) -> Result<Hierarchy, String> {
        if a.rows > COARSE_HARD_LIMIT {
            return Err(format!("coarsening stalled at {} DOFs", a.rows));
        }
        let coarse = factor_coarse(a)?;
        levels.shrink_to_fit();
        Ok(Hierarchy { levels, coarse, degree: settings.smoother_degree, ratio: settings.eigenvalue_ratio, precision: settings.precision })
    }

    /// Re-derives every level operator from a new fine matrix of the SAME pattern, keeping the aggregates and the (tentative and smoothed)
    /// prolongators of the build: per level only the diagonal, the spectral bound of the smoother and the Galerkin product `Pᵀ A P` are
    /// recomputed, then the coarse Cholesky. The cycle stays symmetric positive definite (fixed `P`, `A_c = Pᵀ A P`); how well it
    /// preconditions drifts as the design moves, which is the caller's staleness test. An error leaves the hierarchy unusable: rebuild it.
    pub fn refresh(&mut self, fine: Csr) -> Result<(), String> {
        let mut a = fine;
        let mixed = self.precision == AmgPrecision::Mixed;
        for (index, level) in self.levels.iter_mut().enumerate() {
            if a.rows != level.a.rows() || a.nnz() != level.a.nnz() {
                return Err("the stiffness pattern changed".to_string());
            }
            if mixed && index > 0 {
                round_f32(&mut a);
            }
            let inv_diag: Vec<f64> = a.diagonal().into_iter().map(|d| if d > 0.0 { 1.0 / d } else { 0.0 }).collect();
            if inv_diag.iter().any(|d| !d.is_finite()) || a.values.iter().any(|v| !v.is_finite()) {
                return Err("the stiffness matrix has a non-finite entry".to_string());
            }
            level.lambda_max = spectral_radius(&a, &inv_diag);
            level.inv_diag = inv_diag;
            let (p, restrict) = (level.p.as_csr(), level.restrict.as_csr());
            let coarse = product(&restrict, &product(&a, &p));
            drop((p, restrict));
            level.a = Mat::new(std::mem::replace(&mut a, coarse), self.precision, index > 0);
        }
        if a.values.iter().any(|v| !v.is_finite()) {
            return Err("the stiffness matrix has a non-finite entry".to_string());
        }
        self.coarse = factor_coarse(&a)?;
        Ok(())
    }

    pub fn level_sizes(&self) -> Vec<usize> {
        self.levels.iter().map(|l| l.a.rows()).collect()
    }

    /// Bytes held by the hierarchy per level (operator, prolongator, restrictor, diagonal), finest first, then the dense coarsest factor.
    pub fn level_bytes(&self) -> Vec<LevelBytes> {
        self.levels
            .iter()
            .map(|l| LevelBytes { operator: l.a.bytes(), transfer: l.p.bytes() + l.restrict.bytes(), diagonal: l.inv_diag.len() * 8 })
            .collect()
    }

    /// Bytes of the dense coarsest Cholesky factor.
    pub fn coarse_bytes(&self) -> usize {
        self.coarse.bytes()
    }

    /// `x = S r`: the Chebyshev iteration for `A d = r` from `d = 0` (`r` is consumed).
    fn smooth(&self, level: &Level, mut r: Vec<f64>) -> Vec<f64> {
        let upper = level.lambda_max;
        let lower = upper / self.ratio;
        let (theta, delta) = (0.5 * (upper + lower), 0.5 * (upper - lower));
        let sigma = theta / delta;
        let mut rho = 1.0 / sigma;
        let n = r.len();
        let mut d: Vec<f64> = r.par_iter().zip(&level.inv_diag).map(|(r, w)| r * w / theta).collect();
        let mut x = d.clone();
        let mut ad = vec![0.0; n];
        for _ in 1..self.degree {
            level.a.apply(&d, &mut ad);
            r.par_iter_mut().zip(&ad).for_each(|(r, a)| *r -= a);
            let next = 1.0 / (2.0 * sigma - rho);
            let (keep, push) = (next * rho, 2.0 * next / delta);
            d.par_iter_mut().zip(&r).zip(&level.inv_diag).for_each(|((d, r), w)| *d = keep * *d + push * r * w);
            x.par_iter_mut().zip(&d).for_each(|(x, d)| *x += d);
            rho = next;
        }
        x
    }

    fn cycle(&self, l: usize, b: &[f64]) -> Vec<f64> {
        let Some(level) = self.levels.get(l) else { return self.coarse.solve(b) };
        let mut x = self.smooth(level, b.to_vec());
        let mut r = vec![0.0; b.len()];
        level.a.residual(b, &x, &mut r);
        let mut restricted = vec![0.0; level.restrict.rows()];
        level.restrict.apply(&r, &mut restricted);
        let correction = self.cycle(l + 1, &restricted);
        let mut lifted = vec![0.0; b.len()];
        level.p.apply(&correction, &mut lifted);
        x.par_iter_mut().zip(&lifted).for_each(|(x, c)| *x += c);
        level.a.residual(b, &x, &mut r);
        let fix = self.smooth(level, r);
        x.par_iter_mut().zip(&fix).for_each(|(x, c)| *x += c);
        x
    }

    /// `z = M⁻¹ r` for one V-cycle (rows of the finest matrix).
    pub fn apply(&self, r: &[f64]) -> Vec<f64> {
        self.cycle(0, r)
    }
}
