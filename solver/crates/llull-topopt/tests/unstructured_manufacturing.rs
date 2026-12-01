//! TOP-U U5: symmetry orbits (mirrored-element pairing) and extrusion columns (centroid binning) on a mesh study, UNSTRUCTURED_SPEC §15.

mod support;

use llull_topopt::filter::FilterKind;
use llull_topopt::simp::{Optimizer, Outcome, Settings, Start};
use llull_topopt::unstructured::groups::{DesignGroups, Manufacturing, Plane};
use llull_topopt::unstructured::simp::optimise as optimise_mesh;
use llull_topopt::unstructured::{MeshDiscretization, MeshProblem, Role};
use serde_json::json;
use support::{clamped_problem, folder, write_job, TetMesh};

/// A cantilever of `nx × ny × 2 nzh` Kuhn hexahedra, mirror-symmetric about z = nzh h.
fn mirrored_z(cells: [usize; 3], h: f64) -> TetMesh {
    let half = TetMesh::structured([cells[0], cells[1], cells[2]], [h; 3]);
    half.mirrored(2, cells[2] as f64 * h)
}

fn settings(filter: FilterKind, iterations: usize, optimizer: Optimizer) -> Settings {
    Settings { filter, radius: 1.5, max_iterations: iterations, optimizer, change_tol: 0.0, ..Settings::default() }
}

fn run(problem: &MeshProblem, s: &Settings, manufacturing: &Manufacturing) -> (Outcome, Option<DesignGroups>) {
    let mut disc = MeshDiscretization::new(problem, s.radius, Vec::new(), s.pcg_tolerance, s.pcg_max_iterations)
        .unwrap()
        .with_manufacturing(manufacturing)
        .unwrap_or_else(|e| panic!("{}: {}", e.code, e.message));
    let groups = disc.design_groups().cloned();
    let outcome =
        optimise_mesh(&mut disc, s, (problem.e0, problem.volume_fraction, problem.objective), Start::default(), &mut |_| {}).unwrap();
    (outcome, groups)
}

fn refused(problem: &MeshProblem, manufacturing: &Manufacturing) -> (String, String) {
    let disc = MeshDiscretization::new(problem, 1.5, Vec::new(), 1e-10, 1000).unwrap();
    let error = disc.with_manufacturing(manufacturing).err().expect("the study must be refused");
    (error.code.to_string(), error.message)
}

fn planes(planes: &[Plane]) -> Manufacturing {
    Manufacturing { planes: planes.to_vec(), extrusion: None }
}

/// Element index of the centroid mirrored through `axis = at`, found independently of the code under test.
fn mirror_of(centroids: &[[f64; 3]], e: usize, axis: usize, at: f64) -> usize {
    let mut p = centroids[e];
    p[axis] = 2.0 * at - p[axis];
    (0..centroids.len())
        .min_by(|&a, &b| {
            let d = |i: usize| (0..3).map(|k| (centroids[i][k] - p[k]).powi(2)).sum::<f64>();
            d(a).total_cmp(&d(b))
        })
        .unwrap()
}

#[test]
fn a_symmetric_cantilever_gives_a_symmetric_field_near_the_unconstrained_optimum() {
    let mesh = mirrored_z([6, 3, 2], 1.0);
    let problem = clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4);
    let centroids = mesh.centroids();
    let at = 2.0;
    for (filter, optimizer) in [(FilterKind::Sensitivity, Optimizer::Oc), (FilterKind::Density, Optimizer::Mma)] {
        let s = settings(filter, 25, optimizer);
        let (free, none) = run(&problem, &s, &Manufacturing::default());
        assert!(none.is_none());
        let (symmetric, groups) = run(&problem, &s, &planes(&[Plane::Xy]));
        let groups = groups.expect("pairs");
        assert_eq!((groups.count(), groups.grouped_elements()), (mesh.elements() / 2, mesh.elements()), "no element lies on the plane");
        for e in 0..mesh.elements() {
            let m = mirror_of(&centroids, e, 2, at);
            assert!((symmetric.x_phys[e] - symmetric.x_phys[m]).abs() <= 1e-12, "{filter:?}: element {e} and its mirror {m}");
            assert!((symmetric.x[e] - symmetric.x[m]).abs() <= 1e-12);
        }
        let gap = (symmetric.compliance - free.compliance).abs() / free.compliance;
        assert!(gap < 0.01, "{filter:?}: symmetric {} against free {} ({gap})", symmetric.compliance, free.compliance);
        assert!((symmetric.volume - 0.4).abs() < 5e-3, "volume {}", symmetric.volume);
    }
}

