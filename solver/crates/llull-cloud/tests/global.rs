//! FR-SCN-24: global registration on synthetic clouds with a known transform, and the refusals for featureless / symmetric input.

use llull_cloud::cloud::Vec3;
use llull_cloud::global::{register_global, GlobalSettings, MAX_ITERATIONS};
use llull_cloud::kdtree::Rng;
use llull_cloud::linalg::{self, rigid, Mat4};
use llull_cloud::register::quaternion_matrix;

fn surface_sample(rng: &mut Rng, n: usize, f: impl Fn(f64, f64) -> Vec3) -> Vec<Vec3> {
    (0..n).map(|_| f(rng.unit(), rng.unit())).collect()
}

/// An asymmetric L-shaped room: floor, two walls of different length, a box and a tilted ramp, 2 mm noise.
fn scene(seed: u64) -> Vec<Vec3> {
    let mut rng = Rng::new(seed);
    let mut pts = Vec::new();
    pts.extend(surface_sample(&mut rng, 9000, |u, v| [u * 6.0, v * 4.0, 0.0]));
    pts.extend(surface_sample(&mut rng, 6000, |u, v| [u * 6.0, 0.0, v * 2.5]));
    pts.extend(surface_sample(&mut rng, 3000, |u, v| [0.0, u * 4.0, v * 2.5]));
    pts.extend(surface_sample(&mut rng, 3000, |u, v| [2.0 + u * 1.0, 1.0 + v * 1.5, 0.8]));
    pts.extend(surface_sample(&mut rng, 3000, |u, v| [4.0 + u * 1.5, 2.0 + v * 1.0, 0.1 + u * 1.2]));
    pts.extend(surface_sample(&mut rng, 2000, |u, v| [2.0 + u, 1.0, v * 0.8]));
    // a round column and a tall thin slab break the planar symmetry
    pts.extend(surface_sample(&mut rng, 2500, |u, v| {
        let t = std::f64::consts::TAU * u;
        [1.0 + 0.3 * t.cos(), 3.0 + 0.3 * t.sin(), v * 2.2]
    }));
    pts.extend(surface_sample(&mut rng, 1500, |u, v| [4.8 + u * 0.15, 3.2 + v * 0.7, 0.05 + u * 0.1]));
    pts.extend(surface_sample(&mut rng, 2000, |u, v| [5.5 + u * 0.5, 0.2 + v * 0.5, 0.0 + 0.05 * u]));
    let mut noise = Rng::new(seed ^ 0xABCD);
    pts.iter()
        .map(|p| [p[0] + 0.002 * (noise.unit() - 0.5), p[1] + 0.002 * (noise.unit() - 0.5), p[2] + 0.002 * (noise.unit() - 0.5)])
        .collect()
}

fn truth() -> Mat4 {
    let q = [0.8, 0.3, -0.4, 0.5];
    let length = q.iter().map(|v| v * v).sum::<f64>().sqrt();
    rigid(&quaternion_matrix(q.map(|v| v / length)), &[3.0, -2.0, 1.5])
}

fn errors(found: &Mat4, expected: &Mat4) -> (f64, f64) {
    let relative = linalg::multiply(&linalg::invert_affine(expected).unwrap(), found);
    (linalg::rotation_angle_deg(&relative), linalg::norm(&[relative[3], relative[7], relative[11]]))
}

#[test]
fn recovers_a_large_rotation_and_translation() {
    let fixed = scene(1);
    // moving = truth⁻¹ applied to a different sampling of the same room, PARTIAL: the part with x >= 4.5 is cropped away first
    let inverse = linalg::invert_affine(&truth()).unwrap();
    let moving: Vec<Vec3> = scene(2).iter().filter(|p| p[0] < 4.5).map(|p| linalg::apply(&inverse, p)).collect();
    let settings = GlobalSettings { voxel: None, iterations: 20000, seed: 7 };
    let result = register_global(&fixed, &moving, &settings).unwrap();
    let (rotation, translation) = errors(&result.transform, &truth());
    assert!(rotation < 2.0 && translation < 0.15, "rotation {rotation} deg, translation {translation} m, {result:?}");
    assert!(!result.ambiguous && result.overlap > 0.5, "{result:?}");
    let again = register_global(&fixed, &moving, &settings).unwrap();
    assert_eq!(result.transform, again.transform, "deterministic");
    for seed in [1, 2, 3] {
        let other = register_global(&fixed, &moving, &GlobalSettings { seed, ..settings.clone() }).unwrap();
        let (rotation, translation) = errors(&other.transform, &truth());
        assert!(rotation < 2.0 && translation < 0.15 && !other.ambiguous, "seed {seed}: {rotation} deg, {translation} m, {other:?}");
    }
}

