//! Penalty node-to-segment contact with Coulomb friction (RS1 RS-8c). Sources: LS-DYNA R14 Theory Manual ([E2]) Ch. 29, read from the
//! rendered pages (PHY-19 TECHNICAL_SPEC §13.7):
//! - Segments: the exterior faces of the solid elements of the contact's parts (bilinear quads for hex8, triangles for tet4), oriented
//!   outward. Candidate segments of a slave node come from a `llull-bvh` box tree rebuilt every cycle (the manual re-sorts buckets every
//!   10–15 cycles, §29.12; every cycle is the conservative choice).
//! - Contact point: `∂r/∂ξ · (t − r) = ∂r/∂η · (t − r) = 0` (Eqs. 29.10–29.11): 3 least-squares (Gauss–Newton) iterations from (0, 0),
//!   then up to 10 Newton iterations (Eqs. 29.12–29.13). The printed Hessian term `r·r,ξη` is used here as the exact `(r − t)·r,ξη`;
//!   the printed least-squares right-hand side `r − t` is applied with the descent sign. Parametric tolerance MAXPAR 1.025 ([E3]).
//! - Penetration `l = n·(t − r(ξc, ηc)) < 0` (Eq. 29.14), slave force `f_s = −l k n` (Eq. 29.16), master nodes `−φ_i f_s` (Eq. 29.17),
//!   solid segment stiffness `k = f_si K A² / V` (Eq. 29.18) with `f_si` = SLSFAC (default 0.1); the stiffness used is the minimum of the
//!   master segment's and the slave node's (PENOPT default, [E3] *CONTROL_CONTACT).
//! - Two surfaces: checked both ways (symmetric, *CONTACT Remark 4), or one way, slave nodes against master segments (node-to-surface,
//!   type 5: "the same subroutines … called once, not twice", p. 29-15). Self contact: one surface against itself; a node never contacts a
//!   segment of an element it belongs to (the manual excludes segments that contain the node, §29.12.1; excluding the node's own elements
//!   is llull's stricter rule, which also removes the opposite face of a one-element-thick wall).
//! - Friction (Eqs. 29.25–29.31): `F_y = μ|f_n|`, `Δe = r^{n+1}(ξc^{n+1}) − r^{n+1}(ξc^n)`, trial `f* = f^n − kΔe`, return to `F_y f*/|f*|`
//!   when `|f*| > F_y`, `μ = μ_d + (μ_s − μ_d) e^{−c|v|}` with `v = |Δe|/Δt`. Projecting `f^n` and `Δe` onto the current tangent plane is
//!   llull's choice (the manual does not say).
//! - Penetrations deeper than half the master element's thickness `V/A` are ignored (llull's guard against picking the far face of a body);
//!   penetrations shallower than 1e-9 of it are round-off (a node lying on a coplanar face of the other body). The segment a node was in
//!   contact with keeps it while still penetrated; otherwise the shallowest penetration wins (llull's selection rule, measured necessary:
//!   without it the nodes on the edges of two colliding bars picked the coplanar side faces and the bars passed through each other).
//! - Shells (§29.8.2, Figs. 29.11–29.13, Eq. 29.19): every shell of a contact part is a two-sided segment on its mid-surface with
//!   stiffness `k = f_si K A / max(shell diagonal)`; the contact surfaces are offset by half the shell thickness, a slave node carrying the
//!   largest half thickness of the shells around it ("the maximum shell thickness of any shell connected to the node is taken as the
//!   nodal thickness"). Against a shell segment the penetration is `|g| − (h_m + h_s)` pushed to the side the node is on; against a
//!   solid face `g − h_s`. Without rounded edges a node beyond a shell's edge (MAXPAR) does not contact it.
//! - Rounded shell edges (§29.8.3, opt-in `shell_rounded_edges`): `contact_edge.rs` (a free edge contacts as a half cylinder of radius t/2).
//! - Deterministic: passes, slave nodes and candidates run in ascending order; forces are added in that order.

use crate::contact_edge::{free_edges, rounding, Rounding};
use crate::model::{Contact, ContactKind, Model};
use llull_bvh::{Aabb, Bvh};

/// MAXPAR: largest accepted |parametric coordinate| (LS-DYNA *CONTACT default 1.025).
const MAXPAR: f64 = 1.025;

