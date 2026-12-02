//! FR-SCN-25 (automatic edges, TECHNICAL_SPEC §13.16): the bundle's edges found from the stations alone, on the asymmetric corner room seen
//! from five stations each in its own far-off frame (as placed, nothing overlaps the truth: rotations up to about 70 degrees, shifts to 4 m).

mod common;

use common::room::{corner_room, corner_stations, error, relative, run_job, station_specs};
use common::temp_dir;
use llull_cloud::bundle::{reduced_stations, register_bundle, register_bundle_from, BundleEdge, BundleResult, BundleSettings, Points};
use llull_cloud::bundle_auto::{
    discover, verify_bridges, Discovered, DiscoverySettings, PairReport, MAX_CANDIDATE_PAIRS, MAX_TOTAL_SAMPLES,
};
use llull_cloud::cloud::Vec3;
use llull_cloud::kdtree::KdTree;
use llull_cloud::linalg::{self, multiply, rigid, Mat4};
use llull_cloud::register::{icp, IcpMethod};

fn settings() -> BundleSettings {
    BundleSettings { voxel: None, max_points_per_station: 30_000, max_iterations: 30, fixed: 0 }
}

fn discovery() -> DiscoverySettings {
    DiscoverySettings { max_candidate_pairs: 45, min_overlap: 0.15, iterations: 6000, seed: 1, voxel: None }
}

fn verdicts(found: &Discovered) -> Vec<(usize, usize, &'static str)> {
    found.discovery.edges.iter().chain(&found.discovery.dropped).map(|p| (p.a, p.b, p.verdict)).collect()
}

#[test]
fn auto_edges_recover_the_poses_as_well_as_explicit_edges_and_report_what_they_dropped() {
    let (clouds, truth) = corner_stations();
    let found = discover(&Points(&clouds), &settings(), &discovery()).unwrap();
    let d = &found.discovery;
    eprintln!("{:?}", verdicts(&found));
    assert_eq!((d.candidates, d.tested, d.truncated), (10, 10, false));
    assert_eq!(d.edges.len(), found.edges.len());
    assert!(d.edges.iter().all(|p| p.verdict == "kept" && p.overlap.unwrap() >= 0.15 && p.inlier_ratio.is_some()), "{d:?}");
    // the symmetric pair is dropped and reported with its rival; a wrong alignment that passes the global tests is caught by its triangle (unit tests of `consistency`)
    let ambiguous = d.dropped.iter().find(|p| p.verdict == "ambiguous").expect("an ambiguous pair is dropped");
    assert!(ambiguous.alternatives >= 1 && ambiguous.strongest_alternative.is_some(), "{ambiguous:?}");
    // the tie-broken drops are named, never silent
    assert!(d.unresolved.iter().all(|u| !u.surviving.is_empty()), "{:?}", d.unresolved);
    for edge in &found.edges {
        let (rotation, translation) = error(&edge.initial, &relative(&truth, edge.a, edge.b));
        assert!(
            rotation < 10.0 && translation < 0.7,
            "kept edge {}-{} is coarse but right: {rotation} deg {translation} m",
            edge.a,
            edge.b
        );
    }
    let auto = register_bundle_from(&Points(&clouds), &found.edges, &settings()).unwrap();
    // the same edges with the TRUE transforms as `initial`: what the explicit mode reaches from a perfect start
    let exact: Vec<BundleEdge> = found.edges.iter().map(|e| BundleEdge { initial: relative(&truth, e.a, e.b), ..e.clone() }).collect();
    let explicit = register_bundle(&clouds, &exact, &settings()).unwrap();
    assert!(auto.converged && auto.weak_stations.is_empty(), "{auto:?}");
    for (k, expected) in truth.iter().enumerate().skip(1) {
        let to_truth = error(&auto.poses[k], expected);
        let to_explicit = error(&auto.poses[k], &explicit.poses[k]);
        eprintln!("station {k}: truth {to_truth:?}, explicit {to_explicit:?}");
        assert!(to_truth.0 < 0.02 && to_truth.1 < 0.002, "station {k}: {to_truth:?}");
        assert!(to_explicit.0 < 0.005 && to_explicit.1 < 0.0005, "station {k} against the explicit start: {to_explicit:?}");
    }
    assert!(auto.rms_after < 0.004 && auto.rms_after < 0.6 * auto.rms_before, "{} -> {}", auto.rms_before, auto.rms_after);
}

