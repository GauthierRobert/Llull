//! `llull-mesh` end to end: requests on stdin, the response line on stdout. STEP fixtures: solver/crates/llull-netgen/tests/fixtures
//! (CadQuery boxes and a plate with a 6 mm hole, millimetres). The parity with the previous mesher is measured on the server's
//! FE suites (docs/decisions/NG1-netgen-mesher.md).

mod common;

use common::*;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::process::Command;

#[test]
fn reports_netgen_and_occt_versions() {
    let output = Command::new(env!("CARGO_BIN_EXE_llull-mesh")).arg("--version").output().unwrap();
    let line = String::from_utf8_lossy(&output.stdout);
    assert!(line.starts_with("llull-mesh ") && line.contains("(Netgen 6.2.") && line.contains(", OCCT 7.9"), "{line}");
}

#[test]
fn meshes_an_stl_box_into_quadratic_tets_with_target_sets_in_the_analysis_unit() {
    let response = run(&box_request(2));
    assert_eq!(response["ok"], true, "{response}");
    assert_eq!(response["mesher"], "netgen");
    assert!(response["mesherVersion"].as_str().unwrap().starts_with("6.2."));
    assert_eq!(response["blocks"].as_array().unwrap().len(), 1);
    assert_eq!(response["blocks"][0]["type"], "C3D10");
    assert!(elements(&response, 0).iter().all(|e| e.as_array().unwrap().len() == 11));
    let node_ids: Vec<u64> = response["nodes"].as_array().unwrap().iter().map(|n| n[0].as_u64().unwrap()).collect();
    assert_eq!(node_ids, (1..=node_ids.len() as u64).collect::<Vec<_>>(), "node ids are contiguous from 1");
    let xyz = coords(&response);
    let fixed = ids(&response["nodeSets"]["C_fix"]);
    assert!(!fixed.is_empty());
    assert!(fixed.iter().all(|n| xyz[n][0].abs() < 1e-12), "C_fix lies on x = 0");
    assert!(ids(&response["nodeSets"]["L_end"]).iter().all(|n| (xyz[n][0] - 0.02).abs() < 1e-7));
    let faces = response["faceSets"]["L_end"].as_array().unwrap();
    assert!(!faces.is_empty() && faces.iter().all(|f| (1..=4).contains(&f[1].as_i64().unwrap())));
    assert_eq!(response["nodeSets"]["P_tip"].as_array().unwrap().len(), 1);
    assert!(response["targets"]["P_tip"]["residual"].as_f64().unwrap() < 1e-7);
    // every C3D10 has a positive volume and its mid nodes halfway along its edges
    for element in elements(&response, 0) {
        let n: Vec<[f64; 3]> = element.as_array().unwrap()[1..].iter().map(|id| xyz[&id.as_u64().unwrap()]).collect();
        let d = |a: usize, b: usize| [0, 1, 2].map(|k| n[b][k] - n[a][k]);
        let (u, v, w) = (d(0, 1), d(0, 2), d(0, 3));
        let volume = u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
        assert!(volume > 0.0);
        assert!((0..3).all(|k| (n[4][k] - (n[0][k] + n[1][k]) / 2.0).abs() < 1e-15 && (n[9][k] - (n[2][k] + n[3][k]) / 2.0).abs() < 1e-15));
    }
}

#[test]
fn the_refined_face_gets_smaller_elements() {
    let mut plain = box_request(1);
    plain["controls"]["refinements"] = json!([]);
    let (plain, refined) = (run(&plain), run(&box_request(1)));
    let count = |r: &Value| r["faceSets"]["C_fix"].as_array().unwrap().len();
    assert!(count(&refined) > 2 * count(&plain), "{} vs {}", count(&refined), count(&plain));
}

#[test]
fn the_same_request_gives_the_same_mesh() {
    assert_eq!(run(&box_request(1)), run(&box_request(1)));
}

#[test]
fn a_step_part_resolves_faces_by_point_and_by_kernel_face_map_and_edges() {
    // kernel face 4 = the x = 20 face of the box (area 100 mm2, centroid (20, 5, 5))
    let request = json!({
        "op": "mesh", "lengthScale": 1.0,
        "parts": [{ "entityId": "b", "geometry": step("box_20x10x10.step"),
            "faces": [{ "index": 4, "area": 100.0, "centroid": [20.0, 5.0, 5.0] }] }],
        "targets": [
            { "key": "C", "entityId": "b", "facesNear": [[0.0, 5.0, 5.0]] },
            { "key": "L", "entityId": "b", "faceIndices": [4] },
            { "key": "E", "entityId": "b", "edgesNear": [[20.0, 0.0, 5.0]] }
        ],
        "controls": { "order": 1, "globalSize": 3.0, "refinements": [] }
    });
    let response = run(&request);
    assert_eq!(response["ok"], true, "{response}");
    let xyz = coords(&response);
    assert!(ids(&response["nodeSets"]["C"]).iter().all(|n| xyz[n][0].abs() < 1e-9));
    assert!(ids(&response["nodeSets"]["L"]).iter().all(|n| (xyz[n][0] - 20.0).abs() < 1e-9));
    let edge = ids(&response["nodeSets"]["E"]);
    assert!(edge.len() >= 2 && edge.iter().all(|n| (xyz[n][0] - 20.0).abs() < 1e-9 && xyz[n][1].abs() < 1e-9));
    let map = response["faceMap"].as_array().unwrap();
    assert_eq!(map.len(), 1);
    assert_eq!((map[0]["entityId"].as_str(), map[0]["faceIndex"].as_i64()), (Some("b"), Some(4)));
    assert!(map[0]["residual"].as_f64().unwrap() < 1e-9);
}

