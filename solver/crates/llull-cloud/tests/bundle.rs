//! FR-SCN-25: multi-station bundle adjustment on a synthetic room scanned from four stations around a loop, with seeded perturbations
//! of the pairwise transforms; the named refusals; determinism across thread counts; the op job end to end.

mod common;

use common::temp_dir;
use llull_cloud::asset;
use llull_cloud::bundle::{
    check_graph, register_bundle, BundleEdge, BundleResult, BundleSettings, MAX_EDGES, MAX_ITERATIONS, MAX_STATIONS,
};
use llull_cloud::cloud::Vec3;
use llull_cloud::kdtree::Rng;
use llull_cloud::linalg::{self, invert_affine, multiply, rigid, rotation_angle_deg, Mat4};
use llull_cloud::read::{read, ImportOptions};
use llull_cloud::register::quaternion_matrix;

fn sample(rng: &mut Rng, n: usize, f: impl Fn(f64, f64) -> Vec3) -> Vec<Vec3> {
    (0..n).map(|_| f(rng.unit(), rng.unit())).collect()
}

/// An 8 x 6 x 3 room (floor, ceiling, four walls) with a cabinet, a ramp and a round column, 2 mm noise.
fn room() -> Vec<Vec3> {
    let mut rng = Rng::new(7);
    let mut p = Vec::new();
    p.extend(sample(&mut rng, 14000, |u, v| [u * 8.0, v * 6.0, 0.0]));
    p.extend(sample(&mut rng, 9000, |u, v| [u * 8.0, v * 6.0, 3.0]));
    p.extend(sample(&mut rng, 8000, |u, v| [u * 8.0, 0.0, v * 3.0]));
    p.extend(sample(&mut rng, 8000, |u, v| [u * 8.0, 6.0, v * 3.0]));
    p.extend(sample(&mut rng, 6000, |u, v| [0.0, u * 6.0, v * 3.0]));
    p.extend(sample(&mut rng, 6000, |u, v| [8.0, u * 6.0, v * 3.0]));
    p.extend(sample(&mut rng, 3000, |u, v| [2.0 + u * 1.2, 1.0 + v * 0.8, 1.1]));
    p.extend(sample(&mut rng, 2500, |u, v| [2.0 + u * 1.2, 1.0, v * 1.1]));
    p.extend(sample(&mut rng, 2000, |u, v| [2.0, 1.0 + u * 0.8, v * 1.1]));
    p.extend(sample(&mut rng, 4000, |u, v| [5.0 + u * 2.0, 3.5 + v * 1.5, u * 1.0]));
    p.extend(sample(&mut rng, 3000, |u, v| {
        let t = std::f64::consts::TAU * u;
        [6.0 + 0.35 * t.cos(), 1.5 + 0.35 * t.sin(), v * 3.0]
    }));
    let mut noise = Rng::new(99);
    p.iter()
        .map(|q| [q[0] + 0.004 * (noise.unit() - 0.5), q[1] + 0.004 * (noise.unit() - 0.5), q[2] + 0.004 * (noise.unit() - 0.5)])
        .collect()
}

const STATIONS: [([f64; 3], f64); 4] =
    [([1.5, 1.5, 1.2], 0.0), ([6.5, 1.5, 1.2], 70.0), ([6.5, 4.5, 1.2], 150.0), ([1.5, 4.5, 1.2], -100.0)];

/// Station k's frame in the room: rotation about z (with a small tilt) at its position.
fn station_pose(k: usize) -> Mat4 {
    let (position, yaw) = STATIONS[k];
    let half = yaw.to_radians() / 2.0;
    let tilt = 0.01 * k as f64;
    let q = [half.cos(), tilt, -tilt / 2.0, half.sin()];
    let length = q.iter().map(|v| v * v).sum::<f64>().sqrt();
    rigid(&quaternion_matrix(q.map(|v| v / length)), &position)
}

/// Station clouds as placed (each in its own frame, visibility ball radius 5.2 m) and the true correction of each to station 0's frame.
fn scene() -> (Vec<Vec<Vec3>>, Vec<Mat4>) {
    let world = room();
    let clouds = (0..4)
        .map(|k| {
            let inverse = invert_affine(&station_pose(k)).unwrap();
            world.iter().filter(|p| linalg::distance(p, &STATIONS[k].0) <= 5.2).map(|p| linalg::apply(&inverse, p)).collect()
        })
        .collect();
    let first = invert_affine(&station_pose(0)).unwrap();
    (clouds, (0..4).map(|k| multiply(&first, &station_pose(k))).collect())
}