/// A penetration shallower than this fraction of the segment depth is round-off (a node on a coplanar face), not contact.
const ROUND_OFF: f64 = 1e-9;

#[derive(Debug, Clone)]
struct Segment {
    nodes: Vec<usize>,
    element: usize,
    part: u32,
    stiffness: f64,
    depth: f64,
    /// Half the shell thickness (0 for a solid face): a two-sided, offset segment.
    half: f64,
    /// Edges no other shell shares (shell segments only; see `contact_edge.rs`).
    free: [bool; 4],
}

#[derive(Debug, Clone, Copy, Default)]
struct SlaveState {
    previous: Option<(usize, f64, f64)>,
    tangential: [f64; 3],
}

#[derive(Debug, Clone)]
struct Pass {
    slaves: Vec<usize>,
    slave_stiffness: Vec<f64>,
    /// Half the largest thickness of the shells at each slave node (0 for solid nodes).
    slave_half: Vec<f64>,
    masters: Vec<usize>,
    self_contact: bool,
    contact: usize,
    state: Vec<SlaveState>,
}

/// The contact set of a model and its friction history.
#[derive(Debug, Clone)]
pub struct Contacts {
    segments: Vec<Segment>,
    element_nodes: Vec<Vec<usize>>,
    passes: Vec<Pass>,
    definitions: Vec<Contact>,
    /// Rounded shell edges (§29.8.3) and the index of the first shell segment (the shells follow the solid faces, in shell order).
    rounded_edges: bool,
    first_shell: usize,
    /// Half the largest thickness of the shells at each node.
    node_half: Vec<f64>,
    /// Sum of the normal penalty forces of each contact in the last `forces` call.
    pub normal_sum: Vec<f64>,
    /// Contacts whose force entries are kept (`track_forces`), in slot order.
    tracked: Vec<usize>,
    /// Per tracked slot: the `(node, force)` contributions of the last `forces` call (a node may appear more than once; the work is linear in them).
    entries: Vec<Vec<(usize, [f64; 3])>>,
}

const HEX_FACES: [[usize; 4]; 6] = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
const TET_FACES: [[usize; 3]; 4] = [[0, 2, 1], [1, 2, 3], [0, 3, 2], [0, 1, 3]];

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn norm(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}
fn point(x: &[f64], node: usize) -> [f64; 3] {
    [x[3 * node], x[3 * node + 1], x[3 * node + 2]]
}

/// Shape functions of a segment at (ξ, η): bilinear quad (nodes at (−,−), (+,−), (+,+), (−,+)) or linear triangle (1 − ξ − η, ξ, η).
fn shape(count: usize, xi: f64, eta: f64) -> Vec<f64> {
    if count == 3 {
        return vec![1.0 - xi - eta, xi, eta];
    }
    let corners = [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)];
    corners.iter().map(|(a, b)| 0.25 * (1.0 + a * xi) * (1.0 + b * eta)).collect()
}

fn evaluate(nodes: &[usize], x: &[f64], xi: f64, eta: f64) -> [f64; 3] {
    let weights = shape(nodes.len(), xi, eta);
    let mut r = [0.0; 3];
    for (weight, &node) in weights.iter().zip(nodes) {
        let p = point(x, node);
        for i in 0..3 {
            r[i] += weight * p[i];
        }
    }
    r
}