/// The whole scene 1e5 m from the origin: the triangle closure is measured at the stations, so the kept and dropped sets do not change.
#[test]
fn the_verdicts_do_not_depend_on_where_the_coordinates_start() {
    let (clouds, _) = corner_stations();
    let offset: Vec<Vec<Vec3>> = clouds.iter().map(|c| c.iter().map(|p| [p[0] + 1.0e5, p[1] - 1.0e5, p[2]]).collect()).collect();
    let (near, far) =
        (discover(&Points(&clouds), &settings(), &discovery()).unwrap(), discover(&Points(&offset), &settings(), &discovery()).unwrap());
    let sorted = |found: &Discovered| {
        let mut all = verdicts(found);
        all.sort_unstable();
        all
    };
    assert_eq!(sorted(&near), sorted(&far));
}

#[test]
fn the_discovery_is_bit_identical_across_thread_counts_and_runs() {
    let (clouds, _) = corner_stations();
    let under = |threads: usize| {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
        pool.install(|| {
            let found = discover(&Points(&clouds), &settings(), &discovery()).unwrap();
            serde_json::to_string(&(&found.discovery, found.edges.iter().map(|e| (e.a, e.b, e.initial)).collect::<Vec<_>>())).unwrap()
        })
    };
    let one = under(1);
    assert_eq!(one, under(4));
}

/// The room next to a copy of itself turned 180 degrees (as in the global registration tests) is station 0; the others see the room once.
#[test]
fn a_symmetric_twin_station_is_dropped_and_the_disconnected_graph_names_its_components() {
    let (mut clouds, _) = corner_stations();
    let twin: Vec<Vec3> = corner_room(1).iter().flat_map(|p| [*p, [12.0 - p[0], -1.0 - p[1], p[2]]]).collect();
    clouds[0] = twin;
    clouds.truncate(4);
    let refusal = discover(&Points(&clouds), &settings(), &discovery()).err().expect("the twin station cannot be linked");
    assert_eq!(refusal.code, "SCN_REG_BUNDLE_DISCONNECTED", "{refusal:?}");
    // station 0 is alone in its component; whether 1-2-3 stay connected depends on the sampling luck of weak pairs and is not pinned
    assert!(refusal.message.contains("[0], ["), "{}", refusal.message);
    for pair in ["0-1 ambiguous", "0-2 ambiguous", "0-3 ambiguous"] {
        assert!(refusal.message.contains(pair), "{pair} in {}", refusal.message);
    }
}

#[test]
fn a_minimum_overlap_drops_the_weaker_pairs_by_name_and_the_rest_still_adjusts() {
    let (clouds, truth) = corner_stations();
    let strict = DiscoverySettings { min_overlap: 0.9, ..discovery() };
    let found = discover(&Points(&clouds), &settings(), &strict).unwrap();
    let weak: Vec<_> = found.discovery.dropped.iter().filter(|p| p.verdict == "low_overlap").collect();
    assert!(!weak.is_empty() && weak.iter().all(|p| p.overlap.unwrap() < 0.9), "{:?}", found.discovery);
    assert!(found.discovery.edges.iter().all(|p| p.overlap.unwrap() >= 0.9));
    let result = register_bundle_from(&Points(&clouds), &found.edges, &settings()).unwrap();
    for (k, expected) in truth.iter().enumerate().skip(1) {
        let e = error(&result.poses[k], expected);
        assert!(e.0 < 0.02 && e.1 < 0.002, "station {k}: {e:?}");
    }
}

