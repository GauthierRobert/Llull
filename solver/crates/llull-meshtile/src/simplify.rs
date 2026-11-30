//! The mesh of an inner tile: its children's meshes merged (welded where their positions are bit-identical) and reduced to the budget.
//! A manifold, consistently wound merge is decimated by `llull-meshops` (quadric edge collapse, Garland and Heckbert 1997), first with
//! its open boundary locked (so the cut between two sibling tiles stays where it is and their parent welds them again), then unlocked;
//! anything else, or a decimation that stops above the budget (a link or fold-over refusal), falls back to vertex clustering on a
//! growing grid (Rossignac and Borrel 1993), which always reaches the budget. Positions are rounded to f32, the precision tiles store.

use llull_meshops::decimate::{decimate, DecimateParams};
use llull_meshops::weld::weld_exact;
use std::collections::HashMap;

/// An indexed mesh with one colour per triangle and, when the job carries a member channel, one member id per triangle (else empty).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TileMesh {
    pub positions: Vec<f64>,
    pub triangles: Vec<u32>,
    pub colors: Vec<u32>,
    pub members: Vec<u32>,
}

impl TileMesh {
    pub fn triangle_count(&self) -> usize {
        self.triangles.len() / 3
    }

    fn point(&self, v: u32) -> [f64; 3] {
        let at = v as usize * 3;
        [self.positions[at], self.positions[at + 1], self.positions[at + 2]]
    }
}

/// How an inner tile was reduced (tests and the build log).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Kept,
    DecimatedLocked,
    Decimated,
    Clustered,
}

/// `meshes` concatenated and welded at bit-identical positions (triangle order kept: the colours follow their triangles).
pub fn merge(meshes: &[&TileMesh]) -> TileMesh {
    let mut positions = Vec::new();
    let mut triangles = Vec::new();
    let mut colors = Vec::new();
    let mut members = Vec::new();
    for mesh in meshes {
        let base = (positions.len() / 3) as u32;
        positions.extend_from_slice(&mesh.positions);
        triangles.extend(mesh.triangles.iter().map(|v| v + base));
        colors.extend_from_slice(&mesh.colors);
        members.extend_from_slice(&mesh.members);
    }
    let welded = weld_exact(&positions, &triangles);
    TileMesh { positions: welded.positions, triangles: welded.triangles, colors, members }
}

fn diagonal(positions: &[f64]) -> f64 {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for p in positions.chunks_exact(3) {
        for axis in 0..3 {
            min[axis] = min[axis].min(p[axis]);
            max[axis] = max[axis].max(p[axis]);
        }
    }
    if positions.is_empty() {
        return 0.0;
    }
    ((max[0] - min[0]).powi(2) + (max[1] - min[1]).powi(2) + (max[2] - min[2]).powi(2)).sqrt()
}

