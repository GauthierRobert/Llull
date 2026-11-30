//! Denoiser (`denoise: true`): an edge-avoiding à-trous wavelet filter (Dammertz et al. 2010) with the variance-guided luminance stop
//! of SVGF (Schied et al. 2017): 5 iterations of the 5 x 5 B3-spline kernel at steps 1, 2, 4, 8, 16 px on the albedo-demodulated
//! beauty, each tap weighted by
//! `exp(−|Δlum| / (σl √var + ε)) · max(0, n·n')^σn · exp(−|Δz| / (σz z |offset|)) · exp(−|Δalbedo|² / σa²)` using the first-hit
//! albedo, normal and depth guides and the per-pixel variance of the mean (3 x 3 Gaussian-smoothed for the stop, filtered alongside,
//! `var' = Σw²var / (Σw)²`).
//! Pure per-pixel arithmetic in a fixed order: deterministic. A learned denoiser (OpenImageDenoise) is not bundled in this build;
//! this filter is the documented substitute (RV1 RV-M3 "a bundled open model": follow-up).

use crate::math::{v3, Vec3};
use crate::render::{to_half, Guides, Image};
use half::f16;
use rayon::prelude::*;
use std::mem::size_of;

const KERNEL: [f32; 5] = [1.0 / 16.0, 1.0 / 4.0, 3.0 / 8.0, 1.0 / 4.0, 1.0 / 16.0];
const ITERATIONS: u32 = 5;
const SIGMA_LUMINANCE: f32 = 4.0;
const SIGMA_NORMAL: i32 = 64;
const SIGMA_DEPTH: f32 = 0.02;
const SIGMA_ALBEDO: f32 = 0.1;
const ALBEDO_FLOOR: f32 = 0.01;

struct Guide {
    albedo: Vec3,
    normal: Vec3,
    depth: f32,
}

fn load_guide(g: &Guides, index: usize) -> Guide {
    let (a, n) = (g.albedo[index], g.normal[index]);
    let normal = v3(n[0].to_f32(), n[1].to_f32(), n[2].to_f32());
    let normal = if normal.length() > 0.25 { normal.normalized() } else { Vec3::ZERO };
    Guide { albedo: v3(a[0].to_f32(), a[1].to_f32(), a[2].to_f32()), normal, depth: g.depth[index] }
}

fn demodulator(albedo: Vec3) -> Vec3 {
    albedo.max(Vec3::splat(ALBEDO_FLOOR))
}

fn normal_weight(a: Vec3, b: Vec3) -> f32 {
    match (a.length() > 0.5, b.length() > 0.5) {
        (false, false) => 1.0,
        (true, true) => a.dot(b).max(0.0).powi(SIGMA_NORMAL),
        _ => 0.0,
    }
}

fn depth_weight(a: f32, b: f32, offset: f32) -> f32 {
    match (a.is_finite(), b.is_finite()) {
        (false, false) => 1.0,
        (true, true) => (-(a - b).abs() / (SIGMA_DEPTH * a.max(b).max(1e-6) * offset)).exp(),
        _ => 0.0,
    }
}

/// 3 x 3 Gaussian of the variance (SVGF): the luminance stop of a pass uses this smoother estimate.
fn blur_variance(width: usize, height: usize, variance: &[f32]) -> Vec<f32> {
    const K: [f32; 3] = [0.25, 0.5, 0.25];
    let mut out = vec![0.0f32; variance.len()];
    out.par_chunks_mut(width).enumerate().for_each(|(y, row)| {
        for (x, value) in row.iter_mut().enumerate() {
            let (mut sum, mut weight) = (0.0f32, 0.0f32);
            for (j, ky) in K.iter().enumerate() {
                for (i, kx) in K.iter().enumerate() {
                    let (qx, qy) = (x as i64 + i as i64 - 1, y as i64 + j as i64 - 1);
                    if qx >= 0 && qy >= 0 && (qx as usize) < width && (qy as usize) < height {
                        sum += kx * ky * variance[qy as usize * width + qx as usize];
                        weight += kx * ky;
                    }
                }
            }
            *value = sum / weight;
        }
    });
    out
}