#[test]
fn touching_step_parts_bond_conformally_and_overlapping_ones_are_refused() {
    let request = |right: &str| {
        json!({
            "op": "mesh", "lengthScale": 1.0,
            "parts": [{ "entityId": "left", "geometry": step("box_20x10x10.step") }, { "entityId": "right", "geometry": step(right) }],
            "targets": [{ "key": "F", "entityId": "left", "facesNear": [[0.0, 5.0, 5.0]] }, { "key": "R", "entityId": "right", "facesNear": [[40.0, 5.0, 5.0]] }],
            "controls": { "order": 2, "globalSize": 4.0, "bonding": "conformal", "refinements": [] }
        })
    };
    let response = run(&request("box_right_20x10x10.step"));
    assert_eq!(response["ok"], true, "{response}");
    let part_nodes = |block: usize| -> HashSet<u64> { elements(&response, block).iter().flat_map(|e| ids(e)[1..].to_vec()).collect() };
    let (left, right) = (part_nodes(0), part_nodes(1));
    let shared: Vec<&u64> = left.intersection(&right).collect();
    let xyz = coords(&response);
    assert!(!shared.is_empty() && shared.iter().all(|n| (xyz[n][0] - 20.0).abs() < 1e-9), "the parts share the x = 20 interface");
    assert_eq!(left.len() + right.len() - shared.len(), xyz.len());
    let overlap = run(&request("box_20x10x10.step"));
    assert_eq!(overlap["code"], "FEA_BONDING_OVERLAP", "{overlap}");
}

#[test]
fn a_small_hole_is_defeatured_before_meshing() {
    let request = json!({
        "op": "mesh", "lengthScale": 1.0,
        "parts": [{ "entityId": "plate", "geometry": step("plate_hole.step"), "defeature": { "maxFeatureSize": 4.0 } }],
        "targets": [{ "key": "C", "entityId": "plate", "facesNear": [[0.0, 10.0, 2.0]] }],
        "controls": { "order": 1, "globalSize": 5.0, "refinements": [] }
    });
    let response = run(&request);
    assert_eq!(response["ok"], true, "{response}");
    assert_eq!(response["defeatured"][0]["entityId"], "plate");
    assert_eq!(response["defeatured"][0]["faces"].as_array().unwrap().len(), 1);
    let xyz = coords(&response);
    assert!(xyz.values().any(|p| (p[0] - 10.0).abs() < 2.0 && (p[1] - 10.0).abs() < 2.0), "nodes fill the former hole");
}

#[test]
fn meshes_a_midsurface_into_oriented_quad_shells() {
    let request = |order: i64| {
        json!({
            "op": "mesh",
            "lengthScale": 1.0,
            "parts": [{ "entityId": "wall", "geometry": { "kind": "midsurface", "element": "shell", "thickness": 1.0,
                "faces": [{ "outer": [[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]], "normal": [0, 0, 1] }] } }],
            "targets": [
                { "key": "E", "entityId": "wall", "edgesNear": [[0, 5, 0]] },
                { "key": "P", "entityId": "wall", "facesNear": [[10, 5, 0.4]] }
            ],
            "controls": { "order": order, "elementFamily": "shell_quad", "globalSize": 2.5, "refinements": [] }
        })
    };
    let response = run(&request(1));
    assert_eq!(response["ok"], true, "{response}");
    assert_eq!(response["blocks"].as_array().unwrap().len(), 1, "all quads");
    assert_eq!(response["blocks"][0]["type"], "S4");
    let xyz = coords(&response);
    assert!(ids(&response["nodeSets"]["E"]).iter().all(|n| xyz[n][0].abs() < 1e-12));
    let faces = response["faceSets"]["P"].as_array().unwrap();
    assert_eq!(faces.len(), elements(&response, 0).len(), "every element of the pressed face");
    assert!(faces.iter().all(|f| f[1] == 1), "the point is on the +normal side");
    for element in elements(&response, 0) {
        let n: Vec<[f64; 3]> = ids(element)[1..].iter().map(|id| xyz[id]).collect();
        let z = (n[1][0] - n[0][0]) * (n[2][1] - n[0][1]) - (n[1][1] - n[0][1]) * (n[2][0] - n[0][0]);
        assert!(z > 0.0, "corner normal along +z");
    }
    let quadratic = run(&request(2));
    assert_eq!(quadratic["blocks"][0]["type"], "S8");
    // the edge set holds every element node on x = 0, the quarter-point mid nodes of the split edge segments included
    let xyz = coords(&quadratic);
    let on_edge: HashSet<u64> =
        elements(&quadratic, 0).iter().flat_map(|e| ids(e)[1..].to_vec()).filter(|n| xyz[n][0].abs() < 1e-12).collect();
    assert_eq!(ids(&quadratic["nodeSets"]["E"]).into_iter().collect::<HashSet<_>>(), on_edge);
}

