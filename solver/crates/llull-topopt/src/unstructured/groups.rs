//! Manufacturing constraints on a mesh study (UNSTRUCTURED_SPEC D9, §15): symmetry orbits and extrusion columns as a variable reduction.
//!
//! A **group** is a set of free elements driven by ONE design variable (`ξ`): every member carries the same density, the sensitivity of the
//! variable is the sum over its members (the chain rule of the reduction, so OC / MMA see the true gradient of `ξ`). Groups come from two
//! relations joined by union-find:
//!
//! - **symmetry** (`planes`): mirror each element's centroid through a plane of the design-domain bounding box centre and pair it with the
//!   element whose centroid is nearest, within [`PAIR_TOLERANCE`] × the element's own median corner edge. A free element without a partner (or
//!   whose partner is not a free design element, or that does not pair back) refuses the study: a symmetric design on an asymmetric mesh is
//!   not symmetric. Orbits are pairs / quads / octets for 1 / 2 / 3 planes.
//! - **extrusion** (`axis`): a tetrahedral mesh has no exact columns, so the centroids are binned on the plane normal to the axis into square
//!   cells of the median element size (`(6 V)^(1/3)`, the cube edge of the element's volume), the origin at the domain box corner; one variable per occupied cell. This is an approximation (the in-plane resolution of the design
//!   becomes one element size, a cell may straddle two layers of a graded mesh). A cell that mixes keep-in and keep-out elements refuses.
//!
//! Pinned elements (keep-in, keep-out, fixed solid) never join a group. The orbit / column order is by the smallest member index.

use super::{MeshProblem, Role};
use crate::discretization::FieldFilter;
use crate::simp::TopError;
use std::collections::HashMap;

/// The mirrored centroid of an element must land within this fraction of THAT element's own median corner edge (not its partner's) of the
/// partner's centroid; the partner must pair back by the same rule with its own edge.
pub const PAIR_TOLERANCE: f64 = 0.25;

/// The groups a mesh job's manufacturing keys induce (only groups of at least two elements are stored).
#[derive(Debug, Clone, PartialEq)]
pub struct DesignGroups {
    /// Free elements per variable, ascending, at least two each.
    members: Vec<Vec<usize>>,
}

impl DesignGroups {
    /// Groups from explicit member lists (each ascending, at least two entries).
    pub fn from_members(members: Vec<Vec<usize>>) -> DesignGroups {
        DesignGroups { members }
    }

    /// Groups of at least two elements.
    pub fn count(&self) -> usize {
        self.members.len()
    }

    /// Free elements that share a variable with another one.
    pub fn grouped_elements(&self) -> usize {
        self.members.iter().map(Vec::len).sum()
    }

    pub fn members(&self) -> &[Vec<usize>] {
        &self.members
    }

    /// One representative element (the first member) per variable of the free elements `free`: grouped elements collapse to their first
    /// member, ungrouped ones stay.
    pub fn representatives(&self, free: &[usize]) -> Vec<usize> {
        let mut first_of: HashMap<usize, usize> = HashMap::new();
        for group in &self.members {
            for &e in group {
                first_of.insert(e, group[0]);
            }
        }
        free.iter().copied().filter(|e| first_of.get(e).is_none_or(|first| first == e)).collect()
    }

    /// Every member takes the value of its group's first member.
    pub fn broadcast(&self, x: &mut [f64]) {
        for group in &self.members {
            let value = x[group[0]];
            for &e in &group[1..] {
                x[e] = value;
            }
        }
    }

    /// `v` with every group's entries replaced by their sum (the gradient of the shared variable, repeated on each member).
    pub fn reduce_sum(&self, v: &mut [f64]) {
        for group in &self.members {
            let total = group.iter().fold(0.0, |acc, &e| acc + v[e]);
            for &e in group {
                v[e] = total;
            }
        }
    }

    /// The design a (possibly non-uniform) start stands for: a group whose members already agree keeps its value bit for bit (a resumed
    /// run continues exactly), otherwise the volume-weighted mean.
    pub fn consolidate(&self, x: &mut [f64], weights: &[f64]) {
        for group in &self.members {
            if group.iter().all(|&e| x[e] == x[group[0]]) {
                continue;
            }
            let mean = weighted_mean(group, x, weights);
            for &e in group {
                x[e] = mean;
            }
        }
    }

