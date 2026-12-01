//! U3: the smoothed-aggregation AMG preconditioner of the mesh PCG against Jacobi (correctness, determinism, fallback), and the benchmark
//! tables of UNSTRUCTURED_SPEC §13 (`LLULL_BENCH=1 cargo test --release -p llull-topopt --test unstructured_amg bench -- --nocapture`).

mod support;

use llull_topopt::discretization::Discretization;
use llull_topopt::filter::FilterKind;
use llull_topopt::simp::{Optimizer, Outcome, Settings, Start};
use llull_topopt::unstructured::amg::pattern::FinePattern;
use llull_topopt::unstructured::amg::{Amg, AmgSettings};
use llull_topopt::unstructured::operator::{Jacobi, MeshOperator, Preconditioner};
use llull_topopt::unstructured::simp::optimise;
use llull_topopt::unstructured::{AmgReuse, ElementType, MeshDiscretization, MeshProblem, PreconditionerKind};
use serde_json::{json, Value};
use std::time::Instant;
use support::{face_cantilever, folder, write_job, TetMesh};

fn operator(problem: &MeshProblem) -> MeshOperator {
    MeshOperator::new(problem.element_type, &problem.nodes, problem.connectivity.clone(), problem.nu, &problem.fixed).unwrap()
}

/// SIMP-like stiffness: solid blobs (1) in a grey field (0.05 .. 0.15) at `p = 3`, `1e-9` floor.
fn simp_scales(problem: &MeshProblem) -> Vec<f64> {
    let npe = problem.element_type.nodes();
    problem
        .connectivity
        .chunks(npe)
        .enumerate()
        .map(|(e, conn)| {
            let c = conn[..4]
                .iter()
                .map(|&n| problem.nodes[n as usize])
                .fold([0.0; 3], |a, p| [a[0] + p[0] / 4.0, a[1] + p[1] / 4.0, a[2] + p[2] / 4.0]);
            let x: f64 = if (c[0] * 0.9 + c[1] * 1.3 + c[2] * 0.7).sin() > 0.2 { 1.0 } else { 0.05 + 0.1 * ((e % 7) as f64) / 7.0 };
            1e-9 + x.powi(3)
        })
        .collect()
}

/// The MBB layout of the loop tests: rollers (one component fixed on a face or an edge) instead of a clamp.
fn rollers(cells: [usize; 3], kind: ElementType) -> MeshProblem {
    let mut mesh = TetMesh::structured(cells, [1.0; 3]);
    if kind == ElementType::C3D10 {
        mesh = mesh.into_c3d10();
    }
    let length = cells[0] as f64;
    let mut fixed = mesh.fixed_where(|p| p[0] < 1e-9, [true, false, false]);
    for (n, p) in mesh.nodes.iter().enumerate() {
        if (p[0] - length).abs() < 1e-9 && p[1].abs() < 1e-9 {
            fixed[3 * n + 1] = true;
        }
        if p[2].abs() < 1e-9 {
            fixed[3 * n + 2] = true;
        }
    }
    let mut forces = vec![0.0; 3 * mesh.nodes.len()];
    let top = cells[1] as f64;
    let loaded: Vec<usize> = (0..mesh.nodes.len()).filter(|&n| mesh.nodes[n][0] < 1e-9 && (mesh.nodes[n][1] - top).abs() < 1e-9).collect();
    for &n in &loaded {
        forces[3 * n + 1] = -1.0 / loaded.len() as f64;
    }
    let mut problem = face_cantilever(cells, 1.0, kind, 0.5);
    problem.nodes = mesh.nodes.clone();
    problem.connectivity = mesh.connectivity.clone();
    problem.fixed = fixed;
    problem.load_cases[0].forces = forces;
    problem
}

