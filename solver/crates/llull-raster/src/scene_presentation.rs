//! Native twin of the presentation per-pixel stage (`packages/core/src/commands/render/presentationPixels.ts`, VIZ1-a): deterministic
//! screen-space ambient occlusion (8 fixed directions x 4 fixed radii, horizon based, 5 x 5 depth-aware blur), thick dark outlines,
//! contact shadows, then the supersample resolve. Same operation order as the TypeScript, f64 arithmetic, no fused multiply-add, so the RGBA
//! is bit-identical. Rows run in parallel; every output pixel depends only on its own neighbourhood.

use crate::scene::{Look, Projection, Scene};
use crate::scene_cpu::{edge_kinds, SceneBuffers, EDGE_FEATURE, EDGE_SILHOUETTE};
use llull_jsmath::round;
use rayon::prelude::*;

const DIAGONAL: f64 = std::f64::consts::FRAC_1_SQRT_2;
const AO_DIRECTIONS: [(f64, f64); 8] = [
    (1.0, 0.0),
    (DIAGONAL, DIAGONAL),
    (0.0, 1.0),
    (-DIAGONAL, DIAGONAL),
    (-1.0, 0.0),
    (-DIAGONAL, -DIAGONAL),
    (0.0, -1.0),
    (DIAGONAL, -DIAGONAL),
];
const AO_RADIUS_STEPS: [f64; 4] = [0.15, 0.35, 0.65, 1.0];
const AO_BIAS: f64 = 0.05;
/// Mean over the 8 directions times 2 (one wall occludes half of the directions at most).
const AO_GAIN: f64 = 0.25;
const AO_BLUR_RADIUS: i64 = 2;
const HATCH_SHADE: f64 = 0.6;

/// Linear depth (perspective: -1 / z) of every solid pixel (a face that is not a stroke) and the solid flags.
fn depth_field(scene: &Scene, buffers: &SceneBuffers) -> (Vec<f64>, Vec<u8>) {
    let n = buffers.face.len();
    let mut linear = vec![0.0f64; n];
    let mut solid = vec![0u8; n];
    let perspective = scene.projection == Projection::Perspective;
    for i in 0..n {
        let f = buffers.face[i];
        if f < 0 || (scene.faces[f as usize * 8 + 7] as i64) & 2 != 0 {
            continue;
        }
        solid[i] = 1;
        let z = f64::from(buffers.depth[i]);
        linear[i] = if perspective { -1.0 / z } else { z };
    }
    (linear, solid)
}

/// Sample offsets `(ox, oy, run in pixels)` per direction and radius step (direction-major).
fn sample_offsets(look: &Look) -> Vec<(i64, i64, f64)> {
    let mut offsets = Vec::with_capacity(32);
    for (dx, dy) in AO_DIRECTIONS {
        for step in AO_RADIUS_STEPS {
            let radius = look.ao_radius * step;
            let ox = (dx * radius + 0.5).floor() as i64;
            let oy = (dy * radius + 0.5).floor() as i64;
            offsets.push((ox, oy, ((ox * ox + oy * oy) as f64).sqrt()));
        }
    }
    offsets
}

/// Largest component difference of two unit normals below which two faces of one owner lie in the same plane direction.
const SAME_NORMAL: f64 = 1e-9;

/// True when faces `a` and `b` are one surface: the same face, or the same owner with the same normal (a surface split into thin strips).
fn same_surface(faces: &[f64], a: i32, b: i32) -> bool {
    if a == b {
        return true;
    }
    if a < 0 || b < 0 {
        return false;
    }
    let (a, b) = (a as usize * 8, b as usize * 8);
    faces[a + 6] == faces[b + 6] && (3..6).all(|k| (faces[a + k] - faces[b + k]).abs() <= SAME_NORMAL)
}

