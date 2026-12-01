//! Unit-E element stiffness of the 4-node (C3D4) and 10-node (C3D10) tetrahedra, isotropic, f64.
//!
//! - C3D4: constant strain, closed form `Ke = V Bᵀ D B` (B from the inverse Jacobian of the corner tetrahedron).
//! - C3D10: 4-point Gauss rule (barycentric `a = (5 − √5)/20`, `b = (5 + 3√5)/20`, weight 1/24 each; exact for the quadratic
//!   integrand of a straight-sided element).
//!
//! Node order is the Abaqus / CalculiX one: corners 1–4, then mid-side nodes 5 = 1–2, 6 = 2–3, 7 = 3–1, 8 = 1–4, 9 = 2–4,
//! 10 = 3–4. DOFs are node by node (x, y, z). A positive Jacobian needs `(x2 − x1) · ((x3 − x1) × (x4 − x1)) > 0`.

use super::ElementType;

/// Mid-side nodes as the pair of corners they sit between, in element order (nodes 5..10).
const MID_SIDE: [(usize, usize); 6] = [(0, 1), (1, 2), (2, 0), (0, 3), (1, 3), (2, 3)];
/// ∂L_a / ∂(ξ, η, ζ) with L1 = 1 − ξ − η − ζ, L2 = ξ, L3 = η, L4 = ζ.
const DL: [[f64; 3]; 4] = [[-1.0, -1.0, -1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
/// Barycentric coordinates of the C3D10 Gauss points: `a` on the three small entries, `b` on the large one.
const GAUSS_A: f64 = 0.138_196_601_125_010_5;
const GAUSS_B: f64 = 0.585_410_196_624_968_5;
/// Weight of each C3D10 Gauss point (reference tetrahedron volume 1/6 over four points).
const GAUSS_WEIGHT: f64 = 1.0 / 24.0;

/// A tetrahedron with a non-positive Jacobian (inverted or flat).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InvertedElement {
    pub determinant: f64,
}

/// The unit-E stiffness (`n × n`, row-major, `n = 3 · nodes`) and the volume of one element.
#[derive(Debug, Clone, PartialEq)]
pub struct ElementMatrix {
    pub ke: Vec<f64>,
    pub volume: f64,
}

/// Isotropic constitutive matrix for E = 1 (Voigt order xx, yy, zz, xy, yz, zx; engineering shear).
fn constitutive(nu: f64) -> [[f64; 6]; 6] {
    let lambda = nu / ((1.0 + nu) * (1.0 - 2.0 * nu));
    let mu = 1.0 / (2.0 * (1.0 + nu));
    let mut d = [[0.0; 6]; 6];
    for (a, row) in d.iter_mut().enumerate().take(3) {
        for (b, value) in row.iter_mut().enumerate().take(3) {
            *value = lambda + if a == b { 2.0 * mu } else { 0.0 };
        }
    }
    for (a, row) in d.iter_mut().enumerate().skip(3) {
        row[a] = mu;
    }
    d
}

fn determinant(m: &[[f64; 3]; 3]) -> f64 {
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
}

fn inverse(m: &[[f64; 3]; 3], det: f64) -> [[f64; 3]; 3] {
    let inv_det = 1.0 / det;
    let c = |r1: usize, r2: usize, c1: usize, c2: usize| m[r1][c1] * m[r2][c2] - m[r1][c2] * m[r2][c1];
    [
        [c(1, 2, 1, 2) * inv_det, -c(0, 2, 1, 2) * inv_det, c(0, 1, 1, 2) * inv_det],
        [-c(1, 2, 0, 2) * inv_det, c(0, 2, 0, 2) * inv_det, -c(0, 1, 0, 2) * inv_det],
        [c(1, 2, 0, 1) * inv_det, -c(0, 2, 0, 1) * inv_det, c(0, 1, 0, 1) * inv_det],
    ]
}

/// Shape-function derivatives with respect to (ξ, η, ζ) at barycentric point `l`, one `[∂ξ, ∂η, ∂ζ]` per node.
fn natural_gradients(kind: ElementType, l: [f64; 4]) -> Vec<[f64; 3]> {
    let mut out: Vec<[f64; 3]> = Vec::with_capacity(kind.nodes());
    match kind {
        ElementType::C3D4 => out.extend(DL),
        ElementType::C3D10 => {
            out.extend((0..4).map(|a| DL[a].map(|d| (4.0 * l[a] - 1.0) * d)));
            for &(a, b) in &MID_SIDE {
                out.push([0, 1, 2].map(|c| 4.0 * (l[b] * DL[a][c] + l[a] * DL[b][c])));
            }
        }
    }
    out
}

/// Jacobian `J[r][c] = ∂x_c / ∂ξ_r` of the element at the natural gradients.
fn jacobian(gradients: &[[f64; 3]], coords: &[[f64; 3]]) -> [[f64; 3]; 3] {
    let mut j = [[0.0; 3]; 3];
    for (g, x) in gradients.iter().zip(coords) {
        for r in 0..3 {
            for c in 0..3 {
                j[r][c] += g[r] * x[c];
            }
        }
    }
    j
}

/// `ke += weight · Bᵀ D B` for the global gradients `grad` (one `[∂x, ∂y, ∂z]` per node).
fn accumulate(ke: &mut [f64], grad: &[[f64; 3]], d: &[[f64; 6]; 6], weight: f64) {
    let n = 3 * grad.len();
    let mut b = vec![[0.0; 6]; n];
    for (a, g) in grad.iter().enumerate() {
        let c = 3 * a;
        b[c][0] = g[0];
        b[c + 1][1] = g[1];
        b[c + 2][2] = g[2];
        (b[c][3], b[c + 1][3]) = (g[1], g[0]);
        (b[c + 1][4], b[c + 2][4]) = (g[2], g[1]);
        (b[c][5], b[c + 2][5]) = (g[2], g[0]);
    }
    let db: Vec<[f64; 6]> = b.iter().map(|row| std::array::from_fn(|s| (0..6).map(|t| d[s][t] * row[t]).sum())).collect();
    for i in 0..n {
        for k in 0..n {
            ke[i * n + k] += weight * (0..6).map(|s| b[i][s] * db[k][s]).sum::<f64>();
        }
    }
}

/// Global gradients `∂N_a/∂x_c` from the natural ones and `J⁻¹`.
fn global_gradients(natural: &[[f64; 3]], jinv: &[[f64; 3]; 3]) -> Vec<[f64; 3]> {
    natural.iter().map(|g| std::array::from_fn(|c| (0..3).map(|r| g[r] * jinv[c][r]).sum())).collect()
}

/// The unit-E stiffness and volume of one tetrahedron with node coordinates `coords` (4 or 10 entries, per `kind`).
/// Errors when the Jacobian is not positive at a corner (C3D4) or at any Gauss point (C3D10).
pub fn element_matrix(kind: ElementType, nu: f64, coords: &[[f64; 3]]) -> Result<ElementMatrix, InvertedElement> {
    debug_assert_eq!(coords.len(), kind.nodes());
    let d = constitutive(nu);
    let n = 3 * kind.nodes();
    let mut ke = vec![0.0; n * n];
    let mut volume = 0.0;
    let points: Vec<[f64; 4]> = match kind {
        ElementType::C3D4 => vec![[0.25; 4]],
        ElementType::C3D10 => (0..4).map(|big| std::array::from_fn(|a| if a == big { GAUSS_B } else { GAUSS_A })).collect(),
    };
    if kind == ElementType::C3D10 {
        // the Jacobian must also be positive at the 10 nodes: a mid-side node pushed towards a corner inverts the element there
        // while the Gauss points (all inside) can still see a positive determinant
        let corners = (0..4).map(|big| std::array::from_fn(|a| if a == big { 1.0 } else { 0.0 }));
        let mids = MID_SIDE.iter().map(|&(a, b)| std::array::from_fn(|k| if k == a || k == b { 0.5 } else { 0.0 }));
        for l in corners.chain(mids) {
            let det = determinant(&jacobian(&natural_gradients(kind, l), coords));
            if !(det.is_finite() && det > 0.0) {
                return Err(InvertedElement { determinant: det });
            }
        }
    }
    for l in points {
        let natural = natural_gradients(kind, l);
        let j = jacobian(&natural, coords);
        let det = determinant(&j);
        if !(det.is_finite() && det > 0.0) {
            return Err(InvertedElement { determinant: det });
        }
        let weight = match kind {
            ElementType::C3D4 => det / 6.0,
            ElementType::C3D10 => GAUSS_WEIGHT * det,
        };
        volume += weight;
        accumulate(&mut ke, &global_gradients(&natural, &inverse(&j, det)), &d, weight);
    }
    Ok(ElementMatrix { ke, volume })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A distorted tetrahedron with straight edges (mid-side nodes at the edge midpoints for C3D10).
    fn corners() -> [[f64; 3]; 4] {
        [[0.1, 0.0, 0.2], [1.3, 0.2, 0.1], [0.3, 1.1, -0.1], [0.2, 0.3, 0.9]]
    }

    pub(crate) fn coords(kind: ElementType) -> Vec<[f64; 3]> {
        let c = corners();
        let mut out = c.to_vec();
        if kind == ElementType::C3D10 {
            for &(a, b) in &MID_SIDE {
                out.push(std::array::from_fn(|k| 0.5 * (c[a][k] + c[b][k])));
            }
        }
        out
    }

    /// Eigenvalues of a symmetric matrix by cyclic Jacobi rotations, ascending.
    fn eigenvalues(mut a: Vec<f64>, n: usize) -> Vec<f64> {
        for _ in 0..100 {
            let off: f64 =
                (0..n).flat_map(|i| (0..n).filter(move |&j| j != i).map(move |j| (i, j))).map(|(i, j)| a[i * n + j] * a[i * n + j]).sum();
            if off < 1e-30 {
                break;
            }
            for p in 0..n {
                for q in p + 1..n {
                    if a[p * n + q].abs() < 1e-300 {
                        continue;
                    }
                    let theta = (a[q * n + q] - a[p * n + p]) / (2.0 * a[p * n + q]);
                    let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                    let t = if theta == 0.0 { 1.0 } else { t };
                    let (c, s) = (1.0 / (t * t + 1.0).sqrt(), t / (t * t + 1.0).sqrt());
                    for k in 0..n {
                        let (kp, kq) = (a[k * n + p], a[k * n + q]);
                        a[k * n + p] = c * kp - s * kq;
                        a[k * n + q] = s * kp + c * kq;
                    }
                    for k in 0..n {
                        let (pk, qk) = (a[p * n + k], a[q * n + k]);
                        a[p * n + k] = c * pk - s * qk;
                        a[q * n + k] = s * pk + c * qk;
                    }
                }
            }
        }
        let mut values: Vec<f64> = (0..n).map(|i| a[i * n + i]).collect();
        values.sort_by(f64::total_cmp);
        values
    }

    /// VC-TOP-U01: the volume, the strain energy of a linear field and the six rigid-body zero modes, both element types.
    #[test]
    fn linear_field_energy_is_exact_and_the_spectrum_has_six_zero_modes() {
        let nu = 0.3;
        // a general displacement gradient (not symmetric: it contains a rotation) and a translation
        let gradient = [[1e-3, 4e-4, -2e-4], [-3e-4, 2e-3, 5e-4], [1e-4, -6e-4, -1.5e-3]];
        let (lambda, mu) = (nu / ((1.0 + nu) * (1.0 - 2.0 * nu)), 0.5 / (1.0 + nu));
        for kind in [ElementType::C3D4, ElementType::C3D10] {
            let xs = coords(kind);
            let m = element_matrix(kind, nu, &xs).unwrap();
            let c = corners();
            let exact_volume = determinant(&[
                std::array::from_fn(|k| c[1][k] - c[0][k]),
                std::array::from_fn(|k| c[2][k] - c[0][k]),
                std::array::from_fn(|k| c[3][k] - c[0][k]),
            ]) / 6.0;
            assert!((m.volume - exact_volume).abs() < 1e-14, "{kind:?} volume");
            let u: Vec<f64> = xs
                .iter()
                .flat_map(|x| (0..3).map(move |i| 0.01 * (i as f64 + 1.0) + (0..3).map(|j| gradient[i][j] * x[j]).sum::<f64>()))
                .collect();
            let n = u.len();
            let ku: Vec<f64> = (0..n).map(|i| (0..n).map(|j| m.ke[i * n + j] * u[j]).sum()).collect();
            let energy: f64 = u.iter().zip(&ku).map(|(a, b)| a * b).sum();
            let eps: [[f64; 3]; 3] = std::array::from_fn(|i| std::array::from_fn(|j| 0.5 * (gradient[i][j] + gradient[j][i])));
            let trace = eps[0][0] + eps[1][1] + eps[2][2];
            let density: f64 =
                (0..3).map(|i| (0..3).map(|j| eps[i][j] * eps[i][j]).sum::<f64>()).sum::<f64>() * mu + 0.5 * lambda * trace * trace;
            let exact = 2.0 * density * exact_volume;
            assert!((energy - exact).abs() / exact < 1e-12, "{kind:?}: {energy} vs {exact}");
            // symmetry and the spectrum
            for i in 0..n {
                for j in 0..n {
                    assert!((m.ke[i * n + j] - m.ke[j * n + i]).abs() < 1e-13 * m.ke[i * n + i].abs().max(1.0));
                }
            }
            let eig = eigenvalues(m.ke.clone(), n);
            let scale = eig[n - 1];
            assert!(eig[..6].iter().all(|v| v.abs() < 1e-12 * scale), "{kind:?} rigid modes {:?}", &eig[..8]);
            assert!(eig[6] > 1e-3 * scale, "{kind:?} seventh eigenvalue {} of {scale}", eig[6]);
        }
    }

    /// A mid-side node pulled to 20 % of its edge inverts the element at the corner while every Gauss point is still positive.
    #[test]
    fn a_c3d10_inverted_at_a_node_only_is_refused() {
        let mut xs = coords(ElementType::C3D10);
        let (a, b) = (xs[0], xs[1]);
        xs[4] = std::array::from_fn(|k| a[k] + 0.2 * (b[k] - a[k]));
        let error = element_matrix(ElementType::C3D10, 0.3, &xs).unwrap_err();
        assert!(error.determinant <= 0.0, "{error:?}");
        xs[0][0] = f64::NAN;
        assert!(element_matrix(ElementType::C3D10, 0.3, &xs).is_err());
    }

    #[test]
    fn inverted_and_flat_elements_are_refused() {
        let mut xs = coords(ElementType::C3D4);
        xs.swap(2, 3);
        assert!(element_matrix(ElementType::C3D4, 0.3, &xs).unwrap_err().determinant < 0.0);
        let flat = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [1.0, 1.0, 0.0]];
        assert!(element_matrix(ElementType::C3D4, 0.3, &flat).is_err());
        let mut tet10 = coords(ElementType::C3D10);
        tet10.iter_mut().for_each(|x| x[0] = -x[0]);
        assert!(element_matrix(ElementType::C3D10, 0.3, &tet10).is_err());
    }
}
