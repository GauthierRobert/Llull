//! CFD-M3+ AA-pattern storage: the in-place CPU solver equals the double-buffered pull reference (`step_cell` over two arrays)
//! bit for bit, after every step (odd and even counts), for every boundary rule, in f64 and f32, on any thread count.

use llull_flow_core::grid::Grid;
use llull_flow_lbm::cpu::{bytes_per_cell, CpuSolver};
use llull_flow_lbm::domain::{Domain, INLET, MOVING_WALL, OUTLET, SLIP_X, SLIP_Y, SLIP_Z, SOLID};
use llull_flow_lbm::kernel::{equilibrium_set, step_cell, Params};
use llull_flow_lbm::lattice::Q;
use llull_flow_lbm::real::Real;
use rayon::prelude::*;

/// The pre-AA solver: two population arrays, one pull-stream-collide pass per step.
struct Reference<T: Real> {
    domain: Domain,
    params: Params<T>,
    f: Vec<T>,
    rho: Vec<T>,
    vel: Vec<[T; 3]>,
    force: Vec<[T; 3]>,
}

impl<T: Real> Reference<T> {
    fn new(domain: Domain, params: Params<T>, initial: impl Fn(usize) -> (T, [T; 3])) -> Reference<T> {
        let cells = domain.grid.cells();
        let f = (0..cells).flat_map(|cell| equilibrium_set(initial(cell).0, initial(cell).1)).collect();
        let (rho, vel) = (0..cells).map(|c| if domain.is_fluid(c) { initial(c) } else { (T::ZERO, [T::ZERO; 3]) }).unzip();
        Reference { domain, params, f, rho, vel, force: vec![[T::ZERO; 3]; cells] }
    }

    fn step(&mut self) {
        let mut next = self.f.clone();
        let (domain, params, f) = (&self.domain, &self.params, &self.f);
        next.par_chunks_mut(Q)
            .zip(self.rho.par_iter_mut())
            .zip(self.vel.par_iter_mut())
            .zip(self.force.par_iter_mut())
            .enumerate()
            .filter(|(cell, _)| domain.is_fluid(*cell))
            .for_each(|(cell, (((f_out, rho), vel), force))| {
                let out = step_cell(domain, f, cell, params);
                f_out.copy_from_slice(&out.f);
                (*rho, *vel, *force) = (out.rho, out.u, out.force);
            });
        self.f = next;
    }
}

/// Smooth, non-uniform, deterministic start so every link carries distinct values.
fn swirl(grid: &Grid) -> impl Fn(usize) -> (f64, [f64; 3]) + Copy + '_ {
    move |cell| {
        let (i, j, k) = grid.coords(cell);
        let (x, y, z) = (i as f64, j as f64, k as f64);
        (1.0 + 0.01 * (0.7 * x + 0.3 * y).sin(), [0.04 + 0.01 * (0.5 * y).cos(), 0.01 * (0.4 * z).sin(), 0.01 * (0.6 * x).cos()])
    }
}

fn assert_equal<T: Real>(reference: &Reference<T>, aa: &CpuSolver<T>, steps: u64, what: &str) {
    assert_eq!(aa.steps_done(), steps);
    let same = |a: &[T], b: &[T]| a.iter().zip(b).all(|(x, y)| x.to_f64().to_bits() == y.to_f64().to_bits());
    let flat = |v: &[[T; 3]]| v.iter().flatten().copied().collect::<Vec<T>>();
    assert!(same(&reference.rho, aa.rho()), "{what}: density differs after {steps} steps");
    assert!(same(&flat(&reference.vel), &flat(aa.vel())), "{what}: velocity differs after {steps} steps");
    assert!(same(&flat(&reference.force), &flat(aa.force())), "{what}: force differs after {steps} steps");
}

fn compare<T: Real>(domain: &Domain, params: Params<T>, initial: impl Fn(usize) -> (T, [T; 3]) + Copy, steps: u64, what: &str) {
    let mut reference = Reference::new(domain.clone(), params, initial);
    let mut aa = CpuSolver::new(domain.clone(), params, initial);
    assert_equal(&reference, &aa, 0, what);
    for n in 1..=steps {
        reference.step();
        aa.step().unwrap();
        assert_equal(&reference, &aa, n, what);
    }
}

fn params(smagorinsky: f64) -> Params<f64> {
    Params { tau: 0.62, smagorinsky, u_in: [0.05, 0.0, 0.01], u_wall: [0.03, 0.01, 0.0], body_force: [1e-5, 0.0, 2e-6] }
}

fn grid() -> Grid {
    Grid::covering([0.0; 3], [12.0, 8.0, 8.0], 1.0)
}

fn body_block(domain: &mut Domain, flag: u8) {
    let grid = domain.grid.clone();
    for (i, j, k) in [(5, 3, 3), (6, 3, 3), (5, 4, 3), (6, 4, 4)] {
        let cell = grid.index(i, j, k);
        domain.flags[cell] = flag;
        domain.body[cell] = 0;
    }
    domain.bodies = 1;
}

#[test]
fn bounce_back_on_a_body_and_walls_matches_over_odd_and_even_steps() {
    let grid = grid();
    let mut domain = Domain::new(grid.clone(), [true, true, false]);
    domain.set_face(2, false, SOLID);
    domain.set_face(2, true, SOLID);
    body_block(&mut domain, SOLID);
    compare(&domain, params(0.0), swirl(&grid), 9, "bounce-back");
    compare(&domain, params(0.1), swirl(&grid), 6, "bounce-back + LES");
}

