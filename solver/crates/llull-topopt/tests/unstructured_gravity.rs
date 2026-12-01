//! U3: design-dependent gravity on a mesh (`xPhys_e ρ V_e g` lumped with the consistent weights, sensitivity `2 u_eᵀ f_e`).

mod support;

use llull_topopt::discretization::Discretization;
use llull_topopt::filter::FilterKind;
use llull_topopt::simp::{Optimizer, Settings, Start};
use llull_topopt::unstructured::gravity::{body_forces, nodal_weights};
use llull_topopt::unstructured::operator::MeshOperator;
use llull_topopt::unstructured::simp::optimise;
use llull_topopt::unstructured::{ElementType, MeshDiscretization, MeshProblem, Role};
use serde_json::json;
use support::{face_cantilever, folder, write_job};

const PENAL: f64 = 3.0;
const EMIN: f64 = 1e-9;
const GRAVITY: [f64; 3] = [0.2, -0.7, 0.3];
const DENSITY: f64 = 2.5;

fn scales(x_phys: &[f64]) -> Vec<f64> {
    x_phys.iter().map(|x| EMIN + x.powf(PENAL) * (1.0 - EMIN)).collect()
}

fn heavy(kind: ElementType) -> MeshProblem {
    let mut problem = face_cantilever([2, 2, 2], 0.5, kind, 0.5);
    problem.density = DENSITY;
    problem.load_cases[0].gravity = Some(GRAVITY);
    problem
}

fn varied(n: usize) -> Vec<f64> {
    (0..n).map(|e| 0.35 + 0.5 * (((e * 37 + 11) % 17) as f64 / 17.0)).collect()
}

#[test]
fn the_nodal_weights_integrate_the_shape_functions() {
    for kind in [ElementType::C3D4, ElementType::C3D10] {
        let weights = nodal_weights(kind);
        assert_eq!(weights.len(), kind.nodes());
        assert!((weights.iter().sum::<f64>() - 1.0).abs() < 1e-15);
    }
    assert_eq!(nodal_weights(ElementType::C3D10)[0], -0.05);
    assert_eq!(nodal_weights(ElementType::C3D10)[9], 0.2);
}

/// The body force totals `ρ g Σ_e xPhys_e V_e` per component and follows the design (C3D10 corners carry negative shares).
#[test]
fn the_body_force_totals_the_design_weighted_solid_weight() {
    for kind in [ElementType::C3D4, ElementType::C3D10] {
        let problem = heavy(kind);
        let op = MeshOperator::new(kind, &problem.nodes, problem.connectivity.clone(), problem.nu, &problem.fixed).unwrap();
        let x = varied(problem.elements());
        let forces = body_forces(&op, DENSITY, GRAVITY, &x);
        let mass: f64 = x.iter().zip(op.volumes()).map(|(x, v)| x * v).sum::<f64>() * DENSITY;
        for (c, g) in GRAVITY.iter().enumerate() {
            let total: f64 = forces.iter().skip(c).step_by(3).sum();
            assert!((total - mass * g).abs() < 1e-12 * mass, "{kind:?} component {c}: {total} against {}", mass * g);
        }
        let void = body_forces(&op, DENSITY, GRAVITY, &vec![0.0; x.len()]);
        assert!(void.iter().all(|&f| f == 0.0));
    }
}

fn compliance(disc: &mut MeshDiscretization<'_>, x: &[f64]) -> f64 {
    disc.analyse(&scales(x), x).unwrap().compliance
}

/// `dc/dxPhys = −p (E0 − Emin) x^(p−1) u_eᵀ Ke u_e + 2 u_eᵀ f_e` against central differences of the compliance (PCG at 1e-14), the stiffness
/// term alone being wrong by the weight term.
#[test]
fn the_gravity_sensitivity_matches_central_finite_differences() {
    for kind in [ElementType::C3D4, ElementType::C3D10] {
        let mut problem = heavy(kind);
        // one fixed-solid element weighs 1 and is no design variable: it must still load the structure
        problem.roles[3] = Role::FixedSolid;
        let mut disc = MeshDiscretization::new(&problem, 0.9, Vec::new(), 1e-14, 100_000).unwrap();
        let n = disc.elements();
        let mut x = varied(n);
        x[3] = 1.0;
        let analysis = disc.analyse(&scales(&x), &x).unwrap();
        assert_eq!(analysis.gravity.len(), n);
        let analytic: Vec<f64> =
            (0..n).map(|e| -PENAL * (1.0 - EMIN) * x[e].powf(PENAL - 1.0) * analysis.energy[e] + 2.0 * analysis.gravity[e]).collect();
        let stiffness_only: Vec<f64> = (0..n).map(|e| -PENAL * (1.0 - EMIN) * x[e].powf(PENAL - 1.0) * analysis.energy[e]).collect();
        let h = 1e-5;
        let scale = analytic.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let (mut worst, mut worst_without) = (0.0f64, 0.0f64);
        for e in (0..n).filter(|&e| e != 3) {
            let (mut up, mut down) = (x.clone(), x.clone());
            up[e] += h;
            down[e] -= h;
            let numeric = (compliance(&mut disc, &up) - compliance(&mut disc, &down)) / (2.0 * h);
            let floor = analytic[e].abs().max(1e-2 * scale);
            worst = worst.max((analytic[e] - numeric).abs() / floor);
            worst_without = worst_without.max((stiffness_only[e] - numeric).abs() / floor);
        }
        println!("U3 gravity {kind:?}: worst relative error {worst:e} (without the weight term {worst_without:e})");
        assert!(worst < 1e-6, "{kind:?}: {worst:e}");
        assert!(worst_without > 1e-3, "{kind:?}: the weight term must matter ({worst_without:e})");
    }
}