fn relative(truth: &[Mat4], a: usize, b: usize) -> Mat4 {
    multiply(&invert_affine(&truth[a]).unwrap(), &truth[b])
}

/// `truth` edge transform of a -> b composed with a seeded perturbation: `sigma_deg` rotation, `sigma_m` translation per edge.
fn perturbed(truth: &[Mat4], a: usize, b: usize, rng: &mut Rng, sigma_deg: f64, sigma_m: f64) -> Mat4 {
    let mut gauss = || (0..12).map(|_| rng.unit()).sum::<f64>() - 6.0;
    let w = [gauss(), gauss(), gauss()].map(|v| (v * sigma_deg).to_radians());
    let angle = (w[0] * w[0] + w[1] * w[1] + w[2] * w[2]).sqrt().max(1e-12);
    let (s, c) = (angle.sin() / angle, angle.cos());
    let k = [w[0], w[1], w[2]];
    let skew = [[0.0, -k[2], k[1]], [k[2], 0.0, -k[0]], [-k[1], k[0], 0.0]];
    let mut r = [[0.0; 3]; 3];
    for i in 0..3 {
        for j in 0..3 {
            let outer = k[i] * k[j] / (angle * angle);
            r[i][j] = c * f64::from(u8::from(i == j)) + s * skew[i][j] + (1.0 - c) * outer;
        }
    }
    let t = [gauss() * sigma_m, gauss() * sigma_m, gauss() * sigma_m];
    multiply(&relative(truth, a, b), &rigid(&r, &t))
}

fn edges_of(truth: &[Mat4], pairs: &[(usize, usize)], seed: u64) -> Vec<BundleEdge> {
    let mut rng = Rng::new(seed);
    pairs.iter().map(|&(a, b)| BundleEdge { a, b, initial: perturbed(truth, a, b, &mut rng, 0.4, 0.03) }).collect()
}

const LOOP: [(usize, usize); 4] = [(0, 1), (1, 2), (2, 3), (3, 0)];

fn settings() -> BundleSettings {
    BundleSettings { voxel: None, max_points_per_station: 30_000, max_iterations: 30, fixed: 0 }
}

/// Rotation (degrees) and translation (metres) of `found` against `truth`.
fn error(found: &Mat4, truth: &Mat4) -> (f64, f64) {
    let delta = multiply(&invert_affine(truth).unwrap(), found);
    (rotation_angle_deg(&delta), linalg::norm(&[delta[3], delta[7], delta[11]]))
}

fn chain(edges: &[BundleEdge], order: &[usize]) -> Mat4 {
    order.iter().fold(linalg::IDENTITY, |pose, &e| multiply(&pose, &edges[e].initial))
}

fn run() -> (BundleResult, Vec<BundleEdge>, Vec<Mat4>) {
    let (clouds, truth) = scene();
    let edges = edges_of(&truth, &LOOP, 5);
    (register_bundle(&clouds, &edges, &settings()).unwrap(), edges, truth)
}

#[test]
fn the_bundle_closes_the_loop_and_recovers_the_poses() {
    let (result, edges, truth) = run();
    assert!(result.converged, "{result:?}");
    // chained pairwise: station 3 reached through edges 0-1, 1-2, 2-3; the closing edge 3-0 leaves the misclosure
    let chained = error(&chain(&edges, &[0, 1, 2]), &truth[3]);
    let cycle = &result.cycles[0];
    eprintln!(
        "chained station 3: {:.4} deg {:.4} m; loop closure before: {:.4} deg {:.4} m; closing edge rms {:.5} -> {:.5}; overall rms {:.5} -> {:.5}; iterations {}",
        chained.0, chained.1, cycle.rotation_deg_before, cycle.translation_m_before, cycle.closing_rms_before, cycle.closing_rms_after,
        result.rms_before, result.rms_after, result.iterations
    );
    let worst = (1..4).map(|k| error(&result.poses[k], &truth[k])).fold((0.0_f64, 0.0_f64), |a, e| (a.0.max(e.0), a.1.max(e.1)));
    eprintln!("bundle pose error: {:.4} deg {:.5} m", worst.0, worst.1);
    assert!(cycle.rotation_deg_before > 0.2 && cycle.translation_m_before > 0.03, "the perturbed loop must not close: {cycle:?}");
    assert!(worst.0 < 0.01 && worst.1 < 0.001, "poses {worst:?}");
    assert!(worst.1 < chained.1 / 4.0 && worst.0 < chained.0 / 4.0, "bundle {worst:?} against chain {chained:?}");
    assert!(cycle.closing_rms_after < cycle.closing_rms_before / 5.0 && cycle.closing_rms_after < 0.01, "{cycle:?}");
    assert!(result.rms_after < result.rms_before / 5.0, "{result:?}");
    for edge in &result.edges {
        assert!(edge.rms_after <= edge.rms_before && edge.overlap > 0.2, "{edge:?}");
    }
}

