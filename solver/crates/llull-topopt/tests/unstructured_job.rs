//! VC-TOP-U06 (determinism, resume) and the refusals of the `discretization: "mesh"` job of `llull-compute topopt`.

mod support;

use llull_topopt::filter::FilterKind;
use llull_topopt::simp::{Optimizer, Outcome, Settings, Start};
use llull_topopt::unstructured::simp::optimise as optimise_mesh;
use llull_topopt::unstructured::{ElementType, MeshDiscretization, MeshProblem, Role};
use serde_json::{json, Value};
use std::path::Path;
use support::{face_cantilever, folder, write_job};

fn run_api(problem: &MeshProblem, settings: &Settings) -> Outcome {
    let mut disc =
        MeshDiscretization::new(problem, settings.radius, Vec::new(), settings.pcg_tolerance, settings.pcg_max_iterations).unwrap();
    optimise_mesh(&mut disc, settings, (problem.e0, problem.volume_fraction, problem.objective), Start::default(), &mut |_| {}).unwrap()
}

fn bits(values: &[f64]) -> Vec<u64> {
    values.iter().map(|v| v.to_bits()).collect()
}

fn job(dir: &Path, problem: &MeshProblem, settings: Value) -> Result<Vec<llull_protocol::Output>, llull_topopt::simp::TopError> {
    let json = write_job(dir, problem, settings);
    std::fs::write(dir.join("job.json"), json.to_string()).unwrap();
    llull_topopt::job::run(dir, &mut Vec::new())
}

/// [`job`] with `amgReuse` set explicitly.
fn job_with_reuse(
    dir: &Path,
    problem: &MeshProblem,
    settings: Value,
    amg_reuse: bool,
) -> Result<Vec<llull_protocol::Output>, llull_topopt::simp::TopError> {
    let mut json = write_job(dir, problem, settings);
    json["amgReuse"] = json!(amg_reuse);
    std::fs::write(dir.join("job.json"), json.to_string()).unwrap();
    llull_topopt::job::run(dir, &mut Vec::new())
}

fn files(dir: &Path, names: &[&str]) -> Vec<Vec<u8>> {
    names.iter().map(|n| std::fs::read(dir.join(n)).unwrap()).collect()
}

fn result(dir: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(dir.join("result.json")).unwrap()).unwrap()
}

/// VC-TOP-U06: repeated runs and different thread counts give bit-identical designs, compliances and displacements.
fn thread_matrix(kinds: &[ElementType], optimizers: &[Optimizer], threads_list: &[usize]) {
    for &kind in kinds {
        for &optimizer in optimizers {
            let problem = face_cantilever([6, 3, 2], 1.0, kind, 0.4);
            let settings = Settings { filter: FilterKind::Density, radius: 1.5, max_iterations: 12, optimizer, ..Settings::default() };
            let signature = |threads: usize| {
                let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
                let o = pool.install(|| run_api(&problem, &settings));
                let history: Vec<u64> = o.history.iter().map(|r| r.compliance.to_bits()).collect();
                (bits(&o.x), bits(&o.x_phys), o.compliance.to_bits(), history, bits(&o.displacements.concat()), o.pcg_iterations)
            };
            let reference = signature(1);
            for &threads in threads_list {
                assert!(signature(threads) == reference, "{kind:?} {optimizer:?}: {threads} threads differ from 1");
            }
        }
    }
}

#[test]
fn runs_are_bit_identical_across_repeats_and_thread_counts() {
    thread_matrix(&[ElementType::C3D4], &[Optimizer::Oc, Optimizer::Mma], &[1, 4]);
}

#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt -- --ignored"]
fn runs_are_bit_identical_for_1_4_and_8_threads_on_every_element_type() {
    thread_matrix(&[ElementType::C3D4, ElementType::C3D10], &[Optimizer::Oc, Optimizer::Mma], &[1, 4, 8]);
}

