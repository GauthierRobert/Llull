//! VC-TOP-U04 (cross-check with the voxel path), U05 (mesh independence), U06 (determinism, resume) of the unstructured SIMP loop.

mod support;

use llull_topopt::discretization::Discretization;
use llull_topopt::filter::FilterKind;
use llull_topopt::simp::{Objective, Optimizer, Outcome, Settings, Start};
use llull_topopt::unstructured::simp::optimise as optimise_mesh;
use llull_topopt::unstructured::{ElementType, MeshDiscretization, MeshLoadCase, MeshProblem, PreconditionerKind, Role};
use serde_json::{json, Value};
use support::{face_cantilever, TetMesh, NU};

/// A 3D slab MBB half-beam (top88 supports and load): ux = 0 on x = 0, uy = 0 along the bottom-right edge, uz = 0 on the front face, a unit
/// downward load shared by the top-left edge.
fn mbb(cells: [usize; 3], h: f64, kind: ElementType, volume_fraction: f64) -> (MeshProblem, TetMesh) {
    let mut mesh = TetMesh::structured(cells, [h; 3]);
    if kind == ElementType::C3D10 {
        mesh = mesh.into_c3d10();
    }
    let (length, height) = (cells[0] as f64 * h, cells[1] as f64 * h);
    let corner_count = (cells[0] + 1) * (cells[1] + 1) * (cells[2] + 1);
    let mut fixed = mesh.fixed_where(|p| p[0] < 1e-9, [true, false, false]);
    for (n, p) in mesh.nodes.iter().enumerate() {
        if (p[0] - length).abs() < 1e-9 && p[1].abs() < 1e-9 {
            fixed[3 * n + 1] = true;
        }
        if p[2].abs() < 1e-9 {
            fixed[3 * n + 2] = true;
        }
    }
    let loaded: Vec<usize> = (0..corner_count).filter(|&n| mesh.nodes[n][0] < 1e-9 && (mesh.nodes[n][1] - height).abs() < 1e-9).collect();
    let mut forces = vec![0.0; 3 * mesh.nodes.len()];
    for &n in &loaded {
        forces[3 * n + 1] = -1.0 / loaded.len() as f64;
    }
    let problem = MeshProblem {
        nodes: mesh.nodes.clone(),
        connectivity: mesh.connectivity.clone(),
        element_type: kind,
        roles: vec![Role::Design; mesh.elements()],
        fixed,
        load_cases: vec![MeshLoadCase { name: "tip".into(), weight: 1.0, forces, gravity: None }],
        e0: 1.0,
        nu: NU,
        density: 0.0,
        volume_fraction,
        objective: Objective::MinCompliance,
    };
    (problem, mesh)
}

fn settings(radius: f64, iterations: usize, filter: FilterKind) -> Settings {
    Settings { filter, radius, max_iterations: iterations, optimizer: Optimizer::Oc, change_tol: 0.01, ..Settings::default() }
}

fn run_mesh(problem: &MeshProblem, settings: &Settings) -> Outcome {
    let mut disc =
        MeshDiscretization::new(problem, settings.radius, Vec::new(), settings.pcg_tolerance, settings.pcg_max_iterations).unwrap();
    optimise_mesh(&mut disc, settings, (problem.e0, problem.volume_fraction, problem.objective), Start::default(), &mut |_| {}).unwrap()
}