/// One à-trous pass at `step`; returns the filtered illumination and variance.
fn pass(width: usize, height: usize, guides: &[Guide], colour: &[Vec3], variance: &[f32], step: usize) -> (Vec<Vec3>, Vec<f32>) {
    let smooth = blur_variance(width, height, variance);
    let mut out_colour = vec![Vec3::ZERO; colour.len()];
    let mut out_variance = vec![0.0f32; variance.len()];
    out_colour.par_chunks_mut(width).zip(out_variance.par_chunks_mut(width)).enumerate().for_each(|(y, (row_c, row_v))| {
        for x in 0..width {
            let p = y * width + x;
            let (cp, gp) = (colour[p], &guides[p]);
            let lp = cp.luminance();
            let sigma = SIGMA_LUMINANCE * smooth[p].max(0.0).sqrt() + 1e-4;
            let (mut sum_c, mut sum_w, mut sum_v) = (Vec3::ZERO, 0.0f32, 0.0f32);
            for (j, ky) in KERNEL.iter().enumerate() {
                let qy = y as i64 + (j as i64 - 2) * step as i64;
                if qy < 0 || qy >= height as i64 {
                    continue;
                }
                for (i, kx) in KERNEL.iter().enumerate() {
                    let qx = x as i64 + (i as i64 - 2) * step as i64;
                    if qx < 0 || qx >= width as i64 {
                        continue;
                    }
                    let q = qy as usize * width + qx as usize;
                    let (cq, gq) = (colour[q], &guides[q]);
                    let offset = (((i as f32 - 2.0).powi(2) + (j as f32 - 2.0).powi(2)).sqrt() * step as f32).max(1.0);
                    let da = gp.albedo - gq.albedo;
                    let w = kx
                        * ky
                        * (-(lp - cq.luminance()).abs() / sigma).exp()
                        * normal_weight(gp.normal, gq.normal)
                        * depth_weight(gp.depth, gq.depth, offset)
                        * (-da.dot(da) / (SIGMA_ALBEDO * SIGMA_ALBEDO)).exp();
                    sum_c += cq * w;
                    sum_w += w;
                    sum_v += w * w * variance[q];
                }
            }
            row_c[x] = if sum_w > 0.0 { sum_c / sum_w } else { cp };
            row_v[x] = if sum_w > 0.0 { sum_v / (sum_w * sum_w) } else { variance[p] };
        }
    });
    (out_colour, out_variance)
}

/// Side of the square blocks the image is filtered in (working set ≈ 64 B per pixel of block + halo, not of image).
const BLOCK: usize = 1024;
/// Dependency radius of the whole filter: a pass at `step` reads colour and variance within `max(2 · step, 1)` px (5-tap kernel; the
/// 3 x 3 variance blur is used only at the centre), so the 5 passes read within 2 · (1 + 2 + 4 + 8 + 16) px. A block widened by this halo (clipped to the image, whose true edges behave as before) yields its inner
/// pixels bit-identical to a whole-image run.
const HALO: usize = 2 * ((1 << ITERATIONS) - 1);

/// Bytes the denoiser holds at its peak for a `width` x `height` image: the image (beauty in, filtered beauty out, guides) plus one
/// widened block's working set. Whole-image buffers were 1.16 GB at 4096²; blocks bring it under 0.65 GB.
pub fn peak_bytes(width: usize, height: usize, block: usize) -> u64 {
    let pixels = (width * height) as u64;
    let image = pixels * (6 + 6 + 6 + 6 + 4 + 4);
    let side = |n: usize| (n.min(block) + 2 * HALO).min(n) as u64;
    let block = side(width) * side(height);
    let per_block_pixel = (size_of::<Guide>() + size_of::<Vec3>() * 2 + size_of::<f32>() * 3) as u64;
    image + block * per_block_pixel
}

