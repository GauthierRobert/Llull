//! The job flags `shellThicknessChange` / `shellWarping` / `shellRoundedEdges` and the final shell thickness written to `result.json`.

use llull_explicit::job::run_job;
use std::fs;
use std::path::PathBuf;

fn bytes_f64(values: &[f64]) -> Vec<u8> {
    values.iter().flat_map(|value| value.to_le_bytes()).collect()
}

fn bytes_u32(values: &[u32]) -> Vec<u8> {
    values.iter().flat_map(|value| value.to_le_bytes()).collect()
}

/// One 10 x 10 mm steel shell of thickness 1 mm in the plane z = 0, stretched by the affine velocity field `(2e4 (x - 5), -6e3 (y - 5), 0)` mm/s.
fn shell_job(name: &str, flags: serde_json::Value, device: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("llull-explicit-shellt-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("temp folder");
    let nodes = [0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 10.0, 10.0, 0.0, 0.0, 10.0, 0.0];
    let velocity: Vec<f64> = nodes.chunks_exact(3).flat_map(|x| [2e4 * (x[0] - 5.0), -6e3 * (x[1] - 5.0), 0.0]).collect();
    fs::write(dir.join("nodes.f64"), bytes_f64(&nodes)).expect("write");
    fs::write(dir.join("shell4.u32"), bytes_u32(&[0, 1, 2, 3])).expect("write");
    fs::write(dir.join("shell_thickness.f64"), bytes_f64(&[1.0])).expect("write");
    fs::write(dir.join("elmat.u32"), bytes_u32(&[0])).expect("write");
    fs::write(dir.join("velocity.f64"), bytes_f64(&velocity)).expect("write");
    let mut job = serde_json::json!({
        "version": 1, "nodes": "nodes.f64", "shell4": "shell4.u32", "shellThickness": "shell_thickness.f64", "shellPoints": 2,
        "elementMaterial": "elmat.u32", "initialVelocity": "velocity.f64",
        "materials": [{ "density": 7.85e-9, "youngsModulus": 200000.0, "poisson": 0.3, "johnsonCook": { "a": 300.0, "b": 500.0, "n": 0.5, "c": 0.0, "referenceRate": 1.0, "m": 1.0, "meltK": 1800.0, "transitionK": 293.0 } }],
        "gravity": [0.0, 0.0, 0.0], "walls": [],
        "controls": { "endTime": 2e-5, "historyInterval": 1e-6, "timeStepScale": 0.9, "hourglassCoefficient": 0.1,
                      "bulkLinear": 0.06, "bulkQuadratic": 1.5, "maxCycles": 100000 },
        "device": device
    });
    for (key, value) in flags.as_object().expect("flags") {
        job[key] = value.clone();
    }
    fs::write(dir.join("job.json"), job.to_string()).expect("write");
    dir
}

fn result_of(dir: &std::path::Path) -> serde_json::Value {
    serde_json::from_slice(&fs::read(dir.join("result.json")).expect("read")).expect("json")
}

#[test]
fn thickness_change_writes_the_final_thickness_of_each_shell() {
    let dir = shell_job("on", serde_json::json!({ "shellThicknessChange": true }), "cpu");
    run_job(&dir, &mut Vec::new()).expect("the job runs");
    let thickness = result_of(&dir)["shellThickness"].as_array().expect("shellThickness").clone();
    assert_eq!(thickness.len(), 1);
    let final_thickness = thickness[0].as_f64().expect("number");
    assert!(final_thickness < 0.99 && final_thickness > 0.9, "a stretched shell thins: {final_thickness}");
}

#[test]
fn without_the_flag_nothing_is_written_and_warping_off_is_accepted() {
    let dir = shell_job("off", serde_json::json!({ "shellWarping": false }), "cpu");
    run_job(&dir, &mut Vec::new()).expect("the job runs");
    assert!(result_of(&dir).get("shellThickness").is_none());
}

#[test]
fn a_gpu_request_with_the_flags_falls_back_to_the_cpu_twin_and_still_writes_it() {
    let dir = shell_job("gpu", serde_json::json!({ "shellThicknessChange": true, "shellRoundedEdges": true }), "gpu");
    let mut events = Vec::new();
    run_job(&dir, &mut events).expect("the job runs");
    assert!(String::from_utf8(events).expect("utf8").contains("EXP_GPU_FALLBACK"));
    let result = result_of(&dir);
    assert_eq!(result["device"], "cpu");
    assert_eq!(result["shellThickness"].as_array().expect("shellThickness").len(), 1);
}