/// Closest point of `t` on the (bilinear) segment: parametric coordinates, the point and the unit outward normal there.
fn project(nodes: &[usize], x: &[f64], t: [f64; 3]) -> Option<(f64, f64, [f64; 3], [f64; 3])> {
    let p: Vec<[f64; 3]> = nodes.iter().map(|&node| point(x, node)).collect();
    if nodes.len() == 3 {
        let (e1, e2) = (sub(p[1], p[0]), sub(p[2], p[0]));
        let n = cross(e1, e2);
        let length = norm(n);
        if length == 0.0 {
            return None;
        }
        let normal = n.map(|value| value / length);
        let d = sub(t, p[0]);
        let (a11, a12, a22) = (dot(e1, e1), dot(e1, e2), dot(e2, e2));
        let (b1, b2) = (dot(e1, d), dot(e2, d));
        let det = a11 * a22 - a12 * a12;
        let xi = (b1 * a22 - b2 * a12) / det;
        let eta = (a11 * b2 - a12 * b1) / det;
        return Some((xi, eta, evaluate(nodes, x, xi, eta), normal));
    }
    let signs = [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)];
    let derivatives = |xi: f64, eta: f64| {
        let mut r_xi = [0.0; 3];
        let mut r_eta = [0.0; 3];
        let mut r_xe = [0.0; 3];
        for (k, (a, b)) in signs.iter().enumerate() {
            for i in 0..3 {
                r_xi[i] += 0.25 * a * (1.0 + b * eta) * p[k][i];
                r_eta[i] += 0.25 * b * (1.0 + a * xi) * p[k][i];
                r_xe[i] += 0.25 * a * b * p[k][i];
            }
        }
        (r_xi, r_eta, r_xe)
    };
    let (mut xi, mut eta) = (0.0, 0.0);
    for iteration in 0..13 {
        let r = evaluate(nodes, x, xi, eta);
        let (r_xi, r_eta, r_xe) = derivatives(xi, eta);
        let gap = sub(r, t);
        let coupling = if iteration < 3 { 0.0 } else { dot(gap, r_xe) };
        let (h11, h12, h22) = (dot(r_xi, r_xi), dot(r_xi, r_eta) + coupling, dot(r_eta, r_eta));
        let (g1, g2) = (dot(r_xi, gap), dot(r_eta, gap));
        let det = h11 * h22 - h12 * h12;
        if det == 0.0 || !det.is_finite() {
            return None;
        }
        let d_xi = -(h22 * g1 - h12 * g2) / det;
        let d_eta = -(h11 * g2 - h12 * g1) / det;
        xi += d_xi;
        eta += d_eta;
        if iteration >= 3 && d_xi.abs() + d_eta.abs() < 1e-12 {
            break;
        }
    }
    let (r_xi, r_eta, _) = derivatives(xi, eta);
    let n = cross(r_xi, r_eta);
    let length = norm(n);
    if length == 0.0 || !xi.is_finite() || !eta.is_finite() {
        return None;
    }
    Some((xi, eta, evaluate(nodes, x, xi, eta), n.map(|value| value / length)))
}

fn inside(count: usize, xi: f64, eta: f64) -> bool {
    if count == 3 {
        let slack = MAXPAR - 1.0;
        return xi >= -slack && eta >= -slack && xi + eta <= 1.0 + slack;
    }
    xi.abs() <= MAXPAR && eta.abs() <= MAXPAR
}

fn area(nodes: &[usize], x: &[f64]) -> f64 {
    let p: Vec<[f64; 3]> = nodes.iter().map(|&node| point(x, node)).collect();
    if nodes.len() == 3 {
        return 0.5 * norm(cross(sub(p[1], p[0]), sub(p[2], p[0])));
    }
    0.5 * norm(cross(sub(p[2], p[0]), sub(p[3], p[1])))
}

/// Signed gap of the node at `t` against `segment`: `(ξ, η, unit normal towards the node, gap l, penetration limit)`; None outside the segment.
/// Shells are two-sided offset slabs (half thickness each side, §29.8.2), solid faces one-sided; with `rounded` a node beyond a free shell
/// edge meets the half cylinder around it (§29.8.3, `contact_edge.rs`).
fn gap(segment: &Segment, x: &[f64], t: [f64; 3], slave_half: f64, rounded: bool) -> Option<(f64, f64, [f64; 3], f64, f64)> {
    let (xi, eta, r, n) = project(&segment.nodes, x, t)?;
    if rounded && segment.half > 0.0 {
        let corners: Vec<[f64; 3]> = segment.nodes.iter().map(|&node| point(x, node)).collect();
        match rounding(&corners, segment.free, xi, eta, t) {
            Rounding::Edge { xi, eta, direction, distance } => {
                let reach = segment.half + slave_half;
                return Some((xi, eta, direction, distance - reach, reach));
            }
            Rounding::Miss => return None,
            Rounding::Flat => {}
        }
    }
    if !inside(segment.nodes.len(), xi, eta) {
        return None;
    }
    let g = dot(n, sub(t, r));
    Some(if segment.half > 0.0 {
        let reach = segment.half + slave_half;
        (xi, eta, if g < 0.0 { n.map(|c| -c) } else { n }, g.abs() - reach, reach)
    } else {
        (xi, eta, n, g - slave_half, segment.depth + slave_half)
    })
}