/// A block widened by the halo, filtered: the demodulated colour of the region and where it sits in the image.
struct Region {
    colour: Vec<Vec3>,
    guides: Vec<Guide>,
    x0: usize,
    y0: usize,
    width: usize,
}

/// Runs the passes on one block of `image` widened by the halo (clipped to the image).
fn filter_region(image: &Image, g: &Guides, block: usize, x0: usize, y0: usize) -> Region {
    let (width, height) = (image.width as usize, image.height as usize);
    let (x1, y1) = ((x0 + block).min(width), (y0 + block).min(height));
    let (rx0, ry0, rx1, ry1) = (x0.saturating_sub(HALO), y0.saturating_sub(HALO), (x1 + HALO).min(width), (y1 + HALO).min(height));
    let rw = rx1 - rx0;
    let capacity = rw * (ry1 - ry0);
    let (mut guides, mut colour, mut variance) = (Vec::with_capacity(capacity), Vec::with_capacity(capacity), Vec::with_capacity(capacity));
    for y in ry0..ry1 {
        for x in rx0..rx1 {
            let index = y * width + x;
            let guide = load_guide(g, index);
            let (b, d) = (image.beauty[index], demodulator(guide.albedo));
            colour.push(v3(b[0].to_f32() / d.x, b[1].to_f32() / d.y, b[2].to_f32() / d.z));
            let l = d.luminance();
            variance.push(g.variance[index] / (l * l));
            guides.push(guide);
        }
    }
    for iteration in 0..ITERATIONS {
        let (c, v) = pass(rw, ry1 - ry0, &guides, &colour, &variance, 1 << iteration);
        colour = c;
        variance = v;
    }
    Region { colour, guides, x0: rx0, y0: ry0, width: rw }
}

/// Filters one block of `image` and writes its inner pixels to `out`.
fn filter_block(image: &Image, g: &Guides, out: &mut [[f16; 3]], block: usize, x0: usize, y0: usize) {
    let (width, height) = (image.width as usize, image.height as usize);
    let region = filter_region(image, g, block, x0, y0);
    for y in y0..(y0 + block).min(height) {
        for x in x0..(x0 + block).min(width) {
            let local = (y - region.y0) * region.width + (x - region.x0);
            let lit = region.colour[local].times(demodulator(region.guides[local].albedo));
            out[y * width + x] = [to_half(lit.x), to_half(lit.y), to_half(lit.z)];
        }
    }
}

/// Filters the image's beauty in place (needs its guides), block by block; the filtered beauty replaces the input at the end.
pub fn denoise(image: &mut Image) {
    denoise_blocks(image, BLOCK);
}