#[test]
fn a_sphere_has_no_distinctive_features() {
    let mut rng = Rng::new(3);
    let sphere: Vec<Vec3> = (0..8000)
        .map(|_| {
            let (z, t) = (2.0 * rng.unit() - 1.0, std::f64::consts::TAU * rng.unit());
            let r = (1.0 - z * z).sqrt();
            [r * t.cos(), r * t.sin(), z]
        })
        .collect();
    let moved: Vec<Vec3> = sphere.iter().map(|p| linalg::apply(&truth(), p)).collect();
    let error = register_global(&sphere, &moved, &GlobalSettings { voxel: None, iterations: 5000, seed: 1 }).unwrap_err();
    assert_eq!(error.code, "SCN_REG_GLOBAL_NO_MATCH", "{error}");
}

#[test]
fn a_symmetric_cube_is_refused_or_flagged_ambiguous() {
    let mut rng = Rng::new(5);
    let cube: Vec<Vec3> = (0..12000)
        .map(|i| {
            let (u, v, side) = (rng.unit(), rng.unit(), i % 6);
            match side {
                0 => [0.0, u, v],
                1 => [1.0, u, v],
                2 => [u, 0.0, v],
                3 => [u, 1.0, v],
                4 => [u, v, 0.0],
                _ => [u, v, 1.0],
            }
        })
        .collect();
    let moved: Vec<Vec3> = cube.iter().map(|p| linalg::apply(&truth(), p)).collect();
    match register_global(&cube, &moved, &GlobalSettings { voxel: None, iterations: 5000, seed: 1 }) {
        Err(error) => assert_eq!(error.code, "SCN_REG_GLOBAL_NO_MATCH", "{error}"),
        Ok(result) => assert!(result.ambiguous, "a symmetric cube was accepted as unique: {result:?}"),
    }
}

#[test]
fn a_bad_voxel_is_a_named_input_error() {
    let fixed = scene(1);
    let error = register_global(&fixed, &fixed, &GlobalSettings { voxel: Some(-1.0), iterations: 10, seed: 1 }).unwrap_err();
    assert_eq!(error.code, "NATIVE_JOB_INPUT");
}

/// The room next to a copy of itself turned 180 degrees about z through (6, -0.5): two alignments explain the moving room equally.
#[test]
fn two_copies_of_the_room_are_ambiguous() {
    let turn = |p: &Vec3| [12.0 - p[0], -1.0 - p[1], p[2]];
    let mut fixed = scene(1);
    fixed.extend(scene(3).iter().map(turn));
    let moving: Vec<Vec3> = scene(2).iter().filter(|p| p[0] < 4.5).copied().collect();
    let result = register_global(&fixed, &moving, &GlobalSettings { voxel: None, iterations: 20000, seed: 7 }).unwrap();
    assert!(result.ambiguous && result.alternatives >= 1, "{result:?}");
    let rival = result.strongest_alternative.as_ref().unwrap();
    assert!(rival.rotation_deg > 170.0 && rival.translation_m > 5.0 && rival.overlap >= 0.9 * result.overlap, "{rival:?}");
}

#[test]
fn the_sample_count_is_bounded() {
    let fixed = scene(1);
    for iterations in [0, MAX_ITERATIONS + 1] {
        let error = register_global(&fixed, &fixed, &GlobalSettings { voxel: None, iterations, seed: 1 }).unwrap_err();
        assert_eq!(error.code, "NATIVE_JOB_INPUT", "{iterations}");
    }
}
