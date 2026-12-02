//! Mixed-precision AMG (UNSTRUCTURED_SPEC §18): coarse operators and prolongators stored in f32, accumulated in f64.
//! The benchmark table runs only with `LLULL_BENCH=1`.

mod support;

use llull_topopt::filter::FilterKind;
use llull_topopt::simp::{Optimizer, Outcome, Settings, Start};
use llull_topopt::unstructured::amg::pattern::FinePattern;
use llull_topopt::unstructured::amg::{Amg, AmgPrecision, AmgSettings};
use llull_topopt::unstructured::operator::{MeshOperator, Preconditioner};
use llull_topopt::unstructured::simp::optimise;
use llull_topopt::unstructured::{ElementType, MeshDiscretization, MeshProblem, PreconditionerKind};
use serde_json::{json, Value};
use std::time::Instant;
use support::{face_cantilever, folder, write_job};

const MIXED: AmgSettings = AmgSettings { precision: AmgPrecision::Mixed, ..AmgSettings::DEFAULT };

fn operator(problem: &MeshProblem) -> MeshOperator {
    MeshOperator::new(problem.element_type, &problem.nodes, problem.connectivity.clone(), problem.nu, &problem.fixed).unwrap()
}

/// SIMP-like stiffness: solid blobs in a grey field at `p = 3`, `1e-9` floor.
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

fn solve(problem: &MeshProblem, settings: AmgSettings) -> (usize, Vec<f64>, Amg) {
    let mut op = operator(problem);
    op.set_scale(simp_scales(problem));
    let pattern = FinePattern::new(&op, &problem.nodes).unwrap();
    let amg = Amg::new(&op, &pattern, settings).unwrap();
    let mut u = vec![0.0; problem.nodes.len() * 3];
    let iterations = op.solve_with(&amg, &problem.load_cases[0].forces, &mut u, 1e-10, 500).unwrap();
    (iterations, u, amg)
}

fn relative_difference(a: &[f64], b: &[f64]) -> f64 {
    let scale = a.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    a.iter().zip(b).map(|(x, y)| (x - y).abs()).fold(0.0, f64::max) / scale
}

/// The same displacements as the f64 hierarchy to the PCG tolerance, within a few percent of its iterations.
#[test]
fn a_mixed_hierarchy_solves_to_the_same_displacements() {
    for (kind, cells) in [(ElementType::C3D4, [16, 6, 4]), (ElementType::C3D10, [10, 4, 3])] {
        let problem = face_cantilever(cells, 1.0, kind, 0.5);
        let small = AmgSettings { coarse_dofs: 80, precision: AmgPrecision::F64, ..AmgSettings::default() };
        let (it64, u64s, _) = solve(&problem, small);
        let (it32, u32s, amg) = solve(&problem, AmgSettings { precision: AmgPrecision::Mixed, ..small });
        assert!(amg.level_sizes().len() >= 2, "{:?}", amg.level_sizes());
        assert!(relative_difference(&u64s, &u32s) < 1e-7, "{kind:?}: {:e}", relative_difference(&u64s, &u32s));
        assert!(it32 <= it64 + (it64 / 10).max(1), "{kind:?}: mixed {it32} against f64 {it64}");
    }
}

/// `M⁻¹` stays a symmetric positive definite linear map in mixed storage.
#[test]
fn the_mixed_v_cycle_is_a_symmetric_positive_definite_operator() {
    let problem = face_cantilever([10, 4, 3], 1.0, ElementType::C3D10, 0.5);
    let mut op = operator(&problem);
    op.set_scale(simp_scales(&problem));
    let settings = AmgSettings { coarse_dofs: 30, ..MIXED };
    let amg = Amg::new(&op, &FinePattern::new(&op, &problem.nodes).unwrap(), settings).unwrap();
    assert!(amg.level_sizes().len() >= 3, "{:?}", amg.level_sizes());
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
    assert!((xmy - ymx).abs() <= 1e-9 * xmy.abs().max(ymx.abs()), "{xmy} against {ymx}");
    assert!(dot(&x, &mx) > 0.0 && dot(&y, &my) > 0.0);
}