impl Contacts {
    /// The contact set of `model` (None without contacts). `volumes` are the element volumes at `x`.
    pub fn new(model: &Model, x: &[f64], volumes: &[f64]) -> Option<Contacts> {
        if model.contacts.is_empty() {
            return None;
        }
        let element_nodes: Vec<Vec<usize>> = model
            .hex8
            .chunks_exact(8)
            .chain(model.tet4.chunks_exact(4))
            .chain(model.shell4.chunks_exact(4))
            .map(|nodes| nodes.iter().map(|&n| n as usize).collect())
            .collect();
        let solids = model.hex8.len() / 8 + model.tet4.len() / 4;
        let mut faces: std::collections::BTreeMap<Vec<usize>, (Vec<usize>, usize, u32)> = std::collections::BTreeMap::new();
        let mut counts: std::collections::BTreeMap<Vec<usize>, usize> = std::collections::BTreeMap::new();
        for (element, nodes) in element_nodes.iter().enumerate().take(solids) {
            let part = model.element_part.get(element).copied().unwrap_or(0);
            let local: Vec<Vec<usize>> = if nodes.len() == 8 {
                HEX_FACES.iter().map(|face| face.iter().map(|&k| nodes[k]).collect()).collect()
            } else {
                TET_FACES.iter().map(|face| face.iter().map(|&k| nodes[k]).collect()).collect()
            };
            for face in local {
                let mut key = face.clone();
                key.sort_unstable();
                *counts.entry(key.clone()).or_insert(0) += 1;
                faces.insert(key, (face, element, part));
            }
        }
        let segments: Vec<Segment> = faces
            .into_iter()
            .filter(|(key, _)| counts.get(key) == Some(&1))
            .map(|(_, (nodes, element, part))| {
                let material = &model.materials[model.element_material[element] as usize];
                let a = area(&nodes, x);
                let v = volumes[element];
                Segment { stiffness: material.bulk() * a * a / v, depth: 0.5 * v / a, half: 0.0, free: [false; 4], nodes, element, part }
            })
            .collect();
        let mut node_half = vec![0.0_f64; x.len() / 3];
        let mut segments = segments;
        let first_shell = segments.len();
        // Free edges are fixed here: they are not recomputed when a neighbour shell erodes.
        let free: Vec<[bool; 4]> = free_edges(
            &model.shell4.chunks_exact(4).map(|c| [c[0] as usize, c[1] as usize, c[2] as usize, c[3] as usize]).collect::<Vec<_>>(),
        );
        for (s, &thickness) in model.shell_thickness.iter().enumerate() {
            let element = solids + s;
            let nodes = element_nodes[element].clone();
            let material = &model.materials[model.element_material[element] as usize];
            let a = area(&nodes, x);
            let diagonal = norm(sub(point(x, nodes[2]), point(x, nodes[0]))).max(norm(sub(point(x, nodes[3]), point(x, nodes[1]))));
            for &node in &nodes {
                node_half[node] = node_half[node].max(0.5 * thickness);
            }
            let part = model.element_part.get(element).copied().unwrap_or(0);
            segments.push(Segment {
                stiffness: material.bulk() * a / diagonal,
                depth: 0.5 * thickness,
                half: 0.5 * thickness,
                free: free[s],
                nodes,
                element,
                part,
            });
        }
        let mut passes = Vec::new();
        for (index, contact) in model.contacts.iter().enumerate() {
            let of = |parts: &[u32]| -> Vec<usize> { (0..segments.len()).filter(|&s| parts.contains(&segments[s].part)).collect() };
            let pairs: Vec<(Vec<usize>, Vec<usize>, bool)> = match &contact.kind {
                ContactKind::SurfaceToSurface { a, b } => vec![(of(a), of(b), false), (of(b), of(a), false)],
                ContactKind::NodesToSurface { slave, master } => vec![(of(slave), of(master), false)],
                ContactKind::SelfContact { parts } => vec![(of(parts), of(parts), true)],
            };
            for (slave_segments, masters, self_contact) in pairs {
                let mut stiffness: std::collections::BTreeMap<usize, f64> = std::collections::BTreeMap::new();
                for &s in &slave_segments {
                    for &node in &segments[s].nodes {
                        let k = stiffness.entry(node).or_insert(f64::INFINITY);
                        *k = k.min(contact.penalty_scale * segments[s].stiffness);
                    }
                }
                let slaves: Vec<usize> = stiffness.keys().copied().collect();
                let slave_stiffness = stiffness.values().copied().collect();
                let slave_half = slaves.iter().map(|&node| node_half[node]).collect();
                let state = vec![SlaveState::default(); slaves.len()];
                passes.push(Pass { slaves, slave_stiffness, slave_half, masters, self_contact, contact: index, state });
            }
        }
        Some(Contacts {
            segments,
            element_nodes,
            passes,
            definitions: model.contacts.clone(),
            rounded_edges: model.shell_rounded_edges,
            first_shell,
            node_half,
            normal_sum: vec![0.0; model.contacts.len()],
            tracked: vec![],
            entries: vec![],
        })
    }