fn solve_both(problem: &MeshProblem, scales: Vec<f64>) -> (usize, usize, f64) {
    let mut op = operator(problem);
    op.set_scale(scales);
    let forces = &problem.load_cases[0].forces;
    let (mut a, mut b) = (vec![0.0; forces.len()], vec![0.0; forces.len()]);
    let jacobi = op.solve_with(&Jacobi::new(&op), forces, &mut a, 1e-10, 50_000).unwrap();
    let pattern = FinePattern::new(&op, &problem.nodes).unwrap();
    let amg = Amg::new(&op, &pattern, AmgSettings::default()).unwrap();
    let iterations = op.solve_with(&amg, forces, &mut b, 1e-10, 500).unwrap();
    let scale = a.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let worst = a.iter().zip(&b).map(|(x, y)| (x - y).abs()).fold(0.0, f64::max) / scale;
    (jacobi, iterations, worst)
}

/// Same displacements as Jacobi PCG (to the solve tolerance) in a fraction of the iterations, on a clamp and on roller supports, uniform
/// and with a SIMP-like stiffness contrast.
#[test]
fn amg_pcg_solves_the_same_system_in_far_fewer_iterations() {
    for kind in [ElementType::C3D4, ElementType::C3D10] {
        let cells = if kind == ElementType::C3D4 { [12, 4, 3] } else { [8, 3, 2] };
        for (label, problem) in [("clamp", face_cantilever(cells, 1.0, kind, 0.5)), ("rollers", rollers(cells, kind))] {
            for contrast in [false, true] {
                let scales = if contrast { simp_scales(&problem) } else { vec![1.0; problem.elements()] };
                let (jacobi, amg, worst) = solve_both(&problem, scales);
                println!("U3 {kind:?} {label} contrast {contrast}: jacobi {jacobi} it, amg {amg} it, displacement difference {worst:.1e}");
                assert!(worst < 1e-6, "{kind:?} {label}: {worst:e}");
                assert!(amg * 4 < jacobi, "{kind:?} {label} contrast {contrast}: amg {amg} against jacobi {jacobi}");
            }
        }
    }
}

/// `M⁻¹` is symmetric positive definite (CG needs it) and a plain linear map.
#[test]
fn the_v_cycle_is_a_symmetric_positive_definite_operator() {
    for kind in [ElementType::C3D4, ElementType::C3D10] {
        let problem = rollers([10, 4, 3], kind);
        let mut op = operator(&problem);
        op.set_scale(simp_scales(&problem));
        let amg = Amg::new(&op, &FinePattern::new(&op, &problem.nodes).unwrap(), AmgSettings { coarse_dofs: 30, ..AmgSettings::default() })
            .unwrap();
        assert!(amg.level_sizes().len() >= 2, "{:?}", amg.level_sizes());
        let n = problem.nodes.len() * 3;
        let vector = |seed: usize| -> Vec<f64> {
            (0..n).map(|i| if op.free()[i] { (((i * 31 + seed * 17) % 29) as f64 - 14.0) / 7.0 } else { 0.0 }).collect()
        };
        let (x, y) = (vector(1), vector(2));
        let (mut mx, mut my) = (vec![0.0; n], vec![0.0; n]);
        amg.apply(&x, &mut mx);
        amg.apply(&y, &mut my);
        let dot = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f64>();
        let (xmy, ymx) = (dot(&x, &my), dot(&y, &mx));
        assert!((xmy - ymx).abs() <= 1e-9 * xmy.abs().max(ymx.abs()), "{kind:?}: {xmy} against {ymx}");
        assert!(dot(&x, &mx) > 0.0 && dot(&y, &my) > 0.0);
        assert!(mx.iter().zip(op.free()).all(|(v, &f)| f || *v == 0.0), "fixed DOFs must stay zero");
    }
}

/// The hierarchy and the PCG on it are bit-identical for any rayon thread count.
#[test]
fn the_amg_solve_is_bit_identical_for_any_thread_count() {
    let problem = rollers([16, 6, 4], ElementType::C3D10);
    let run = |threads: usize| {
        rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap().install(|| {
            let mut op = operator(&problem);
            op.set_scale(simp_scales(&problem));
            let amg =
                Amg::new(&op, &FinePattern::new(&op, &problem.nodes).unwrap(), AmgSettings { coarse_dofs: 80, ..AmgSettings::default() })
                    .unwrap();
            let mut u = vec![0.0; problem.nodes.len() * 3];
            let iterations = op.solve_with(&amg, &problem.load_cases[0].forces, &mut u, 1e-10, 500).unwrap();
            (iterations, u.iter().map(|v| v.to_bits()).collect::<Vec<u64>>(), amg.level_sizes())
        })
    };
    let one = run(1);
    for threads in [3, 4] {
        assert_eq!(one, run(threads), "{threads} threads");
    }
}