/// Mixed storage is bit-identical for any thread count.
#[test]
fn the_mixed_solve_is_bit_identical_for_any_thread_count() {
    let problem = face_cantilever([14, 5, 4], 1.0, ElementType::C3D10, 0.5);
    let run = |threads: usize| {
        rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap().install(|| {
            let (iterations, u, amg) = solve(&problem, AmgSettings { coarse_dofs: 80, ..MIXED });
            (iterations, u.iter().map(|v| v.to_bits()).collect::<Vec<u64>>(), amg.level_sizes(), amg.memory_bytes())
        })
    };
    let one = run(1);
    assert_eq!(one, run(1), "repeat");
    for threads in [3, 4] {
        assert_eq!(one, run(threads), "{threads} threads");
    }
}

/// Levels >= 1 and every transfer operator count 4 bytes per value; the fine level and the diagonals stay f64.
#[test]
fn the_memory_accounting_counts_f32_levels() {
    let problem = face_cantilever([14, 5, 4], 1.0, ElementType::C3D10, 0.5);
    let small = AmgSettings { coarse_dofs: 60, precision: AmgPrecision::F64, ..AmgSettings::default() };
    let (_, _, wide) = solve(&problem, small);
    let (_, _, narrow) = solve(&problem, AmgSettings { precision: AmgPrecision::Mixed, ..small });
    let (wide_levels, narrow_levels) = (wide.level_bytes(), narrow.level_bytes());
    assert_eq!(wide_levels.len(), narrow_levels.len());
    assert!(narrow_levels.len() >= 3, "{:?}", narrow.level_sizes());
    assert_eq!(wide_levels[0].operator, narrow_levels[0].operator, "the fine matrix is f64 in both");
    for (w, n) in wide_levels.iter().zip(&narrow_levels).skip(1) {
        assert!(n.operator < w.operator && n.operator * 10 > w.operator * 6, "{} against {}", n.operator, w.operator);
        assert_eq!(w.diagonal, n.diagonal);
    }
    for (w, n) in wide_levels.iter().zip(&narrow_levels) {
        assert!(n.transfer < w.transfer, "{} against {}", n.transfer, w.transfer);
    }
    assert!(narrow.memory_bytes() < wide.memory_bytes());
    let total: usize = narrow_levels.iter().map(|l| l.operator + l.transfer + l.diagonal).sum();
    assert!(narrow.memory_bytes() > total, "the coarsest factor and the DOF map are counted");
}

/// A refresh of an unchanged matrix reproduces the mixed build bit for bit, and after the stiffness changed it preconditions the new matrix:
/// with three levels, and with the hierarchy cut at two levels (the coarsest matrix then has more than `coarse_dofs` rows, the stalled-coarsening exit).
#[test]
fn a_mixed_refresh_matches_the_build_and_preconditions_the_new_matrix() {
    let deep = AmgSettings { coarse_dofs: 30, ..MIXED };
    refresh_matches_build(deep, 3);
    refresh_matches_build(AmgSettings { max_levels: 2, ..deep }, 1);
}