    /// `P x`: every group replaced by its volume-weighted mean (groups whose members agree are left as they are).
    pub fn mean(&self, x: &[f64], weights: &[f64]) -> Vec<f64> {
        let mut out = x.to_vec();
        for group in &self.members {
            if group.iter().all(|&e| x[e] == x[group[0]]) {
                continue;
            }
            let mean = weighted_mean(group, x, weights);
            for &e in group {
                out[e] = mean;
            }
        }
        out
    }

    /// `Pᵀ d`: member `e` receives `w_e / W · Σ d` (the transpose of [`DesignGroups::mean`] in the Euclidean inner product).
    pub fn mean_adjoint(&self, d: &[f64], weights: &[f64]) -> Vec<f64> {
        let mut out = d.to_vec();
        for group in &self.members {
            let total_weight = group.iter().fold(0.0, |acc, &e| acc + weights[e]);
            let total = group.iter().fold(0.0, |acc, &e| acc + d[e]);
            for &e in group {
                out[e] = if total_weight > 0.0 { weights[e] / total_weight * total } else { total / group.len() as f64 };
            }
        }
        out
    }
}

fn weighted_mean(group: &[usize], x: &[f64], weights: &[f64]) -> f64 {
    let total_weight = group.iter().fold(0.0, |acc, &e| acc + weights[e]);
    if total_weight > 0.0 {
        group.iter().fold(0.0, |acc, &e| acc + weights[e] * x[e]) / total_weight
    } else {
        group.iter().fold(0.0, |acc, &e| acc + x[e]) / group.len() as f64
    }
}

/// A filter seen through the groups: `x̃ = P F x` (the physical field is exactly uniform on a group) and `Fᵀ Pᵀ d`. Without groups it is
/// the plain filter, call for call.
pub struct GroupedFilter<'a> {
    inner: &'a dyn FieldFilter,
    groups: Option<&'a DesignGroups>,
    weights: &'a [f64],
}

impl<'a> GroupedFilter<'a> {
    pub fn new(inner: &'a dyn FieldFilter, groups: Option<&'a DesignGroups>, weights: &'a [f64]) -> GroupedFilter<'a> {
        GroupedFilter { inner, groups, weights }
    }
}

impl FieldFilter for GroupedFilter<'_> {
    fn density(&self, x: &[f64]) -> Vec<f64> {
        let filtered = self.inner.density(x);
        match self.groups {
            Some(groups) => groups.mean(&filtered, self.weights),
            None => filtered,
        }
    }

    fn density_adjoint(&self, d: &[f64]) -> Vec<f64> {
        match self.groups {
            Some(groups) => self.inner.density_adjoint(&groups.mean_adjoint(d, self.weights)),
            None => self.inner.density_adjoint(d),
        }
    }

    fn sensitivity(&self, x: &[f64], dc: &[f64]) -> Vec<f64> {
        self.inner.sensitivity(x, dc)
    }
}

/// A mirror plane, named by its normal axis (`XY` mirrors `z`, `XZ` mirrors `y`, `YZ` mirrors `x`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Plane {
    Xy,
    Xz,
    Yz,
}

impl Plane {
    pub fn normal_axis(self) -> usize {
        match self {
            Plane::Xy => 2,
            Plane::Xz => 1,
            Plane::Yz => 0,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Plane::Xy => "XY",
            Plane::Xz => "XZ",
            Plane::Yz => "YZ",
        }
    }
}

/// What a mesh job asks for (extrusion axis: 0 = x, 1 = y, 2 = z).
#[derive(Debug, Clone, Default)]
pub struct Manufacturing {
    pub planes: Vec<Plane>,
    pub extrusion: Option<usize>,
}

impl Manufacturing {
    pub fn is_empty(&self) -> bool {
        self.planes.is_empty() && self.extrusion.is_none()
    }
}