/// Raw occlusion of the solid pixels (see `rawOcclusion` in the TypeScript).
fn raw_occlusion(scene: &Scene, look: &Look, buffers: &SceneBuffers, linear: &[f64], solid: &[u8]) -> Vec<f32> {
    let (w, h) = scene.buffer_size();
    let offsets = sample_offsets(look);
    let perspective = scene.projection == Projection::Perspective;
    let face = &buffers.face;
    let mut raw = vec![0.0f32; w * h];
    raw.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (x, cell) in row.iter_mut().enumerate() {
            let i = y * w + x;
            if solid[i] == 0 {
                continue;
            }
            let d0 = linear[i];
            let size = if perspective { d0 / look.focal } else { look.pixel_world };
            let radius = look.ao_radius * size;
            let same = |q: usize| same_surface(&scene.faces, face[i], face[q]);
            let (left, right) = (x > 0 && same(i - 1), x + 1 < w && same(i + 1));
            let (up, down) = (y > 0 && same(i - w), y + 1 < h && same(i + w));
            let gx = if left && right {
                (linear[i + 1] - linear[i - 1]) * 0.5
            } else if right {
                linear[i + 1] - d0
            } else if left {
                d0 - linear[i - 1]
            } else {
                0.0
            };
            let gy = if up && down {
                (linear[i + w] - linear[i - w]) * 0.5
            } else if down {
                linear[i + w] - d0
            } else if up {
                d0 - linear[i - w]
            } else {
                0.0
            };
            let mut total = 0.0f64;
            for direction in 0..AO_DIRECTIONS.len() {
                let mut best = 0.0f64;
                for step in 0..AO_RADIUS_STEPS.len() {
                    let (ox, oy, pixels) = offsets[direction * AO_RADIUS_STEPS.len() + step];
                    let (qx, qy) = (x as i64 + ox, y as i64 + oy);
                    if (ox == 0 && oy == 0) || qx < 0 || qy < 0 || qx >= w as i64 || qy >= h as i64 {
                        continue;
                    }
                    let q = qy as usize * w + qx as usize;
                    if solid[q] == 0 {
                        continue;
                    }
                    let run = pixels * size;
                    let lifted = d0 + gx * ox as f64 + gy * oy as f64 - linear[q] - AO_BIAS * run;
                    if lifted.is_nan() || lifted <= 0.0 {
                        continue;
                    }
                    let range = (lifted * lifted + run * run).sqrt();
                    let ratio = range / radius;
                    let falloff = 1.0 - ratio * ratio;
                    if falloff.is_nan() || falloff <= 0.0 {
                        continue;
                    }
                    let occlusion = (lifted / range) * falloff;
                    if occlusion > best {
                        best = occlusion;
                    }
                }
                total += best;
            }
            *cell = (total * AO_GAIN).min(1.0) as f32;
        }
    });
    raw
}

/// 5 x 5 box blur of `raw` over the solid pixels within `depth_jump` (linear depth) of the centre.
fn blur_occlusion(scene: &Scene, raw: &[f32], linear: &[f64], solid: &[u8]) -> Vec<f32> {
    let (w, h) = scene.buffer_size();
    let mut out = vec![0.0f32; w * h];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (x, cell) in row.iter_mut().enumerate() {
            let i = y * w + x;
            if solid[i] == 0 {
                continue;
            }
            let d0 = linear[i];
            let (mut sum, mut weights) = (0.0f64, 0.0f64);
            for dy in -AO_BLUR_RADIUS..=AO_BLUR_RADIUS {
                let qy = y as i64 + dy;
                if qy < 0 || qy >= h as i64 {
                    continue;
                }
                for dx in -AO_BLUR_RADIUS..=AO_BLUR_RADIUS {
                    let qx = x as i64 + dx;
                    if qx < 0 || qx >= w as i64 {
                        continue;
                    }
                    let q = qy as usize * w + qx as usize;
                    if solid[q] == 0 || (linear[q] - d0).abs() > scene.depth_jump {
                        continue;
                    }
                    sum += f64::from(raw[q]);
                    weights += 1.0;
                }
            }
            *cell = (sum / weights) as f32;
        }
    });
    out
}

/// 1 where a `kinds` pixel with `bit` lies in the `width`-wide window (in x and y) ending at the pixel. Edge pixels are sparse, so each
/// one marks the pixels whose window it falls into (the same set as a separable max filter).
fn dilate(kinds: &[u8], bit: u8, w: usize, h: usize, width: usize) -> Vec<u8> {
    let low = (width >> 1) as i64;
    let high = width as i64 - 1 - low;
    let mut out = vec![0u8; w * h];
    for y in 0..h {
        for x in 0..w {
            if kinds[y * w + x] & bit == 0 {
                continue;
            }
            for py in (y as i64 - high).max(0)..=(y as i64 + low).min(h as i64 - 1) {
                for px in (x as i64 - high).max(0)..=(x as i64 + low).min(w as i64 - 1) {
                    out[py as usize * w + px as usize] = 1;
                }
            }
        }
    }
    out
}