fn refresh_matches_build(settings: AmgSettings, min_levels: usize) {
    let problem = face_cantilever([20, 6, 4], 1.0, ElementType::C3D4, 0.5);
    let mut op = operator(&problem);
    let pattern = FinePattern::new(&op, &problem.nodes).unwrap();
    op.set_scale(simp_scales(&problem));
    let mut kept = Amg::new(&op, &pattern, settings).unwrap();
    let sizes = kept.level_sizes();
    assert!(sizes.len() >= min_levels, "{sizes:?}");
    let forces = &problem.load_cases[0].forces;
    let run = |op: &MeshOperator, amg: &Amg| {
        let mut u = vec![0.0; forces.len()];
        let it = op.solve_with(amg, forces, &mut u, 1e-10, 500).unwrap();
        (it, u)
    };
    let (it_first, u_first) = run(&op, &kept);
    kept.refresh(&op, &pattern).unwrap();
    let (it_again, u_again) = run(&op, &kept);
    assert_eq!(it_first, it_again);
    assert_eq!(u_first.iter().map(|v| v.to_bits()).collect::<Vec<_>>(), u_again.iter().map(|v| v.to_bits()).collect::<Vec<_>>());
    let other: Vec<f64> = simp_scales(&problem).iter().enumerate().map(|(e, s)| if e % 5 == 0 { 1e-9 + 0.7 } else { *s }).collect();
    op.set_scale(other);
    kept.refresh(&op, &pattern).unwrap();
    let fresh = Amg::new(&op, &pattern, settings).unwrap();
    assert_eq!(kept.level_sizes(), sizes, "a refresh keeps the aggregates");
    let (it_kept, u_kept) = run(&op, &kept);
    let (it_fresh, u_fresh) = run(&op, &fresh);
    assert!(relative_difference(&u_fresh, &u_kept) < 1e-7);
    assert!(it_kept <= 3 * it_fresh, "kept {it_kept} against fresh {it_fresh}");
    let mut scales = vec![1.0; problem.elements()];
    scales[3] = f64::NAN;
    op.set_scale(scales);
    assert!(kept.refresh(&op, &pattern).is_err());
    let mut huge = vec![1.0; problem.elements()];
    huge[problem.elements() / 2] = 1e300;
    op.set_scale(huge);
    // values beyond f32 range overflow when rounded: reported, not carried as infinities
    assert!(Amg::new(&op, &pattern, settings).is_err());
    assert!(kept.refresh(&op, &pattern).is_err());
}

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

fn loop_run(problem: &MeshProblem, iterations: usize, precision: AmgPrecision) -> (Outcome, usize, f64) {
    let settings = loop_settings(iterations);
    let mut disc = MeshDiscretization::new(problem, settings.radius, Vec::new(), settings.pcg_tolerance, settings.pcg_max_iterations)
        .unwrap()
        .with_preconditioner(PreconditionerKind::Amg)
        .with_amg_settings(AmgSettings { precision, ..AmgSettings::default() });
    let started = Instant::now();
    let outcome =
        optimise(&mut disc, &settings, (problem.e0, problem.volume_fraction, problem.objective), Start::default(), &mut |_| {}).unwrap();
    assert!(!disc.amg_disabled() && disc.amg_precision() == precision);
    (outcome, disc.amg_memory_bytes(), started.elapsed().as_secs_f64())
}

/// The optimisation loop (kept hierarchy, refreshes) lands on the f64 compliance to the PCG tolerance and uses less memory.
#[test]
fn the_mixed_loop_converges_to_the_f64_compliance() {
    for (kind, cells) in [(ElementType::C3D4, [12, 4, 2]), (ElementType::C3D10, [6, 2, 2])] {
        let problem = face_cantilever(cells, 1.0, kind, 0.4);
        let (wide, wide_bytes, _) = loop_run(&problem, 10, AmgPrecision::F64);
        let (narrow, narrow_bytes, _) = loop_run(&problem, 10, AmgPrecision::Mixed);
        assert!(
            (narrow.compliance - wide.compliance).abs() <= 1e-6 * wide.compliance,
            "{kind:?}: {} {}",
            narrow.compliance,
            wide.compliance
        );
        for (a, b) in narrow.history.iter().zip(&wide.history) {
            assert!((a.compliance - b.compliance).abs() <= 1e-6 * b.compliance, "{kind:?} it {}", a.it);
        }
        assert!(narrow.pcg_iterations <= wide.pcg_iterations + wide.pcg_iterations / 10 + 2, "{kind:?}");
        assert!(narrow_bytes < wide_bytes, "{kind:?}: {narrow_bytes} against {wide_bytes}");
    }
}

fn job_result(name: &str, precision: Option<&str>) -> Value {
    let problem = face_cantilever([6, 2, 2], 1.0, ElementType::C3D10, 0.5);
    let dir = folder(name);
    let mut spec =
        write_job(&dir, &problem, json!({ "maxIterations": 6, "changeTol": 0.0, "filter": { "kind": "sensitivity", "radius": 1.2 } }));
    if let Some(precision) = precision {
        spec["amgPrecision"] = json!(precision);
    }
    std::fs::write(dir.join("job.json"), spec.to_string()).unwrap();
    llull_topopt::job::run(&dir, &mut Vec::new()).unwrap();
    serde_json::from_slice(&std::fs::read(dir.join("result.json")).unwrap()).unwrap()
}