/// Twice the area of triangle `t`.
fn double_area(mesh: &TileMesh, t: usize) -> f64 {
    let (a, b, c) = (mesh.point(mesh.triangles[t * 3]), mesh.point(mesh.triangles[t * 3 + 1]), mesh.point(mesh.triangles[t * 3 + 2]));
    let (u, v) = ([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt()
}

/// `mesh` without triangles that repeat a vertex or have no area (below the decimator's own floor, 1e-12 of the squared diagonal).
pub fn without_degenerate(mesh: &TileMesh) -> TileMesh {
    let floor = 2e-12 * diagonal(&mesh.positions).powi(2);
    let mut out = TileMesh { positions: mesh.positions.clone(), ..TileMesh::default() };
    for t in 0..mesh.triangle_count() {
        let [a, b, c] = [mesh.triangles[t * 3], mesh.triangles[t * 3 + 1], mesh.triangles[t * 3 + 2]];
        if a != b && b != c && a != c && double_area(mesh, t) > floor {
            out.triangles.extend_from_slice(&[a, b, c]);
            out.colors.push(mesh.colors[t]);
            if let Some(member) = mesh.members.get(t) {
                out.members.push(*member);
            }
        }
    }
    out
}

/// Whether the decimator's preconditions hold: every edge has at most two faces and they run it in opposite directions.
pub fn decimatable(triangles: &[u32]) -> bool {
    let mut directed: HashMap<(u32, u32), ()> = HashMap::with_capacity(triangles.len());
    for t in triangles.chunks_exact(3) {
        for k in 0..3 {
            if directed.insert((t[k], t[(k + 1) % 3]), ()).is_some() {
                return false;
            }
        }
    }
    true
}

fn rounded(positions: Vec<f64>) -> Vec<f64> {
    positions.into_iter().map(|v| f64::from(v as f32)).collect()
}

/// The vertex clustering of `mesh` on cubic cells of `cell`: one vertex per occupied cell (the mean of its vertices, in index order),
/// triangles whose corners fall in three different cells, each distinct corner set once.
fn cluster(mesh: &TileMesh, cell: f64) -> (Vec<f64>, Vec<u32>) {
    let mut cells: HashMap<[i64; 3], u32> = HashMap::new();
    let mut sums: Vec<[f64; 4]> = Vec::new();
    let mut remap = Vec::with_capacity(mesh.positions.len() / 3);
    for p in mesh.positions.chunks_exact(3) {
        let key = [(p[0] / cell).floor() as i64, (p[1] / cell).floor() as i64, (p[2] / cell).floor() as i64];
        let id = *cells.entry(key).or_insert_with(|| {
            sums.push([0.0; 4]);
            (sums.len() - 1) as u32
        });
        let sum = &mut sums[id as usize];
        for axis in 0..3 {
            sum[axis] += p[axis];
        }
        sum[3] += 1.0;
        remap.push(id);
    }
    let positions: Vec<f64> = sums.iter().flat_map(|s| [s[0] / s[3], s[1] / s[3], s[2] / s[3]]).collect();
    let mut seen: HashMap<[u32; 3], ()> = HashMap::new();
    let mut triangles = Vec::new();
    for t in mesh.triangles.chunks_exact(3) {
        let corners = [remap[t[0] as usize], remap[t[1] as usize], remap[t[2] as usize]];
        if corners[0] == corners[1] || corners[1] == corners[2] || corners[0] == corners[2] {
            continue;
        }
        let mut sorted = corners;
        sorted.sort_unstable();
        if seen.insert(sorted, ()).is_none() {
            triangles.extend_from_slice(&corners);
        }
    }
    (positions, triangles)
}

/// Clustering on the finest grid (growing by 25 % a step from diagonal / sqrt(budget)) that leaves at most `budget` triangles.
fn cluster_to(mesh: &TileMesh, budget: usize) -> (Vec<f64>, Vec<u32>) {
    let diag = diagonal(&mesh.positions);
    if diag == 0.0 {
        return (Vec::new(), Vec::new());
    }
    let mut cell = diag / (budget as f64).sqrt();
    loop {
        let (positions, triangles) = cluster(mesh, cell);
        if triangles.len() / 3 <= budget {
            let welded = weld_exact(&positions, &triangles);
            return (welded.positions, welded.triangles);
        }
        cell *= 1.25;
    }
}

/// `merged` (degenerate triangles removed) reduced to at most `budget` triangles; the colours are not set (the caller transfers them).
pub fn simplify(merged: &TileMesh, budget: usize) -> (TileMesh, Method) {
    let reduce = |positions: Vec<f64>, triangles: Vec<u32>, method: Method| {
        (TileMesh { positions: rounded(positions), triangles, colors: Vec::new(), members: Vec::new() }, method)
    };
    if merged.triangle_count() <= budget {
        return (TileMesh { positions: rounded(merged.positions.clone()), ..merged.clone() }, Method::Kept);
    }
    if decimatable(&merged.triangles) {
        for (preserve_boundary, method) in [(true, Method::DecimatedLocked), (false, Method::Decimated)] {
            let params = DecimateParams {
                target_triangles: Some(budget),
                max_deviation: None,
                preserve_boundary,
                feature_cos: None,
                locked_region: None,
            };
            let (positions, triangles, _) = decimate(&merged.positions, &merged.triangles, &params, &mut |_| {});
            if triangles.len() / 3 <= budget {
                return reduce(positions, triangles, method);
            }
        }
    }
    let (positions, triangles) = cluster_to(merged, budget);
    reduce(positions, triangles, Method::Clustered)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(side: u32, offset: f64) -> TileMesh {
        let mut mesh = TileMesh::default();
        for y in 0..side {
            for x in 0..side {
                mesh.positions.extend_from_slice(&[f64::from(x) + offset, f64::from(y), ((f64::from(x) + offset) * 0.3).sin()]);
            }
        }
        for y in 0..side - 1 {
            for x in 0..side - 1 {
                let a = y * side + x;
                mesh.triangles.extend_from_slice(&[a, a + 1, a + side, a + 1, a + side + 1, a + side]);
                mesh.colors.extend_from_slice(&[0xff0000, 0x00ff00]);
            }
        }
        mesh
    }

    #[test]
    fn a_manifold_merge_decimates_with_its_boundary_locked() {
        let (left, right) = (grid(20, 0.0), grid(20, 19.0));
        let merged = merge(&[&left, &right]);
        assert_eq!(merged.positions.len() / 3, 2 * 400 - 20);
        assert!(decimatable(&merged.triangles));
        let (mesh, method) = simplify(&merged, 300);
        assert!(mesh.triangle_count() <= 300);
        assert_eq!(method, Method::DecimatedLocked);
    }

    #[test]
    fn a_non_manifold_soup_is_clustered_to_the_budget() {
        let a = grid(30, 0.0);
        let mut soup = merge(&[&a, &a]);
        // the same triangles twice: every edge is run twice in one direction
        soup.triangles = [a.triangles.clone(), a.triangles.clone()].concat();
        soup.colors = [a.colors.clone(), a.colors.clone()].concat();
        assert!(!decimatable(&soup.triangles));
        let (mesh, method) = simplify(&soup, 200);
        assert_eq!(method, Method::Clustered);
        assert!(mesh.triangle_count() <= 200 && mesh.triangle_count() > 20);
    }

    #[test]
    fn degenerate_triangles_are_dropped() {
        let mut mesh = grid(3, 0.0);
        mesh.triangles.extend_from_slice(&[0, 0, 1, 2, 1, 1]);
        mesh.colors.extend_from_slice(&[1, 2]);
        let clean = without_degenerate(&mesh);
        assert_eq!(clean.triangle_count(), 8);
        assert_eq!(clean.colors.len(), 8);
    }
}