/// Elements with no free DOF (every node clamped) and a node no element uses do not break the pattern or the hierarchy.
#[test]
fn unattached_nodes_and_fully_fixed_regions_are_handled() {
    let mut problem = face_cantilever([6, 2, 2], 1.0, ElementType::C3D4, 0.5);
    problem.nodes.push([100.0, 100.0, 100.0]);
    problem.fixed.extend([false; 3]);
    for case in &mut problem.load_cases {
        case.forces.extend([0.0; 3]);
    }
    let (jacobi, amg, worst) = solve_both(&problem, vec![1.0; problem.elements()]);
    assert!(worst < 1e-6 && amg < jacobi, "{worst:e} {amg} {jacobi}");
}

fn amg_disc(problem: &MeshProblem, tolerance: f64, cap: usize) -> MeshDiscretization<'_> {
    MeshDiscretization::new(problem, 1.5, Vec::new(), tolerance, cap).unwrap().with_preconditioner(PreconditionerKind::Amg)
}

fn scales_of(x: &[f64]) -> Vec<f64> {
    x.iter().map(|x| 1e-9 + x.powi(3)).collect()
}

/// A setup that cannot coarsen enough falls back to Jacobi with a `solver-fallback` warning and the same answer.
#[test]
fn a_failed_amg_setup_falls_back_to_jacobi() {
    let problem = face_cantilever([14, 5, 5], 1.0, ElementType::C3D4, 0.5);
    let x = vec![0.5; problem.elements()];
    let stalled = AmgSettings { max_levels: 1, coarse_dofs: 10, ..AmgSettings::default() };
    let mut disc = amg_disc(&problem, 1e-10, 50_000).with_amg_settings(stalled);
    let fell_back = disc.analyse(&scales_of(&x), &x).unwrap();
    let warnings = disc.warnings();
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(warnings[0].starts_with("solver-fallback: ") && warnings[0].contains("AMG setup failed"), "{warnings:?}");
    let mut plain = MeshDiscretization::new(&problem, 1.5, Vec::new(), 1e-10, 50_000).unwrap();
    assert_eq!(plain.analyse(&scales_of(&x), &x).unwrap().compliance.to_bits(), fell_back.compliance.to_bits());
}

/// An AMG solve that does not converge is reported before the Jacobi retry (which then fails the same way on a too-small iteration cap).
#[test]
fn a_failed_amg_solve_is_reported() {
    let problem = face_cantilever([14, 5, 5], 1.0, ElementType::C3D4, 0.5);
    let x = vec![0.5; problem.elements()];
    let mut disc = amg_disc(&problem, 1e-12, 2);
    let error = disc.analyse(&scales_of(&x), &x).err().unwrap();
    assert_eq!(error.code, "TOP_SOLVER_FAILED");
    assert!(disc.warnings().iter().any(|w| w.contains("AMG PCG failed")), "{:?}", disc.warnings());
}

fn job(preconditioner: Option<&str>, solver: Option<&str>) -> Value {
    let problem = face_cantilever([6, 2, 2], 1.0, ElementType::C3D10, 0.5);
    let dir = folder("amg-job");
    let mut spec =
        write_job(&dir, &problem, json!({ "maxIterations": 6, "changeTol": 0.0, "filter": { "kind": "sensitivity", "radius": 1.2 } }));
    if let Some(name) = preconditioner {
        spec["preconditioner"] = json!(name);
    }
    if let Some(name) = solver {
        spec["settings"]["solver"] = json!(name);
    }
    std::fs::write(dir.join("job.json"), spec.to_string()).unwrap();
    llull_topopt::job::run(&dir, &mut Vec::new()).unwrap();
    serde_json::from_slice(&std::fs::read(dir.join("result.json")).unwrap()).unwrap()
}

