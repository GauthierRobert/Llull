//! The CPU twin: ONE population array in the in-place AA pattern (Bailey et al. 2009; two steps share a layout, so the
//! distributions take half the memory of the pull scheme's two copies), one fused stream-collide pass per step over chunks of
//! cells in parallel. Steps alternate between two phases over the same array `A` (`S` = post-collision populations `f*`, `P` =
//! the pulled populations of a cell):
//! - **gather** (steps 1, 3, …): reads `A[s][q̄] = f*_q(s)` of the fluid source `s = x − c_q` ("swapped" layout), collides, and
//!   pushes `f*_q(x)` into `A[x + c_q][q]` of a fluid target: afterwards `A[y][q] = P_q(y)` ("pulled" layout);
//! - **local** (steps 2, 4, …): reads `A[x][q] = P_q(x)`, collides, writes `A[x][q̄] = f*_q(x)`: back to the swapped layout.
//!
//! Every slot is read and written by one cell per step (so the result is bit-identical for any thread count, RS1 §2 rule 3),
//! which relaxed atomics (`Real::Slot`) express without `unsafe`. Boundary links (wall, face, inlet / outlet, slip) read the
//! cell's own previous populations, and a slip link its neighbour's: cells with such a link ("boundary cells", a thin layer) keep
//! their `f*` in a small double-buffered side array instead, so every boundary rule is the one of the double-buffered
//! reference ([`crate::kernel::step_cell`]) with the same operands: results equal it bit for bit. `CpuSolver<f64>` is the
//! recorded / reference path; `CpuSolver<f32>` mirrors the GPU kernels.

use crate::domain::{Domain, FLUID};
use crate::kernel::{equilibrium_set, step_cell_with, Gather, Params};
use crate::lattice::{OPP, Q};
use crate::real::Real;
use rayon::prelude::*;

/// Cells per parallel task.
const CELLS_PER_TASK: usize = 512;
/// `boundary_of` value of a cell without boundary links.
const INTERIOR: u32 = u32::MAX;

/// Bytes per cell of the CPU layout in precision `T`: one population copy, ρ, u, force, the averages, the flag, the body id and the
/// boundary index (247 for f64, 127 for f32); a boundary cell adds two more `Q`-population copies (`2 * Q * size_of::<T>()`, a
/// surface layer of the grid). Reported in `result.json` so the host estimate is tied to the real buffers.
pub const fn bytes_per_cell<T>() -> usize {
    let s = std::mem::size_of::<T>();
    Q * s + s * (1 + 3 + 3 + 1 + 3) + 1 + 2 + std::mem::size_of::<u32>()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Gather,
    Local,
}

/// The neighbour reads of one step.
struct AaGather<'a, T: Real> {
    array: &'a [T::Slot],
    boundary: &'a [[T; Q]],
    boundary_of: &'a [u32],
    phase: Phase,
}

impl<T: Real> Gather<T> for AaGather<'_, T> {
    fn link(&self, cell: usize, source: usize, q: usize) -> T {
        match self.phase {
            Phase::Gather => T::load(&self.array[source * Q + OPP[q]]),
            Phase::Local => T::load(&self.array[cell * Q + q]),
        }
    }
    fn slip(&self, from: usize, direction: usize) -> T {
        self.boundary[self.boundary_of[from] as usize][direction]
    }
}

/// What one parallel task returns: the first failed cell and the new populations of its boundary cells (in cell order).
type TaskOut<T> = (Option<usize>, Vec<[T; Q]>);

/// The lattice state on the CPU.
pub struct CpuSolver<T: Real> {
    domain: Domain,
    params: Params<T>,
    array: Vec<T::Slot>,
    boundary_of: Vec<u32>,
    boundary: Vec<[T; Q]>,
    rho: Vec<T>,
    vel: Vec<[T; 3]>,
    force: Vec<[T; 3]>,
    avg_rho: Vec<T>,
    avg_vel: Vec<[T; 3]>,
    samples: u32,
    steps: u64,
}

