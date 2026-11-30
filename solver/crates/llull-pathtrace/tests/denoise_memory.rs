//! Measured peak memory of the denoiser (Linux: the process high-water mark `VmHWM`); this binary holds one test so nothing else
//! contributes. `LLULL_DENOISE_SIDE=4096 cargo test --release -p llull-pathtrace --test denoise_memory -- --nocapture` for the 4096² figure.
#![cfg(target_os = "linux")]

use half::f16;
use llull_pathtrace::denoise::{denoise, peak_bytes};
use llull_pathtrace::render::{Guides, Image};

fn high_water_bytes() -> u64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let kib =
        status.lines().find_map(|l| l.strip_prefix("VmHWM:")).and_then(|v| v.trim().trim_end_matches("kB").trim().parse::<u64>().ok());
    kib.unwrap_or(0) * 1024
}

#[test]
fn measured_peak_stays_within_the_computed_budget() {
    let side: usize = std::env::var("LLULL_DENOISE_SIDE").ok().and_then(|v| v.parse().ok()).unwrap_or(1536);
    let n = side * side;
    let mut image = Image {
        width: side as u32,
        height: side as u32,
        beauty: vec![[f16::from_f32(0.5); 3]; n],
        guides: Some(Guides {
            albedo: vec![[f16::ONE; 3]; n],
            normal: vec![[f16::ZERO, f16::ZERO, f16::ONE]; n],
            depth: vec![1.0; n],
            variance: vec![0.01; n],
        }),
    };
    let before = high_water_bytes();
    denoise(&mut image);
    let measured = high_water_bytes();
    let budget = peak_bytes(side, side);
    println!("side {side}: VmHWM before {before} after {measured}, computed peak {budget}");
    assert!(budget < 1 << 30 || side < 4096);
    // The high-water mark includes the test binary and threads' stacks: allow 64 MiB over the computed figure.
    assert!(measured <= budget + (64 << 20), "{measured} > {budget}");
}
