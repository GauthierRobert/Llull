//! Hidden-line trace: silhouette / crease edges, hidden pieces behind another body, cut lines, the job folder round trip and thread-count independence.

use llull_hlr::trace::trace;
use llull_hlr::{snap, Body, View};

fn shifted(positions: &[f64], by: [f64; 3]) -> Vec<f64> {
    positions.chunks_exact(3).flat_map(|p| [p[0] + by[0], p[1] + by[1], p[2] + by[2]]).collect()
}

/// Two triangles per face of the box [x0, x1] x [y0, y1] x [z0, z1], outward normals.
fn cuboid(min: [f64; 3], max: [f64; 3]) -> Vec<f64> {
    let c = |x: usize, y: usize, z: usize| {
        [if x == 0 { min[0] } else { max[0] }, if y == 0 { min[1] } else { max[1] }, if z == 0 { min[2] } else { max[2] }]
    };
    let quads: [[[f64; 3]; 4]; 6] = [
        [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
        [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
        [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
        [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
        [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
        [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
    ];
    let mut out = Vec::new();
    for q in quads {
        for tri in [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] {
            for p in tri {
                out.extend_from_slice(&p);
            }
        }
    }
    out
}

/// Plan (viewer +z), rectangle 0..100.
fn plan(rect: [f64; 4], low: f64, high: f64) -> View {
    View { viewer: [0.0, 0.0, 1.0], u_axis: 0, u_sign: 1.0, v_axis: 1, depth_axis: 2, rect, low, high, viewer_plane: high }
}

/// South elevation: viewer at -y, u = x, v = z.
fn south(rect: [f64; 4], low: f64, high: f64) -> View {
    View { viewer: [0.0, -1.0, 0.0], u_axis: 0, u_sign: 1.0, v_axis: 2, depth_axis: 1, rect, low, high, viewer_plane: low }
}

fn pieces(values: &[f64]) -> usize {
    values.len() / 4
}

#[test]
fn a_lone_cuboid_draws_its_outline_in_plan() {
    let cube = cuboid([10.0, 10.0, 0.0], [40.0, 30.0, 20.0]);
    let lines = trace(&plan([0.0, 0.0, 100.0, 100.0], -10.0, 100.0), &[Body { positions: &cube, want_hidden: true }]);
    assert!(pieces(&lines[0].visible) >= 4);
    assert!(lines[0].hidden.is_empty());
    assert!(lines[0].produced >= 4);
    for v in &lines[0].visible {
        assert!((0.0..=100.0).contains(v));
    }
}

#[test]
fn a_body_behind_another_is_hidden_and_only_kept_when_wanted() {
    // seen from the south: the block at y 0..10 hides the block at y 50..60 behind it
    let front = cuboid([0.0, 0.0, 0.0], [60.0, 10.0, 60.0]);
    let back = cuboid([20.0, 50.0, 10.0], [40.0, 60.0, 30.0]);
    let view = south([0.0, 0.0, 100.0, 100.0], -100.0, 100.0);
    let wanted = trace(&view, &[Body { positions: &front, want_hidden: false }, Body { positions: &back, want_hidden: true }]);
    assert!(wanted[1].visible.is_empty());
    assert!(pieces(&wanted[1].hidden) >= 4);
    let dropped = trace(&view, &[Body { positions: &front, want_hidden: false }, Body { positions: &back, want_hidden: false }]);
    assert!(dropped[1].hidden.is_empty());
    assert!(dropped[1].visible.is_empty());
    assert!(dropped[1].produced > 0);
    assert_eq!(wanted[0].visible, dropped[0].visible);
    // contact is not occlusion: with the same block moved away to the side, the back block is drawn in full
    let aside = cuboid([70.0, 50.0, 10.0], [90.0, 60.0, 30.0]);
    let free = trace(&view, &[Body { positions: &front, want_hidden: false }, Body { positions: &aside, want_hidden: true }]);
    assert!(free[1].hidden.is_empty());
    assert!(pieces(&free[1].visible) >= 4);
}

#[test]
fn a_cut_draws_lines_on_the_viewer_side_plane() {
    let tall = cuboid([10.0, 10.0, 0.0], [40.0, 30.0, 80.0]);
    let whole = trace(&plan([0.0, 0.0, 100.0, 100.0], -10.0, 100.0), &[Body { positions: &tall, want_hidden: false }]);
    let cut = trace(&plan([0.0, 0.0, 100.0, 100.0], -10.0, 40.0), &[Body { positions: &tall, want_hidden: false }]);
    assert!(pieces(&cut[0].visible) >= 4);
    assert!(cut[0].produced > whole[0].produced, "the cutting plane adds the section outline");
    let gone = trace(&plan([0.0, 0.0, 100.0, 100.0], 200.0, 300.0), &[Body { positions: &tall, want_hidden: false }]);
    assert_eq!(gone[0].produced, 0);
}

#[test]
fn coordinates_are_snapped_to_a_thousandth() {
    assert_eq!(snap(1.0004), 1.0);
    assert_eq!(snap(1.0005), 1.001);
    assert_eq!(snap(-1.0005), -1.0);
    let cube = cuboid([10.123_456, 10.0, 0.0], [40.0, 30.987_654, 20.0]);
    let lines = trace(&plan([0.0, 0.0, 100.0, 100.0], -10.0, 100.0), &[Body { positions: &cube, want_hidden: false }]);
    for v in &lines[0].visible {
        assert_eq!(*v, snap(*v));
    }
}

#[test]
fn the_output_does_not_depend_on_the_thread_count() {
    let bodies: Vec<Vec<f64>> = (0..12)
        .map(|i| {
            cuboid(
                [f64::from(i) * 8.0, f64::from(i % 3) * 7.0, 0.0],
                [f64::from(i) * 8.0 + 6.0, f64::from(i % 3) * 7.0 + 30.0, 20.0 + f64::from(i)],
            )
        })
        .collect();
    let run = |threads: usize| {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
        pool.install(|| {
            let list: Vec<Body> = bodies.iter().map(|b| Body { positions: b, want_hidden: true }).collect();
            trace(&south([0.0, 0.0, 120.0, 60.0], -100.0, 100.0), &list)
        })
    };
    assert_eq!(run(1), run(4));
}

#[test]
fn a_job_folder_round_trips_and_a_bad_one_is_refused() {
    let folder = std::env::temp_dir().join(format!("llull-hlr-test-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let cube = cuboid([10.0, 10.0, 0.0], [40.0, 30.0, 20.0]);
    let bytes: Vec<u8> = cube.iter().flat_map(|v| v.to_le_bytes()).collect();
    std::fs::write(folder.join("positions.f64"), bytes).unwrap();
    let job = serde_json::json!({
        "version": 1,
        "algorithm": llull_hlr::ALGORITHM,
        "view": { "viewer": [0, 0, 1], "uAxis": 0, "uSign": 1, "vAxis": 1, "depthAxis": 2, "rect": [0, 0, 100, 100], "low": -10, "high": 100, "viewerPlane": 100 },
        "bodies": [{ "triangles": 12, "wantHidden": false }]
    });
    std::fs::write(folder.join("job.json"), job.to_string()).unwrap();
    let mut sink: Vec<u8> = Vec::new();
    let outputs = llull_hlr::run(&folder, &mut sink).unwrap();
    assert_eq!(outputs.iter().map(|o| o.path.as_str()).collect::<Vec<_>>(), ["visible.f64", "hidden.f64", "result.json"]);
    let result: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("result.json")).unwrap()).unwrap();
    assert!(result["bodies"][0]["visible"].as_u64().unwrap() >= 16);
    std::fs::write(folder.join("positions.f64"), [0u8; 8]).unwrap();
    assert_eq!(llull_hlr::run(&folder, &mut sink).unwrap_err().code, "HLR_INPUT");
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_translated_body_draws_the_same_pieces_shifted_even_at_site_coordinates() {
    let front = cuboid([0.0, 0.0, 0.0], [60.0, 10.0, 60.0]);
    let back = cuboid([20.0, 50.0, 10.0], [40.0, 60.0, 30.0]);
    let reference = trace(
        &south([-100.0, -100.0, 200.0, 200.0], -1000.0, 1000.0),
        &[Body { positions: &front, want_hidden: false }, Body { positions: &back, want_hidden: true }],
    );
    for offset in [2_200_000.0, 12_000_000.0, 500_000_000.0] {
        let by = [offset, 3.0 * offset, 0.0];
        let (f, b) = (shifted(&front, by), shifted(&back, by));
        let rect = [by[0] - 100.0, -100.0, by[0] + 200.0, 200.0];
        let moved = trace(
            &south(rect, by[1] - 1000.0, by[1] + 1000.0),
            &[Body { positions: &f, want_hidden: false }, Body { positions: &b, want_hidden: true }],
        );
        for (a, m) in reference.iter().zip(&moved) {
            assert_eq!(a.produced, m.produced, "offset {offset}");
            assert_eq!(a.visible.len(), m.visible.len(), "offset {offset}");
            assert_eq!(a.hidden.len(), m.hidden.len(), "offset {offset}");
            for (pa, pm) in a.visible.chunks_exact(2).zip(m.visible.chunks_exact(2)) {
                assert!((pa[0] + by[0] - pm[0]).abs() < 2e-3 && (pa[1] - pm[1]).abs() < 2e-3, "offset {offset}");
            }
        }
    }
}

#[test]
fn a_non_finite_input_is_refused() {
    let folder = std::env::temp_dir().join(format!("llull-hlr-nan-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let mut cube = cuboid([0.0, 0.0, 0.0], [1.0, 1.0, 1.0]);
    cube[4] = f64::INFINITY;
    std::fs::write(folder.join("positions.f64"), cube.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
    let job = serde_json::json!({
        "version": 1,
        "algorithm": llull_hlr::ALGORITHM,
        "view": { "viewer": [0, 0, 1], "uAxis": 0, "uSign": 1, "vAxis": 1, "depthAxis": 2, "rect": [0, 0, 1, 1], "low": -1, "high": 1, "viewerPlane": 1 },
        "bodies": [{ "triangles": 12, "wantHidden": false }]
    });
    std::fs::write(folder.join("job.json"), job.to_string()).unwrap();
    assert_eq!(llull_hlr::run(&folder, &mut Vec::new()).unwrap_err().code, "HLR_INPUT");
    let stale = job.to_string().replace(llull_hlr::ALGORITHM, "llull-hlr/1");
    std::fs::write(folder.join("job.json"), stale).unwrap();
    assert_eq!(llull_hlr::run(&folder, &mut Vec::new()).unwrap_err().code, "HLR_INPUT");
    let _ = std::fs::remove_dir_all(&folder);
}