impl<T: Real> CpuSolver<T> {
    /// Every cell starts at the equilibrium of `initial(cell) -> (ρ, u)`.
    pub fn new(domain: Domain, params: Params<T>, initial: impl Fn(usize) -> (T, [T; 3])) -> CpuSolver<T> {
        let cells = domain.grid.cells();
        let mut array: Vec<T::Slot> = Vec::with_capacity(cells * Q);
        let mut rho = vec![T::ZERO; cells];
        let mut vel = vec![[T::ZERO; 3]; cells];
        let mut boundary_of = vec![INTERIOR; cells];
        let mut boundary = Vec::new();
        for cell in 0..cells {
            let (density, velocity) = initial(cell);
            let f = equilibrium_set(density, velocity);
            array.extend((0..Q).map(|q| T::slot(f[OPP[q]])));
            if domain.is_fluid(cell) {
                rho[cell] = density;
                vel[cell] = velocity;
                if has_boundary_link(&domain, cell) {
                    boundary_of[cell] = u32::try_from(boundary.len()).expect("fewer than 2^32 boundary cells");
                    boundary.push(f);
                }
            }
        }
        CpuSolver {
            array,
            boundary_of,
            boundary,
            rho,
            vel,
            force: vec![[T::ZERO; 3]; cells],
            avg_rho: vec![T::ZERO; cells],
            avg_vel: vec![[T::ZERO; 3]; cells],
            samples: 0,
            steps: 0,
            domain,
            params,
        }
    }

    pub fn domain(&self) -> &Domain {
        &self.domain
    }

    pub fn params(&self) -> &Params<T> {
        &self.params
    }

    pub fn set_params(&mut self, params: Params<T>) {
        self.params = params;
    }

    pub fn steps_done(&self) -> u64 {
        self.steps
    }

    /// One lattice step.
    /// @failure a non-finite or non-positive density anywhere -> Err (the run is unstable: `CFD_SOLVER_FAILED`)
    pub fn step(&mut self) -> Result<(), String> {
        let phase = if self.steps.is_multiple_of(2) { Phase::Gather } else { Phase::Local };
        let (domain, params) = (&self.domain, &self.params);
        let gather = AaGather::<T> { array: &self.array, boundary: &self.boundary, boundary_of: &self.boundary_of, phase };
        let results: Vec<TaskOut<T>> = self
            .rho
            .par_chunks_mut(CELLS_PER_TASK)
            .zip(self.vel.par_chunks_mut(CELLS_PER_TASK))
            .zip(self.force.par_chunks_mut(CELLS_PER_TASK))
            .enumerate()
            .map(|(task, ((rho, vel), force))| {
                let first = task * CELLS_PER_TASK;
                let (mut failed, mut boundary_out) = (None, Vec::new());
                for local in 0..rho.len() {
                    let cell = first + local;
                    if !domain.is_fluid(cell) {
                        continue;
                    }
                    let index = gather.boundary_of[cell];
                    let own = (index != INTERIOR).then(|| &gather.boundary[index as usize]);
                    let rest = own.map_or_else(|| T::load(&gather.array[cell * Q]), |own| own[0]);
                    let out = step_cell_with(domain, cell, params, rest, own, &gather);
                    write_populations(domain, &gather, cell, &out.f);
                    if own.is_some() {
                        boundary_out.push(out.f);
                    }
                    rho[local] = out.rho;
                    vel[local] = out.u;
                    force[local] = out.force;
                    if !(out.rho.is_finite() && out.rho > T::ZERO) && failed.is_none() {
                        failed = Some(cell);
                    }
                }
                (failed, boundary_out)
            })
            .collect();
        self.steps += 1;
        let (mut bad, mut boundary) = (None, Vec::with_capacity(self.boundary.len()));
        for (failed, cells) in results {
            bad = bad.or(failed);
            boundary.extend(cells);
        }
        self.boundary = boundary;
        match bad {
            Some(cell) => {
                let (i, j, k) = self.domain.grid.coords(cell);
                Err(format!("non-finite or non-positive density at cell ({i}, {j}, {k}) after {} steps", self.steps))
            }
            None => Ok(()),
        }
    }

    pub fn run(&mut self, steps: u64) -> Result<(), String> {
        for _ in 0..steps {
            self.step()?;
        }
        Ok(())
    }

    /// Density per cell after the last step (0 in non-fluid cells).
    pub fn rho(&self) -> &[T] {
        &self.rho
    }

    pub fn vel(&self) -> &[[T; 3]] {
        &self.vel
    }

    /// Momentum given to the bodies by each cell's wall links in the last step.
    pub fn force(&self) -> &[[T; 3]] {
        &self.force
    }

    /// Adds the current density and velocity to the time averages.
    pub fn accumulate(&mut self) {
        self.avg_rho.par_iter_mut().zip(self.rho.par_iter()).for_each(|(avg, value)| *avg += *value);
        self.avg_vel.par_iter_mut().zip(self.vel.par_iter()).for_each(|(avg, value)| {
            for (sum, component) in avg.iter_mut().zip(value) {
                *sum += *component;
            }
        });
        self.samples += 1;
    }