#[test]
fn meshes_plane_stress_and_plane_strain_parts_into_cps_and_cpe_elements() {
    let request = |element: &str, order: i64| {
        json!({
            "op": "mesh",
            "lengthScale": 1.0,
            "parts": [{ "entityId": "plate", "geometry": { "kind": "midsurface", "element": element, "thickness": 1.0,
                "faces": [{ "outer": [[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]], "normal": [0, 0, 1] }] } }],
            "targets": [],
            "controls": { "order": order, "elementFamily": "shell_quad", "globalSize": 2.5, "refinements": [] }
        })
    };
    for (element, linear, quadratic) in [("plane_stress", "CPS4", "CPS8"), ("plane_strain", "CPE4", "CPE8")] {
        let first = run(&request(element, 1));
        assert_eq!(first["ok"], true, "{first}");
        assert_eq!(first["blocks"][0]["type"], linear);
        let second = run(&request(element, 2));
        assert_eq!(second["ok"], true, "{second}");
        assert_eq!(second["blocks"][0]["type"], quadratic);
    }
}

/// Element and node counts within 25 % of the reference counts for the same request (the previous mesher, measured 2026-10-22;
/// docs/decisions/NG1-netgen-mesher.md).
fn assert_counts_near(response: &Value, reference_elements: usize, reference_nodes: usize) {
    assert_eq!(response["ok"], true, "{response}");
    let elements: usize = response["blocks"].as_array().unwrap().iter().map(|b| b["elements"].as_array().unwrap().len()).sum();
    let nodes = response["nodes"].as_array().unwrap().len();
    for (count, reference) in [(elements, reference_elements), (nodes, reference_nodes)] {
        let ratio = count as f64 / reference as f64;
        assert!((0.75..=1.25).contains(&ratio), "{count} vs reference {reference} ({ratio:.2})");
    }
}

#[test]
fn counts_stay_near_the_reference_for_a_curved_solid_and_a_quad_shell() {
    let plate = json!({
        "op": "mesh", "lengthScale": 1.0,
        "parts": [{ "entityId": "p", "geometry": step("plate_hole.step") }],
        "targets": [{ "key": "C", "entityId": "p", "facesNear": [[0.0, 10.0, 2.0]] }],
        "controls": { "order": 2, "globalSize": 1.0, "refinements": [] }
    });
    assert_counts_near(&run(&plate), 15451, 25756);
    let wall = json!({
        "op": "mesh", "lengthScale": 1.0,
        "parts": [{ "entityId": "w", "geometry": { "kind": "midsurface", "element": "shell", "thickness": 1.0,
            "faces": [{ "outer": [[0, 0, 0], [40, 0, 0], [40, 20, 0], [0, 20, 0]], "normal": [0, 0, 1] }] } }],
        "targets": [{ "key": "E", "entityId": "w", "edgesNear": [[0, 10, 0]] }],
        "controls": { "order": 1, "elementFamily": "shell_quad", "globalSize": 1.0, "refinements": [] }
    });
    assert_counts_near(&run(&wall), 3200, 3321);
}

#[test]
fn a_target_off_the_part_is_unresolved() {
    let mut request = box_request(1);
    request["targets"] = json!([{ "key": "C_far", "entityId": "box-1", "facesNear": [[0.0, 5.0, 500.0]] }]);
    let response = run(&request);
    assert_eq!(response["ok"], false);
    assert_eq!(response["code"], "FEA_TARGET_UNRESOLVED");
    assert!(response["error"].as_str().unwrap().starts_with("target C_far: no face of 'box-1' within"), "{response}");
}

#[test]
fn a_point_between_two_faces_is_ambiguous() {
    let mut request = box_request(1);
    request["targets"] = json!([{ "key": "C_edge", "entityId": "box-1", "facesNear": [[0.0, 0.0, 5.0]] }]);
    assert_eq!(run(&request)["code"], "FEA_TARGET_AMBIGUOUS");
}

#[test]
fn a_malformed_request_is_an_error_response() {
    let response = run(&json!({ "op": "mesh", "parts": [] }));
    assert_eq!(response["ok"], false);
    let response = run(&json!("not a request"));
    assert_eq!(response["ok"], false);
}
