//! The joint Levenberg–Marquardt step: stacked point-to-plane residuals of every edge, a left-multiplied increment `exp(ξ) T` per station
//! (ω about the shifted origin, then v), the gauge station removed from the unknowns, Huber IRLS weights.
//! Linearisation: with `x = T_b p`, `y = T_a q`, `n_w = R_a n`, `r = n_w · (x − y)` and the normal held fixed,
//! `∂r/∂ω_b = x × n_w`, `∂r/∂v_b = n_w`, `∂r/∂ω_a = −(x × n_w)`, `∂r/∂v_a = −n_w` (`J_a = −J_b`: `y` is replaced by `x`, equal at the
//! solution, so the cost is invariant to a common rigid motion and the result does not depend on which station is the gauge).

use super::pairs::{edge_cost, huber, relative, EdgePairs};
use super::{BundleEdge, LM_DOWN, LM_INITIAL, LM_MAX_TRIES, LM_UP};
use crate::linalg::{self, apply, cross, jacobi_eigen, multiply, rotate, solve, Mat4};
use crate::register::exp_rotation;

/// The unknown slot of a station (None for the gauge).
pub(super) fn slots(stations: usize, gauge: usize) -> Vec<Option<usize>> {
    let mut next = 0;
    (0..stations)
        .map(|s| {
            if s == gauge {
                None
            } else {
                next += 1;
                Some(next - 1)
            }
        })
        .collect()
}

pub(super) fn total_cost(edges: &[BundleEdge], pairs: &[EdgePairs], poses: &[Mat4]) -> f64 {
    edges.iter().zip(pairs).map(|(edge, p)| edge_cost(p, &poses[edge.a], &poses[edge.b])).sum()
}

fn accumulate(h: &mut [Vec<f64>], g: &mut [f64], at: [Option<usize>; 2], j: &[f64; 12], weighted_r: f64, w: f64) {
    for (si, sa) in at.iter().enumerate() {
        let Some(ua) = sa else { continue };
        for k in 0..6 {
            g[ua * 6 + k] += j[si * 6 + k] * weighted_r;
        }
        for (sj, sb) in at.iter().enumerate() {
            let Some(ub) = sb else { continue };
            for k in 0..6 {
                for l in 0..6 {
                    h[ua * 6 + k][ub * 6 + l] += w * j[si * 6 + k] * j[sj * 6 + l];
                }
            }
        }
    }
}

/// `(H, g)` of the Gauss–Newton model at the poses (sequential, fixed order: bit-reproducible).
fn assemble(
    edges: &[BundleEdge],
    pairs: &[EdgePairs],
    poses: &[Mat4],
    slot: &[Option<usize>],
    unknowns: usize,
) -> (Vec<Vec<f64>>, Vec<f64>) {
    let mut h = vec![vec![0.0; unknowns]; unknowns];
    let mut g = vec![0.0; unknowns];
    for (edge, set) in edges.iter().zip(pairs) {
        let (ta, tb) = (&poses[edge.a], &poses[edge.b]);
        let m = relative(ta, tb);
        for pair in &set.pairs {
            let r = super::pairs::residual(&m, pair);
            let w = huber(r, set.threshold).1;
            let n = rotate(ta, &pair.n);
            let c = cross(&apply(tb, &pair.p), &n);
            let j = [-c[0], -c[1], -c[2], -n[0], -n[1], -n[2], c[0], c[1], c[2], n[0], n[1], n[2]];
            accumulate(&mut h, &mut g, [slot[edge.a], slot[edge.b]], &j, w * r, w);
        }
    }
    (h, g)
}

fn step_matrix(xi: &[f64]) -> Mat4 {
    linalg::rigid(&exp_rotation(&[xi[0], xi[1], xi[2]]), &[xi[3], xi[4], xi[5]])
}

/// What one LM step is solved over: the edges, their pairs, the unknown slot of each station and the scene radius.
#[derive(Clone, Copy)]
pub(super) struct Problem<'a> {
    pub edges: &'a [BundleEdge],
    pub pairs: &'a [EdgePairs],
    pub slot: &'a [Option<usize>],
    pub unknowns: usize,
    pub radius: f64,
}

/// Outcome of one LM step.
pub(super) struct Step {
    pub poses: Vec<Mat4>,
    pub cost: f64,
    /// Largest displacement of a unit-radius sphere carried by the accepted increment (metres for radius 1 m); 0 when rejected.
    pub size: f64,
    pub accepted: bool,
}

/// One damped step with the pairs held fixed: tries growing damping until the robust cost falls (LM_MAX_TRIES), else keeps the poses.
pub(super) fn lm_step(problem: &Problem, poses: &[Mat4], lambda: &mut f64, cost: f64) -> Step {
    let Problem { edges, pairs, slot, unknowns, radius } = *problem;
    let (h, g) = assemble(edges, pairs, poses, slot, unknowns);
    let diagonal_max = (0..unknowns).map(|i| h[i][i]).fold(0.0, f64::max).max(1e-300);
    for _ in 0..LM_MAX_TRIES {
        let mut damped = h.clone();
        for (i, row) in damped.iter_mut().enumerate() {
            row[i] += *lambda * h[i][i].max(1e-12 * diagonal_max) + 1e-12 * diagonal_max;
        }
        let rhs: Vec<f64> = g.iter().map(|v| -v).collect();
        if let Some(delta) = solve(damped, rhs) {
            let mut trial = poses.to_vec();
            let mut size: f64 = 0.0;
            for (s, u) in slot.iter().enumerate() {
                let Some(u) = u else { continue };
                let xi = &delta[u * 6..u * 6 + 6];
                trial[s] = multiply(&step_matrix(xi), &poses[s]);
                size = size.max(
                    radius * (xi[0] * xi[0] + xi[1] * xi[1] + xi[2] * xi[2]).sqrt()
                        + (xi[3] * xi[3] + xi[4] * xi[4] + xi[5] * xi[5]).sqrt(),
                );
            }
            let trial_cost = total_cost(edges, pairs, &trial);
            if trial_cost <= cost {
                *lambda = (*lambda * LM_DOWN).max(LM_INITIAL * 1e-6);
                return Step { poses: trial, cost: trial_cost, size, accepted: true };
            }
        }
        *lambda *= LM_UP;
    }
    Step { poses: poses.to_vec(), cost, size: 0.0, accepted: false }
}

/// Per station: the smallest eigenvalue of its 6 x 6 block of the normal matrix after scaling to unit diagonal (1 = well constrained in every
/// direction, near 0 = a direction no correspondence constrains, e.g. sliding along a plane); the gauge reports 1.
pub(super) fn conditioning(problem: &Problem, poses: &[Mat4]) -> Vec<f64> {
    let (h, _) = assemble(problem.edges, problem.pairs, poses, problem.slot, problem.unknowns);
    problem
        .slot
        .iter()
        .map(|u| {
            let Some(u) = u else { return 1.0 };
            let scale: Vec<f64> = (0..6).map(|k| h[u * 6 + k][u * 6 + k].max(0.0).sqrt()).collect();
            let block: [[f64; 6]; 6] = std::array::from_fn(|r| {
                std::array::from_fn(|c| {
                    let d = scale[r] * scale[c];
                    if d > 0.0 {
                        h[u * 6 + r][u * 6 + c] / d
                    } else {
                        0.0
                    }
                })
            });
            jacobi_eigen(block).0[0].max(0.0)
        })
        .collect()
}