/// `amgPrecision` selects the storage, `result.json` reports it with the bytes of the hierarchy, and the designs agree.
#[test]
fn the_job_selects_the_amg_precision() {
    let default = job_result("amg-pdef", None);
    assert_eq!(default["amg"]["precision"], "f64", "f64 is the default");
    let wide = job_result("amg-p64", Some("f64"));
    let narrow = job_result("amg-p32", Some("mixed"));
    assert_eq!(wide["amg"]["precision"], "f64");
    assert_eq!(narrow["amg"]["precision"], "mixed");
    assert!(narrow["amg"]["memoryBytes"].as_u64().unwrap() < wide["amg"]["memoryBytes"].as_u64().unwrap());
    let (a, b) = (narrow["compliance"].as_f64().unwrap(), wide["compliance"].as_f64().unwrap());
    assert!((a / b - 1.0).abs() < 1e-6, "{a} against {b}");
    assert_eq!(narrow["amg"]["precision"], job_result("amg-p32b", Some("mixed"))["amg"]["precision"]);
    assert_eq!(narrow["xPhysSha256"], job_result("amg-p32c", Some("mixed"))["xPhysSha256"], "repeat");
}

#[test]
fn an_unknown_amg_precision_is_refused() {
    let problem = face_cantilever([3, 2, 2], 1.0, ElementType::C3D4, 0.5);
    let dir = folder("amg-p-bad");
    let mut spec = write_job(&dir, &problem, json!({ "maxIterations": 2 }));
    spec["amgPrecision"] = json!("f16");
    std::fs::write(dir.join("job.json"), spec.to_string()).unwrap();
    let error = llull_topopt::job::run(&dir, &mut Vec::new()).err().unwrap();
    assert_eq!(error.code, "NATIVE_JOB_INPUT");
    assert!(error.message.contains("amgPrecision") || error.message.contains("f16"), "{}", error.message);
}

/// Checkpoint chains resume bit-identically with mixed storage (C3D10 carries the hierarchy bookkeeping, OC and MMA).
#[test]
fn a_mixed_checkpoint_resumes_bit_identically() {
    let problem = face_cantilever([5, 3, 1], 1.0, ElementType::C3D10, 0.4);
    let mut op = operator(&problem);
    op.set_scale(vec![1.0; problem.elements()]);
    let levels = Amg::new(&op, &FinePattern::new(&op, &problem.nodes).unwrap(), MIXED).unwrap().level_sizes();
    assert!(!levels.is_empty(), "the checkpoint mesh has a coarse level: {levels:?}");
    let top = json!({ "amgPrecision": "mixed" });
    let oc = json!({ "filter": { "kind": "sensitivity", "radius": 1.2 }, "changeTol": 0.0 });
    support::checkpoint_equals_whole("mixed-oc", &problem, top.clone(), oc, 6, 2);
    let mma = json!({ "optimizer": "mma", "filter": { "kind": "density", "radius": 1.2 }, "changeTol": 0.0 });
    support::checkpoint_equals_whole("mixed-mma", &problem, top, mma, 6, 2);
}

// ---- slow tier: the U05 plan pairs in both precisions ----

fn u05_run(h: f64, cells: [usize; 3], precision: AmgPrecision, mma: bool, tolerance: f64) -> Outcome {
    use llull_topopt::projection::Projection;
    let problem = face_cantilever(cells, h, ElementType::C3D10, 0.4);
    let mut settings = loop_settings(if mma { 150 } else { 60 });
    if mma {
        settings.filter = FilterKind::Density;
        settings.optimizer = Optimizer::Mma;
        settings.projection = Some(Projection { beta: 16.0, eta: 0.5, beta_start: 1.0, beta_every: 25 });
    }
    let mut disc = MeshDiscretization::new(&problem, 1.5, Vec::new(), tolerance, 5_000)
        .unwrap()
        .with_preconditioner(PreconditionerKind::Amg)
        .with_amg_settings(AmgSettings { precision, ..AmgSettings::default() });
    let started = Instant::now();
    let outcome =
        optimise(&mut disc, &settings, (problem.e0, problem.volume_fraction, problem.objective), Start::default(), &mut |_| {}).unwrap();
    println!(
        "U05 {} h {h:.3} {precision:?} tol {tolerance:e}: compliance {:.6}, grey {:.3}, {} PCG it, {:.0}s, amg {:.1} MiB",
        if mma { "MMA" } else { "OC" },
        outcome.compliance,
        outcome.grey,
        outcome.pcg_iterations,
        started.elapsed().as_secs_f64(),
        disc.amg_memory_bytes() as f64 / 1048576.0
    );
    outcome
}