#[test]
fn the_gauge_station_stays_fixed_and_the_choice_of_gauge_only_moves_the_frame() {
    let (clouds, truth) = scene();
    let edges = edges_of(&truth, &LOOP, 5);
    let first = register_bundle(&clouds, &edges, &settings()).unwrap();
    assert_eq!(first.poses[0], linalg::IDENTITY);
    let second = register_bundle(&clouds, &edges, &BundleSettings { fixed: 2, ..settings() }).unwrap();
    assert_eq!(second.poses[2], linalg::IDENTITY);
    assert_eq!(second.fixed, 2);
    for (a, b) in [(0, 1), (1, 3), (0, 3)] {
        let d = error(&relative(&second.poses, a, b), &relative(&first.poses, a, b));
        assert!(d.0 < 1e-3 && d.1 < 1e-4, "relative pose {a}-{b} differs by {d:?}");
    }
}

#[test]
fn a_tree_without_loop_and_a_chord_both_adjust() {
    let (clouds, truth) = scene();
    let tree = register_bundle(&clouds, &edges_of(&truth, &[(0, 1), (1, 2), (2, 3)], 6), &settings()).unwrap();
    assert!(tree.cycles.is_empty() && tree.converged);
    let chord = register_bundle(&clouds, &edges_of(&truth, &[(0, 1), (1, 2), (2, 3), (3, 0), (0, 2)], 6), &settings()).unwrap();
    assert_eq!(chord.cycles.len(), 2);
    assert!(chord.cycles.iter().all(|c| c.stations.len() >= 3));
    for (k, expected) in truth.iter().enumerate().skip(1) {
        let e = error(&chord.poses[k], expected);
        assert!(e.0 < 0.05 && e.1 < 0.01, "station {k}: {e:?}");
    }
}

#[test]
fn the_result_is_bit_identical_across_thread_counts() {
    let (clouds, truth) = scene();
    let edges = edges_of(&truth, &LOOP, 5);
    let under = |threads: usize| {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
        serde_json::to_string(&pool.install(|| register_bundle(&clouds, &edges, &settings()).unwrap())).unwrap()
    };
    let one = under(1);
    assert_eq!(one, under(4));
    assert_eq!(one, under(3));
}

fn code(result: Result<BundleResult, llull_cloud::error::CloudError>) -> &'static str {
    result.err().map(|e| e.code).unwrap_or("ok")
}

fn thin(count: usize) -> Vec<Vec<Vec3>> {
    (0..count).map(|_| (0..40).map(|i| [f64::from(i), 0.0, 0.0]).collect()).collect()
}

fn edge(a: usize, b: usize) -> BundleEdge {
    BundleEdge { a, b, initial: linalg::IDENTITY }
}