#[test]
fn a_load_case_without_gravity_reports_no_gravity_energy() {
    let problem = face_cantilever([2, 2, 2], 0.5, ElementType::C3D4, 0.5);
    let mut disc = MeshDiscretization::new(&problem, 0.9, Vec::new(), 1e-12, 100_000).unwrap();
    let x = varied(disc.elements());
    assert!(disc.analyse(&scales(&x), &x).unwrap().gravity.is_empty());
}

#[test]
fn gravity_needs_a_positive_density_and_finite_components() {
    let mut problem = heavy(ElementType::C3D4);
    problem.density = 0.0;
    assert!(MeshDiscretization::new(&problem, 0.9, Vec::new(), 1e-10, 1000).err().unwrap().message.contains("density"));
    let mut problem = heavy(ElementType::C3D4);
    problem.load_cases[0].gravity = Some([0.0, f64::NAN, 0.0]);
    assert!(MeshDiscretization::new(&problem, 0.9, Vec::new(), 1e-10, 1000).err().unwrap().message.contains("finite"));
}

/// A beam loaded only by its own weight (OC assumes non-positive sensitivities, so MMA, as on the voxel path): the compliance falls, the volume
/// holds, and the AMG and Jacobi preconditioners give the same design.
#[test]
fn a_self_weight_beam_optimises() {
    let mut problem = face_cantilever([6, 2, 2], 0.5, ElementType::C3D4, 0.5);
    problem.load_cases[0].forces.fill(0.0);
    problem.density = 1.0;
    problem.load_cases[0].gravity = Some([0.0, -1.0, 0.0]);
    let settings = Settings {
        filter: FilterKind::Density,
        radius: 0.8,
        max_iterations: 25,
        optimizer: Optimizer::Mma,
        change_tol: 0.0,
        ..Settings::default()
    };
    let run = |preconditioner| {
        let mut disc =
            MeshDiscretization::new(&problem, settings.radius, Vec::new(), 1e-10, 100_000).unwrap().with_preconditioner(preconditioner);
        optimise(&mut disc, &settings, (problem.e0, problem.volume_fraction, problem.objective), Start::default(), &mut |_| {}).unwrap()
    };
    let jacobi = run(llull_topopt::unstructured::PreconditionerKind::Jacobi);
    let (first, last) = (jacobi.history[0].compliance, jacobi.compliance);
    assert!(first > 0.0 && last < first, "compliance did not fall: {first} -> {last}");
    assert!(jacobi.volume <= 0.5 * (1.0 + 1e-3), "{}", jacobi.volume);
    let amg = run(llull_topopt::unstructured::PreconditionerKind::Amg);
    assert!((amg.compliance / jacobi.compliance - 1.0).abs() < 1e-6, "{} against {}", amg.compliance, jacobi.compliance);
}

#[test]
fn the_job_reads_gravity_and_density() {
    let problem = heavy(ElementType::C3D4);
    let run = |mutate: &dyn Fn(&mut serde_json::Value)| {
        let dir = folder("gravity-job");
        let mut job =
            write_job(&dir, &problem, json!({ "maxIterations": 3, "changeTol": 0.0, "filter": { "kind": "sensitivity", "radius": 0.9 } }));
        mutate(&mut job);
        std::fs::write(dir.join("job.json"), job.to_string()).unwrap();
        llull_topopt::job::run(&dir, &mut Vec::new())
    };
    let ok = run(&|job| {
        job["density"] = json!(DENSITY);
        job["loadCases"][0]["gravity"] = json!(GRAVITY);
    });
    assert!(ok.is_ok(), "{:?}", ok.err().map(|e| e.message));
    let missing = run(&|job| job["loadCases"][0]["gravity"] = json!(GRAVITY)).err().unwrap();
    assert_eq!(missing.code, "NATIVE_JOB_INPUT");
    assert!(missing.message.contains("density"), "{}", missing.message);
    let short = run(&|job| {
        job["density"] = json!(1.0);
        job["loadCases"][0]["gravity"] = json!([0.0, -1.0]);
    })
    .err()
    .unwrap();
    assert!(short.message.contains("gravity"), "{}", short.message);
    let bad_density = run(&|job| job["density"] = json!(-1.0)).err().unwrap();
    assert_eq!(bad_density.code, "NATIVE_JOB_INPUT");
    assert!(bad_density.message.contains("density"), "{}", bad_density.message);
}

#[test]
fn gravity_with_oc_warns() {
    let problem = heavy(ElementType::C3D4);
    let dir = folder("gravity-oc");
    let mut job =
        write_job(&dir, &problem, json!({ "maxIterations": 2, "optimizer": "oc", "filter": { "kind": "sensitivity", "radius": 0.9 } }));
    job["density"] = json!(DENSITY);
    job["loadCases"][0]["gravity"] = json!(GRAVITY);
    std::fs::write(dir.join("job.json"), job.to_string()).unwrap();
    llull_topopt::job::run(&dir, &mut Vec::new()).unwrap();
    let result: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("result.json")).unwrap()).unwrap();
    assert!(result["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "TOP_OC_GRAVITY"), "{}", result["warnings"]);
}
