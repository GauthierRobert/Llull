//! Presentation look twin vs the TypeScript stage (VIZ1-a): `tests/unit/native/presentationRasterReference.test.ts` writes the RasterScene
//! buffers (with their `look` scalars) render_view prepares for `look: "presentation"` and the sha256 of the RGBA `rasterScenePixels`
//! produced; the CPU twin must hash identically, also through a job folder, and a GPU request must fall back to the CPU twin with a reason.

use llull_protocol::sha256_hex;
use llull_raster::scene::{check, Look, Projection, Scene};
use llull_raster::{scene_cpu, Engine, Produced};
use serde_json::Value;
use std::fs;

fn numbers(value: &Value) -> Vec<f64> {
    value.as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect()
}

fn cases() -> Vec<(String, Scene, String)> {
    let text = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/scene_presentation.json")).unwrap();
    let all: Value = serde_json::from_str(&text).unwrap();
    all.as_array()
        .unwrap()
        .iter()
        .map(|case| {
            let job = &case["job"];
            let look: Look = serde_json::from_value(job["look"].clone()).unwrap();
            let scene = Scene {
                width: job["width"].as_u64().unwrap() as usize,
                height: job["height"].as_u64().unwrap() as usize,
                samples: job["samples"].as_u64().unwrap() as usize,
                projection: if job["projection"] == "perspective" { Projection::Perspective } else { Projection::Orthographic },
                depth_jump: job["depthJump"].as_f64().unwrap(),
                crease_cos: job["creaseCos"].as_f64().unwrap(),
                look: Some(look),
                faces: numbers(&case["faces"]),
                fills: numbers(&case["fills"]),
                loops: numbers(&case["loops"]),
                points: numbers(&case["points"]),
                strokes: numbers(&case["strokes"]),
            };
            (case["name"].as_str().unwrap().to_string(), scene, case["rgbaSha256"].as_str().unwrap().to_string())
        })
        .collect()
}

#[test]
fn cpu_twin_is_bit_identical_to_the_typescript_presentation_stage() {
    let all = cases();
    assert_eq!(all.len(), 5);
    for (name, scene, expected) in all {
        check(&scene).unwrap();
        let rgba = scene_cpu::raster_pixels(&scene);
        assert_eq!(rgba.len(), scene.width * scene.height * 4, "{name}");
        assert_eq!(sha256_hex(&rgba), expected, "{name}: RGBA differs from the TypeScript presentation stage");
    }
}

#[test]
fn a_gpu_request_for_the_presentation_look_falls_back_to_the_cpu_twin() {
    let (name, scene, expected) = cases().remove(0);
    let (rgba, produced) = llull_raster::scene::render(&scene, Engine::Gpu);
    assert!(matches!(&produced, Produced::CpuFallback { reason } if reason.contains("presentation")), "{name}: {produced:?}");
    assert_eq!(sha256_hex(&rgba), expected);
}

#[test]
fn look_scalars_out_of_range_are_refused() {
    let (_, scene, _) = cases().remove(0);
    let refuse = |change: &dyn Fn(&mut Look)| {
        let mut bad = scene.clone();
        change(bad.look.as_mut().unwrap());
        check(&bad).unwrap_err().code
    };
    assert_eq!(refuse(&|look| look.version = 2), "NATIVE_JOB_INPUT");
    assert_eq!(refuse(&|look| look.edge_width = 0), "NATIVE_JOB_INPUT");
    assert_eq!(refuse(&|look| look.ao_radius = f64::NAN), "NATIVE_JOB_INPUT");
    assert_eq!(refuse(&|look| look.shadow_loop_count = 1_000_000), "NATIVE_JOB_INPUT");
    assert_eq!(refuse(&|look| look.outline_rgb[0] = 300.0), "NATIVE_JOB_INPUT");
}

#[test]
fn a_scene_without_look_is_the_engineering_stage() {
    let (_, scene, _) = cases().remove(0);
    let plain = Scene { look: None, ..scene.clone() };
    assert_ne!(scene_cpu::raster_pixels(&plain), scene_cpu::raster_pixels(&scene));
}
