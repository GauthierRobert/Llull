//! Presentation look twin vs the TypeScript stage (VIZ1-a): `tests/unit/native/presentationRasterReference.test.ts` writes the RasterScene
//! buffers (with their `look` scalars) render_view prepares for `look: "presentation"` and the sha256 of the RGBA `rasterScenePixels`
//! produced; the CPU twin must hash identically, also through a job folder, and a GPU request draws the look on the GPU when there is one.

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
    assert_eq!(all.len(), 6);
    for (name, scene, expected) in all {
        check(&scene).unwrap();
        let rgba = scene_cpu::raster_pixels(&scene);
        assert_eq!(rgba.len(), scene.width * scene.height * 4, "{name}");
        assert_eq!(sha256_hex(&rgba), expected, "{name}: RGBA differs from the TypeScript presentation stage");
    }
}

#[test]
fn a_gpu_request_draws_the_presentation_look_on_the_gpu_or_says_why_not() {
    let (name, scene, expected) = cases().remove(0);
    let (rgba, produced) = llull_raster::scene::render(&scene, Engine::Gpu);
    match produced {
        Produced::Gpu { .. } => {
            let (reference, _) = llull_raster::scene::render(&scene, Engine::Cpu);
            let sum: u64 = rgba.iter().zip(&reference).map(|(a, b)| u64::from(a.abs_diff(*b))).sum();
            let mean = sum as f64 / rgba.len() as f64;
            println!("{name}: mean difference {mean:.3} of 255 from the CPU twin");
            assert!(mean < 4.0, "{name}: mean difference {mean}");
        }
        Produced::CpuFallback { reason } => {
            println!("{name}: {reason}");
            assert_eq!(sha256_hex(&rgba), expected);
        }
        Produced::Cpu => panic!("{name}: a GPU request ran on the CPU without a reason"),
    }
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
    assert_eq!(refuse(&|look| look.ao_strength = 1.5), "NATIVE_JOB_INPUT");
    assert_eq!(refuse(&|look| look.shadow_opacity = 2.0), "NATIVE_JOB_INPUT");
    assert_eq!(refuse(&|look| look.shadow_first_loop = usize::MAX), "NATIVE_JOB_INPUT");
    assert_eq!(refuse(&|look| look.shadow_blur = 257), "NATIVE_JOB_INPUT");
}

#[test]
fn non_finite_and_huge_shadow_points_are_refused_or_clamped() {
    let (_, scene, _) = cases().remove(5);
    let look = scene.look.clone().unwrap();
    let first_point = scene.loops[look.shadow_first_loop * 2] as usize * 3;
    let mut nan = scene.clone();
    nan.points[first_point] = f64::NAN;
    assert_eq!(check(&nan).unwrap_err().code, "NATIVE_JOB_INPUT");
    let mut infinite = scene.clone();
    infinite.points[first_point + 1] = f64::INFINITY;
    assert_eq!(check(&infinite).unwrap_err().code, "NATIVE_JOB_INPUT");
    let mut huge = scene.clone();
    for k in 0..scene.points.len() / 3 {
        if k * 3 >= first_point {
            huge.points[k * 3] *= 1e300;
            huge.points[k * 3 + 1] *= 1e300;
        }
    }
    check(&huge).unwrap();
    assert_eq!(scene_cpu::raster_pixels(&huge).len(), scene.width * scene.height * 4);
}

fn write_f64(path: &std::path::Path, values: &[f64]) {
    fs::write(path, values.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
}

#[test]
fn a_job_folder_with_a_non_finite_shadow_point_is_refused_by_the_reader() {
    let (_, mut scene, _) = cases().remove(5);
    let look = scene.look.clone().unwrap();
    let first_point = scene.loops[look.shadow_first_loop * 2] as usize * 3;
    scene.points[first_point + 1] = f64::NAN;
    let folder = std::env::temp_dir().join(format!("llull-raster-hostile-{}", std::process::id()));
    fs::create_dir_all(&folder).unwrap();
    for (name, data) in [
        ("faces.f64", &scene.faces),
        ("fills.f64", &scene.fills),
        ("loops.f64", &scene.loops),
        ("points.f64", &scene.points),
        ("strokes.f64", &scene.strokes),
    ] {
        write_f64(&folder.join(name), data);
    }
    let job = serde_json::json!({
        "kind": "scene", "width": scene.width, "height": scene.height, "samples": scene.samples, "projection": "orthographic",
        "depthJump": scene.depth_jump, "creaseCos": scene.crease_cos, "look": look_json(&look),
    });
    let outcome = llull_raster::scene::read_scene_job(&folder, &job.to_string());
    fs::remove_dir_all(&folder).unwrap();
    assert_eq!(outcome.unwrap_err().code, "NATIVE_JOB_INPUT");
}

fn look_json(look: &Look) -> Value {
    serde_json::json!({
        "version": look.version, "aoRadius": look.ao_radius, "aoStrength": look.ao_strength, "pixelWorld": look.pixel_world,
        "focal": look.focal, "outlineRgb": look.outline_rgb, "edgeWidth": look.edge_width, "silhouetteWidth": look.silhouette_width,
        "shadowRgb": look.shadow_rgb, "shadowOpacity": look.shadow_opacity, "shadowBlur": look.shadow_blur,
        "shadowFirstLoop": look.shadow_first_loop, "shadowLoopCount": look.shadow_loop_count,
    })
}

#[test]
fn a_scene_without_look_is_the_engineering_stage() {
    let (_, scene, _) = cases().remove(0);
    let plain = Scene { look: None, ..scene.clone() };
    assert_ne!(scene_cpu::raster_pixels(&plain), scene_cpu::raster_pixels(&scene));
}
