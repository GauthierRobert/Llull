//! VC-TOP-U01 (assembled patch), U02 (cantilever against beam theory), U03 (sensitivities against finite differences) on the
//! unstructured finite elements of `llull-topopt::unstructured`.

mod support;

use llull_topopt::discretization::Discretization;
use llull_topopt::simp::Objective;
use llull_topopt::unstructured::ke::element_matrix;
use llull_topopt::unstructured::operator::MeshOperator;
use llull_topopt::unstructured::{ElementType, MeshDiscretization, MeshLoadCase, MeshProblem, Role};
use support::TetMesh;

/// Deterministic pseudo-random number in [-1, 1).
fn noise(seed: usize) -> f64 {
    let h = (seed as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 11;
    (h % 20_001) as f64 / 10_000.0 - 1.0
}

/// A 2 x 2 x 2 patch with its interior corner nodes displaced off the lattice.
fn distorted(kind: ElementType) -> TetMesh {
    let mut mesh = TetMesh::structured([2, 2, 2], [1.0, 1.0, 1.0]);
    for (n, p) in mesh.nodes.iter_mut().enumerate() {
        if p.iter().all(|&c| c > 0.0 && c < 2.0) {
            for (k, c) in p.iter_mut().enumerate() {
                *c += 0.25 * noise(3 * n + k);
            }
        }
    }
    if kind == ElementType::C3D10 {
        mesh = mesh.into_c3d10();
    }
    mesh
}

fn interior(mesh: &TetMesh) -> Vec<usize> {
    (0..mesh.nodes.len()).filter(|&n| mesh.nodes[n].iter().all(|&c| c > 1e-9 && c < 2.0 - 1e-9)).collect()
}

fn linear_field(mesh: &TetMesh) -> Vec<f64> {
    let gradient = [[1e-3, 4e-4, -2e-4], [-3e-4, 2e-3, 5e-4], [1e-4, -6e-4, -1.5e-3]];
    mesh.nodes
        .iter()
        .flat_map(|x| (0..3).map(move |i| 0.01 * (i as f64 + 1.0) + (0..3).map(|j| gradient[i][j] * x[j]).sum::<f64>()))
        .collect()
}

/// VC-TOP-U01, f64 level: the dense assembly of the unit element matrices reproduces a linear field with zero force at every interior node.
#[test]
fn a_linear_field_leaves_no_residual_force_at_interior_nodes_f64() {
    for kind in [ElementType::C3D4, ElementType::C3D10] {
        let mesh = distorted(kind);
        let (ndof, npe) = (3 * mesh.nodes.len(), kind.nodes());
        let u = linear_field(&mesh);
        let mut force = vec![0.0; ndof];
        let mut scale = 0.0f64;
        for conn in mesh.connectivity.chunks(npe) {
            let coords: Vec<[f64; 3]> = conn.iter().map(|&n| mesh.nodes[n as usize]).collect();
            let m = element_matrix(kind, 0.3, &coords).unwrap();
            for i in 0..3 * npe {
                let fi: f64 = (0..3 * npe).map(|j| m.ke[i * 3 * npe + j] * u[3 * conn[j / 3] as usize + j % 3]).sum();
                force[3 * conn[i / 3] as usize + i % 3] += fi;
                scale = scale.max(fi.abs());
            }
        }
        let inside = interior(&mesh);
        assert!(!inside.is_empty(), "{kind:?}: interior nodes {}", inside.len());
        let worst = inside.iter().flat_map(|&n| (0..3).map(move |c| (n, c))).map(|(n, c)| force[3 * n + c].abs()).fold(0.0, f64::max);
        assert!(worst < 1e-12 * scale.max(1.0), "{kind:?}: residual {worst:e} against element forces {scale:e}");
    }
}

/// VC-TOP-U01, operator level: the same patch through the matrix-free operator (packed f64 element matrices).
#[test]
fn the_cached_operator_keeps_the_patch_residual_at_round_off() {
    for kind in [ElementType::C3D4, ElementType::C3D10] {
        let mesh = distorted(kind);
        let mut op = MeshOperator::new(kind, &mesh.nodes, mesh.connectivity.clone(), 0.3, &vec![false; 3 * mesh.nodes.len()]).unwrap();
        op.set_scale(vec![1.0; mesh.elements()]);
        let u = linear_field(&mesh);
        let mut y = vec![0.0; u.len()];
        op.apply(&u, &mut y, &mut Vec::new());
        let scale = y.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let worst = interior(&mesh).iter().flat_map(|&n| (0..3).map(move |c| 3 * n + c)).map(|d| y[d].abs()).fold(0.0, f64::max);
        println!("U01 {kind:?}: cached interior residual {worst:e} (boundary force scale {scale:e})");
        assert!(worst < 1e-12 * scale, "{kind:?}: {worst:e} vs {scale:e}");
    }
}

/// Tip compliance `P δ` of a clamped rectangular cantilever (depth `h` = 1 in y, width `b` = 0.5 in z, length `ratio · h`) with `depth_cells`
/// elements through the depth and a uniform unit shear traction on the tip face, E = 1.
fn cantilever_deflection(kind: ElementType, depth_cells: usize, ratio: usize, nu: f64) -> (f64, usize, usize) {
    let size = 1.0 / depth_cells as f64;
    let length = ratio as f64;
    let mut mesh = TetMesh::structured([ratio * depth_cells, depth_cells, depth_cells / 2], [size; 3]);
    if kind == ElementType::C3D10 {
        mesh = mesh.into_c3d10();
    }
    let fixed = mesh.fixed_where(|p| p[0] < 1e-9, [true; 3]);
    let forces = mesh.face_load(|p| (p[0] - length).abs() < 1e-9, [0.0, -1.0, 0.0]);
    let mut op = MeshOperator::new(kind, &mesh.nodes, mesh.connectivity.clone(), nu, &fixed).unwrap();
    op.set_scale(vec![1.0; mesh.elements()]);
    let mut u = vec![0.0; forces.len()];
    let iterations = op.solve(&forces, &mut u, 1e-10, 200_000).unwrap();
    let work: f64 = forces.iter().zip(&u).map(|(f, u)| f * u).sum();
    (work, iterations, forces.len())
}

/// Euler–Bernoulli bending + Timoshenko shear (Cowper's κ for a rectangle) of the tip deflection under a unit load.
fn beam_theory(ratio: f64, nu: f64) -> f64 {
    let (h, b) = (1.0, 0.5);
    let (inertia, area, g) = (b * h * h * h / 12.0, b * h, 0.5 / (1.0 + nu));
    let kappa = 10.0 * (1.0 + nu) / (12.0 + 11.0 * nu);
    ratio.powi(3) / (3.0 * inertia) + ratio / (kappa * g * area)
}

fn error_percent(kind: ElementType, cells: usize, ratio: usize, nu: f64) -> f64 {
    let (deflection, iterations, dofs) = cantilever_deflection(kind, cells, ratio, nu);
    let error = 100.0 * (deflection / beam_theory(ratio as f64, nu) - 1.0);
    println!(
        "U02 {kind:?} {cells} elements through the depth, L/h {ratio}, nu {nu}: {error:+.3} % ({iterations} PCG iterations, {dofs} DOFs)"
    );
    error
}

/// VC-TOP-U02: C3D10 with 4 elements through the depth is within 1 % of Euler–Bernoulli + Timoshenko for a slender beam without Poisson
/// restraint at the clamp (nu = 0) and with nu = 0.3 at L/h = 6 (the clamped root stiffens the 3D solution slightly beyond beam theory).
#[test]
fn a_c3d10_cantilever_matches_beam_theory() {
    assert!(error_percent(ElementType::C3D10, 4, 6, 0.0).abs() < 1.0);
    assert!(error_percent(ElementType::C3D10, 4, 6, 0.3).abs() < 1.0);
}

/// VC-TOP-U02: the constant-strain tetrahedron is far too stiff on a coarse mesh and converges towards beam theory as h → 0; the quadratic
/// one is already better at half the resolution.
#[test]
fn a_c3d4_cantilever_converges_and_c3d10_is_better_at_equal_mesh() {
    let errors: Vec<f64> = [2, 4, 8].iter().map(|&cells| error_percent(ElementType::C3D4, cells, 6, 0.0)).collect();
    assert!(errors[0] < errors[1] && errors[1] < errors[2] && errors[2] < 0.0, "stiffer means a smaller deflection: {errors:?}");
    assert!(errors[2].abs() < 6.0, "{errors:?}");
    assert!(error_percent(ElementType::C3D10, 4, 6, 0.0).abs() < errors[2].abs() / 2.0);
}

const PENAL: f64 = 3.0;
const E0: f64 = 1.0;
const EMIN: f64 = 1e-9;

fn scales(x_phys: &[f64]) -> Vec<f64> {
    x_phys.iter().map(|x| EMIN + x.powf(PENAL) * (E0 - EMIN)).collect()
}

/// A 2 x 2 x 2 hexahedra (48 tetrahedra) cantilever: clamped at x = 0, a downward unit load on the tip face.
fn small_problem(kind: ElementType) -> (MeshProblem, TetMesh) {
    let mut mesh = TetMesh::structured([2, 2, 2], [0.5; 3]);
    if kind == ElementType::C3D10 {
        mesh = mesh.into_c3d10();
    }
    let problem = MeshProblem {
        nodes: mesh.nodes.clone(),
        connectivity: mesh.connectivity.clone(),
        element_type: kind,
        roles: vec![Role::Design; mesh.elements()],
        fixed: mesh.fixed_where(|p| p[0] < 1e-9, [true; 3]),
        load_cases: vec![MeshLoadCase {
            name: "tip".into(),
            weight: 1.0,
            forces: mesh.face_load(|p| (p[0] - 1.0).abs() < 1e-9, [0.0, -1.0, 0.0]),
            gravity: None,
        }],
        e0: E0,
        nu: 0.3,
        density: 0.0,
        volume_fraction: 0.5,
        objective: Objective::MinCompliance,
    };
    (problem, mesh)
}

/// A varied design in [0.3, 0.9].
fn design(n: usize) -> Vec<f64> {
    (0..n).map(|e| 0.6 + 0.3 * noise(7 * e + 1)).collect()
}

fn compliance(disc: &mut MeshDiscretization<'_>, x_phys: &[f64]) -> f64 {
    disc.analyse(&scales(x_phys), x_phys).unwrap().compliance
}

fn central(f: &mut dyn FnMut(&[f64]) -> f64, x: &[f64], index: usize, h: f64) -> f64 {
    let (mut up, mut down) = (x.to_vec(), x.to_vec());
    up[index] += h;
    down[index] -= h;
    (f(&up) - f(&down)) / (2.0 * h)
}

fn assert_close(label: &str, analytic: &[f64], numeric: &[f64]) {
    let scale = analytic.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let worst = analytic.iter().zip(numeric).map(|(a, n)| (a - n).abs() / a.abs().max(1e-2 * scale)).fold(0.0, f64::max);
    println!("U03 {label}: worst relative error {worst:e}");
    assert!(worst < 1e-6, "{label}: {worst:e}\n{analytic:?}\n{numeric:?}");
}

/// VC-TOP-U03: the element sensitivity `dc/dxPhys` (what the sensitivity filter starts from, `xPhys = x`), the density-filter chain
/// `dc/dx = Fᵀ dc/dx̃` and `dV/dx` against central finite differences (PCG at 1e-14).
#[test]
fn sensitivities_match_central_finite_differences() {
    for kind in [ElementType::C3D4, ElementType::C3D10] {
        let (problem, _) = small_problem(kind);
        let mut disc = MeshDiscretization::new(&problem, 0.9, Vec::new(), 1e-14, 100_000).unwrap();
        let n = disc.elements();
        let x = design(n);
        let analysis = disc.analyse(&scales(&x), &x).unwrap();
        let raw: Vec<f64> = (0..n).map(|e| -PENAL * (E0 - EMIN) * x[e].powf(PENAL - 1.0) * analysis.energy[e]).collect();
        let h = 1e-5;
        let numeric: Vec<f64> = (0..n).map(|e| central(&mut |v| compliance(&mut disc, v), &x, e, h)).collect();
        assert_close(&format!("{kind:?} dc/dxPhys (sensitivity filter input)"), &raw, &numeric);
        // density filter: c(x) = c(F x), dc/dx = Fᵀ dc/dx̃, and V(x) = Σ v (F x) / Σ v
        let tilde = disc.filter().density(&x);
        let analysis = disc.analyse(&scales(&tilde), &tilde).unwrap();
        let raw: Vec<f64> = (0..n).map(|e| -PENAL * (E0 - EMIN) * tilde[e].powf(PENAL - 1.0) * analysis.energy[e]).collect();
        let chained = disc.filter().density_adjoint(&raw);
        let numeric: Vec<f64> = (0..n)
            .map(|e| {
                let mut f = |v: &[f64]| {
                    let t = disc.filter().density(v);
                    compliance(&mut disc, &t)
                };
                central(&mut f, &x, e, h)
            })
            .collect();
        assert_close(&format!("{kind:?} dc/dx through the density filter"), &chained, &numeric);
        let weights = disc.weights().to_vec();
        let total: f64 = weights.iter().sum();
        let analytic: Vec<f64> = disc.filter().density_adjoint(&weights).iter().map(|v| v / total).collect();
        let numeric: Vec<f64> = (0..n)
            .map(|e| {
                let mut f = |v: &[f64]| disc.filter().density(v).iter().zip(&weights).map(|(a, w)| a * w).sum::<f64>() / total;
                central(&mut f, &x, e, h)
            })
            .collect();
        assert_close(&format!("{kind:?} dV/dx through the density filter"), &analytic, &numeric);
    }
}

/// The sensitivity filter against an independent dense evaluation of `dc̃_i = v_i Σ_j w_ij x_j dc_j / (S_i max(1e-3, x_i))`, `S_i = Σ_k w_ik v_k`,
/// and its reduction to Sigmund's form on equal volumes (every tetrahedron of the structured mesh has the same volume).
#[test]
fn the_sensitivity_filter_is_sigmunds_form_on_the_volume_weighted_cone() {
    let (problem, mesh) = small_problem(ElementType::C3D4);
    let radius = 0.9;
    let disc = MeshDiscretization::new(&problem, radius, Vec::new(), 1e-12, 10_000).unwrap();
    let n = disc.elements();
    let (x, dc) = (design(n), (0..n).map(|e| -1.0 - noise(e + 5)).collect::<Vec<f64>>());
    let centroids = mesh.centroids();
    let volumes = disc.volumes();
    let weight = |i: usize, j: usize| {
        let d: f64 = (0..3).map(|k| (centroids[i][k] - centroids[j][k]).powi(2)).sum::<f64>().sqrt();
        (radius - d).max(0.0)
    };
    let expected: Vec<f64> = (0..n)
        .map(|i| {
            let s: f64 = (0..n).map(|k| weight(i, k) * volumes[k]).sum();
            let top: f64 = (0..n).map(|j| weight(i, j) * x[j] * dc[j]).sum();
            volumes[i] * top / (s * x[i].max(1e-3))
        })
        .collect();
    let filtered = disc.filter().sensitivity(&x, &dc);
    for (a, b) in filtered.iter().zip(&expected) {
        assert!((a - b).abs() < 1e-12 * b.abs().max(1e-3), "{a} vs {b}");
    }
    // equal volumes: v_i S_i⁻¹ = 1 / Σ_k w_ik, i.e. Σ_j w_ij x_j dc_j / (Σ_k w_ik x_i) per unit volume
    let unit: f64 = volumes[0];
    assert!(volumes.iter().all(|v| (v - unit).abs() < 1e-14));
    for i in 0..n {
        let (num, den): (f64, f64) = (0..n).fold((0.0, 0.0), |(a, b), j| (a + weight(i, j) * x[j] * dc[j], b + weight(i, j)));
        assert!((filtered[i] - num / den / x[i]).abs() < 1e-12 * filtered[i].abs());
    }
}

/// Compliance of the C3D10 cantilever (nu 0.3) from an all-f64 Jacobi-PCG solve (element matrices not rounded to f32, PCG 1e-13).
fn f64_reference_compliance(mesh: &TetMesh, fixed: &[bool], forces: &[f64], nu: f64, round_to_f32: bool) -> f64 {
    let npe = mesh.kind.nodes();
    let ke: Vec<Vec<f64>> = mesh
        .connectivity
        .chunks(npe)
        .map(|conn| {
            element_matrix(mesh.kind, nu, &conn.iter().map(|&n| mesh.nodes[n as usize]).collect::<Vec<_>>())
                .unwrap()
                .ke
                .into_iter()
                .map(|v| if round_to_f32 { f64::from(v as f32) } else { v })
                .collect()
        })
        .collect();
    let n = forces.len();
    let apply = |x: &[f64]| -> Vec<f64> {
        let mut y = vec![0.0; n];
        for (conn, k) in mesh.connectivity.chunks(npe).zip(&ke) {
            let dof = |i: usize| 3 * conn[i / 3] as usize + i % 3;
            for i in 0..3 * npe {
                if fixed[dof(i)] {
                    continue;
                }
                y[dof(i)] += (0..3 * npe).filter(|&j| !fixed[dof(j)]).map(|j| k[i * 3 * npe + j] * x[dof(j)]).sum::<f64>();
            }
        }
        y
    };
    let mut diag = vec![0.0; n];
    for (conn, k) in mesh.connectivity.chunks(npe).zip(&ke) {
        for i in 0..3 * npe {
            diag[3 * conn[i / 3] as usize + i % 3] += k[i * 3 * npe + i];
        }
    }
    let rhs: Vec<f64> = forces.iter().zip(fixed).map(|(f, &c)| if c { 0.0 } else { *f }).collect();
    let dot = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f64>();
    let (mut u, mut r) = (vec![0.0; n], rhs.clone());
    let mut z: Vec<f64> = r.iter().zip(&diag).map(|(r, d)| r / d).collect();
    let (mut p, mut rz) = (z.clone(), dot(&r, &z));
    for _ in 0..100_000 {
        let q = apply(&p);
        let alpha = rz / dot(&p, &q);
        u.iter_mut().zip(&p).for_each(|(u, p)| *u += alpha * p);
        r.iter_mut().zip(&q).for_each(|(r, q)| *r -= alpha * q);
        if dot(&r, &r).sqrt() < 1e-13 * dot(&rhs, &rhs).sqrt() {
            break;
        }
        z = r.iter().zip(&diag).map(|(r, d)| r / d).collect();
        let next = dot(&r, &z);
        p.iter_mut().zip(&z).for_each(|(p, z)| *p = z + next / rz * *p);
        rz = next;
    }
    dot(forces, &u)
}

/// Why the element matrices are cached in f64: rounding them to f32 changes the compliance of the L/h = 6 C3D10 cantilever (4 elements through the
/// depth, nu 0.3) by 0.13 % (L/h 6; 1.0 % at L/h 10, measured once) against an all-f64 solve, while the f64 cache agrees with the independent f64 reference to PCG accuracy.
#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt -- --ignored"]
fn the_f64_cache_matches_an_independent_solve_and_an_f32_cache_would_not() {
    let (nu, depth) = (0.3, 4);
    let size = 1.0 / depth as f64;
    let mesh = TetMesh::structured([6 * depth, depth, depth / 2], [size; 3]).into_c3d10();
    let fixed = mesh.fixed_where(|p| p[0] < 1e-9, [true; 3]);
    let forces = mesh.face_load(|p| (p[0] - 6.0).abs() < 1e-9, [0.0, -1.0, 0.0]);
    let mut op = MeshOperator::new(ElementType::C3D10, &mesh.nodes, mesh.connectivity.clone(), nu, &fixed).unwrap();
    op.set_scale(vec![1.0; mesh.elements()]);
    let mut u = vec![0.0; forces.len()];
    op.solve(&forces, &mut u, 1e-12, 200_000).unwrap();
    let cached: f64 = forces.iter().zip(&u).map(|(f, u)| f * u).sum();
    let reference = f64_reference_compliance(&mesh, &fixed, &forces, nu, false);
    let rounded = f64_reference_compliance(&mesh, &fixed, &forces, nu, true);
    println!(
        "U01 cache: operator {cached}, f64 reference {reference} ({:e}), f32-rounded matrices {rounded} ({:e})",
        (cached / reference - 1.0).abs(),
        (rounded / reference - 1.0).abs()
    );
    assert!((cached / reference - 1.0).abs() < 1e-9);
    assert!((rounded / reference - 1.0).abs() > 1e-3);
}

/// Slender variant of VC-TOP-U02 (L/h = 10, nu 0): C3D10 with 4 elements through the depth within 1 % of beam theory.
#[test]
#[ignore = "slow tier: cargo test --release -p llull-topopt -- --ignored"]
fn a_slender_c3d10_cantilever_matches_beam_theory() {
    assert!(error_percent(ElementType::C3D10, 4, 10, 0.0).abs() < 1.0);
}
