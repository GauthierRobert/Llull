//! The trace of a view (the twin of `outlines.ts`): triangles clipped to what the view shows, silhouette / boundary / crease edges plus cut lines, hidden-line removal.

use crate::occlusion::{Occluders, Scratch, Sink};
use crate::{snap, Body, Lines, View};
use rayon::prelude::*;
use std::collections::HashMap;

const FEATURE_COS: f64 = 0.819_152_044_288_991_8;
const SIDE_EPS: f64 = 1e-3;
const GRID: f64 = 1000.0;

/// Clips the triangles of `positions` to low <= depth <= high; `cuts` receives the segments on `viewer_plane` (6 numbers each).
fn clip_triangles(positions: &[f64], view: &View, tris: &mut Vec<f64>, cuts: &mut Vec<f64>) {
    let axis = view.depth_axis;
    for tri in positions.chunks_exact(9) {
        let d = [tri[axis], tri[3 + axis], tri[6 + axis]];
        let (dmin, dmax) = (d[0].min(d[1]).min(d[2]), d[0].max(d[1]).max(d[2]));
        if dmax < view.low || dmin > view.high {
            continue;
        }
        if dmin >= view.low && dmax <= view.high {
            tris.extend_from_slice(tri);
            continue;
        }
        let mut poly: Vec<[f64; 3]> = (0..3).map(|k| [tri[k * 3], tri[k * 3 + 1], tri[k * 3 + 2]]).collect();
        for (value, keep_above) in [(view.low, true), (view.high, false)] {
            let mut next: Vec<[f64; 3]> = Vec::new();
            let mut on_plane: Vec<[f64; 3]> = Vec::new();
            for i in 0..poly.len() {
                let (p, q) = (poly[i], poly[(i + 1) % poly.len()]);
                let (dp, dq) = (p[axis] - value, q[axis] - value);
                let (pin, qin) = (if keep_above { dp >= 0.0 } else { dp <= 0.0 }, if keep_above { dq >= 0.0 } else { dq <= 0.0 });
                if pin {
                    next.push(p);
                }
                if pin != qin {
                    let s = dp / (dp - dq);
                    let mut m = [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, p[2] + (q[2] - p[2]) * s];
                    m[axis] = value;
                    next.push(m);
                    on_plane.push(m);
                }
            }
            poly = next;
            if value == view.viewer_plane && on_plane.len() == 2 {
                cuts.extend_from_slice(&on_plane[0]);
                cuts.extend_from_slice(&on_plane[1]);
            }
            if poly.len() < 3 {
                break;
            }
        }
        for k in 1..poly.len().saturating_sub(1) {
            for p in [poly[0], poly[k], poly[k + 1]] {
                tris.extend_from_slice(&p);
            }
        }
    }
}

struct Extracted {
    edges: Vec<f64>,
    front: Vec<f64>,
}

/// Exact integer of the 1/1000 grid (JavaScript `Math.round` semantics); exact in a double up to 2^53, so site coordinates in mm weld.
fn round_half_up(value: f64) -> i64 {
    (value * GRID + 0.5).floor() as i64
}

/// Silhouette, boundary and crease edges of `tris` for `viewer`, then the cut segments.
fn extract(tris: &[f64], cuts: &[f64], viewer: [f64; 3]) -> Extracted {
    let triangles = tris.len() / 9;
    // weld on the 1/1000 mm grid (ids in first-seen order)
    let mut ids = vec![0u32; triangles * 3];
    let mut table: HashMap<(i64, i64, i64), u32> = HashMap::with_capacity(triangles * 2);
    let mut coords: Vec<[f64; 3]> = Vec::new();
    for c in 0..triangles * 3 {
        let (px, py, pz) = (tris[c * 3], tris[c * 3 + 1], tris[c * 3 + 2]);
        let key = (round_half_up(px), round_half_up(py), round_half_up(pz));
        let next = coords.len() as u32;
        let id = *table.entry(key).or_insert_with(|| {
            coords.push([px, py, pz]);
            next
        });
        ids[c] = id;
    }
    let mut normals = vec![0.0f64; triangles * 3];
    let mut side = vec![0i8; triangles];
    let mut ok = vec![false; triangles];
    let mut front: Vec<f64> = Vec::new();
    for t in 0..triangles {
        let b = t * 9;
        let (ux, uy, uz) = (tris[b + 3] - tris[b], tris[b + 4] - tris[b + 1], tris[b + 5] - tris[b + 2]);
        let (vx, vy, vz) = (tris[b + 6] - tris[b], tris[b + 7] - tris[b + 1], tris[b + 8] - tris[b + 2]);
        let (nx, ny, nz) = (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        let length = nx.hypot(ny).hypot(nz);
        let scale = ux.hypot(uy).hypot(uz) * vx.hypot(vy).hypot(vz);
        if length <= 1e-9 * scale.max(1e-12) || length < 1e-12 {
            continue;
        }
        ok[t] = true;
        normals[t * 3] = nx / length;
        normals[t * 3 + 1] = ny / length;
        normals[t * 3 + 2] = nz / length;
        let dot = (nx * viewer[0] + ny * viewer[1] + nz * viewer[2]) / length;
        side[t] = if dot > SIDE_EPS {
            1
        } else if dot < -SIDE_EPS {
            -1
        } else {
            0
        };
        if side[t] == 1 {
            front.extend_from_slice(&tris[b..b + 9]);
        }
    }
    // edges in first-seen order: (a, b, first triangle, second triangle, uses, any non-back-facing use)
    struct Edge {
        a: u32,
        b: u32,
        t1: usize,
        t2: usize,
        uses: u32,
        any: bool,
    }
    let mut index: HashMap<u64, usize> = HashMap::with_capacity(triangles * 2);
    let mut list: Vec<Edge> = Vec::new();
    let stride = coords.len() as u64 + 1;
    for t in 0..triangles {
        if !ok[t] {
            continue;
        }
        let visible = side[t] >= 0;
        for k in 0..3 {
            let (a, b) = (ids[t * 3 + k], ids[t * 3 + (k + 1) % 3]);
            if a == b {
                continue;
            }
            let key = u64::from(a.min(b)) * stride + u64::from(a.max(b));
            match index.get(&key) {
                None => {
                    index.insert(key, list.len());
                    list.push(Edge { a, b, t1: t, t2: usize::MAX, uses: 1, any: visible });
                }
                Some(&e) => {
                    let edge = &mut list[e];
                    if edge.uses == 1 {
                        edge.t2 = t;
                    }
                    edge.uses += 1;
                    if visible {
                        edge.any = true;
                    }
                }
            }
        }
    }
    let mut edges: Vec<f64> = Vec::new();
    for edge in &list {
        let drawn = if edge.uses != 2 {
            edge.any
        } else if side[edge.t1] != side[edge.t2] {
            true
        } else if side[edge.t1] == -1 {
            false
        } else {
            let (n1, n2) = (&normals[edge.t1 * 3..edge.t1 * 3 + 3], &normals[edge.t2 * 3..edge.t2 * 3 + 3]);
            n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] < FEATURE_COS
        };
        if drawn {
            edges.extend_from_slice(&coords[edge.a as usize]);
            edges.extend_from_slice(&coords[edge.b as usize]);
        }
    }
    edges.extend_from_slice(cuts);
    Extracted { edges, front }
}