    pub fn reset_averages(&mut self) {
        self.avg_rho.iter_mut().for_each(|v| *v = T::ZERO);
        self.avg_vel.iter_mut().for_each(|v| *v = [T::ZERO; 3]);
        self.samples = 0;
    }

    /// Time-averaged density and velocity (the instantaneous fields when nothing was accumulated) and the sample count.
    pub fn averages(&self) -> (Vec<T>, Vec<[T; 3]>, u32) {
        if self.samples == 0 {
            return (self.rho.clone(), self.vel.clone(), 0);
        }
        let n = T::of(f64::from(self.samples));
        (self.avg_rho.iter().map(|v| *v / n).collect(), self.avg_vel.iter().map(|v| [v[0] / n, v[1] / n, v[2] / n]).collect(), self.samples)
    }
}

/// True when a link of fluid `cell` comes from a non-fluid cell (or from outside a non-periodic grid): a wall, face, inlet, outlet or slip.
fn has_boundary_link(domain: &Domain, cell: usize) -> bool {
    let (i, j, k) = domain.grid.coords(cell);
    (1..Q).any(|q| domain.source(i, j, k, q).is_none_or(|source| domain.flags[source] != FLUID))
}

/// Stores the post-collision populations of `cell` for the next step: swapped in place after a local step; pushed into the pulled
/// slot of every fluid target after a gather step (a link to a non-fluid cell is a boundary rule of the side array, never stored).
fn write_populations<T: Real>(domain: &Domain, gather: &AaGather<'_, T>, cell: usize, f: &[T; Q]) {
    match gather.phase {
        Phase::Local => (0..Q).for_each(|q| T::store(&gather.array[cell * Q + OPP[q]], f[q])),
        Phase::Gather => {
            let (i, j, k) = domain.grid.coords(cell);
            for (q, value) in f.iter().enumerate() {
                if let Some(target) = domain.source(i, j, k, OPP[q]).filter(|t| domain.is_fluid(*t)) {
                    T::store(&gather.array[target * Q + q], *value);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{Domain, SOLID};
    use llull_flow_core::grid::Grid;

    #[test]
    fn a_periodic_uniform_flow_is_conserved_and_thread_independent() {
        let grid = Grid::covering([0.0; 3], [6.0, 4.0, 4.0], 1.0);
        let params = Params { tau: 0.7f64, smagorinsky: 0.1, u_in: [0.0; 3], u_wall: [0.0; 3], body_force: [0.0; 3] };
        let run = |threads: usize| {
            rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap().install(|| {
                let mut domain = Domain::new(grid.clone(), [true; 3]);
                let solid = grid.index(3, 2, 2);
                domain.flags[solid] = SOLID;
                domain.body[solid] = 0;
                domain.bodies = 1;
                let mut solver = CpuSolver::new(domain, params, |_| (1.0, [0.05, 0.0, 0.0]));
                solver.run(40).unwrap();
                solver.accumulate();
                (solver.rho().to_vec(), solver.force().to_vec(), solver.averages())
            })
        };
        let one = run(1);
        let mass: f64 = one.0.iter().sum();
        assert!((mass - (6.0 * 4.0 * 4.0 - 1.0)).abs() < 1e-9, "{mass}");
        assert!(one.1.iter().any(|f| f[0] != 0.0), "the obstacle feels a force");
        let other = run(3);
        assert_eq!(one.0, other.0);
        assert_eq!(one.1, other.1);
        assert_eq!(one.2, other.2);
    }

    #[test]
    fn the_f32_twin_tracks_the_f64_reference() {
        let grid = Grid::covering([0.0; 3], [8.0, 4.0, 4.0], 1.0);
        let mut domain = Domain::new(grid.clone(), [true; 3]);
        let solid = grid.index(4, 2, 2);
        domain.flags[solid] = SOLID;
        domain.body[solid] = 0;
        domain.bodies = 1;
        let params = Params { tau: 0.7f64, smagorinsky: 0.1, u_in: [0.0; 3], u_wall: [0.0; 3], body_force: [0.0; 3] };
        let mut double = CpuSolver::new(domain.clone(), params, |_| (1.0, [0.05, 0.0, 0.0]));
        let mut single = CpuSolver::new(domain, params.cast::<f32>(), |_| (1.0, [0.05, 0.0, 0.0]));
        double.run(30).unwrap();
        single.run(30).unwrap();
        let worst = double.rho().iter().zip(single.rho()).map(|(a, b)| (a - f64::from(*b)).abs()).fold(0.0, f64::max);
        assert!(worst < 1e-5, "{worst}");
    }
}