/// `preconditioner` picks AMG or Jacobi (default AMG; `settings.solver: jacobi` keeps Jacobi), and both give the same design.
#[test]
fn the_job_selects_the_preconditioner() {
    let default = job(None, None);
    let jacobi = job(Some("jacobi"), None);
    let amg = job(Some("amg"), None);
    let legacy = job(None, Some("jacobi"));
    assert_eq!(default["solver"]["kind"], "multigrid");
    assert_eq!(amg["solver"]["kind"], "multigrid");
    assert_eq!(jacobi["solver"]["kind"], "jacobi");
    assert_eq!(legacy["solver"]["kind"], "jacobi");
    assert_eq!(default["xPhysSha256"], amg["xPhysSha256"]);
    let (a, j) = (amg["compliance"].as_f64().unwrap(), jacobi["compliance"].as_f64().unwrap());
    assert!((a / j - 1.0).abs() < 1e-6, "{a} against {j}");
    assert!(amg["solver"]["pcgIterations"].as_u64().unwrap() < jacobi["solver"]["pcgIterations"].as_u64().unwrap());
    assert_eq!(amg["warnings"].as_array().unwrap().iter().filter(|w| w["code"] == "TOP_SOLVER_FALLBACK").count(), 0);
}

#[test]
fn an_unknown_preconditioner_is_refused() {
    let problem = face_cantilever([3, 2, 2], 1.0, ElementType::C3D4, 0.5);
    let dir = folder("amg-bad");
    let mut spec = write_job(&dir, &problem, json!({ "maxIterations": 2 }));
    spec["preconditioner"] = json!("ilu");
    std::fs::write(dir.join("job.json"), spec.to_string()).unwrap();
    let error = llull_topopt::job::run(&dir, &mut Vec::new()).err().unwrap();
    assert_eq!(error.code, "NATIVE_JOB_INPUT");
    assert!(error.message.contains("preconditioner") || error.message.contains("ilu"), "{}", error.message);
}

// ---- U5: the hierarchy kept between the analyses of a run (UNSTRUCTURED_SPEC §15.3) ----

fn loop_settings(iterations: usize) -> Settings {
    Settings {
        filter: FilterKind::Sensitivity,
        radius: 1.5,
        max_iterations: iterations,
        optimizer: Optimizer::Oc,
        change_tol: 0.0,
        ..Settings::default()
    }
}

/// Runs the OC loop with the given reuse policy; returns the outcome and the (full builds, refreshes) of the AMG.
fn reuse_run(problem: &MeshProblem, settings: &Settings, reuse: AmgReuse) -> (Outcome, (usize, usize), f64) {
    let mut disc = MeshDiscretization::new(problem, settings.radius, Vec::new(), settings.pcg_tolerance, settings.pcg_max_iterations)
        .unwrap()
        .with_preconditioner(PreconditionerKind::Amg)
        .with_amg_reuse(reuse);
    let outcome =
        optimise(&mut disc, settings, (problem.e0, problem.volume_fraction, problem.objective), Start::default(), &mut |_| {}).unwrap();
    let (full, refreshed, _) = disc.amg_builds();
    let builds = (full, refreshed);
    (outcome, builds, disc.amg_setup_seconds())
}