#[test]
fn bad_graphs_and_caps_are_refused_by_name() {
    let (clouds, truth) = scene();
    let edges = edges_of(&truth, &LOOP, 5);
    // disconnected: station 3 has no edge
    assert_eq!(code(register_bundle(&clouds, &edges[..2], &settings())), "SCN_REG_BUNDLE_DISCONNECTED");
    // two islands
    assert_eq!(code(register_bundle(&clouds, &[edge(0, 1), edge(2, 3)], &settings())), "SCN_REG_BUNDLE_DISCONNECTED");
    for graph in [vec![edge(0, 0)], vec![edge(0, 9)], vec![edge(0, 1), edge(1, 0)]] {
        assert_eq!(code(register_bundle(&clouds, &graph, &settings())), "SCN_REG_BUNDLE_GRAPH");
    }
    assert_eq!(code(register_bundle(&clouds, &edges, &BundleSettings { fixed: 7, ..settings() })), "SCN_REG_BUNDLE_GRAPH");
    let mut bad = edges.clone();
    bad[0].initial[0] = f64::NAN;
    assert_eq!(code(register_bundle(&clouds, &bad, &settings())), "SCN_REG_BUNDLE_GRAPH");
    // caps: stations, edges, points per station
    assert_eq!(code(register_bundle(&clouds[..1], &[edge(0, 1)], &settings())), "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(code(register_bundle(&thin(MAX_STATIONS + 1), &[edge(0, 1)], &settings())), "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(code(register_bundle(&clouds, &[], &settings())), "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(code(register_bundle(&clouds, &vec![edge(0, 1); MAX_EDGES + 1], &settings())), "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(
        code(register_bundle(&clouds, &edges, &BundleSettings { max_points_per_station: 10, ..settings() })),
        "SCN_REG_BUNDLE_LIMIT"
    );
    assert_eq!(
        code(register_bundle(&clouds, &edges, &BundleSettings { max_points_per_station: 1_000_000, ..settings() })),
        "SCN_REG_BUNDLE_LIMIT"
    );
    assert_eq!(code(register_bundle(&clouds, &edges, &BundleSettings { voxel: Some(0.001), ..settings() })), "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(code(register_bundle(&clouds, &edges, &BundleSettings { voxel: Some(-1.0), ..settings() })), "NATIVE_JOB_INPUT");
    // too thin, and no overlap at the initial transform
    assert_eq!(
        code(register_bundle(&thin(2), &[edge(0, 1)], &BundleSettings { voxel: Some(5.0), ..settings() })),
        "SCN_REG_BUNDLE_TOO_FEW_POINTS"
    );
    let mut far = edges.clone();
    far[0].initial = rigid(&[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], &[500.0, 0.0, 0.0]);
    assert_eq!(code(register_bundle(&clouds, &far, &settings())), "SCN_REG_BUNDLE_NO_OVERLAP");
    assert_eq!(code(register_bundle(&[vec![], vec![]], &[edge(0, 1)], &settings())), "SCN_REG_BUNDLE_TOO_FEW_POINTS");
}

#[test]
fn the_op_job_adjusts_station_assets() {
    let root = temp_dir("bundlejob");
    let (clouds, truth) = scene();
    let edges = edges_of(&truth, &LOOP, 5);
    let mut cloud_specs = Vec::new();
    for (k, cloud) in clouds.iter().enumerate() {
        let key = k.to_string().repeat(64);
        let file = root.join(format!("s{k}.csv"));
        let text: String = std::iter::once("x_m,y_m,z_m".to_string())
            .chain(cloud.iter().map(|p| format!("{:.6},{:.6},{:.6}", p[0], p[1], p[2])))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&file, text).unwrap();
        let read_back = read(&file, &ImportOptions::default()).unwrap();
        asset::write(&asset::build(&read_back, &key, &"0".repeat(64), "s.csv", &ImportOptions::default()).unwrap(), &root.join(&key))
            .unwrap();
        cloud_specs.push(serde_json::json!({ "assetKey": key, "dir": root.join(&key), "toDocument": linalg::IDENTITY.to_vec() }));
    }
    let run_job = |kind: &str, params: serde_json::Value| {
        let job = serde_json::json!({ "version": 1, "kind": kind, "clouds": cloud_specs, "params": params });
        let folder = root.join(format!("job-{kind}"));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("job.json"), job.to_string()).unwrap();
        llull_cloud::ops::run(&folder, &mut std::io::sink())
            .map(|_| serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(folder.join("result.json")).unwrap()).unwrap())
    };
    let params = serde_json::json!({ "edges": edges.iter().map(|e| serde_json::json!({ "a": e.a, "b": e.b, "initial": e.initial.to_vec() })).collect::<Vec<_>>() });
    let result = run_job("register_bundle", params).unwrap();
    assert_eq!(result["poses"].as_array().unwrap().len(), 4);
    assert_eq!(result["cycles"].as_array().unwrap().len(), 1);
    assert_eq!(result["device"], "cpu");
    assert!(result["rmsAfter"].as_f64().unwrap() < result["rmsBefore"].as_f64().unwrap());
    // an edge without `initial` means "as placed"; a graph error is refused before any point is read
    let placed = run_job(
        "register_bundle",
        serde_json::json!({ "edges": [{ "a": 0, "b": 1 }, { "a": 1, "b": 2 }, { "a": 2, "b": 3 }], "fixed": 1 }),
    )
    .unwrap();
    assert_eq!(placed["fixed"], 1);
    assert_eq!(
        run_job("register_bundle", serde_json::json!({ "edges": [{ "a": 0, "b": 1 }] })).unwrap_err().code,
        "SCN_REG_BUNDLE_DISCONNECTED"
    );
    assert_eq!(
        run_job("register_bundle", serde_json::json!({ "edges": [{ "a": 0, "b": 1, "initial": [1.0] }] })).unwrap_err().code,
        "NATIVE_JOB_INPUT"
    );
    assert_eq!(run_job("register_bundle", serde_json::json!({})).unwrap_err().code, "NATIVE_JOB_INPUT");
    // a station above the raw load cap is a named bundle limit (crop it), not a generic query limit; bad settings are refused before any read
    let capped = run_job(
        "register_bundle",
        serde_json::json!({ "edges": [{ "a": 0, "b": 1 }, { "a": 1, "b": 2 }, { "a": 2, "b": 3 }], "maxLoadPoints": 100 }),
    )
    .unwrap_err();
    assert_eq!(capped.code, "SCN_REG_BUNDLE_LIMIT");
    assert!(capped.message.contains("crop"), "{}", capped.message);
    assert_eq!(
        run_job(
            "register_bundle",
            serde_json::json!({ "edges": [{ "a": 0, "b": 1 }, { "a": 1, "b": 2 }, { "a": 2, "b": 3 }], "maxIterations": 0 })
        )
        .unwrap_err()
        .code,
        "SCN_REG_BUNDLE_LIMIT"
    );
}