#[test]
fn orbits_are_pairs_quads_and_octets() {
    for c3d10 in [false, true] {
        let mirrored = |planes: usize| {
            let mut mesh = TetMesh::structured([2, 2, 2], [1.0; 3]);
            for (axis, _) in [2usize, 1, 0].iter().enumerate().take(planes) {
                mesh = mesh.mirrored([2usize, 1, 0][axis], 2.0);
            }
            if c3d10 {
                mesh.into_c3d10()
            } else {
                mesh
            }
        };
        for (count, wanted, size) in
            [(1, vec![Plane::Xy], 2), (2, vec![Plane::Xy, Plane::Xz], 4), (3, vec![Plane::Xy, Plane::Xz, Plane::Yz], 8)]
        {
            let mesh = mirrored(count);
            let problem = clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4);
            let disc =
                MeshDiscretization::new(&problem, 1.5, Vec::new(), 1e-10, 1000).unwrap().with_manufacturing(&planes(&wanted)).unwrap();
            let groups = disc.design_groups().unwrap();
            // the generic elements fill the full orbit and the orbit order is by smallest member
            assert!(groups.members().iter().all(|g| g.len() == size), "c3d10 {c3d10}");
            assert_eq!(groups.grouped_elements(), mesh.elements());
            assert!(groups.members().windows(2).all(|w| w[0][0] < w[1][0]));
            assert!(groups.members().iter().all(|g| g.windows(2).all(|w| w[0] < w[1])));
            let again =
                MeshDiscretization::new(&problem, 1.5, Vec::new(), 1e-10, 1000).unwrap().with_manufacturing(&planes(&wanted)).unwrap();
            assert_eq!(again.design_groups(), disc.design_groups(), "deterministic");
        }
    }
}

/// A mirrored mesh whose element size grows 40-fold along x: the pairing of the large elements must not probe a cube of cells per element.
#[test]
fn pairing_a_graded_mesh_is_not_quadratic() {
    let mut half = TetMesh::structured([30, 3, 1], [1.0; 3]);
    for p in &mut half.nodes {
        p[0] = 0.05 * p[0] + (p[0] / 30.0).powi(4) * 60.0;
    }
    let mesh = half.mirrored(2, 1.0);
    let problem = clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4);
    let started = std::time::Instant::now();
    let disc = MeshDiscretization::new(&problem, 1.5, Vec::new(), 1e-10, 1000).unwrap().with_manufacturing(&planes(&[Plane::Xy])).unwrap();
    let elapsed = started.elapsed().as_secs_f64();
    assert_eq!(disc.design_groups().unwrap().count(), mesh.elements() / 2);
    assert!(elapsed < 20.0, "{} elements took {elapsed:.1} s", mesh.elements());
}

#[test]
fn a_resumed_symmetric_run_continues_bit_for_bit() {
    let mesh = mirrored_z([4, 2, 1], 1.0);
    let problem = clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4);
    let settings =
        json!({ "optimizer": "mma", "filter": { "kind": "density", "radius": 1.5 }, "projection": { "beta": 4, "betaEvery": 3 } });
    support::checkpoint_equals_whole("sym-resume", &problem, json!({ "symmetry": ["XY"] }), settings.clone(), 8, 2);
    let extruded = TetMesh::structured([5, 3, 3], [1.0; 3]);
    let problem = clamped_problem(&extruded, [0.0, -1.0, 0.0], 0.4);
    support::checkpoint_equals_whole(
        "extrusion-resume",
        &problem,
        json!({}),
        json!({ "extrusion": "z", "filter": settings["filter"], "optimizer": "mma", "projection": settings["projection"] }),
        7,
        1,
    );
}