/// The loop with the kept hierarchy lands on the compliance of the loop that rebuilds it every analysis (7 digits), with one full build and
/// a refresh per later analysis; the staleness factor 0 forces a full build every time.
#[test]
fn a_kept_hierarchy_gives_the_same_loop_as_a_rebuilt_one() {
    for kind in [ElementType::C3D4, ElementType::C3D10] {
        let cells = if kind == ElementType::C3D4 { [12, 4, 2] } else { [6, 2, 2] };
        let problem = face_cantilever(cells, 1.0, kind, 0.4);
        let settings = loop_settings(10);
        let off = AmgReuse { enabled: false, stale_factor: 2.0 };
        let (rebuilt, (builds, refreshes), _) = reuse_run(&problem, &settings, off);
        assert_eq!((builds, refreshes), (11, 0), "{kind:?}: one build per analysis (10 iterations and the final one)");
        let (kept, (builds, refreshes), _) = reuse_run(&problem, &settings, AmgReuse { enabled: true, stale_factor: f64::INFINITY });
        assert_eq!((builds, refreshes), (1, 10), "{kind:?}");
        assert!(
            (kept.compliance - rebuilt.compliance).abs() <= 1e-7 * rebuilt.compliance,
            "{kind:?}: {} {}",
            kept.compliance,
            rebuilt.compliance
        );
        for (a, b) in kept.history.iter().zip(&rebuilt.history) {
            assert!((a.compliance - b.compliance).abs() <= 1e-7 * b.compliance, "{kind:?} it {}: {} {}", a.it, a.compliance, b.compliance);
        }
        let max_x = kept.x.iter().zip(&rebuilt.x).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
        assert!(max_x < 1e-6, "{kind:?}: design difference {max_x:e}");
        let (_, (builds, refreshes), _) = reuse_run(&problem, &settings, AmgReuse { enabled: true, stale_factor: 0.0 });
        assert_eq!(
            (builds, refreshes),
            (6, 5),
            "{kind:?}: a staleness factor of 0 makes every refreshed analysis stale, so builds and refreshes alternate"
        );
    }
}

/// The default policy keeps the hierarchy while the iteration count stays within twice its best, and the whole run is bit-identical for any
/// thread count.
#[test]
fn the_default_reuse_policy_is_deterministic_and_mostly_refreshes() {
    let problem = face_cantilever([12, 4, 2], 1.0, ElementType::C3D4, 0.4);
    let settings = loop_settings(12);
    let signature = |threads: usize| {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
        let (outcome, builds, _) = pool.install(|| reuse_run(&problem, &settings, AmgReuse::default()));
        (outcome.x.iter().map(|v| v.to_bits()).collect::<Vec<_>>(), outcome.compliance.to_bits(), outcome.pcg_iterations, builds)
    };
    let reference = signature(1);
    assert_eq!(signature(4), reference);
    assert!(reference.3 .1 >= reference.3 .0, "builds {:?}", reference.3);
}

/// A refresh of an unchanged matrix reproduces the build bit for bit; after the stiffness changed it is a valid preconditioner of the new
/// matrix (the same displacements as Jacobi) that costs more iterations than a fresh build only by a bounded factor.
#[test]
fn a_refreshed_hierarchy_preconditions_the_new_matrix() {
    let problem = face_cantilever([12, 4, 3], 1.0, ElementType::C3D4, 0.5);
    let mut op = operator(&problem);
    let pattern = FinePattern::new(&op, &problem.nodes).unwrap();
    op.set_scale(simp_scales(&problem));
    let mut kept = Amg::new(&op, &pattern, AmgSettings::default()).unwrap();
    let forces = &problem.load_cases[0].forces;
    let solve = |op: &MeshOperator, amg: &Amg| {
        let mut u = vec![0.0; forces.len()];
        let it = op.solve_with(amg, forces, &mut u, 1e-10, 500).unwrap();
        (it, u)
    };
    let (it_first, u_first) = solve(&op, &kept);
    kept.refresh(&op, &pattern).unwrap();
    let (it_again, u_again) = solve(&op, &kept);
    assert_eq!(it_first, it_again);
    assert_eq!(u_first.iter().map(|v| v.to_bits()).collect::<Vec<_>>(), u_again.iter().map(|v| v.to_bits()).collect::<Vec<_>>());
    // another stiffness field: the same hierarchy shape, refreshed against built from scratch
    let other: Vec<f64> = simp_scales(&problem).iter().enumerate().map(|(e, s)| if e % 5 == 0 { 1e-9 + 0.7 } else { *s }).collect();
    op.set_scale(other);
    kept.refresh(&op, &pattern).unwrap();
    let fresh = Amg::new(&op, &pattern, AmgSettings::default()).unwrap();
    assert_eq!(kept.level_sizes(), fresh.level_sizes());
    let (it_kept, u_kept) = solve(&op, &kept);
    let (it_fresh, u_fresh) = solve(&op, &fresh);
    let scale = u_fresh.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let worst = u_kept.iter().zip(&u_fresh).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max) / scale;
    assert!(worst < 1e-6, "{worst:e}");
    assert!(it_kept <= 3 * it_fresh, "kept {it_kept} against fresh {it_fresh}");
}