    /// The shells' current thicknesses (thickness change, §29.8.2): the contact surfaces move to the new half thicknesses.
    pub fn set_shell_thickness(&mut self, thickness: &[f64]) {
        for (segment, &t) in self.segments[self.first_shell..].iter_mut().zip(thickness) {
            segment.half = 0.5 * t;
            segment.depth = 0.5 * t;
        }
        self.node_half.iter_mut().for_each(|half| *half = 0.0);
        for segment in &self.segments[self.first_shell..] {
            for &node in &segment.nodes {
                self.node_half[node] = self.node_half[node].max(segment.half);
            }
        }
        for pass in &mut self.passes {
            for (half, &node) in pass.slave_half.iter_mut().zip(&pass.slaves) {
                *half = self.node_half[node];
            }
        }
    }

    /// Keeps the sparse force entries of the listed contacts only (for per-contact work in the time histories).
    pub fn track_forces(&mut self, contacts: &[usize]) {
        self.tracked = contacts.iter().copied().filter(|&c| c < self.definitions.len()).collect();
        self.tracked.sort_unstable();
        self.tracked.dedup();
        self.entries = vec![vec![]; self.tracked.len()];
    }

    /// The tracked contacts, ascending.
    pub fn tracked(&self) -> &[usize] {
        &self.tracked
    }

    /// Work of the tracked contact in slot `slot` over a central-difference step: `−Σ f · ½(dt_prev v_half + dt v_new)` over its entries.
    pub fn step_work(&self, slot: usize, v_half: &[f64], v_new: &[f64], dt_prev: f64, dt: f64) -> f64 {
        -self.entries[slot]
            .iter()
            .map(|(node, f)| (0..3).map(|i| f[i] * 0.5 * (dt_prev * v_half[3 * node + i] + dt * v_new[3 * node + i])).sum::<f64>())
            .sum::<f64>()
    }