#[test]
fn an_asymmetric_mesh_is_refused_with_a_count_and_examples() {
    // the Kuhn mesh splits every cube along 000-111: its mirror image uses the other diagonal
    let kuhn = TetMesh::structured([4, 2, 2], [1.0; 3]);
    let (code, message) = refused(&clamped_problem(&kuhn, [0.0, -1.0, 0.0], 0.4), &planes(&[Plane::Xy]));
    assert_eq!(code, "TOP_SYMMETRY_UNPAIRED");
    assert!(message.contains("symmetry plane XY") && message.contains("e.g."), "{message}");
    // the upper half sheared by 0.6 edges: a mirrored centroid lands further than a quarter of the local edge from its partner
    let mut mesh = mirrored_z([4, 2, 1], 1.0);
    mesh.nodes.iter_mut().filter(|p| p[2] > 1.0 + 1e-9).for_each(|p| p[0] += 0.6);
    let (code, _) = refused(&clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4), &planes(&[Plane::Xy]));
    assert_eq!(code, "TOP_SYMMETRY_UNPAIRED");
    // a keep-in on one side only: its mirror is a design element of another role
    let mesh = mirrored_z([4, 2, 1], 1.0);
    let mut problem = clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4);
    problem.roles[0] = Role::KeepIn;
    let (code, message) = refused(&problem, &planes(&[Plane::Xy]));
    assert_eq!(code, "TOP_SYMMETRY_UNPAIRED");
    assert!(message.contains("not a design element"), "{message}");
}

#[test]
fn symmetry_planes_are_deduplicated_and_an_empty_request_is_the_plain_path() {
    let mesh = mirrored_z([4, 2, 1], 1.0);
    let problem = clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4);
    let (_, doubled) = run(&problem, &settings(FilterKind::Sensitivity, 2, Optimizer::Oc), &planes(&[Plane::Xy, Plane::Xy]));
    let (_, single) = run(&problem, &settings(FilterKind::Sensitivity, 2, Optimizer::Oc), &planes(&[Plane::Xy]));
    assert_eq!(doubled, single);
    let (plain, groups) = run(&problem, &settings(FilterKind::Sensitivity, 3, Optimizer::Oc), &Manufacturing::default());
    let (viewed, _) =
        run(&problem, &settings(FilterKind::Sensitivity, 3, Optimizer::Oc), &Manufacturing { planes: vec![], extrusion: None });
    assert!(groups.is_none());
    assert_eq!(plain.x.iter().map(|v| v.to_bits()).collect::<Vec<_>>(), viewed.x.iter().map(|v| v.to_bits()).collect::<Vec<_>>());
}

#[test]
fn an_extruded_field_is_constant_along_the_axis() {
    let mesh = TetMesh::structured([6, 4, 5], [1.0; 3]);
    let problem = clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4);
    let centroids = mesh.centroids();
    let manufacturing = Manufacturing { planes: vec![], extrusion: Some(2) };
    for (filter, optimizer) in [(FilterKind::Sensitivity, Optimizer::Oc), (FilterKind::Density, Optimizer::Mma)] {
        let s = settings(filter, 20, optimizer);
        let (extruded, groups) = run(&problem, &s, &manufacturing);
        let groups = groups.expect("columns");
        // 6 x 4 columns of the one-element cell grid; every group holds the 6 x 5 tetrahedra of its cell
        assert_eq!((groups.count(), groups.grouped_elements()), (24, mesh.elements()));
        for e in 0..mesh.elements() {
            for f in 0..e {
                if (centroids[e][0] - centroids[f][0]).abs() < 1e-9 && (centroids[e][1] - centroids[f][1]).abs() < 1e-9 {
                    assert!((extruded.x_phys[e] - extruded.x_phys[f]).abs() <= 1e-12, "{filter:?}: same column, elements {e} and {f}");
                }
            }
        }
        for group in groups.members() {
            assert!(group.iter().all(|&e| extruded.x_phys[e] == extruded.x_phys[group[0]]), "{filter:?}: a column is exactly uniform");
        }
        let (free, _) = run(&problem, &s, &Manufacturing::default());
        assert!(extruded.compliance >= 0.99 * free.compliance, "extruded {} free {}", extruded.compliance, free.compliance);
    }
}