/// A failed non-finite refresh is reported as an error, never a panic.
#[test]
fn a_refresh_over_a_non_finite_stiffness_is_an_error() {
    let problem = face_cantilever([8, 3, 2], 1.0, ElementType::C3D4, 0.5);
    let mut op = operator(&problem);
    op.set_scale(vec![1.0; problem.elements()]);
    let pattern = FinePattern::new(&op, &problem.nodes).unwrap();
    let mut amg = Amg::new(&op, &pattern, AmgSettings::default()).unwrap();
    let mut scales = vec![1.0; problem.elements()];
    scales[3] = f64::NAN;
    op.set_scale(scales);
    assert!(amg.refresh(&op, &pattern).is_err());
}

// ---- benchmark tables (UNSTRUCTURED_SPEC §13); skipped unless LLULL_BENCH is set ----

fn bench_enabled() -> bool {
    std::env::var("LLULL_BENCH").is_ok()
}

fn peak_rss_mib() -> usize {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| s.lines().find(|l| l.starts_with("VmHWM:")).and_then(|l| l.split_whitespace().nth(1)?.parse::<usize>().ok()))
        .map_or(0, |kib| kib / 1024)
}

/// One cold solve, Jacobi against AMG, on the SIMP-like contrast field.
fn solve_row(label: &str, problem: &MeshProblem) {
    let mut op = operator(problem);
    op.set_scale(simp_scales(problem));
    let forces = &problem.load_cases[0].forces;
    let mut u = vec![0.0; forces.len()];
    let t = Instant::now();
    let jacobi = op.solve_with(&Jacobi::new(&op), forces, &mut u, 1e-8, 50_000).ok();
    let jacobi_time = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let pattern = FinePattern::new(&op, &problem.nodes).unwrap();
    let amg = Amg::new(&op, &pattern, AmgSettings::default()).unwrap();
    let setup_time = t.elapsed().as_secs_f64();
    let mut v = vec![0.0; forces.len()];
    let t = Instant::now();
    let iterations = op.solve_with(&amg, forces, &mut v, 1e-8, 2_000).ok();
    println!(
        "SOLVE {label}: dofs {} | jacobi {jacobi:?} it {jacobi_time:.2}s | amg {iterations:?} it, setup {setup_time:.2}s solve {:.2}s, levels {:?}",
        forces.len(),
        t.elapsed().as_secs_f64(),
        amg.level_sizes()
    );
}

#[test]
fn bench_solve_table() {
    if !bench_enabled() {
        return;
    }
    for (kind, cells) in
        [(ElementType::C3D4, [[12, 4, 4], [24, 8, 8], [36, 12, 12]]), (ElementType::C3D10, [[8, 3, 3], [16, 6, 6], [24, 8, 8]])]
    {
        for cells in cells {
            solve_row(&format!("{kind:?} {cells:?}"), &face_cantilever(cells, 1.0, kind, 0.5));
        }
    }
}