/// Liang-Barsky: the parameter range of segment a-b inside `rect`.
fn clip_params(a: [f64; 2], b: [f64; 2], rect: [f64; 4]) -> Option<(f64, f64)> {
    let (mut t0, mut t1) = (0.0f64, 1.0f64);
    let (du, dv) = (b[0] - a[0], b[1] - a[1]);
    for (p, q) in [(-du, a[0] - rect[0]), (du, rect[2] - a[0]), (-dv, a[1] - rect[1]), (dv, rect[3] - a[1])] {
        if p.abs() < 1e-12 {
            if q < 0.0 {
                return None;
            }
        } else {
            let t = q / p;
            if p < 0.0 {
                t0 = t0.max(t);
            } else {
                t1 = t1.min(t);
            }
        }
    }
    (t1 - t0 >= 1e-9 && (du * (t1 - t0)).hypot(dv * (t1 - t0)) >= 1e-6).then_some((t0, t1))
}

fn lift(view: &View, x: f64, y: f64, z: f64) -> [f64; 3] {
    let p = [x, y, z];
    [view.u_sign * p[view.u_axis], p[view.v_axis], x * view.viewer[0] + y * view.viewer[1] + z * view.viewer[2]]
}

/// Traces every body of a view; the bodies' lines in order.
pub fn trace(view: &View, bodies: &[Body]) -> Vec<Lines> {
    let extracted: Vec<Extracted> = bodies
        .par_iter()
        .map(|body| {
            let axis = view.depth_axis;
            let (mut dmin, mut dmax) = (f64::INFINITY, f64::NEG_INFINITY);
            for tri in body.positions.chunks_exact(3) {
                dmin = dmin.min(tri[axis]);
                dmax = dmax.max(tri[axis]);
            }
            if dmin < view.low || dmax > view.high {
                let (mut tris, mut cuts) = (Vec::new(), Vec::new());
                clip_triangles(body.positions, view, &mut tris, &mut cuts);
                extract(&tris, &cuts, view.viewer)
            } else {
                extract(body.positions, &[], view.viewer)
            }
        })
        .collect();
    let (mut uvd, mut owner) = (Vec::new(), Vec::new());
    for (index, found) in extracted.iter().enumerate() {
        for corner in found.front.chunks_exact(3) {
            uvd.extend_from_slice(&lift(view, corner[0], corner[1], corner[2]));
        }
        owner.extend(std::iter::repeat_n(index as u32, found.front.len() / 9));
    }
    let occluders = Occluders::build(uvd, owner, view.rect);
    extracted
        .par_iter()
        .enumerate()
        .map_init(
            || Scratch::new(occluders.triangles()),
            |scratch, (index, found)| {
                let mut sink = Sink { visible: Vec::new(), hidden: bodies[index].want_hidden.then(Vec::new) };
                let mut produced = 0u32;
                for edge in found.edges.chunks_exact(6) {
                    let (a, b) = (lift(view, edge[0], edge[1], edge[2]), lift(view, edge[3], edge[4], edge[5]));
                    let Some((t0, t1)) = clip_params([a[0], a[1]], [b[0], b[1]], view.rect) else { continue };
                    let at = |t: f64| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
                    produced += 1;
                    occluders.split_edge(scratch, at(t0), at(t1), index as u32, &mut sink);
                }
                Lines {
                    visible: sink.visible.into_iter().map(snap).collect(),
                    hidden: sink.hidden.unwrap_or_default().into_iter().map(snap).collect(),
                    produced,
                }
            },
        )
        .collect()
}