/// VC-TOP-U05 optimisation level, sensitivity-filter OC pair (24 x 8 x 2, 36 x 12 x 3, 48 x 16 x 4, C3D10, 60 iterations): mixed storage lands on the f64
/// compliance to 1e-4 (measured 1e-12 and the same PCG iterations; numbers in UNSTRUCTURED_SPEC §18).
#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt --test unstructured_amg_mixed -- --ignored --nocapture (about 10 min)"]
fn the_u05_oc_pair_is_unchanged_by_mixed_storage() {
    for (h, cells) in [(1.0, [24, 8, 2]), (2.0 / 3.0, [36, 12, 3]), (0.5, [48, 16, 4])] {
        let wide = u05_run(h, cells, AmgPrecision::F64, false, 1e-8);
        let narrow = u05_run(h, cells, AmgPrecision::Mixed, false, 1e-8);
        let difference = (narrow.compliance / wide.compliance - 1.0).abs();
        println!("U05 OC h {h:.3}: mixed against f64 {difference:.2e}, PCG {} against {}", narrow.pcg_iterations, wide.pcg_iterations);
        assert!(difference < 1e-4, "h {h}: {difference:e}");
    }
}

/// VC-TOP-U05 projected MMA plan pair (150 iterations, beta 1 -> 16): the trajectory is sensitive to any perturbation of the solves, so the mixed run is
/// compared with the f64 run AND with the f64 run at a 10x tighter PCG tolerance (the noise floor); the mixed pair stays within 5 % across meshes.
#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt --test unstructured_amg_mixed -- --ignored --nocapture (about 20 min)"]
fn the_u05_projected_mma_pair_is_unchanged_by_mixed_storage() {
    let (wide, narrow, floor) = (
        u05_run(1.0, [24, 8, 2], AmgPrecision::F64, true, 1e-8),
        u05_run(1.0, [24, 8, 2], AmgPrecision::Mixed, true, 1e-8),
        u05_run(1.0, [24, 8, 2], AmgPrecision::F64, true, 1e-9),
    );
    let relative = |a: &Outcome, b: &Outcome| (a.compliance / b.compliance - 1.0).abs();
    println!("U05 MMA h 1: mixed against f64 {:.2e}, f64 at 1e-9 against f64 {:.2e}", relative(&narrow, &wide), relative(&floor, &wide));
    assert!(relative(&narrow, &wide) < 5e-3, "{:e}", relative(&narrow, &wide));
    let fine = u05_run(0.5, [48, 16, 4], AmgPrecision::Mixed, true, 1e-8);
    let pair = 100.0 * (fine.compliance / narrow.compliance - 1.0);
    println!("U05 MMA mixed pair: {pair:+.2} %");
    assert!(pair.abs() < 5.0 && narrow.grey < 0.2 && fine.grey < 0.2, "{pair}");
}

// ---- benchmark table (UNSTRUCTURED_SPEC §18); skipped unless LLULL_BENCH is set ----

