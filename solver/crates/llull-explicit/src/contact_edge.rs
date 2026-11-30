//! Rounded shell edges in contact (opt-in `shell_rounded_edges`; LS-DYNA R14 Theory Manual §29.8.3 names the behaviour, the manual gives no
//! formulas, so the model below is llull's): a free edge of a shell segment (an edge no other shell of the model shares) contacts as a
//! half cylinder of radius `h = t/2` (plus the slave node's half thickness) around the edge line. A slave node beyond a free edge of the
//! segment's parametric square is pushed along the radial direction from the nearest point of that edge, so an edge impact meets a round
//! nose instead of the sharp corner of the offset slab. Nodes inside the square, and nodes beyond non-free edges, keep the flat rule.

/// Edge `e` of a quad joins corners `EDGES[e]`: 0 at η = −1, 1 at ξ = +1, 2 at η = +1, 3 at ξ = −1.
const EDGES: [[usize; 2]; 4] = [[0, 1], [1, 2], [2, 3], [3, 0]];

/// What the rounded-edge rule says about a node and a shell segment.
pub(crate) enum Rounding {
    /// Inside the segment, or beyond non-free edges only: the flat two-sided rule applies.
    Flat,
    /// Beyond a free edge: radial contact with the nearest edge point, given as parametric coordinates on the segment boundary (the
    /// bilinear shape functions there weight the two edge corners linearly), the unit direction edge -> node and the distance to the edge.
    Edge { xi: f64, eta: f64, direction: [f64; 3], distance: f64 },
    /// Beyond a free edge, exactly on it (no direction).
    Miss,
}

/// Edges of a quad lying outside `|ξ|, |η| ≤ 1`.
fn beyond(xi: f64, eta: f64) -> [bool; 4] {
    [eta < -1.0, xi > 1.0, eta > 1.0, xi < -1.0]
}

/// Parametric coordinates (on the boundary) of the point at fraction `lambda` along edge `e`.
fn boundary(edge: usize, lambda: f64) -> (f64, f64) {
    let s = 2.0 * lambda - 1.0;
    match edge {
        0 => (s, -1.0),
        1 => (1.0, s),
        2 => (-s, 1.0),
        _ => (-1.0, -s),
    }
}

/// Free edges of each quad shell: an edge (corner pair) that no other shell shares.
pub(crate) fn free_edges(shells: &[[usize; 4]]) -> Vec<[bool; 4]> {
    let key = |a: usize, b: usize| (a.min(b), a.max(b));
    let mut counts = std::collections::BTreeMap::new();
    for nodes in shells {
        for [a, b] in EDGES {
            *counts.entry(key(nodes[a], nodes[b])).or_insert(0usize) += 1;
        }
    }
    shells.iter().map(|nodes| std::array::from_fn(|e| counts[&key(nodes[EDGES[e][0]], nodes[EDGES[e][1]])] == 1)).collect()
}

/// The rounded-edge rule for node position `t` against the quad `corners` (global positions) at parametric coordinates `(xi, eta)` of
/// its projection on the (extended) segment.
pub(crate) fn rounding(corners: &[[f64; 3]], free: [bool; 4], xi: f64, eta: f64, t: [f64; 3]) -> Rounding {
    let beyond = beyond(xi, eta);
    if (0..4).any(|e| beyond[e] && !free[e]) {
        // Also beyond an edge another shell shares: that neighbour handles the node (no double contact at a shared corner).
        return Rounding::Flat;
    }
    let mut nearest: Option<(f64, usize, f64, [f64; 3])> = None;
    for e in (0..4).filter(|&e| beyond[e] && free[e]) {
        let (a, b) = (corners[EDGES[e][0]], corners[EDGES[e][1]]);
        let along: [f64; 3] = std::array::from_fn(|i| b[i] - a[i]);
        let length_squared: f64 = along.iter().map(|c| c * c).sum();
        let lambda = if length_squared > 0.0 {
            ((0..3).map(|i| (t[i] - a[i]) * along[i]).sum::<f64>() / length_squared).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let offset: [f64; 3] = std::array::from_fn(|i| t[i] - (a[i] + lambda * along[i]));
        let distance = offset.iter().map(|c| c * c).sum::<f64>().sqrt();
        if nearest.is_none_or(|(best, ..)| distance < best) {
            nearest = Some((distance, e, lambda, offset));
        }
    }
    match nearest {
        None => Rounding::Flat,
        Some((distance, ..)) if !(distance > 0.0) => Rounding::Miss,
        Some((distance, e, lambda, offset)) => {
            let (xi, eta) = boundary(e, lambda);
            Rounding::Edge { xi, eta, direction: offset.map(|c| c / distance), distance }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SQUARE: [[f64; 3]; 4] = [[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [2.0, 2.0, 0.0], [0.0, 2.0, 0.0]];

    #[test]
    fn a_lone_quad_has_four_free_edges_and_two_quads_share_one() {
        assert_eq!(free_edges(&[[0, 1, 2, 3]]), vec![[true; 4]]);
        let pair = free_edges(&[[0, 1, 2, 3], [1, 4, 5, 2]]);
        assert_eq!(pair[0], [true, false, true, true]);
        assert_eq!(pair[1], [true, true, true, false]);
    }

    #[test]
    fn a_node_beyond_a_free_edge_gets_the_radial_direction_and_the_edge_weights() {
        // Beyond the edge x = 2 (edge 1, ξ > 1), 0.3 outside and 0.4 above the plane, at y = 0.5 of the edge (λ = 0.25).
        let Rounding::Edge { xi, eta, direction, distance } = rounding(&SQUARE, [true; 4], 1.3, -0.5, [2.3, 0.5, 0.4]) else {
            panic!("expected an edge contact");
        };
        assert!((distance - 0.5).abs() < 1e-15 && (xi - 1.0).abs() < 1e-15 && (eta + 0.5).abs() < 1e-15);
        assert!((direction[0] - 0.6).abs() < 1e-15 && direction[1].abs() < 1e-15 && (direction[2] - 0.8).abs() < 1e-15);
        // Beyond a non-free edge, or inside the square: the flat rule.
        assert!(matches!(rounding(&SQUARE, [true, false, true, true], 1.3, 0.0, [2.3, 1.0, 0.1]), Rounding::Flat));
        assert!(matches!(rounding(&SQUARE, [true; 4], 0.5, 0.5, [1.5, 1.5, 0.1]), Rounding::Flat));
        // A node past the corner reaches the corner point (clamped edge fraction); one on the edge line has no direction.
        let Rounding::Edge { distance, .. } = rounding(&SQUARE, [true; 4], 1.5, 1.5, [2.3, 2.4, 0.0]) else { panic!("corner") };
        assert!((distance - 0.5).abs() < 1e-15);
        assert!(matches!(rounding(&SQUARE, [true; 4], 1.3, 0.0, [2.0, 1.0, 0.0]), Rounding::Miss));
        for edge in 0..4 {
            let (u, v) = boundary(edge, 0.0);
            let (w, z) = boundary(edge, 1.0);
            assert!(u.abs().max(v.abs()) == 1.0 && w.abs().max(z.abs()) == 1.0);
        }
    }
}