/// The job outputs (design, fields, result.json including the history) are byte-identical between two runs.
#[test]
fn two_job_runs_write_identical_bytes() {
    let problem = face_cantilever([6, 3, 2], 1.0, ElementType::C3D10, 0.4);
    let settings = json!({ "filter": { "kind": "density", "radius": 1.5 }, "maxIterations": 8 });
    let names = ["x.f32", "xPhys.f32", "design.f64", "displacements.f64", "state.json", "result.json"];
    let (a, b) = (folder("bytes-a"), folder("bytes-b"));
    let outputs = job(&a, &problem, settings.clone()).unwrap();
    assert_eq!(outputs.iter().map(|o| o.path.as_str()).collect::<Vec<_>>(), names);
    job(&b, &problem, settings).unwrap();
    assert_eq!(files(&a, &names), files(&b, &names));
    let r = result(&a);
    assert_eq!(r["discretization"], "mesh");
    assert_eq!(r["mesh"]["elementType"], "C3D10");
    assert_eq!(r["mesh"]["design"], 6 * 3 * 2 * 6);
    assert_eq!(r["filter"]["radius"], 1.5);
    assert_eq!(r["filter"]["defaulted"], false);
    assert_eq!(r["deterministic"], true);
    assert_eq!(r["x"]["length"], 6 * 3 * 2 * 6);
}