/// Blurred contact-shadow coverage as integer window sums over the box that can hold any (`x0`, `y0`, `bw` x `bh`); 0 outside it.
struct Shadow {
    x0: usize,
    y0: usize,
    bw: usize,
    bh: usize,
    sums: Vec<i32>,
}

impl Shadow {
    fn at(&self, x: usize, y: usize) -> i32 {
        if x < self.x0 || y < self.y0 || x >= self.x0 + self.bw || y >= self.y0 + self.bh {
            0
        } else {
            self.sums[(y - self.y0) * self.bw + (x - self.x0)]
        }
    }
}

/// The shadow loops rasterised (even-odd scanline coverage) and box-blurred (two prefix-sum passes, exact in integers).
fn shadow_coverage(scene: &Scene, look: &Look, w: usize, h: usize) -> Option<Shadow> {
    let loops = look.shadow_first_loop..look.shadow_first_loop + look.shadow_loop_count;
    let ring = |l: usize| (scene.loops[l * 2] as usize, scene.loops[l * 2 + 1] as usize);
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for l in loops.clone() {
        let (first, count) = ring(l);
        for k in 0..count {
            let (px, py) = (scene.points[(first + k) * 3], scene.points[(first + k) * 3 + 1]);
            min_x = min_x.min(px);
            max_x = max_x.max(px);
            min_y = min_y.min(py);
            max_y = max_y.max(py);
        }
    }
    if !(min_x <= max_x && min_y <= max_y) || max_x < 0.0 || max_y < 0.0 || min_x > w as f64 || min_y > h as f64 {
        return None;
    }
    let r = look.shadow_blur;
    let clamp = |v: f64, limit: usize| v.clamp(0.0, limit as f64) as usize;
    let x0 = clamp(min_x.floor(), w).saturating_sub(r + 1);
    let y0 = clamp(min_y.floor(), h).saturating_sub(r + 1);
    let x1 = (clamp(max_x.ceil(), w) + r + 1).min(w - 1);
    let y1 = (clamp(max_y.ceil(), h) + r + 1).min(h - 1);
    let (bw, bh) = (x1 - x0 + 1, y1 - y0 + 1);
    let mut mask = vec![0u8; bw * bh];
    let mut crossings: Vec<f64> = Vec::new();
    for l in loops {
        let (first, count) = ring(l);
        if count == 0 {
            continue;
        }
        let px = |k: usize| scene.points[(first + k % count) * 3];
        let py = |k: usize| scene.points[(first + k % count) * 3 + 1];
        let (mut top, mut bottom) = (f64::INFINITY, f64::NEG_INFINITY);
        for k in 0..count {
            top = top.min(py(k));
            bottom = bottom.max(py(k));
        }
        let mut y = (top - 0.5).ceil().max(0.0);
        let y_end = (bottom - 0.5).floor().min(h as f64 - 1.0);
        while y <= y_end {
            let sy = y + 0.5;
            crossings.clear();
            for k in 0..count {
                let (ax, ay, bx, by) = (px(k), py(k), px(k + 1), py(k + 1));
                if ay == by {
                    continue;
                }
                if (sy >= ay && sy < by) || (sy >= by && sy < ay) {
                    crossings.push(ax + ((sy - ay) / (by - ay)) * (bx - ax));
                }
            }
            crossings.sort_by(f64::total_cmp);
            let mut k = 0;
            while k + 1 < crossings.len() {
                let xb = (crossings[k + 1] - 0.5).floor().min(w as f64 - 1.0);
                let mut x = (crossings[k] - 0.5).ceil().max(0.0);
                while x <= xb {
                    mask[(y as usize - y0) * bw + (x as usize - x0)] = 1;
                    x += 1.0;
                }
                k += 2;
            }
            y += 1.0;
        }
    }
    let mut across = vec![0i32; bw * bh];
    let mut prefix = vec![0i32; bw + 1];
    for y in 0..bh {
        for x in 0..bw {
            prefix[x + 1] = prefix[x] + i32::from(mask[y * bw + x]);
        }
        for x in 0..bw {
            across[y * bw + x] = prefix[(x + r + 1).min(bw)] - prefix[x.saturating_sub(r)];
        }
    }
    let mut column = vec![0i32; (bh + 1) * bw];
    for y in 0..bh {
        for x in 0..bw {
            column[(y + 1) * bw + x] = column[y * bw + x] + across[y * bw + x];
        }
    }
    let mut sums = vec![0i32; bw * bh];
    for y in 0..bh {
        let (top, bottom) = (y.saturating_sub(r), (y + r + 1).min(bh));
        for x in 0..bw {
            sums[y * bw + x] = column[bottom * bw + x] - column[top * bw + x];
        }
    }
    Some(Shadow { x0, y0, bw, bh, sums })
}