#[test]
fn the_misclosure_does_not_depend_on_where_the_coordinates_start() {
    let (clouds, truth) = scene();
    let edges = edges_of(&truth, &LOOP, 5);
    let near = register_bundle(&clouds, &edges, &settings()).unwrap();
    // the same project in UTM-like coordinates: every station placed 4.6e6 m away, edges conjugated by the translation
    let offset = [4.6e6, 1.0e5, -2.0e3];
    let there = rigid(&[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], &offset);
    let back = invert_affine(&there).unwrap();
    let far_clouds: Vec<Vec<Vec3>> = clouds.iter().map(|c| c.iter().map(|p| linalg::apply(&there, p)).collect()).collect();
    let far_edges: Vec<BundleEdge> =
        edges.iter().map(|e| BundleEdge { initial: multiply(&there, &multiply(&e.initial, &back)), ..e.clone() }).collect();
    let far = register_bundle(&far_clouds, &far_edges, &settings()).unwrap();
    let (n, f) = (&near.cycles[0], &far.cycles[0]);
    eprintln!(
        "misclosure near {:.5} deg {:.5} m, far {:.5} deg {:.5} m",
        n.rotation_deg_before, n.translation_m_before, f.rotation_deg_before, f.translation_m_before
    );
    assert!((n.rotation_deg_before - f.rotation_deg_before).abs() < 1e-6, "{n:?} {f:?}");
    assert!((n.translation_m_before - f.translation_m_before).abs() < 1e-3, "{n:?} {f:?}");
    assert!(f.translation_m_before < 1.0, "the misclosure is measured at the scene, not at the origin: {f:?}");
}

#[test]
fn a_non_rigid_initial_transform_is_refused_before_any_work() {
    let (clouds, truth) = scene();
    let mut scaled = edges_of(&truth, &LOOP, 5);
    scaled[1].initial[0] *= 1.5;
    assert_eq!(code(register_bundle(&clouds, &scaled, &settings())), "SCN_REG_BUNDLE_GRAPH");
    let mut mirrored = edges_of(&truth, &LOOP, 5);
    mirrored[2].initial[0] = -mirrored[2].initial[0];
    mirrored[2].initial[1] = -mirrored[2].initial[1];
    mirrored[2].initial[2] = -mirrored[2].initial[2];
    assert_eq!(code(register_bundle(&clouds, &mirrored, &settings())), "SCN_REG_BUNDLE_GRAPH");
    let mut skewed = edges_of(&truth, &LOOP, 5);
    skewed[0].initial[12] = 1.0;
    assert_eq!(code(register_bundle(&clouds, &skewed, &settings())), "SCN_REG_BUNDLE_GRAPH");
}

