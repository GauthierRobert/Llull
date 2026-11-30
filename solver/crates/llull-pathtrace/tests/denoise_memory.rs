//! Measured peak memory of the denoiser (Linux: the process high-water mark `VmHWM`); this binary holds one test so nothing else
//! contributes. `LLULL_DENOISE_SIDE=4096 cargo test --release -p llull-pathtrace --test denoise_memory -- --nocapture` for the 4096² figure.
#![cfg(target_os = "linux")]

use half::f16;
use llull_pathtrace::denoise::{denoise_blocks, peak_bytes};
use llull_pathtrace::render::{Guides, Image};

fn high_water_bytes() -> u64 {
    let status = std::fs::read_to_string("/proc/self/status").expect("/proc/self/status is readable");
    let kib =
        status.lines().find_map(|l| l.strip_prefix("VmHWM:")).and_then(|v| v.trim().trim_end_matches("kB").trim().parse::<u64>().ok());
    kib.expect("VmHWM line") * 1024
}

#[test]
fn measured_peak_stays_within_the_computed_budget() {
    let explicit = std::env::var("LLULL_DENOISE_SIDE").ok().and_then(|v| v.parse::<usize>().ok());
    let side = explicit.unwrap_or(1536);
    // Small blocks at the small default size, so that whole-image buffers (the old design) would exceed the budget.
    let block = if explicit.is_some() { 1024 } else { 256 };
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
    denoise_blocks(&mut image, block);
    let measured = high_water_bytes();
    let budget = peak_bytes(side, side, block);
    let input = (n * (6 + 6 + 4 + 4)) as u64;
    println!("side {side} block {block}: VmHWM before {before} after {measured}, computed peak {budget}");
    assert!(budget < 1 << 30 || side < 4096);
    assert!(measured - before <= budget - input + (16 << 20), "grew {} over the computed {}", measured - before, budget - input);
}