    /// Contact forces (3 per node) at positions `x`, for a step of length `dt` (friction slip rate).
    pub fn forces(&mut self, x: &[f64], dt: f64) -> Vec<f64> {
        let mut forces = vec![0.0; x.len()];
        self.normal_sum.iter_mut().for_each(|value| *value = 0.0);
        self.entries.iter_mut().for_each(Vec::clear);
        for pass in &mut self.passes {
            let definition = &self.definitions[pass.contact];
            let boxes: Vec<Aabb> = pass
                .masters
                .iter()
                .map(|&s| {
                    let mut low = [f64::INFINITY; 3];
                    let mut high = [f64::NEG_INFINITY; 3];
                    for &node in &self.segments[s].nodes {
                        let p = point(x, node);
                        for i in 0..3 {
                            low[i] = low[i].min(p[i]);
                            high[i] = high[i].max(p[i]);
                        }
                    }
                    Aabb { low, high }
                })
                .collect();
            let Some(tree) = Bvh::build(&boxes) else { continue };
            let reach = pass.masters.iter().map(|&s| self.segments[s].depth).fold(0.0, f64::max)
                + pass.slave_half.iter().copied().fold(0.0, f64::max);
            for (position, &node) in pass.slaves.iter().enumerate() {
                let t = point(x, node);
                let mut best: Option<(usize, f64, f64, [f64; 3], f64)> = None;
                for candidate in tree.overlapping(&t, reach) {
                    let s = pass.masters[candidate];
                    let segment = &self.segments[s];
                    if segment.nodes.contains(&node) || (pass.self_contact && self.element_nodes[segment.element].contains(&node)) {
                        continue;
                    }
                    let Some((xi, eta, n, l, depth)) = gap(segment, x, t, pass.slave_half[position], self.rounded_edges) else { continue };
                    if !(l < -ROUND_OFF * depth && l > -depth) {
                        continue;
                    }
                    // The segment the node was in contact with last cycle keeps it while still penetrated (LS-DYNA stores the
                    // contact segment every step, §29.6); otherwise the shallowest penetration wins.
                    let kept = pass.state[position].previous.is_some_and(|(previous, _, _)| previous == s);
                    let current_kept = best.is_some_and(|(b, _, _, _, _)| pass.state[position].previous.is_some_and(|(p, _, _)| p == b));
                    if kept || (!current_kept && best.is_none_or(|(_, _, _, _, b)| l.abs() < b.abs())) {
                        best = Some((s, xi, eta, n, l));
                    }
                }
                let state = &mut pass.state[position];
                let Some((s, xi, eta, n, l)) = best else {
                    *state = SlaveState::default();
                    continue;
                };
                let segment = &self.segments[s];
                let k = (definition.penalty_scale * segment.stiffness).min(pass.slave_stiffness[position]);
                let normal_force = -l * k;
                self.normal_sum[pass.contact] += normal_force.abs();
                let mut total: [f64; 3] = n.map(|component| normal_force * component);
                let friction = definition.friction;
                if friction.static_coefficient > 0.0 || friction.dynamic_coefficient > 0.0 {
                    let current = evaluate(&segment.nodes, x, xi, eta);
                    let slip = match state.previous {
                        Some((previous, p_xi, p_eta)) => sub(current, evaluate(&self.segments[previous].nodes, x, p_xi, p_eta)),
                        None => [0.0; 3],
                    };
                    let tangent = |v: [f64; 3]| {
                        let along = dot(v, n);
                        [v[0] - along * n[0], v[1] - along * n[1], v[2] - along * n[2]]
                    };
                    let slip = tangent(slip);
                    let old = tangent(state.tangential);
                    let trial = [old[0] - k * slip[0], old[1] - k * slip[1], old[2] - k * slip[2]];
                    let speed = if dt > 0.0 { norm(slip) / dt } else { 0.0 };
                    let mu = friction.dynamic_coefficient
                        + (friction.static_coefficient - friction.dynamic_coefficient) * (-friction.decay * speed).exp();
                    let limit = mu * normal_force.abs();
                    let size = norm(trial);
                    let tangential = if size > limit && size > 0.0 { trial.map(|c| limit * c / size) } else { trial };
                    state.tangential = tangential;
                    for i in 0..3 {
                        total[i] += tangential[i];
                    }
                }
                state.previous = Some((s, xi, eta));
                let slot = self.tracked.binary_search(&pass.contact).ok();
                for i in 0..3 {
                    forces[3 * node + i] += total[i];
                }
                if let Some(slot) = slot {
                    self.entries[slot].push((node, total));
                }
                for (weight, &master) in shape(segment.nodes.len(), xi, eta).iter().zip(&segment.nodes) {
                    for i in 0..3 {
                        forces[3 * master + i] -= weight * total[i];
                    }
                    if let Some(slot) = slot {
                        self.entries[slot].push((master, total.map(|c| -weight * c)));
                    }
                }
            }
        }
        forces
    }
}

#[cfg(feature = "gpu")]
/// The contact set flattened for the GPU kernels (`gpu.rs`, `explicit_contact.wgsl`). Slaves are numbered pass-major, in the CPU order.
pub(crate) struct GpuContactTables {
    /// 4 node indices per segment (u32::MAX as the 4th of a triangle).
    pub(crate) segment_nodes: Vec<u32>,
    /// Per segment: stiffness, depth, half thickness.
    pub(crate) segment_data: Vec<f64>,
    /// Per slave: node, pass.
    pub(crate) slaves: Vec<[u32; 2]>,
    /// Per slave: stiffness, half thickness.
    pub(crate) slave_data: Vec<f64>,
    /// Per pass: penalty scale, static and dynamic friction, decay.
    pub(crate) pass_data: Vec<f64>,
    /// Largest search radius of any pass.
    pub(crate) reach: f64,
}

