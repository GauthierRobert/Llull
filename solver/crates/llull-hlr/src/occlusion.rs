//! Inter-body hidden-line removal (the twin of `occlusion.ts`): the parts of an edge behind a front-facing triangle of ANOTHER body, by a grid over the triangles.

const DEPTH_EPS: f64 = 0.5;
const MIN_PIECE: f64 = 1e-3;
const MAX_CELLS: usize = 256;

/// Per-thread triangle marks: a triangle is tested once per edge.
pub struct Scratch {
    stamp: Vec<u32>,
    mark: u32,
}

impl Scratch {
    pub fn new(triangles: usize) -> Self {
        Scratch { stamp: vec![0; triangles], mark: 0 }
    }
}

/// Where the pieces of a body go: visible always, hidden only when wanted.
#[derive(Default)]
pub struct Sink {
    pub visible: Vec<f64>,
    pub hidden: Option<Vec<f64>>,
}

/// Front-facing triangles as (u, v, depth) corners with their body, in a compressed grid.
pub struct Occluders {
    uvd: Vec<f64>,
    owner: Vec<u32>,
    u0: f64,
    v0: f64,
    cell_u: f64,
    cell_v: f64,
    cells: usize,
    offsets: Vec<u32>,
    items: Vec<u32>,
}

fn clamp(value: f64, high: usize) -> usize {
    if value.is_nan() || value < 0.0 {
        0
    } else {
        (value as usize).min(high)
    }
}

fn push_piece(target: &mut Vec<f64>, a: [f64; 3], b: [f64; 3], length: f64, from: f64, to: f64) {
    if (to - from) * length > MIN_PIECE {
        target.extend_from_slice(&[
            a[0] + (b[0] - a[0]) * from,
            a[1] + (b[1] - a[1]) * from,
            a[0] + (b[0] - a[0]) * to,
            a[1] + (b[1] - a[1]) * to,
        ]);
    }
}

impl Occluders {
    pub fn triangles(&self) -> usize {
        self.owner.len()
    }

    fn range(uvd: &[f64], t: usize, rect: [f64; 4], cell: (f64, f64, usize)) -> Option<(usize, usize, usize, usize)> {
        let b = t * 9;
        let (us, vs) = ([uvd[b], uvd[b + 3], uvd[b + 6]], [uvd[b + 1], uvd[b + 4], uvd[b + 7]]);
        let (lo, hi) = (us[0].min(us[1]).min(us[2]), us[0].max(us[1]).max(us[2]));
        let (lov, hiv) = (vs[0].min(vs[1]).min(vs[2]), vs[0].max(vs[1]).max(vs[2]));
        let area = (us[1] - us[0]) * (vs[2] - vs[0]) - (vs[1] - vs[0]) * (us[2] - us[0]);
        if area.abs() <= 1e-9 * ((hi - lo) * (hi - lo) + (hiv - lov) * (hiv - lov))
            || hi < rect[0]
            || lo > rect[2]
            || hiv < rect[1]
            || lov > rect[3]
        {
            return None;
        }
        let (cell_u, cell_v, cells) = cell;
        let top = cells - 1;
        Some((
            clamp(((lo - rect[0]) / cell_u).floor(), top),
            clamp(((hi - rect[0]) / cell_u).floor(), top),
            clamp(((lov - rect[1]) / cell_v).floor(), top),
            clamp(((hiv - rect[1]) / cell_v).floor(), top),
        ))
    }

    /// Indexes the triangles `uvd` (9 numbers each, `owner` per triangle) over `rect` = u0, v0, u1, v1.
    pub fn build(uvd: Vec<f64>, owner: Vec<u32>, rect: [f64; 4]) -> Self {
        let triangles = owner.len();
        let cells = ((triangles as f64).sqrt() / 2.0).ceil().clamp(4.0, MAX_CELLS as f64) as usize;
        let (width, height) = ((rect[2] - rect[0]).max(1e-9), (rect[3] - rect[1]).max(1e-9));
        let (cell_u, cell_v) = (width / cells as f64, height / cells as f64);
        let mut counts = vec![0u32; cells * cells + 1];
        let ranges: Vec<Option<(usize, usize, usize, usize)>> =
            (0..triangles).map(|t| Self::range(&uvd, t, rect, (cell_u, cell_v, cells))).collect();
        for r in ranges.iter().flatten() {
            for cu in r.0..=r.1 {
                for cv in r.2..=r.3 {
                    counts[cu * cells + cv + 1] += 1;
                }
            }
        }
        for c in 0..cells * cells {
            counts[c + 1] += counts[c];
        }
        let mut items = vec![0u32; counts[cells * cells] as usize];
        let mut fill: Vec<u32> = counts[..cells * cells].to_vec();
        for (t, r) in ranges.iter().enumerate() {
            let Some(r) = r else { continue };
            for cu in r.0..=r.1 {
                for cv in r.2..=r.3 {
                    let c = cu * cells + cv;
                    items[fill[c] as usize] = t as u32;
                    fill[c] += 1;
                }
            }
        }
        Occluders { uvd, owner, u0: rect[0], v0: rect[1], cell_u, cell_v, cells, offsets: counts, items }
    }