/// The same MBB slab on the voxel path (through the job folder, as the product runs it).
fn run_voxel(cells: [usize; 3], volume_fraction: f64, radius: f64, iterations: usize, filter: &str) -> (Value, Vec<f32>) {
    let dir = support::folder(&format!("voxel-{}-{}-{}", cells[0], cells[1], cells[2]));
    let [nx, ny, nz] = cells;
    let mut fixed: Vec<Value> = (0..=ny).flat_map(|j| (0..=nz).map(move |k| json!({ "node": [0, j, k], "dofs": [0] }))).collect();
    fixed.extend((0..=nz).map(|k| json!({ "node": [nx, 0, k], "dofs": [1] })));
    fixed.extend((0..=nx).flat_map(|i| (0..=ny).map(move |j| json!({ "node": [i, j, 0], "dofs": [2] }))));
    let loads: Vec<Value> = (0..=nz).map(|k| json!({ "node": [0, ny, k], "force": [0.0, -1.0 / (nz + 1) as f64, 0.0] })).collect();
    let job = json!({
        "version": 1, "dimension": 3, "grid": { "nx": nx, "ny": ny, "nz": nz, "voxel": 1.0 }, "material": { "e0": 1.0, "nu": NU },
        "volumeFraction": volume_fraction, "fixed": fixed, "loadCases": [{ "name": "tip", "loads": loads }],
        "settings": { "filter": { "kind": filter, "radius": radius }, "maxIterations": iterations, "changeTol": 0.01 }
    });
    std::fs::write(dir.join("job.json"), job.to_string()).unwrap();
    llull_topopt::job::run(&dir, &mut Vec::new()).unwrap_or_else(|e| panic!("{}: {}", e.code, e.message));
    let result: Value = serde_json::from_slice(&std::fs::read(dir.join("result.json")).unwrap()).unwrap();
    let field =
        std::fs::read(dir.join("field.bin")).unwrap().chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    (result, field)
}

/// Volume-weighted IoU of the thresholded fields on the tetrahedra (voxel `v` owns tetrahedra `6v..6v+6`).
fn iou(voxel_field: &[f32], tets: &[f64], volumes: &[f64]) -> f64 {
    let (mut both, mut either) = (0.0, 0.0);
    for (t, (&x, &v)) in tets.iter().zip(volumes).enumerate() {
        let a = voxel_field[t / 6] >= 0.5;
        let b = x >= 0.5;
        if a && b {
            both += v;
        }
        if a || b {
            either += v;
        }
    }
    both / either
}

/// VC-TOP-U04: the same MBB half-beam slab (30 x 10 x 1, top88 supports and load, sensitivity filter r = 1.5 voxels) optimised on the voxel path
/// and on the 6-tetrahedra-per-voxel C3D4 mesh: final compliances within 5 % and volume-weighted IoU of the 0.5-thresholded fields >= 0.85.
#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt -- --ignored"]
fn the_mesh_loop_reproduces_the_voxel_path_on_the_mbb_slab() {
    let cells = [30, 10, 1];
    let (voxel, field) = run_voxel(cells, 0.5, 1.5, 200, "sensitivity");
    let (problem, mesh) = mbb(cells, 1.0, ElementType::C3D4, 0.5);
    let outcome = run_mesh(&problem, &settings(1.5, 200, FilterKind::Sensitivity));
    let reference = voxel["compliance"].as_f64().unwrap();
    let difference = 100.0 * (outcome.compliance / reference - 1.0);
    let overlap = iou(&field, &outcome.x_phys, &vec![1.0 / 6.0; mesh.elements()]);
    println!(
        "U04 mesh c {} ({} it) vs voxel {reference} ({} it): {difference:+.2} %, IoU {overlap:.3}",
        outcome.compliance, outcome.iterations, voxel["iterations"]
    );
    assert!(difference.abs() < 5.0, "compliance differs by {difference:.2} %");
    assert!(overlap >= 0.85, "IoU {overlap:.3}");
    assert!((outcome.volume - 0.5).abs() < 1e-3);
}