#[test]
fn a_column_that_mixes_keep_in_and_keep_out_is_refused() {
    let mesh = TetMesh::structured([4, 3, 4], [1.0; 3]);
    let mut problem = clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4);
    let centroids = mesh.centroids();
    let high = (0..mesh.elements()).find(|&e| centroids[e][2] > 3.0).unwrap();
    let low = (0..mesh.elements())
        .find(|&e| {
            centroids[e][2] < 1.0
                && (centroids[e][0] - centroids[high][0]).abs() < 0.2
                && (centroids[e][1] - centroids[high][1]).abs() < 0.2
        })
        .unwrap();
    (problem.roles[low], problem.roles[high]) = (Role::KeepIn, Role::KeepOut);
    let (code, message) = refused(&problem, &Manufacturing { planes: vec![], extrusion: Some(2) });
    assert_eq!(code, "TOP_EXTRUSION_COLUMN_MIXED");
    assert!(message.contains("keep-in") && message.contains("keep-out"), "{message}");
    // along x the same two elements are in different columns
    let disc = MeshDiscretization::new(&problem, 1.5, Vec::new(), 1e-10, 1000).unwrap();
    assert!(disc.with_manufacturing(&Manufacturing { planes: vec![], extrusion: Some(0) }).is_ok());
}

#[test]
fn the_reduction_operators_are_a_projector_and_its_adjoint() {
    let groups = DesignGroups::from_members(vec![vec![0, 1], vec![3, 4]]);
    let weights = [1.0, 2.0, 3.0, 1.0, 5.0, 1.0];
    let x = [0.2, 0.8, 0.5, 0.1, 0.9, 0.4];
    let d = [1.0, -2.0, 0.5, 3.0, 0.25, -1.0];
    let p = groups.mean(&x, &weights);
    assert_eq!(groups.mean(&p, &weights), p, "idempotent");
    let left: f64 = p.iter().zip(&d).map(|(a, b)| a * b).sum();
    let right: f64 = x.iter().zip(groups.mean_adjoint(&d, &weights)).map(|(a, b)| a * b).sum();
    assert!((left - right).abs() < 1e-14, "{left} {right}");
    let mut reduced = d.to_vec();
    groups.reduce_sum(&mut reduced);
    assert_eq!(reduced, [-1.0, -1.0, 0.5, 3.25, 3.25, -1.0]);
    let mut start = x.to_vec();
    groups.consolidate(&mut start, &weights);
    assert!((start[0] - (0.2 + 1.6) / 3.0).abs() < 1e-15 && start[0] == start[1]);
    let mut spread = start.clone();
    spread[1] = 0.0;
    groups.broadcast(&mut spread);
    assert_eq!(spread[1], spread[0]);
    assert_eq!(groups.representatives(&[0, 1, 2, 3, 4, 5]), vec![0, 2, 3, 5]);
}

#[test]
fn the_job_reads_symmetry_and_extrusion_and_reports_them() {
    let mesh = mirrored_z([4, 2, 1], 1.0);
    let problem = clamped_problem(&mesh, [0.0, -1.0, 0.0], 0.4);
    let dir = folder("manufacturing");
    let mut json = write_job(&dir, &problem, json!({ "maxIterations": 6, "extrusion": "x" }));
    json["symmetry"] = json!(["XY", "XY"]);
    std::fs::write(dir.join("job.json"), json.to_string()).unwrap();
    llull_topopt::job::run(&dir, &mut Vec::new()).unwrap_or_else(|e| panic!("{}: {}", e.code, e.message));
    let result: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("result.json")).unwrap()).unwrap();
    assert_eq!(result["manufacturing"]["symmetry"], json!(["XY"]));
    assert_eq!(result["manufacturing"]["extrusion"], json!("x"));
    assert!(result["manufacturing"]["groups"].as_u64().unwrap() > 0);
    let bytes = std::fs::read(dir.join("xPhys.f32")).unwrap();
    let phys: Vec<f32> = bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let centroids = mesh.centroids();
    for e in 0..mesh.elements() {
        assert_eq!(phys[e], phys[mirror_of(&centroids, e, 2, 1.0)]);
    }
    let plain = folder("plain");
    let json = write_job(&plain, &problem, json!({ "maxIterations": 2 }));
    std::fs::write(plain.join("job.json"), json.to_string()).unwrap();
    llull_topopt::job::run(&plain, &mut Vec::new()).unwrap();
    let result: serde_json::Value = serde_json::from_slice(&std::fs::read(plain.join("result.json")).unwrap()).unwrap();
    assert_eq!(result["manufacturing"], json!({ "symmetry": [], "groups": 0, "groupedElements": 0 }));
}