    fn inside_range(&self, t: usize, a: [f64; 2], b: [f64; 2]) -> Option<(f64, f64)> {
        let (p, o) = (&self.uvd, t * 9);
        let orientation =
            if (p[o + 3] - p[o]) * (p[o + 7] - p[o + 1]) - (p[o + 4] - p[o + 1]) * (p[o + 6] - p[o]) > 0.0 { 1.0 } else { -1.0 };
        let (mut t0, mut t1) = (0.0f64, 1.0f64);
        for k in 0..3 {
            let (s, e) = (o + k * 3, o + ((k + 1) % 3) * 3);
            let (sx, sy, ex, ey) = (p[s], p[s + 1], p[e], p[e + 1]);
            let fa = orientation * ((ex - sx) * (a[1] - sy) - (ey - sy) * (a[0] - sx));
            let fb = orientation * ((ex - sx) * (b[1] - sy) - (ey - sy) * (b[0] - sx));
            if fa < 0.0 && fb < 0.0 {
                return None;
            }
            if fa < 0.0 || fb < 0.0 {
                let t = fa / (fa - fb);
                if fa < 0.0 {
                    t0 = t0.max(t);
                } else {
                    t1 = t1.min(t);
                }
            }
        }
        (t1 - t0 > 1e-9).then_some((t0, t1))
    }

    fn plane_depth(&self, t: usize, u: f64, v: f64) -> f64 {
        let (p, b) = (&self.uvd, t * 9);
        let (e1u, e1v, e1d) = (p[b + 3] - p[b], p[b + 4] - p[b + 1], p[b + 5] - p[b + 2]);
        let (e2u, e2v, e2d) = (p[b + 6] - p[b], p[b + 7] - p[b + 1], p[b + 8] - p[b + 2]);
        let det = e1u * e2v - e1v * e2u;
        let (du, dv) = (u - p[b], v - p[b + 1]);
        let s = ((du * e2v - dv * e2u) / det).clamp(0.0, 1.0);
        let w = ((e1u * dv - e1v * du) / det).clamp(0.0, 1.0);
        p[b + 2] + s * e1d + w * e2d
    }

    /// Splits the edge a-b (u, v, depth; `owner` = its body) into visible pieces and pieces hidden behind other bodies, appended to `sink` as u0, v0, u1, v1.
    pub fn split_edge(&self, scratch: &mut Scratch, a: [f64; 3], b: [f64; 3], owner: u32, sink: &mut Sink) {
        scratch.mark += 1;
        let mark = scratch.mark;
        let top = self.cells - 1;
        let (lo, hi) = (a[0].min(b[0]), a[0].max(b[0]));
        let (lov, hiv) = (a[1].min(b[1]), a[1].max(b[1]));
        let cu0 = clamp(((lo - self.u0) / self.cell_u).floor(), top);
        let cu1 = clamp(((hi - self.u0) / self.cell_u).floor(), top);
        let cv0 = clamp(((lov - self.v0) / self.cell_v).floor(), top);
        let cv1 = clamp(((hiv - self.v0) / self.cell_v).floor(), top);
        let mut ranges: Vec<(f64, f64)> = Vec::new();
        for cu in cu0..=cu1 {
            for cv in cv0..=cv1 {
                let c = cu * self.cells + cv;
                for k in self.offsets[c]..self.offsets[c + 1] {
                    let t = self.items[k as usize] as usize;
                    if scratch.stamp[t] == mark || self.owner[t] == owner {
                        continue;
                    }
                    scratch.stamp[t] = mark;
                    let Some((s0, s1)) = self.inside_range(t, [a[0], a[1]], [b[0], b[1]]) else { continue };
                    let f = |x: f64| {
                        self.plane_depth(t, a[0] + (b[0] - a[0]) * x, a[1] + (b[1] - a[1]) * x) - (a[2] + (b[2] - a[2]) * x) - DEPTH_EPS
                    };
                    let (f0, f1) = (f(s0), f(s1));
                    if f0 <= 0.0 && f1 <= 0.0 {
                        continue;
                    }
                    let cross = f0 / (f0 - f1);
                    ranges.push(if f0 > 0.0 && f1 > 0.0 {
                        (s0, s1)
                    } else if f0 > 0.0 {
                        (s0, s0 + cross * (s1 - s0))
                    } else {
                        (s0 + cross * (s1 - s0), s1)
                    });
                }
            }
        }
        ranges.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.1.total_cmp(&y.1)));
        let length = (b[0] - a[0]).hypot(b[1] - a[1]);
        let mut cursor = 0.0f64;
        for (from, to) in ranges {
            if to <= cursor {
                continue;
            }
            push_piece(&mut sink.visible, a, b, length, cursor, cursor.max(from));
            if let Some(hidden) = sink.hidden.as_mut() {
                push_piece(hidden, a, b, length, cursor.max(from), to);
            }
            cursor = to;
        }
        push_piece(&mut sink.visible, a, b, length, cursor, 1.0);
    }
}