/// RGBA of the logical image of a scene with a presentation look (bit-identical to `presentationPixels`).
pub fn resolve(scene: &Scene, look: &Look, buffers: &SceneBuffers) -> Vec<u8> {
    let (width, samples) = (scene.width, scene.samples);
    let (w, h) = scene.buffer_size();
    let faces = &scene.faces;
    let kinds = edge_kinds(scene, buffers);
    let feature = dilate(&kinds, EDGE_FEATURE, w, h, look.edge_width);
    let silhouette = dilate(&kinds, EDGE_SILHOUETTE, w, h, look.silhouette_width);
    let (linear, solid) = depth_field(scene, buffers);
    let raw = raw_occlusion(scene, look, buffers, &linear, &solid);
    let occlusion = blur_occlusion(scene, &raw, &linear, &solid);
    let shadowed = look.shadow_opacity > 0.0 && look.shadow_loop_count > 0;
    let shadow = if shadowed { shadow_coverage(scene, look, w, h) } else { None };
    let shadow_area = ((2 * look.shadow_blur + 1) * (2 * look.shadow_blur + 1)) as f64;
    let mut rgba = vec![0u8; scene.width * scene.height * 4];
    rgba.par_chunks_mut(width * 4).enumerate().for_each(|(y, row)| {
        for x in 0..width {
            let (mut r, mut g, mut b, mut a) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
            for dy in 0..samples {
                for dx in 0..samples {
                    let (sx, sy) = (x * samples + dx, y * samples + dy);
                    let index = sy * w + sx;
                    let f = buffers.face[index];
                    let line = f >= 0 && (faces[f as usize * 8 + 7] as i64) & 2 != 0;
                    if f >= 0 && line {
                        let base = f as usize * 8;
                        r += faces[base];
                        g += faces[base + 1];
                        b += faces[base + 2];
                        a += 1.0;
                    } else if feature[index] == 1 || silhouette[index] == 1 {
                        r += look.outline_rgb[0];
                        g += look.outline_rgb[1];
                        b += look.outline_rgb[2];
                        a += 1.0;
                    } else if f >= 0 {
                        let base = f as usize * 8;
                        let hatch =
                            if (faces[base + 7] as i64) & 1 != 0 && (sx + sy) % (6 * samples) < samples { HATCH_SHADE } else { 1.0 };
                        let shade_by = (1.0 - look.ao_strength * f64::from(occlusion[index])) * hatch;
                        r += faces[base] * shade_by;
                        g += faces[base + 1] * shade_by;
                        b += faces[base + 2] * shade_by;
                        a += 1.0;
                    } else if let Some(shadow) = &shadow {
                        let alpha = look.shadow_opacity * (f64::from(shadow.at(sx, sy)) / shadow_area);
                        if alpha <= 0.0 {
                            continue;
                        }
                        r += look.shadow_rgb[0] * alpha;
                        g += look.shadow_rgb[1] * alpha;
                        b += look.shadow_rgb[2] * alpha;
                        a += alpha;
                    }
                }
            }
            if a == 0.0 {
                continue;
            }
            let out = x * 4;
            row[out] = round(r / a) as u8;
            row[out + 1] = round(g / a) as u8;
            row[out + 2] = round(b / a) as u8;
            row[out + 3] = round((255.0 * a) / (samples * samples) as f64) as u8;
        }
    });
    rgba
}