/// Runs `settings` whole, then as a `deadlineS: 0` checkpoint after the first iteration plus a resume from its files: the outputs agree byte for byte.
fn checkpoint_equals_whole(name: &str, kind: ElementType, settings: Value, total: usize, amg_reuse: bool) {
    let problem = face_cantilever([5, 3, 1], 1.0, kind, 0.4);
    let mut whole = settings.clone();
    whole["maxIterations"] = json!(total);
    let full = folder(&format!("{name}-full"));
    job_with_reuse(&full, &problem, whole.clone(), amg_reuse).unwrap();
    let part = folder(&format!("{name}-part"));
    let mut first = whole;
    first["deadlineS"] = json!(0);
    job_with_reuse(&part, &problem, first, amg_reuse).unwrap();
    let checkpoint = result(&part);
    assert_eq!(checkpoint["status"], "checkpoint", "{checkpoint}");
    assert_eq!(checkpoint["iterations"], 1);
    assert!(checkpoint["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "TOP_DEADLINE"), "{checkpoint}");
    for (from, to) in [("design.f64", "start.f64"), ("displacements.f64", "start_u.f64"), ("state.json", "start_state.json")] {
        std::fs::copy(part.join(from), part.join(to)).unwrap();
    }
    let mut rest = settings;
    rest["maxIterations"] = json!(total - 1);
    rest["startIteration"] = json!(1);
    let mut resumed = write_job(&part, &problem, rest);
    resumed["amgReuse"] = json!(amg_reuse);
    resumed["startDesign"] = json!("start.f64");
    resumed["startDisplacements"] = json!("start_u.f64");
    resumed["startState"] = json!("start_state.json");
    std::fs::write(part.join("job.json"), resumed.to_string()).unwrap();
    llull_topopt::job::run(&part, &mut Vec::new()).unwrap_or_else(|e| panic!("{}: {}", e.code, e.message));
    assert_eq!(result(&part)["iterations"], total - 1);
    let names = ["x.f32", "xPhys.f32", "design.f64", "displacements.f64"];
    if !amg_reuse {
        assert_eq!(files(&full, &names), files(&part, &names), "{name}");
    } else {
        // a kept hierarchy is not a function of the design alone: the resumed run lands on the same layout to the solve tolerance
        let design = |dir: &Path| -> Vec<f64> {
            std::fs::read(dir.join("design.f64")).unwrap().chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect()
        };
        let worst = design(&full).iter().zip(design(&part)).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
        assert!(worst < 1e-5, "{name}: resumed design differs by {worst:e}");
        let (a, b) = (result(&full)["compliance"].as_f64().unwrap(), result(&part)["compliance"].as_f64().unwrap());
        assert!((a - b).abs() <= 1e-7 * a, "{name}: {a} against {b}");
    }
    let state = |dir: &Path| -> Value { serde_json::from_slice(&std::fs::read(dir.join("state.json")).unwrap()).unwrap() };
    assert_eq!(state(&full)["iteration"], total);
    assert_eq!(state(&part)["iteration"], total);
    assert_eq!(state(&full)["projectionLevel"], state(&part)["projectionLevel"]);
    for d in [full, part] {
        let _ = std::fs::remove_dir_all(d);
    }
}

#[test]
fn a_resumed_oc_run_continues_bit_for_bit() {
    let settings = json!({ "filter": { "kind": "density", "radius": 1.5 }, "projection": { "beta": 4, "betaEvery": 3 } });
    checkpoint_equals_whole("oc-resume", ElementType::C3D4, settings.clone(), 9, false);
    checkpoint_equals_whole("oc-resume10", ElementType::C3D10, settings.clone(), 6, false);
    // with the kept AMG hierarchy (the default) a resume is only equal to the solve tolerance
    checkpoint_equals_whole("oc-resume10-kept", ElementType::C3D10, settings, 6, true);
}

#[test]
fn a_resumed_mma_run_continues_bit_for_bit() {
    let settings =
        json!({ "optimizer": "mma", "filter": { "kind": "density", "radius": 1.5 }, "projection": { "beta": 4, "betaEvery": 4 } });
    checkpoint_equals_whole("mma-resume", ElementType::C3D4, settings, 9, false);
}

#[test]
fn the_filter_radius_defaults_to_one_and_a_half_median_edges() {
    let problem = face_cantilever([4, 2, 1], 0.5, ElementType::C3D4, 0.5);
    let dir = folder("default-radius");
    job(&dir, &problem, json!({ "maxIterations": 2 })).unwrap();
    let r = result(&dir);
    assert_eq!(r["filter"]["defaulted"], true);
    let radius = r["filter"]["radius"].as_f64().unwrap();
    assert!((radius - 1.5 * problem.median_edge()).abs() < 1e-15 && radius > 0.5, "{radius}");
}

/// Roles: keep-in elements stay 1, keep-out 0, fixed solid 1; none is a design variable and the fixed solid is outside the volume count.
#[test]
fn roles_are_pinned_and_fixed_solid_is_outside_the_volume() {
    let mut problem = face_cantilever([6, 3, 1], 1.0, ElementType::C3D4, 0.4);
    let n = problem.roles.len();
    problem.roles[0] = Role::KeepIn;
    problem.roles[1] = Role::KeepOut;
    problem.roles[n - 1] = Role::FixedSolid;
    let settings = Settings { filter: FilterKind::Sensitivity, radius: 1.5, max_iterations: 6, ..Settings::default() };
    let o = run_api(&problem, &settings);
    assert_eq!((o.x_phys[0], o.x_phys[1], o.x_phys[n - 1]), (1.0, 0.0, 1.0));
    assert_eq!((o.x[0], o.x[1], o.x[n - 1]), (1.0, 0.0, 1.0));
    let mut disc = MeshDiscretization::new(&problem, 1.5, Vec::new(), 1e-10, 10_000).unwrap();
    use llull_topopt::discretization::Discretization;
    assert_eq!(disc.weights()[n - 1], 0.0);
    assert!(disc.weights()[0] > 0.0 && disc.weights()[1] > 0.0);
    assert!(disc.analyse(&vec![1.0; n], &vec![1.0; n]).is_ok());
}

fn refusal(mutate: impl FnOnce(&Path, &mut Value, &mut MeshProblem)) -> (String, String) {
    refusal_on(face_cantilever([3, 2, 1], 1.0, ElementType::C3D4, 0.4), mutate)
}

fn refusal_on(mut problem: MeshProblem, mutate: impl FnOnce(&Path, &mut Value, &mut MeshProblem)) -> (String, String) {
    let dir = folder("refusal");
    let mut json = write_job(&dir, &problem, json!({ "maxIterations": 2 }));
    mutate(&dir, &mut json, &mut problem);
    std::fs::write(dir.join("job.json"), json.to_string()).unwrap();
    let error = llull_topopt::job::run(&dir, &mut Vec::new()).unwrap_err();
    let _ = std::fs::remove_dir_all(&dir);
    (error.code.to_string(), error.message)
}

#[test]
fn bad_meshes_are_refused_with_a_named_cause() {
    // an inverted element: two corners swapped in the file
    let (code, message) = refusal(|dir, _, problem| {
        let mut connectivity = problem.connectivity.clone();
        connectivity.swap(5, 6);
        let bytes: Vec<u8> = connectivity.iter().flat_map(|v| v.to_le_bytes()).collect();
        std::fs::write(dir.join("elements.u32"), bytes).unwrap();
    });
    assert_eq!(code, "NATIVE_JOB_INPUT");
    assert!(message.contains("element 1 is inverted"), "{message}");
    // wrong counts
    let (code, message) = refusal(|dir, _, _| std::fs::write(dir.join("nodes.f64"), [0u8; 25]).unwrap());
    assert_eq!(code, "NATIVE_JOB_INPUT");
    assert!(message.contains("whole number of x y z"), "{message}");
    let (_, message) = refusal(|dir, _, _| std::fs::write(dir.join("design_mask.u8"), [1u8; 3]).unwrap());
    assert!(message.contains("expected one per element"), "{message}");
    let (_, message) = refusal(|dir, _, _| std::fs::write(dir.join("elements.u32"), [0u8; 20]).unwrap());
    assert!(message.contains("4-node C3D4"), "{message}");
    let (_, message) = refusal(|dir, _, p| {
        let mut mask = vec![1u8; p.roles.len()];
        mask[2] = 7;
        std::fs::write(dir.join("design_mask.u8"), mask).unwrap();
    });
    assert!(message.contains("designMask of element 2 is 7"), "{message}");
    let (_, message) = refusal(|dir, _, p| {
        let mut connectivity = p.connectivity.clone();
        connectivity[0] = 9_999;
        std::fs::write(dir.join("elements.u32"), connectivity.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
    });
    assert!(message.contains("names node 9999"), "{message}");
    // a repeated node index, in either element type
    let (code, message) = refusal(|dir, _, p| {
        let mut connectivity = p.connectivity.clone();
        connectivity[1] = connectivity[0];
        std::fs::write(dir.join("elements.u32"), connectivity.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
    });
    assert_eq!(code, "NATIVE_JOB_INPUT");
    assert!(message.contains("element 0 repeats node"), "{message}");
    // a C3D10 element inverted at a node only (a mid-side node pulled to 20 % of its edge): every Gauss point still sees a positive Jacobian
    let (code, message) = refusal_on(face_cantilever([2, 1, 1], 1.0, ElementType::C3D10, 0.4), |dir, _, p| {
        let (a, b) = (p.connectivity[0] as usize, p.connectivity[1] as usize);
        let mid = p.connectivity[4] as usize;
        p.nodes[mid] = std::array::from_fn(|k| p.nodes[a][k] + 0.2 * (p.nodes[b][k] - p.nodes[a][k]));
        let nodes: Vec<u8> = p.nodes.iter().flatten().flat_map(|v| v.to_le_bytes()).collect();
        std::fs::write(dir.join("nodes.f64"), nodes).unwrap();
    });
    assert_eq!(code, "NATIVE_JOB_INPUT");
    assert!(message.contains("inverted"), "{message}");
}

/// Sizes are judged from the file metadata: sparse files of absurd length are refused without being read (a read would allocate them).
#[test]
fn oversized_meshes_are_refused_before_anything_is_read() {
    let sparse = |dir: &Path, name: &str, len: u64| {
        std::fs::OpenOptions::new().create(true).write(true).truncate(true).open(dir.join(name)).unwrap().set_len(len).unwrap()
    };
    // 1e9 nodes: over the DOF cap
    let (code, message) = refusal(|dir, _, _| sparse(dir, "nodes.f64", 24 * 1_000_000_000));
    assert_eq!(code, "TOP_MESH_TOO_LARGE");
    assert!(message.contains("DOFs exceed the mesh cap"), "{message}");
    // 700 000 C3D10 elements (about 1.5 GB of element matrices) on a mesh that passes the DOF cap
    let (code, message) =
        refusal_on(face_cantilever([3, 2, 1], 1.0, ElementType::C3D10, 0.4), |dir, _, _| sparse(dir, "elements.u32", 40 * 700_000));
    assert_eq!(code, "TOP_MESH_TOO_LARGE");
    assert!(message.contains("element-matrix budget"), "{message}");
}

#[test]
fn unsupported_requests_are_refused() {
    let (code, message) = refusal(|_, json, _| json["dofCap"] = json!(10));
    assert_eq!((code.as_str(), message.contains("exceed the mesh cap of 10")), ("TOP_MESH_TOO_LARGE", true));
    let (_, message) = refusal(|_, json, _| json["mesh"]["elementType"] = json!("C3D8"));
    assert!(message.contains("C3D4 and C3D10 only"), "{message}");
    let (code, message) = refusal(|_, json, _| json["symmetry"] = json!(["XY"]));
    assert_eq!((code.as_str(), message.contains("symmetry plane XY")), ("TOP_SYMMETRY_UNPAIRED", true), "{message}");
    let (_, message) = refusal(|_, json, _| json["symmetry"] = json!(["AB"]));
    assert!(message.contains("unknown variant"), "{message}");
    let (_, message) = refusal(|_, json, _| json["fixed"] = json!([100_000]));
    assert!(message.contains("fixed DOF 100000"), "{message}");
    let (_, message) = refusal(|_, json, _| json["loadCases"] = json!([]));
    assert!(message.contains("at least one load case"), "{message}");
    let (code, message) = refusal(|dir, json, p| {
        let mut forces = vec![0.0f64; 3 * p.nodes.len()];
        forces[1] = f64::NAN;
        std::fs::write(dir.join("lc1.f64"), forces.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
        json["loadCases"][0]["forces"] = json!("lc1.f64");
    });
    assert_eq!((code.as_str(), message.contains("lc1.f64: value 1 is not finite")), ("NATIVE_JOB_INPUT", true), "{message}");
    let (_, message) = refusal(|dir, json, p| {
        let start = vec![f64::INFINITY; p.roles.len()];
        std::fs::write(dir.join("start.f64"), start.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
        json["startDesign"] = json!("start.f64");
    });
    assert!(message.contains("start.f64: value 0 is not finite"), "{message}");
    for radius in [1e-9, 1e3] {
        let (_, message) = refusal(|_, json, _| json["settings"]["filter"] = json!({ "radius": radius }));
        assert!(message.contains("filter radius"), "{message}");
    }
    let (_, message) = refusal(|_, json, _| json["fixed"] = json!([]));
    assert!(message.contains("singular") || message.contains("PCG"), "{message}");
    let (_, message) = refusal(|_, json, _| json["volumeFraction"] = json!(1.5));
    assert!(message.contains("volumeFraction"), "{message}");
}

#[test]
fn a_load_on_a_fixed_dof_is_reported() {
    let mut problem = face_cantilever([3, 2, 1], 1.0, ElementType::C3D4, 0.4);
    let clamped = problem.fixed.iter().position(|&f| f).unwrap();
    problem.load_cases[0].forces[clamped] = 1.0;
    let dir = folder("load-on-fixed");
    job(&dir, &problem, json!({ "maxIterations": 2 })).unwrap();
    let r = result(&dir);
    assert!(r["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "TOP_LOAD_ON_FIXED_DOF"), "{r}");
}

#[test]
fn a_warm_start_of_the_wrong_shape_is_refused() {
    let problem = face_cantilever([3, 2, 1], 1.0, ElementType::C3D4, 0.4);
    let result = MeshDiscretization::new(&problem, 1.0, vec![vec![0.0; 5]], 1e-8, 100);
    assert!(result.is_err_and(|e| e.message.contains("warm start needs 1 load cases")));
}