#[cfg(feature = "gpu")]
impl Contacts {
    pub(crate) fn gpu_tables(&self) -> GpuContactTables {
        let segment_nodes = self
            .segments
            .iter()
            .flat_map(|segment| std::array::from_fn::<u32, 4, _>(|k| segment.nodes.get(k).map_or(u32::MAX, |&node| node as u32)))
            .collect();
        let segment_data = self.segments.iter().flat_map(|segment| [segment.stiffness, segment.depth, segment.half]).collect();
        let mut slaves = Vec::new();
        let mut slave_data = Vec::new();
        let mut pass_data = Vec::new();
        let mut reach: f64 = 0.0;
        for (index, pass) in self.passes.iter().enumerate() {
            for (position, &node) in pass.slaves.iter().enumerate() {
                slaves.push([node as u32, index as u32]);
                slave_data.extend_from_slice(&[pass.slave_stiffness[position], pass.slave_half[position]]);
            }
            let definition = &self.definitions[pass.contact];
            let friction = definition.friction;
            pass_data.extend_from_slice(&[
                definition.penalty_scale,
                friction.static_coefficient,
                friction.dynamic_coefficient,
                friction.decay,
            ]);
            let depth = pass.masters.iter().map(|&s| self.segments[s].depth).fold(0.0, f64::max);
            reach = reach.max(depth + pass.slave_half.iter().copied().fold(0.0, f64::max));
        }
        GpuContactTables { segment_nodes, segment_data, slaves, slave_data, pass_data, reach }
    }

    /// Candidate segments of every slave (pass-major, as `gpu_tables`) within the pass reach plus `extra` at `x`, ascending, without the
    /// segments the CPU loop skips (its own, and the element's in self contact): a superset of the candidates of `forces` while no node
    /// moved more than `extra / 2`.
    pub(crate) fn candidates(&self, x: &[f64], extra: f64) -> Vec<Vec<u32>> {
        let mut lists = Vec::new();
        for pass in &self.passes {
            let boxes: Vec<Aabb> = pass
                .masters
                .iter()
                .map(|&s| {
                    let mut low = [f64::INFINITY; 3];
                    let mut high = [f64::NEG_INFINITY; 3];
                    for &node in &self.segments[s].nodes {
                        let p = point(x, node);
                        for i in 0..3 {
                            low[i] = low[i].min(p[i]);
                            high[i] = high[i].max(p[i]);
                        }
                    }
                    Aabb { low, high }
                })
                .collect();
            let tree = Bvh::build(&boxes);
            let reach = pass.masters.iter().map(|&s| self.segments[s].depth).fold(0.0, f64::max)
                + pass.slave_half.iter().copied().fold(0.0, f64::max)
                + extra;
            for &node in &pass.slaves {
                let found = tree.as_ref().map_or_else(Vec::new, |tree| tree.overlapping(&point(x, node), reach));
                lists.push(
                    found
                        .into_iter()
                        .map(|candidate| pass.masters[candidate])
                        .filter(|&s| {
                            let segment = &self.segments[s];
                            !(segment.nodes.contains(&node) || (pass.self_contact && self.element_nodes[segment.element].contains(&node)))
                        })
                        .map(|s| s as u32)
                        .collect(),
                );
            }
        }
        lists
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_onto_a_warped_quad_and_a_triangle() {
        // A unit square lifted at node 2: the closest point of (0.3, 0.6, 1) satisfies the orthogonality conditions (Eqs. 29.10–29.11).
        let x = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.3, 0.0, 1.0, 0.0];
        let t = [0.3, 0.6, 1.0];
        let (xi, eta, r, n) = project(&[0, 1, 2, 3], &x, t).expect("projection");
        let h = 1e-6;
        let r_xi = sub(evaluate(&[0, 1, 2, 3], &x, xi + h, eta), evaluate(&[0, 1, 2, 3], &x, xi - h, eta));
        let r_eta = sub(evaluate(&[0, 1, 2, 3], &x, xi, eta + h), evaluate(&[0, 1, 2, 3], &x, xi, eta - h));
        assert!(dot(r_xi, sub(t, r)).abs() < 1e-9 && dot(r_eta, sub(t, r)).abs() < 1e-9);
        assert!(n[2] > 0.9 && inside(4, xi, eta));
        let (u, v, p, m) = project(&[0, 1, 3], &x, [0.25, 0.25, -2.0]).expect("triangle");
        assert!((u - 0.25).abs() < 1e-15 && (v - 0.25).abs() < 1e-15 && p[2] == 0.0 && m == [0.0, 0.0, 1.0]);
        assert!(!inside(3, 0.8, 0.3) && inside(4, 1.02, -1.02) && !inside(4, 1.03, 0.0));
    }
}