fn find(parent: &mut [usize], mut e: usize) -> usize {
    while parent[e] != e {
        parent[e] = parent[parent[e]];
        e = parent[e];
    }
    e
}

/// Unites the sets of `a` and `b`; the root is always the smaller index (deterministic orbit order).
fn unite(parent: &mut [usize], a: usize, b: usize) {
    let (ra, rb) = (find(parent, a), find(parent, b));
    if ra != rb {
        parent[ra.max(rb)] = ra.min(rb);
    }
}

fn refuse(code: &'static str, message: String) -> TopError {
    TopError { code, message }
}

fn examples(ids: &[usize]) -> String {
    ids.iter().take(3).map(usize::to_string).collect::<Vec<_>>().join(", ")
}

/// The extrusion cell: the median over design-domain elements of the edge of the cube with the element's volume, `(6 V)^(1/3)` (the edge `h`
/// of a Kuhn mesh, `0.89 a` for a regular tetrahedron of edge `a`).
fn element_size(problem: &MeshProblem) -> f64 {
    let npe = problem.element_type.nodes();
    let mut sizes: Vec<f64> = Vec::new();
    for (conn, role) in problem.connectivity.chunks(npe).zip(&problem.roles) {
        if role.in_domain() {
            let p = |i: usize| problem.nodes[conn[i] as usize];
            let (a, b, c) = (p(1), p(2), p(3));
            let o = p(0);
            let (u, v, w) =
                ([a[0] - o[0], a[1] - o[1], a[2] - o[2]], [b[0] - o[0], b[1] - o[1], b[2] - o[2]], [c[0] - o[0], c[1] - o[1], c[2] - o[2]]);
            let volume6 =
                (u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0])).abs();
            sizes.push(volume6.cbrt());
        }
    }
    sizes.sort_by(f64::total_cmp);
    sizes.get(sizes.len() / 2).copied().unwrap_or(0.0)
}