/// An OC loop of `iterations` on the cantilever: wall time, PCG iterations and the AMG setup share, per preconditioner.
fn loop_row(kind: ElementType, cells: [usize; 3], iterations: usize, preconditioners: &[PreconditionerKind]) {
    let problem = face_cantilever(cells, 1.0, kind, 0.4);
    let settings = Settings {
        filter: FilterKind::Sensitivity,
        radius: 1.5,
        max_iterations: iterations,
        optimizer: Optimizer::Oc,
        change_tol: 0.0,
        ..Settings::default()
    };
    for &preconditioner in preconditioners {
        let mut disc = MeshDiscretization::new(&problem, settings.radius, Vec::new(), settings.pcg_tolerance, settings.pcg_max_iterations)
            .unwrap()
            .with_preconditioner(preconditioner);
        let t = Instant::now();
        let outcome =
            optimise(&mut disc, &settings, (problem.e0, problem.volume_fraction, problem.objective), Start::default(), &mut |_| {})
                .unwrap();
        println!(
            "LOOP {kind:?} {cells:?} dofs {} {preconditioner:?}: {iterations} it, pcg {} it, {:.2}s (amg setup {:.2}s), c {:.6e}, warnings {:?}",
            3 * problem.nodes.len(),
            outcome.pcg_iterations,
            t.elapsed().as_secs_f64(),
            disc.amg_setup_seconds(),
            outcome.compliance,
            outcome.warnings
        );
    }
}

/// The setup share of a loop with the hierarchy rebuilt every analysis against kept (U5): `LLULL_BENCH=1`.
#[test]
fn bench_reuse_table() {
    if !bench_enabled() {
        return;
    }
    // AMG_ITS=80: long loops on small meshes (does the staleness test fire, how far does a kept hierarchy drift)
    let plans = match std::env::var("AMG_ITS").ok().and_then(|v| v.parse::<usize>().ok()) {
        Some(its) => vec![(ElementType::C3D4, [24, 8, 2], its), (ElementType::C3D10, [12, 4, 2], its)],
        None => vec![(ElementType::C3D10, [24, 8, 2], 12), (ElementType::C3D10, [36, 12, 3], 12), (ElementType::C3D4, [48, 16, 4], 12)],
    };
    for (kind, cells, iterations) in plans {
        let problem = face_cantilever(cells, 1.0, kind, 0.4);
        let settings = loop_settings(iterations);
        for (label, reuse) in [
            ("rebuilt", AmgReuse { enabled: false, stale_factor: 2.0 }),
            ("kept (factor 1.25)", AmgReuse { enabled: true, stale_factor: 1.25 }),
            ("kept (factor 1.5)", AmgReuse { enabled: true, stale_factor: 1.5 }),
            ("kept (factor 2)", AmgReuse::default()),
            ("kept (never stale)", AmgReuse { enabled: true, stale_factor: f64::INFINITY }),
        ] {
            let t = Instant::now();
            let (outcome, (builds, refreshes), setup) = reuse_run(&problem, &settings, reuse);
            println!(
                "REUSE {kind:?} {cells:?} dofs {} {label}: pcg {} it, {:.2}s total, setup {setup:.2}s, builds {builds} refreshes {refreshes}, c {:.9e}",
                3 * problem.nodes.len(),
                outcome.pcg_iterations,
                t.elapsed().as_secs_f64(),
                outcome.compliance
            );
        }
    }
}

#[test]
fn bench_loop_table() {
    if !bench_enabled() {
        return;
    }
    let both = [PreconditionerKind::Jacobi, PreconditionerKind::Amg];
    for cells in [[24, 8, 2], [48, 16, 4]] {
        loop_row(ElementType::C3D4, cells, 12, &both);
    }
    loop_row(ElementType::C3D10, [12, 4, 2], 12, &both);
    loop_row(ElementType::C3D10, [24, 8, 2], 12, &both);
}

/// `LLULL_BENCH=1 AMG_CELLS=60,20,5 AMG_ITS=2`: time per iteration and peak memory of a C3D10 run (the DOF cap measurement).
#[test]
fn bench_cap_probe() {
    let (true, Ok(cells)) = (bench_enabled(), std::env::var("AMG_CELLS")) else { return };
    let cells: Vec<usize> = cells.split(',').map(|v| v.parse().unwrap()).collect();
    let iterations = std::env::var("AMG_ITS").ok().and_then(|v| v.parse().ok()).unwrap_or(2);
    loop_row(ElementType::C3D10, [cells[0], cells[1], cells[2]], iterations, &[PreconditionerKind::Amg]);
    println!("PEAK RSS {} MiB", peak_rss_mib());
}
