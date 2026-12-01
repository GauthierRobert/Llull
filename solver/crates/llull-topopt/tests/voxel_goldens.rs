//! The voxel path is the pinned oracle (UNSTRUCTURED_SPEC U1): the figures of TECHNICAL_SPEC §15.2 must stay bit-identical while the
//! unstructured path shares `oc` / `mma` / `projection` / the job reader with it.

use serde_json::{json, Value};

fn run(name: &str, job: &Value) -> Value {
    let dir = std::env::temp_dir().join(format!("llull-topopt-golden-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("job.json"), job.to_string()).unwrap();
    llull_topopt::job::run(&dir, &mut Vec::new()).unwrap_or_else(|e| panic!("{}: {}", e.code, e.message));
    let result = serde_json::from_slice(&std::fs::read(dir.join("result.json")).unwrap()).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

fn mbb(nx: usize, ny: usize, settings: Value) -> Value {
    let mut fixed: Vec<Value> = (0..=ny).map(|j| json!({ "node": [0, j], "dofs": [0] })).collect();
    fixed.push(json!({ "node": [nx, 0], "dofs": [1] }));
    json!({
        "version": 1, "dimension": 2, "grid": { "nx": nx, "ny": ny }, "material": { "e0": 1.0, "nu": 0.3 },
        "volumeFraction": 0.5, "fixed": fixed,
        "loadCases": [{ "name": "tip", "loads": [{ "node": [0, ny], "force": [0, -1] }] }], "settings": settings
    })
}

#[test]
fn mbb_60_by_20_mma_is_bit_identical_to_the_pinned_golden() {
    let result = run("mma", &mbb(60, 20, json!({ "optimizer": "mma" })));
    assert_eq!(result["compliance"].as_f64().unwrap(), 203.1556703851201);
    assert_eq!(result["iterations"], 138);
}

#[test]
fn min_volume_mbb_30_by_10_is_bit_identical_to_the_pinned_golden() {
    let reference = run("minvol-ref", &mbb(30, 10, json!({ "filter": { "kind": "density" } })));
    let mut job = mbb(30, 10, json!({ "optimizer": "mma", "filter": { "kind": "density" } }));
    job["objective"] = json!({ "kind": "minVolume", "maxCompliance": 1.5 * reference["compliance"].as_f64().unwrap() });
    let result = run("minvol", &job);
    assert_eq!(result["compliance"].as_f64().unwrap(), 373.2413141973718);
    assert_eq!(result["iterations"], 45);
    assert_eq!(result["volumeFraction"].as_f64().unwrap(), 0.3926080424755817);
}