/// Median of the six corner edges of an element (its local size).
fn local_edge(problem: &MeshProblem, e: usize) -> f64 {
    let npe = problem.element_type.nodes();
    let conn = &problem.connectivity[e * npe..e * npe + 4];
    let mut edges = Vec::with_capacity(6);
    for a in 0..4 {
        for b in a + 1..4 {
            let (p, q) = (problem.nodes[conn[a] as usize], problem.nodes[conn[b] as usize]);
            edges.push(((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt());
        }
    }
    edges.sort_by(f64::total_cmp);
    0.5 * (edges[2] + edges[3])
}

type Cell = (i64, i64, i64);

/// A uniform hash of the element centroids (cells of `size`), for nearest-centroid queries.
struct CentroidHash<'a> {
    centroids: &'a [[f64; 3]],
    origin: [f64; 3],
    size: f64,
    cells: HashMap<Cell, Vec<u32>>,
}

impl<'a> CentroidHash<'a> {
    fn new(centroids: &'a [[f64; 3]], size: f64) -> CentroidHash<'a> {
        let mut origin = [f64::INFINITY; 3];
        for c in centroids {
            for k in 0..3 {
                origin[k] = origin[k].min(c[k]);
            }
        }
        let mut hash = CentroidHash { centroids, origin, size, cells: HashMap::new() };
        for (e, c) in centroids.iter().enumerate() {
            let cell = hash.cell_of(c);
            hash.cells.entry(cell).or_default().push(e as u32);
        }
        hash
    }

    fn cell_of(&self, p: &[f64; 3]) -> Cell {
        let k = |a: usize| ((p[a] - self.origin[a]) / self.size).floor() as i64;
        (k(0), k(1), k(2))
    }

    /// The element whose centroid is nearest `p` within `tolerance` (ties: the lower index). Probes the `(2 reach + 1)³` cells around `p`, or
    /// scans the occupied cells when that is more than there are (an element many times larger than the median, on a graded mesh).
    fn nearest(&self, p: &[f64; 3], tolerance: f64) -> Option<usize> {
        let reach = (tolerance / self.size).ceil().max(1.0) as i64;
        let (ci, cj, ck) = self.cell_of(p);
        let mut best: Option<(f64, usize)> = None;
        let mut consider = |members: &[u32]| {
            for &e in members {
                let c = self.centroids[e as usize];
                let d = ((c[0] - p[0]).powi(2) + (c[1] - p[1]).powi(2) + (c[2] - p[2]).powi(2)).sqrt();
                if d <= tolerance && best.is_none_or(|(bd, be)| d < bd || (d == bd && (e as usize) < be)) {
                    best = Some((d, e as usize));
                }
            }
        };
        let probes = (2 * reach as u128 + 1).saturating_pow(3);
        if probes > self.cells.len() as u128 {
            let near = |cell: i64, centre: i64| (cell - centre).abs() <= reach;
            for (&(i, j, k), members) in &self.cells {
                if near(i, ci) && near(j, cj) && near(k, ck) {
                    consider(members);
                }
            }
        } else {
            for i in ci - reach..=ci + reach {
                for j in cj - reach..=cj + reach {
                    for k in ck - reach..=ck + reach {
                        consider(self.cells.get(&(i, j, k)).map_or(&[][..], Vec::as_slice));
                    }
                }
            }
        }
        best.map(|(_, e)| e)
    }
}

/// Pairs every free element across `plane` and unites the pairs.
fn pair_plane(
    problem: &MeshProblem,
    centroids: &[[f64; 3]],
    hash: &CentroidHash<'_>,
    plane: Plane,
    centre: f64,
    parent: &mut [usize],
) -> Result<(), TopError> {
    let axis = plane.normal_axis();
    let mirrored = |e: usize| -> usize {
        let mut p = centroids[e];
        p[axis] = 2.0 * centre - p[axis];
        let tolerance = PAIR_TOLERANCE * local_edge(problem, e);
        hash.nearest(&p, tolerance).unwrap_or(usize::MAX)
    };
    let (mut missing, mut role, mut one_way) = (Vec::new(), Vec::new(), Vec::new());
    let mut partners = Vec::new();
    for (e, r) in problem.roles.iter().enumerate() {
        if *r != Role::Design {
            continue;
        }
        let m = mirrored(e);
        if m == usize::MAX {
            missing.push(e);
        } else if problem.roles[m] != Role::Design {
            role.push(e);
        } else if mirrored(m) != e {
            one_way.push(e);
        } else {
            partners.push((e, m));
        }
    }
    if !(missing.is_empty() && role.is_empty() && one_way.is_empty()) {
        let designs = problem.roles.iter().filter(|&&r| r == Role::Design).count();
        let mut parts = Vec::new();
        if !missing.is_empty() {
            parts.push(format!(
                "{} have no element at the mirrored centroid within {PAIR_TOLERANCE} of the local edge (e.g. {})",
                missing.len(),
                examples(&missing)
            ));
        }
        if !role.is_empty() {
            parts.push(format!(
                "{} mirror onto an element that is not a design element (keep-in, keep-out or fixed solid; e.g. {})",
                role.len(),
                examples(&role)
            ));
        }
        if !one_way.is_empty() {
            parts.push(format!("{} do not pair back one to one (e.g. {})", one_way.len(), examples(&one_way)));
        }
        return Err(refuse(
            "TOP_SYMMETRY_UNPAIRED",
            format!(
                "symmetry plane {}: of {designs} design elements {}; the mesh is not mirror-symmetric about the centre of the design domain, so a symmetric design is not defined (use a mirrored mesh, or drop the plane)",
                plane.name(),
                parts.join("; ")
            ),
        ));
    }
    for (e, m) in partners {
        unite(parent, e, m);
    }
    Ok(())
}

/// Bounding box of the nodes of the design-domain elements.
fn domain_box(problem: &MeshProblem) -> ([f64; 3], [f64; 3]) {
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for (conn, role) in problem.connectivity.chunks(problem.element_type.nodes()).zip(&problem.roles) {
        if role.in_domain() {
            for &node in conn {
                for k in 0..3 {
                    low[k] = low[k].min(problem.nodes[node as usize][k]);
                    high[k] = high[k].max(problem.nodes[node as usize][k]);
                }
            }
        }
    }
    (low, high)
}

/// Bins the in-domain centroids on the plane normal to `axis` and unites the free elements of each occupied cell.
fn bin_columns(problem: &MeshProblem, centroids: &[[f64; 3]], axis: usize, cell: f64, parent: &mut [usize]) -> Result<(), TopError> {
    let (u, v) = match axis {
        0 => (1, 2),
        1 => (0, 2),
        _ => (0, 1),
    };
    let (low, _) = domain_box(problem);
    // per occupied cell, in first-element order: (free elements, keep-in elements, keep-out elements)
    let mut columns: Vec<(Vec<usize>, Vec<usize>, Vec<usize>)> = Vec::new();
    let mut index_of: HashMap<(i64, i64), usize> = HashMap::new();
    for (e, (c, r)) in centroids.iter().zip(&problem.roles).enumerate() {
        if !r.in_domain() {
            continue;
        }
        let key = (((c[u] - low[u]) / cell).floor() as i64, ((c[v] - low[v]) / cell).floor() as i64);
        let column = *index_of.entry(key).or_insert_with(|| {
            columns.push((Vec::new(), Vec::new(), Vec::new()));
            columns.len() - 1
        });
        match r {
            Role::Design => columns[column].0.push(e),
            Role::KeepIn => columns[column].1.push(e),
            _ => columns[column].2.push(e),
        }
    }
    let mixed: Vec<&(Vec<usize>, Vec<usize>, Vec<usize>)> = columns.iter().filter(|c| !c.1.is_empty() && !c.2.is_empty()).collect();
    if let Some(first) = mixed.first() {
        return Err(refuse(
            "TOP_EXTRUSION_COLUMN_MIXED",
            format!(
                "{} extrusion column(s) (cells of {cell} on the plane normal to the axis) hold both keep-in and keep-out elements (e.g. keep-in {} with keep-out {}): one variable cannot be both 1 and 0; make the regions uniform along the axis or drop the extrusion",
                mixed.len(),
                first.1[0],
                first.2[0]
            ),
        ));
    }
    for (free, _, _) in &columns {
        for &e in free.iter().skip(1) {
            unite(parent, free[0], e);
        }
    }
    Ok(())
}

/// The groups of `manufacturing` on `problem` (`None` without a multi-element group, so the loop stays on its plain path), or the refusal.
pub fn build_groups(
    problem: &MeshProblem,
    centroids: &[[f64; 3]],
    manufacturing: &Manufacturing,
) -> Result<Option<DesignGroups>, TopError> {
    let n = problem.elements();
    let mut parent: Vec<usize> = (0..n).collect();
    let edge = problem.median_edge();
    if !(edge.is_finite() && edge > 0.0) {
        return Err(refuse("NATIVE_JOB_INPUT", "the mesh has no usable element size for symmetry / extrusion".to_string()));
    }
    let mut planes = manufacturing.planes.clone();
    planes.sort();
    planes.dedup();
    if !planes.is_empty() {
        let (low, high) = domain_box(problem);
        let hash = CentroidHash::new(centroids, PAIR_TOLERANCE * edge);
        for plane in planes {
            let axis = plane.normal_axis();
            pair_plane(problem, centroids, &hash, plane, 0.5 * (low[axis] + high[axis]), &mut parent)?;
        }
    }
    if let Some(axis) = manufacturing.extrusion {
        let size = element_size(problem);
        if !(size.is_finite() && size > 0.0) {
            return Err(refuse("NATIVE_JOB_INPUT", "the mesh has no usable element size for extrusion".to_string()));
        }
        bin_columns(problem, centroids, axis, size, &mut parent)?;
    }
    let mut group_of: HashMap<usize, usize> = HashMap::new();
    let mut members: Vec<Vec<usize>> = Vec::new();
    for e in 0..n {
        if problem.roles[e] != Role::Design {
            continue;
        }
        let root = find(&mut parent, e);
        let group = *group_of.entry(root).or_insert_with(|| {
            members.push(Vec::new());
            members.len() - 1
        });
        members[group].push(e);
    }
    members.retain(|group| group.len() > 1);
    Ok(if members.is_empty() { None } else { Some(DesignGroups { members }) })
}