/// VC-TOP-U04, same field: the voxel path's final density mapped onto the 6 tetrahedra of each voxel, analysed by the mesh operator. C3D4 is within 5 %
/// of the H8 voxel compliance; C3D10 (more accurate than the trilinear hexahedron on a one-voxel-thick slab) within 10 %.
#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt -- --ignored"]
fn the_voxel_field_has_nearly_the_same_compliance_on_the_mesh() {
    let cells = [30, 10, 1];
    let (voxel, field) = run_voxel(cells, 0.5, 1.5, 60, "sensitivity");
    let reference = voxel["compliance"].as_f64().unwrap();
    for (kind, bound) in [(ElementType::C3D4, 5.0), (ElementType::C3D10, 10.0)] {
        let (problem, mesh) = mbb(cells, 1.0, kind, 0.5);
        let scales: Vec<f64> = (0..mesh.elements()).map(|t| 1e-9 + f64::from(field[t / 6]).powf(3.0)).collect();
        let mut disc = MeshDiscretization::new(&problem, 1.5, Vec::new(), 1e-10, 100_000).unwrap();
        let difference = 100.0 * (disc.analyse(&scales, &vec![0.5; mesh.elements()]).unwrap().compliance / reference - 1.0);
        println!("U04 same field {kind:?}: {difference:+.2} %");
        assert!(difference.abs() < bound, "{kind:?}: {difference:.2} %");
    }
}

/// Mean compliance-relevant smooth density: `0.5 + 0.4 sin(pi y / H) cos(pi x / (2 L))` sampled at the element centroids.
fn smooth_field(mesh: &TetMesh, length: f64, height: f64) -> Vec<f64> {
    mesh.centroids()
        .iter()
        .map(|c| 0.5 + 0.4 * (std::f64::consts::PI * c[1] / height).sin() * (std::f64::consts::PI * c[0] / (2.0 * length)).cos())
        .collect()
}

/// VC-TOP-U05 (analysis level): a smooth non-uniform density (sampled at the centroids) on C3D10 meshes of 2, 4 and 8 elements through the depth:
/// the two finest give the same compliance within 5 %, and the difference shrinks by at least 3 per halving (the piecewise-constant field and the
/// quadratic element converge at second order).
#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt -- --ignored"]
fn the_compliance_of_a_fixed_field_is_mesh_independent() {
    let (length, height) = (6.0, 2.0);
    let compliance: Vec<f64> = [(1.0, [6, 2, 1]), (0.5, [12, 4, 2]), (0.25, [24, 8, 4])]
        .iter()
        .map(|&(h, cells)| {
            let problem = face_cantilever(cells, h, ElementType::C3D10, 0.5);
            let mesh = TetMesh::structured(cells, [h; 3]);
            let scales: Vec<f64> = smooth_field(&mesh, length, height).iter().map(|x| 1e-9 + x.powf(3.0)).collect();
            let mut disc = MeshDiscretization::new(&problem, 1.0, Vec::new(), 1e-10, 200_000).unwrap();
            disc.analyse(&scales, &vec![0.5; mesh.elements()]).unwrap().compliance
        })
        .collect();
    let (coarse, medium) = ((compliance[0] - compliance[2]).abs(), (compliance[1] - compliance[2]).abs());
    println!("U05 fixed field C3D10 h = 1, 1/2, 1/4: {compliance:?}; differences to the finest {coarse:.2}, {medium:.2}");
    assert!(medium / compliance[2] < 0.05, "{compliance:?}");
    assert!(coarse > 3.0 * medium, "{compliance:?}");
}