#[test]
fn the_settings_are_checked_with_the_graph_before_any_point_is_read() {
    let edges = vec![edge(0, 1)];
    assert!(check_graph(2, &edges, &settings()).is_ok());
    let bad = |s: BundleSettings| check_graph(2, &edges, &s).err().map(|e| e.code);
    assert_eq!(bad(BundleSettings { max_points_per_station: 5, ..settings() }), Some("SCN_REG_BUNDLE_LIMIT"));
    assert_eq!(bad(BundleSettings { max_iterations: 0, ..settings() }), Some("SCN_REG_BUNDLE_LIMIT"));
    assert_eq!(bad(BundleSettings { max_iterations: MAX_ITERATIONS + 1, ..settings() }), Some("SCN_REG_BUNDLE_LIMIT"));
    assert_eq!(bad(BundleSettings { voxel: Some(f64::NAN), ..settings() }), Some("NATIVE_JOB_INPUT"));
    assert_eq!(check_graph(3, &edges, &settings()).err().map(|e| e.code), Some("SCN_REG_BUNDLE_DISCONNECTED"));
}

#[test]
fn the_spacing_is_the_raw_stations_and_a_good_scene_is_fully_constrained() {
    let (result, _, _) = run();
    // 30000-point cap and ~0.08 m voxel: the raw spacing is far below the voxel
    for (k, spacing) in result.station_spacing.iter().enumerate() {
        assert!(*spacing > 0.005 && *spacing < result.voxel / 1.5, "station {k}: raw spacing {spacing} against voxel {}", result.voxel);
    }
    assert!(result.weak_stations.is_empty() && !result.stalled, "{:?}", result.station_conditioning);
    assert!(result.station_conditioning.iter().all(|c| *c > 0.01), "{:?}", result.station_conditioning);
}

#[test]
fn a_misregistered_station_ends_above_twice_its_raw_spacing() {
    let (mut clouds, truth) = scene();
    // station 2 is a 4 % scaled copy: no rigid motion fits it, the RMS stays well above 2 x the raw spacing
    clouds[2] = clouds[2].iter().map(|p| [p[0] * 1.04, p[1] * 1.04, p[2] * 1.04]).collect();
    let edges = edges_of(&truth, &LOOP, 5);
    let result = register_bundle(&clouds, &edges, &settings()).unwrap();
    let gated = |k: usize| {
        let worst = result.edges.iter().filter(|e| e.a == k || e.b == k).map(|e| e.rms_after).fold(0.0, f64::max);
        worst > 2.0 * result.station_spacing[k]
    };
    eprintln!("spacing {:?}, edges {:?}", result.station_spacing, result.edges.iter().map(|e| (e.a, e.b, e.rms_after)).collect::<Vec<_>>());
    assert!(gated(2), "the scaled station must exceed 2 x its raw spacing");
    let (clean, _, _) = run();
    assert!((0..4)
        .all(|k| clean.edges.iter().filter(|e| e.a == k || e.b == k).map(|e| e.rms_after).fold(0.0, f64::max)
            <= 2.0 * clean.station_spacing[k]));
}

#[test]
fn the_iteration_cap_is_not_convergence_and_a_planar_pair_is_weak() {
    let (clouds, truth) = scene();
    let edges = edges_of(&truth, &LOOP, 5);
    let capped = register_bundle(&clouds, &edges, &BundleSettings { max_iterations: 1, ..settings() }).unwrap();
    assert!(!capped.converged && capped.iterations == 1, "{capped:?}");
    // two stations that share only the floor plane: sliding in x, y and turning about z are free
    let mut rng = Rng::new(3);
    let floor = |rng: &mut Rng| -> Vec<Vec3> { (0..4000).map(|_| [rng.unit() * 6.0, rng.unit() * 6.0, 0.0]).collect() };
    let planar = register_bundle(&[floor(&mut rng), floor(&mut rng)], &[edge(0, 1)], &settings()).unwrap();
    assert_eq!(planar.weak_stations, vec![1], "{:?}", planar.station_conditioning);
    assert_eq!(planar.station_conditioning[0], 1.0);
}