#[test]
fn moving_walls_with_and_without_a_body_match() {
    let grid = grid();
    let mut domain = Domain::new(grid.clone(), [true, true, false]);
    domain.set_face(2, false, MOVING_WALL);
    domain.set_face(2, true, SOLID);
    body_block(&mut domain, MOVING_WALL);
    compare(&domain, params(0.0), swirl(&grid), 9, "moving wall");
}

#[test]
fn inlet_and_outlet_faces_match() {
    let grid = grid();
    let mut domain = Domain::new(grid.clone(), [false, true, true]);
    domain.set_face(0, false, INLET);
    domain.set_face(0, true, OUTLET);
    compare(&domain, params(0.1), swirl(&grid), 10, "inlet / outlet");
}

#[test]
fn slip_walls_edges_and_corners_with_inlet_and_outlet_match() {
    let grid = grid();
    let mut domain = Domain::new(grid.clone(), [false; 3]);
    domain.set_face(0, false, INLET);
    domain.set_face(0, true, OUTLET);
    domain.set_face(1, false, SLIP_Y);
    domain.set_face(1, true, SLIP_Y);
    domain.set_face(2, false, SLIP_Z);
    domain.set_face(2, true, SLIP_Z);
    body_block(&mut domain, SOLID);
    compare(&domain, params(0.1), swirl(&grid), 11, "slip + inlet / outlet + body");

    let mut mixed = Domain::new(grid.clone(), [false, false, true]);
    for (axis, flag) in [(0, SLIP_X), (1, SLIP_Y)] {
        mixed.set_face(axis, false, flag);
        mixed.set_face(axis, true, flag);
    }
    compare(&mixed, params(0.0), swirl(&grid), 8, "slip edges");
}

#[test]
fn the_f32_twin_matches_its_reference_bit_for_bit() {
    let grid = grid();
    let mut domain = Domain::new(grid.clone(), [false, true, false]);
    domain.set_face(0, false, INLET);
    domain.set_face(0, true, OUTLET);
    domain.set_face(2, false, SLIP_Z);
    domain.set_face(2, true, SOLID);
    body_block(&mut domain, SOLID);
    let initial = |cell: usize| {
        let (rho, u) = swirl(&grid)(cell);
        (rho as f32, [u[0] as f32, u[1] as f32, u[2] as f32])
    };
    compare(&domain, params(0.1).cast::<f32>(), initial, 7, "f32");
}

#[test]
fn any_thread_count_gives_the_same_bits() {
    let grid = Grid::covering([0.0; 3], [40.0, 16.0, 16.0], 1.0);
    let mut domain = Domain::new(grid.clone(), [false, true, false]);
    domain.set_face(0, false, INLET);
    domain.set_face(0, true, OUTLET);
    domain.set_face(2, false, SLIP_Z);
    domain.set_face(2, true, SOLID);
    body_block(&mut domain, SOLID);
    let run = |threads: usize| {
        rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap().install(|| {
            let mut solver = CpuSolver::new(domain.clone(), params(0.1), swirl(&grid));
            solver.run(25).unwrap();
            (solver.rho().to_vec(), solver.vel().to_vec(), solver.force().to_vec())
        })
    };
    let one = run(1);
    assert_eq!(one, run(3));
    assert_eq!(one, run(8));
}

#[test]
fn an_unstable_run_reports_the_failing_cell() {
    let grid = grid();
    let domain = Domain::new(grid.clone(), [true; 3]);
    let poisoned = grid.index(3, 2, 2);
    let mut solver = CpuSolver::new(domain, params(0.0), |cell| (if cell == poisoned { f64::NAN } else { 1.0 }, [0.0; 3]));
    let message = solver.run(3).expect_err("a NaN density is an unstable run");
    assert!(message.contains("non-finite or non-positive density"), "{message}");
}

#[test]
fn the_population_memory_is_one_copy() {
    assert_eq!(bytes_per_cell::<f64>(), 247);
    assert_eq!(bytes_per_cell::<f32>(), 127);
}

/// `cargo test -p llull-flow-lbm --release --test aa -- --ignored --nocapture`: step time of the two storages on a 96x48x48 sphere-like case.
#[test]
#[ignore = "timing report, run in release"]
fn step_time_of_the_in_place_storage_against_the_double_buffer() {
    let grid = Grid::covering([0.0; 3], [96.0, 48.0, 48.0], 1.0);
    let mut domain = Domain::new(grid.clone(), [false, true, true]);
    domain.set_face(0, false, INLET);
    domain.set_face(0, true, OUTLET);
    body_block(&mut domain, SOLID);
    let steps = 40u32;
    let mut reference = Reference::new(domain.clone(), params(0.1), swirl(&grid));
    let mut aa = CpuSolver::new(domain, params(0.1), swirl(&grid));
    let start = std::time::Instant::now();
    (0..steps).for_each(|_| reference.step());
    let double = start.elapsed().as_secs_f64() / f64::from(steps);
    let start = std::time::Instant::now();
    aa.run(u64::from(steps)).unwrap();
    let single = start.elapsed().as_secs_f64() / f64::from(steps);
    eprintln!(
        "{} cells: double-buffer (parallel reference) {:.1} ms / step, AA (parallel) {:.1} ms / step",
        grid.cells(),
        double * 1e3,
        single * 1e3
    );
}