#[test]
fn the_candidate_cap_and_the_sample_budget_bound_the_cost_before_any_work() {
    let thin: Vec<Vec<Vec3>> = (0..5).map(|_| (0..400).map(|i| [f64::from(i) * 0.01, f64::from(i % 7), 0.0]).collect()).collect();
    let code = |d: DiscoverySettings| discover(&Points(&thin), &settings(), &d).err().map(|e| e.code).unwrap_or("ok");
    assert_eq!(code(DiscoverySettings { max_candidate_pairs: 0, ..discovery() }), "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(code(DiscoverySettings { max_candidate_pairs: MAX_CANDIDATE_PAIRS + 1, ..discovery() }), "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(code(DiscoverySettings { iterations: 0, ..discovery() }), "SCN_REG_BUNDLE_LIMIT");
    let too_many = u32::try_from(MAX_TOTAL_SAMPLES / 10 + 1).unwrap();
    assert_eq!(code(DiscoverySettings { iterations: too_many, ..discovery() }), "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(code(DiscoverySettings { min_overlap: 0.0, ..discovery() }), "NATIVE_JOB_INPUT");
    assert_eq!(code(DiscoverySettings { min_overlap: 1.5, ..discovery() }), "NATIVE_JOB_INPUT");
    assert_eq!(code(DiscoverySettings { voxel: Some(-1.0), ..discovery() }), "NATIVE_JOB_INPUT");
    assert_eq!(discover(&Points(&thin[..1]), &settings(), &discovery()).err().unwrap().code, "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(
        discover(&Points(&thin), &BundleSettings { fixed: 9, ..settings() }, &discovery()).err().unwrap().code,
        "SCN_REG_BUNDLE_GRAPH"
    );
    // featureless stations cannot be matched: every tested pair is dropped `no_match`, the cap bounds how many are tested, nothing is linked
    let capped = discover(&Points(&thin), &settings(), &DiscoverySettings { max_candidate_pairs: 3, ..discovery() }).err().unwrap();
    assert_eq!(capped.code, "SCN_REG_BUNDLE_DISCONNECTED", "{capped:?}");
    assert!(capped.message.contains("of 3 tested") && capped.message.contains("no_match"), "{}", capped.message);
}

#[test]
fn a_cap_below_the_pairs_a_connection_needs_is_named_in_the_disconnected_refusal() {
    let (clouds, _) = corner_stations();
    // the cap keeps the best-ranked pairs only: two pairs cannot link five stations
    let refusal = discover(&Points(&clouds), &settings(), &DiscoverySettings { max_candidate_pairs: 2, ..discovery() });
    let error = refusal.err().expect("two pairs cannot connect five stations");
    assert_eq!(error.code, "SCN_REG_BUNDLE_DISCONNECTED");
    assert!(error.message.contains("of 2 tested"), "{}", error.message);
}

#[test]
fn the_op_job_discovers_the_edges_of_station_assets() {
    let root = temp_dir("bundleauto");
    let (clouds, truth) = corner_stations();
    let specs = station_specs(&root, &clouds);
    let result = run_job(&root, &specs, "register_bundle", serde_json::json!({ "edges": "auto", "ransacIterations": 3000 })).unwrap();
    let poses = result["poses"].as_array().unwrap();
    assert_eq!(poses.len(), 5);
    let pose = |k: usize| -> Mat4 { serde_json::from_value(poses[k].clone()).unwrap() };
    for (k, expected) in truth.iter().enumerate().skip(1) {
        let e = error(&pose(k), expected);
        assert!(e.0 < 0.05 && e.1 < 0.005, "station {k}: {e:?}");
    }
    let discovery = &result["discovery"];
    assert_eq!(discovery["tested"], 10);
    assert_eq!(discovery["edges"].as_array().unwrap().len(), result["edges"].as_array().unwrap().len());
    assert!(discovery["dropped"].as_array().unwrap().iter().any(|p| p["verdict"] == "ambiguous"));
    assert!(discovery["edges"][0]["coreOverlap"].as_f64().unwrap() > 0.5);
    assert_eq!(result["device"], "cpu");
    // a graph rich in triangles has no bridge; every edge carries its support at the final poses
    assert_eq!(discovery["bridges"], serde_json::json!([]));
    assert!(result["edges"].as_array().unwrap().iter().all(|e| e["support"].as_f64().unwrap() > 0.5));
    // refusals: an unknown `edges` word, a cap above the bound, a disconnected result
    let code = |params: serde_json::Value| run_job(&root, &specs, "register_bundle", params).unwrap_err().code;
    assert_eq!(code(serde_json::json!({ "edges": "manual" })), "NATIVE_JOB_INPUT");
    assert_eq!(code(serde_json::json!({ "edges": "auto", "maxCandidatePairs": 191 })), "SCN_REG_BUNDLE_LIMIT");
    assert_eq!(
        code(serde_json::json!({ "edges": "auto", "maxCandidatePairs": 2, "ransacIterations": 1000 })),
        "SCN_REG_BUNDLE_DISCONNECTED"
    );
}

/// The wrong edge as discovery would produce it: the right edge's start turned 90 degrees about the vertical axis through the moving station's
/// centroid, then POLISHED by ICP onto the fixed station, with the report's overlap and RMS measured at that polished pose.
fn wrong_edge(clouds: &[Vec<Vec3>], edge: &BundleEdge, report: &PairReport, truth: &[Mat4]) -> (BundleEdge, PairReport) {
    let reduced = reduced_stations(&Points(clouds), &settings()).unwrap();
    let turned = multiply(&edge.initial, &quarter_turn_about_centroid(&clouds[edge.b]));
    let polished = icp(&KdTree::build(&reduced[edge.a]), &reduced[edge.b], &turned, IcpMethod::PointToPlane, 60, 0.9);
    let off = error(&polished.transform, &relative(truth, edge.a, edge.b));
    assert!(off.0 > 20.0, "the polished edge {}-{} must be a wrong alignment, it is {off:?} from the truth", edge.a, edge.b);
    let wrong = PairReport { overlap: Some(polished.overlap), rms: Some(polished.rms), ..report.clone() };
    (BundleEdge { initial: polished.transform, ..edge.clone() }, wrong)
}

/// The tree over the first `stations` stations from the discovery's own pairs (each by its (a, b)), the wrong edge polished as above.
fn tree_run(
    clouds: &[Vec<Vec3>],
    found: &Discovered,
    truth: &[Mat4],
    pairs: &[(usize, usize)],
    wrong: Option<usize>,
) -> (Vec<BundleEdge>, Vec<PairReport>, BundleResult) {
    let n = pairs.iter().map(|p| p.0.max(p.1)).max().unwrap() + 1;
    let mut edges = Vec::new();
    let mut reports = Vec::new();
    for (k, &(a, b)) in pairs.iter().enumerate() {
        let at = found.edges.iter().position(|e| (e.a, e.b) == (a, b)).expect("the pair is a kept edge");
        let (edge, report) = (found.edges[at].clone(), found.discovery.edges[at].clone());
        let (edge, report) = if wrong == Some(k) { wrong_edge(clouds, &edge, &report, truth) } else { (edge, report) };
        edges.push(edge);
        reports.push(report);
    }
    let result = register_bundle_from(&Points(&clouds[..n]), &edges, &settings()).unwrap();
    (edges, reports, result)
}

fn diagonal_of(clouds: &[Vec<Vec3>], a: usize, b: usize) -> f64 {
    [a, b]
        .iter()
        .map(|&k| {
            let low = (0..3).map(|d| clouds[k].iter().map(|p| p[d]).fold(f64::INFINITY, f64::min)).collect::<Vec<_>>();
            let high = (0..3).map(|d| clouds[k].iter().map(|p| p[d]).fold(f64::NEG_INFINITY, f64::max)).collect::<Vec<_>>();
            (0..3).map(|d| (high[d] - low[d]).powi(2)).sum::<f64>().sqrt()
        })
        .fold(0.0, f64::max)
}

/// One wrong edge of a tree (polished like a real discovery result: no cycle to pull against) is flagged with its numbers and the stations
/// behind it; the right bridges are not. Per-measure margins: a clean bridge sits well inside every limit, a wrong one well outside the RMS one.
#[test]
fn a_wrong_bridge_is_flagged_and_the_right_bridges_are_not() {
    let (clouds, truth) = corner_stations();
    let found = discover(&Points(&clouds), &settings(), &discovery()).unwrap();
    let pairs = [(0, 1), (0, 2), (0, 3), (0, 4)];
    let (edges, reports, clean) = tree_run(&clouds, &found, &truth, &pairs, None);
    let bridges = verify_bridges(&Points(&clouds), &edges, &reports, &clean).unwrap();
    assert_eq!(bridges.len(), 4);
    for b in &bridges {
        let limit = 0.1 * diagonal_of(&clouds, b.a, b.b);
        eprintln!("clean {b:?}");
        assert!(b.verified && b.rms_reference_kind == "other_edges", "{b:?}");
        assert!(b.rms_after <= 0.5 * b.rms_reference, "clean RMS at most 1.5 x the median of the others: {b:?}");
        assert!(b.displacement_m <= 0.1 * limit && b.rotation_deg <= 0.1 * 30.0, "clean pose moved little: {b:?}");
        assert!(b.support >= 0.9 * b.support_before, "{b:?}");
    }
    for wrong in 0..4 {
        let (edges, reports, result) = tree_run(&clouds, &found, &truth, &pairs, Some(wrong));
        let bridges = verify_bridges(&Points(&clouds), &edges, &reports, &result).unwrap();
        for b in &bridges {
            eprintln!("wrong {wrong}: {b:?}");
        }
        let flagged: Vec<(usize, usize)> = bridges.iter().filter(|b| !b.verified).map(|b| (b.a, b.b)).collect();
        assert_eq!(flagged, vec![(edges[wrong].a, edges[wrong].b)], "wrong edge {wrong}");
        let bad = bridges.iter().find(|b| !b.verified).unwrap();
        assert!(bad.behind == vec![edges[wrong].b] && !bad.reasons.is_empty());
        assert!(bad.rms_after >= (4.0 / 3.0) * bad.rms_reference, "wrong RMS at least 4 x the median of the others: {bad:?}");
    }
}

/// The small graphs: with no other edge the RMS has no peer (a wrong 2-station edge reads 39 mm against a 56 mm spacing floor and no other measure
/// moves), so a lone edge is reported not verifiable; a 3-station tree has one peer per edge and flags the wrong one.
#[test]
fn a_wrong_bridge_in_a_two_and_a_three_station_graph() {
    let (clouds, truth) = corner_stations();
    let found = discover(&Points(&clouds), &settings(), &discovery()).unwrap();
    let flags = |pairs: &[(usize, usize)], wrong: Option<usize>| {
        let (edges, reports, result) = tree_run(&clouds, &found, &truth, pairs, wrong);
        let n = pairs.iter().map(|p| p.0.max(p.1)).max().unwrap() + 1;
        let bridges = verify_bridges(&Points(&clouds[..n]), &edges, &reports, &result).unwrap();
        for b in &bridges {
            eprintln!("{pairs:?} wrong {wrong:?}: {b:?}");
        }
        bridges
    };
    // a lone edge has no peer: right or wrong, it is never claimed verified, and the reason says why
    for wrong in [None, Some(0)] {
        let lone = flags(&[(0, 1)], wrong);
        assert!(
            lone.iter().all(|b| !b.verified && b.rms_reference_kind == "point_spacing" && b.reasons[0].contains("not verifiable")),
            "{lone:?}"
        );
    }
    assert!(flags(&[(0, 1), (0, 2)], None).iter().all(|b| b.verified && b.rms_reference_kind == "other_edges"));
    for wrong in 0..2 {
        let three = flags(&[(0, 1), (0, 2)], Some(wrong));
        let flagged: Vec<usize> = three.iter().enumerate().filter(|(_, b)| !b.verified).map(|(k, _)| k).collect();
        assert_eq!(flagged, vec![wrong], "{three:?}");
    }
}

/// A 90 degree turn about the vertical axis through the station's own centroid: a wrong alignment that still lays the room on itself.
fn quarter_turn_about_centroid(cloud: &[Vec3]) -> Mat4 {
    let c = linalg::mean(cloud);
    let turn = rigid(&[[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]], &[0.0; 3]);
    let back = rigid(&[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], &c);
    let to = rigid(&[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], &[-c[0], -c[1], -c[2]]);
    multiply(&back, &multiply(&turn, &to))
}