/// [`denoise`] with an explicit block side (a block covering the whole image is the unblocked filter).
pub fn denoise_blocks(image: &mut Image, block: usize) {
    assert!(block > 0, "block side must be positive");
    let Some(g) = image.guides.take() else { return };
    let (width, height) = (image.width as usize, image.height as usize);
    let mut out = vec![[f16::ZERO; 3]; image.beauty.len()];
    for y0 in (0..height).step_by(block) {
        for x0 in (0..width).step_by(block) {
            filter_block(image, &g, &mut out, block, x0, y0);
        }
    }
    image.beauty = out;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(width: u32, height: u32, value: impl Fn(u32, u32) -> f32) -> Image {
        let n = (width * height) as usize;
        let mut beauty = Vec::with_capacity(n);
        for y in 0..height {
            for x in 0..width {
                beauty.push([to_half(value(x, y)); 3]);
            }
        }
        let guides = Guides {
            albedo: vec![[f16::ONE; 3]; n],
            normal: vec![[f16::ZERO, f16::ZERO, f16::ONE]; n],
            depth: vec![1.0; n],
            variance: vec![0.01; n],
        };
        Image { width, height, beauty, guides: Some(guides) }
    }

    #[test]
    fn noise_drops_and_a_flat_image_stays_flat() {
        let noisy = |x: u32, y: u32| 0.5 + if (x * 7 + y * 13).is_multiple_of(3) { 0.1 } else { -0.05 };
        let mut img = image(48, 48, noisy);
        let before: f32 = img.beauty.iter().map(|p| (p[0].to_f32() - 0.5).abs()).sum();
        denoise(&mut img);
        let after: f32 = img.beauty.iter().map(|p| (p[0].to_f32() - 0.5).abs()).sum();
        assert!(after < 0.5 * before, "{before} -> {after}");
        let mut flat = image(16, 16, |_, _| 0.25);
        denoise(&mut flat);
        assert!(flat.beauty.iter().all(|p| (p[1].to_f32() - 0.25).abs() < 1e-3));
    }

    fn rough_image(width: u32, height: u32) -> Image {
        let n = (width * height) as usize;
        let hash = |i: u32| (i.wrapping_mul(2_654_435_761) >> 8) as f32 / 16_777_216.0;
        let mut img = image(width, height, |x, y| 0.2 + 2.0 * hash(x * 31 + y * 977));
        let g = img.guides.as_mut().unwrap();
        for i in 0..n {
            let (x, y) = (i as u32 % width, i as u32 / width);
            let band = (x / 9 + y / 7) % 3;
            g.albedo[i] = [to_half(0.3 + 0.3 * band as f32); 3];
            g.normal[i] = if band == 2 { [f16::ZERO; 3] } else { [to_half(0.6 * band as f32), f16::ZERO, to_half(0.8)] };
            g.depth[i] = if band == 2 { f32::INFINITY } else { 1.0 + 0.3 * (x / 5) as f32 };
            g.variance[i] = 0.001 + 0.05 * hash(i as u32);
        }
        img
    }

    #[test]
    fn blocks_are_bit_identical_to_the_whole_image_filter() {
        for (w, h) in [(1, 1), (131, 5), (200, 177)] {
            let mut whole = rough_image(w, h);
            denoise_blocks(&mut whole, 1 << 20);
            for block in [16, 37, 256] {
                let mut blocked = rough_image(w, h);
                denoise_blocks(&mut blocked, block);
                let same = whole.beauty.iter().zip(&blocked.beauty).all(|(a, b)| a.map(f16::to_bits) == b.map(f16::to_bits));
                assert!(same, "{w}x{h} block {block}");
            }
        }
    }

    #[test]
    fn the_peak_at_4096_squared_is_under_one_gibibyte() {
        let peak = peak_bytes(4096, 4096, BLOCK);
        assert!(peak < 1 << 30, "{peak}");
        assert!(peak_bytes(4096, 4096, 256) < peak);
    }

    /// Colour of the target pixel after filtering its block, with the input at (`px`, 1) raised by 1.5.
    fn target_after_impulse(target_x: usize, px: Option<usize>) -> Vec3 {
        let mut img = image(201, 3, |_, _| 0.5);
        img.guides.as_mut().unwrap().variance.fill(0.1);
        if let Some(px) = px {
            img.beauty[201 + px] = [to_half(2.0); 3];
        }
        let g = img.guides.take().unwrap();
        let block_x0 = target_x / 16 * 16;
        let region = filter_region(&img, &g, 16, block_x0, 0);
        region.colour[(1 - region.y0) * region.width + (target_x - region.x0)]
    }

    #[test]
    fn the_halo_is_exactly_the_reach_of_the_filter() {
        for (target, near, far) in [(96, 34, 33), (111, 173, 174)] {
            let base = target_after_impulse(target, None);
            let at_halo = target_after_impulse(target, Some(near));
            assert_ne!((at_halo.x, at_halo.y, at_halo.z), (base.x, base.y, base.z), "62 px from {target} must reach it");
            let beyond = target_after_impulse(target, Some(far));
            assert_eq!((beyond.x, beyond.y, beyond.z), (base.x, base.y, base.z), "63 px from {target} must not");
        }
    }
}