#[test]
fn bench_precision_table() {
    if std::env::var("LLULL_BENCH").is_err() {
        return;
    }
    let plans = [(ElementType::C3D4, [48, 16, 4], 12), (ElementType::C3D10, [24, 8, 2], 12), (ElementType::C3D10, [36, 12, 3], 12)];
    for (kind, cells, iterations) in plans {
        let problem = face_cantilever(cells, 1.0, kind, 0.4);
        for precision in [AmgPrecision::F64, AmgPrecision::Mixed] {
            let (outcome, bytes, seconds) = loop_run(&problem, iterations, precision);
            println!(
                "PRECISION {kind:?} {cells:?} dofs {} {precision:?}: pcg {} it, {seconds:.2}s, amg {:.1} MiB, c {:.9e}",
                3 * problem.nodes.len(),
                outcome.pcg_iterations,
                bytes as f64 / 1048576.0,
                outcome.compliance
            );
        }
        let mut op = operator(&problem);
        op.set_scale(simp_scales(&problem));
        let pattern = FinePattern::new(&op, &problem.nodes).unwrap();
        for precision in [AmgPrecision::F64, AmgPrecision::Mixed] {
            let t = Instant::now();
            let amg = Amg::new(&op, &pattern, AmgSettings { precision, ..AmgSettings::default() }).unwrap();
            let setup = t.elapsed().as_secs_f64();
            let mut u = vec![0.0; problem.nodes.len() * 3];
            let t = Instant::now();
            let it = op.solve_with(&amg, &problem.load_cases[0].forces, &mut u, 1e-10, 2000).unwrap();
            let levels: Vec<String> = amg
                .level_bytes()
                .iter()
                .map(|l| format!("{:.1}+{:.1}", l.operator as f64 / 1048576.0, l.transfer as f64 / 1048576.0))
                .collect();
            println!(
                "SOLVE {kind:?} {cells:?} {precision:?}: setup {setup:.2}s, {it} it in {:.2}s, MiB (operator+transfer) per level {levels:?}, total {:.1} MiB",
                t.elapsed().as_secs_f64(),
                amg.memory_bytes() as f64 / 1048576.0
            );
        }
    }
}

/// A checkpoint records its `amgPrecision`; resuming it with another value is refused (an f64 run is never continued in mixed mode silently).
#[test]
fn a_checkpoint_resumes_only_with_its_own_amg_precision() {
    let problem = face_cantilever([5, 3, 1], 1.0, ElementType::C3D10, 0.4);
    let settings = json!({ "maxIterations": 4, "deadlineS": 0, "changeTol": 0.0, "filter": { "kind": "sensitivity", "radius": 1.2 } });
    for (written, resumed) in [("mixed", "f64"), ("f64", "mixed")] {
        let dir = folder(&format!("amg-ckpt-{written}"));
        let mut spec = write_job(&dir, &problem, settings.clone());
        spec["amgPrecision"] = json!(written);
        std::fs::write(dir.join("job.json"), spec.to_string()).unwrap();
        llull_topopt::job::run(&dir, &mut Vec::new()).unwrap();
        let state: Value = serde_json::from_slice(&std::fs::read(dir.join("state.json")).unwrap()).unwrap();
        assert_eq!(state["amg"].get("precision").and_then(Value::as_str), if written == "mixed" { Some("mixed") } else { None }, "{state}");
        std::fs::copy(dir.join("design.f64"), dir.join("start.f64")).unwrap();
        std::fs::copy(dir.join("displacements.f64"), dir.join("start_u.f64")).unwrap();
        std::fs::copy(dir.join("state.json"), dir.join("start_state.json")).unwrap();
        let mut again = write_job(
            &dir,
            &problem,
            json!({ "maxIterations": 2, "startIteration": 1, "changeTol": 0.0, "filter": { "kind": "sensitivity", "radius": 1.2 } }),
        );
        again["amgPrecision"] = json!(resumed);
        again["startDesign"] = json!("start.f64");
        again["startDisplacements"] = json!("start_u.f64");
        again["startState"] = json!("start_state.json");
        std::fs::write(dir.join("job.json"), again.to_string()).unwrap();
        let error = llull_topopt::job::run(&dir, &mut Vec::new()).err().unwrap();
        assert_eq!(error.code, "NATIVE_JOB_INPUT");
        assert!(error.message.contains("amgPrecision"), "{}", error.message);
        again["amgPrecision"] = json!(written);
        std::fs::write(dir.join("job.json"), again.to_string()).unwrap();
        llull_topopt::job::run(&dir, &mut Vec::new()).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }
}