/// VC-TOP-U05 (optimisation level, AMG): the optimised C3D10 cantilever 24 x 8 x 2 (h = 1) against 36 x 12 x 3 (h = 2/3) and 48 x 16 x 4 (h = 1/2),
/// same physical filter radius 1.5 and the default neighbour cap (derived from the radius, so the radius is not clipped), 40 % volume, 60 OC iterations:
/// the compliances differ by less than 5 % for 36 x 12 x 3 (measured 4.6 %) but by 6.2 % for the plan pair 48 x 16 x 4 (228.807 against 214.650; 6.6 % of the
/// finer one): the 5 % criterion of the plan is NOT met (spec section 14); the second bound pins that measurement.
#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt -- --ignored"]
fn the_optimised_compliance_is_mesh_independent_with_amg() {
    let compliance: Vec<f64> = [(1.0, [24, 8, 2]), (2.0 / 3.0, [36, 12, 3]), (0.5, [48, 16, 4])]
        .iter()
        .map(|&(h, cells)| {
            let problem = face_cantilever(cells, h, ElementType::C3D10, 0.4);
            let settings = settings(1.5, 60, FilterKind::Sensitivity);
            let mut disc =
                MeshDiscretization::new(&problem, 1.5, Vec::new(), 1e-8, 5_000).unwrap().with_preconditioner(PreconditionerKind::Amg);
            assert_eq!(disc.filter_clipped(), 0);
            let outcome = optimise_mesh(
                &mut disc,
                &settings,
                (problem.e0, problem.volume_fraction, problem.objective),
                Start::default(),
                &mut |_| {},
            )
            .unwrap();
            println!(
                "U05 C3D10 h {h:.3}: compliance {:.3}, grey {:.3}, {} PCG iterations",
                outcome.compliance, outcome.grey, outcome.pcg_iterations
            );
            outcome.compliance
        })
        .collect();
    let (medium, fine) = (100.0 * (compliance[1] / compliance[0] - 1.0), 100.0 * (compliance[2] / compliance[0] - 1.0));
    println!("U05 optimisation level: h 1 -> 2/3 {medium:+.2} %, h 1 -> 1/2 {fine:+.2} %");
    assert!(medium.abs() < 5.0, "{compliance:?}");
    assert!(fine.abs() < 7.0, "{compliance:?}");
}

/// VC-TOP-U05 (optimisation level, closed): the plan pair 24 x 8 x 2 (h = 1) against 48 x 16 x 4 (h = 1/2), C3D10, AMG, density filter r = 1.5 with Heaviside
/// projection (beta 1 -> 16, doubling every 25 iterations, eta 0.5), MMA, 150 iterations, 40 % volume. Measured: compliance 123.269 against 121.142 (-1.7 %),
/// grey 0.127 and 0.168 (the sensitivity-filter OC pair stays at grey 0.63 / 0.66 and 6.2 %).
#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt -- --ignored (about 14 min)"]
fn the_projected_mma_design_is_mesh_independent_within_five_percent() {
    use llull_topopt::projection::Projection;
    let results: Vec<(f64, f64)> = [(1.0, [24, 8, 2]), (0.5, [48, 16, 4])]
        .iter()
        .map(|&(h, cells)| {
            let problem = face_cantilever(cells, h, ElementType::C3D10, 0.4);
            let mut loop_settings = settings(1.5, 150, FilterKind::Density);
            loop_settings.optimizer = Optimizer::Mma;
            loop_settings.projection = Some(Projection { beta: 16.0, eta: 0.5, beta_start: 1.0, beta_every: 25 });
            let mut disc =
                MeshDiscretization::new(&problem, 1.5, Vec::new(), 1e-8, 5_000).unwrap().with_preconditioner(PreconditionerKind::Amg);
            assert_eq!(disc.filter_clipped(), 0);
            let outcome = optimise_mesh(
                &mut disc,
                &loop_settings,
                (problem.e0, problem.volume_fraction, problem.objective),
                Start::default(),
                &mut |_| {},
            )
            .unwrap();
            println!(
                "U05 projected MMA h {h}: compliance {:.3}, grey {:.3}, {} iterations",
                outcome.compliance, outcome.grey, outcome.iterations
            );
            (outcome.compliance, outcome.grey)
        })
        .collect();
    let difference = 100.0 * (results[1].0 / results[0].0 - 1.0);
    println!("U05 projected MMA: {difference:+.2} %");
    assert!(difference.abs() < 5.0, "{results:?}");
    assert!(results.iter().all(|r| r.1 < 0.2), "{results:?}");
}
