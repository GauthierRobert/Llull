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

/// The moving room: a different sampling of the same room, PARTIAL (the part with x >= 4.5 is cropped away first), moved by truth⁻¹.
fn moving_room(sigma: f64) -> Vec<Vec3> {
    let inverse = linalg::invert_affine(&truth()).unwrap();
    noisy(&scene(2).iter().filter(|p| p[0] < 4.5).copied().collect::<Vec<_>>(), sigma, 202)
        .iter()
        .map(|p| linalg::apply(&inverse, p))
        .collect()
}

/// Gaussian-like noise (sum of 12 uniforms) of standard deviation `sigma` per axis.
fn noisy(points: &[Vec3], sigma: f64, seed: u64) -> Vec<Vec3> {
    let mut rng = Rng::new(seed);
    points
        .iter()
        .map(|p| {
            let mut q = *p;
            for value in &mut q {
                *value += sigma * ((0..12).map(|_| rng.unit()).sum::<f64>() - 6.0);
            }
            q
        })
        .collect()
}

fn assert_recovered(fixed: &[Vec3], moving: &[Vec3], iterations: u32, seed: u64) -> Mat4 {
    let result = register_global(fixed, moving, &GlobalSettings { voxel: None, iterations, seed }).unwrap();
    let (rotation, translation) = errors(&result.transform, &truth());
    assert!(rotation < 2.0 && translation < 0.15 && !result.ambiguous, "seed {seed}: {rotation} deg, {translation} m, {result:?}");
    assert!(result.overlap > 0.5, "seed {seed}: {result:?}");
    result.transform
}

#[test]
fn recovers_a_large_rotation_and_translation_deterministically() {
    let (fixed, moving) = (scene(1), moving_room(0.0));
    let first = assert_recovered(&fixed, &moving, 5000, 7);
    assert_eq!(first, assert_recovered(&fixed, &moving, 5000, 7), "deterministic");
    assert_recovered(&fixed, &moving, 5000, 1);
}

#[test]
#[ignore = "slow tier: cargo test -p llull-cloud --release -- --ignored"]
fn recovers_the_room_for_thirteen_seeds_and_20000_samples() {
    let (fixed, moving) = (scene(1), moving_room(0.0));
    for seed in 1..=13 {
        assert_recovered(&fixed, &moving, 20000, seed);
    }
}

/// Noise of 0.3 voxel on both scans must not turn an asymmetric room into a refusal (the rivals of a noisy copy are one pose).
#[test]
fn a_noisy_asymmetric_room_is_not_ambiguous() {
    assert_recovered(&noisy(&scene(1), 0.045, 101), &moving_room(0.045), 5000, 1);
}

#[test]
#[ignore = "slow tier: cargo test -p llull-cloud --release -- --ignored"]
fn a_noisy_asymmetric_room_is_not_ambiguous_for_five_seeds() {
    let (fixed, moving) = (noisy(&scene(1), 0.045, 101), moving_room(0.045));
    for seed in 1..=5 {
        assert_recovered(&fixed, &moving, 20000, seed);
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
    let result = register_global(&fixed, &moving, &GlobalSettings { voxel: None, iterations: 5000, seed: 7 }).unwrap();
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

/// A hall bay with `pillars` identical pillars `period` metres apart and an asymmetric far corner (a column and a ramp).
fn bay(seed: u64, period: f64, pillars: usize) -> Vec<Vec3> {
    let mut rng = Rng::new(seed);
    let mut pts = Vec::new();
    pts.extend(surface_sample(&mut rng, 12000, |u, v| [u * 8.0, v * 5.0, 0.0]));
    pts.extend(surface_sample(&mut rng, 6000, |u, v| [u * 8.0, 0.0, v * 2.5]));
    pts.extend(surface_sample(&mut rng, 3000, |u, v| [0.0, u * 5.0, v * 2.5]));
    pts.extend(surface_sample(&mut rng, 2500, |u, v| {
        let t = std::f64::consts::TAU * u;
        [7.0 + 0.3 * t.cos(), 4.0 + 0.3 * t.sin(), v * 2.2]
    }));
    pts.extend(surface_sample(&mut rng, 2000, |u, v| [6.0 + u * 1.5, 3.5 + v, 0.1 + u]));
    for k in 0..pillars {
        let x0 = 2.0 + period * k as f64;
        pts.extend(surface_sample(&mut rng, 1500, move |u, v| {
            let (side, w) = ((u * 4.0) as usize, u * 4.0 - (u * 4.0).floor());
            let (a, b) = match side {
                0 => (w, 0.0),
                1 => (1.0, w),
                2 => (1.0 - w, 1.0),
                _ => (0.0, 1.0 - w),
            };
            [x0 + 0.3 * a, 0.6 + 0.3 * b, v * 2.5]
        }));
        pts.extend(surface_sample(&mut rng, 800, move |u, v| [x0 + 0.3 * u, 0.6 * v, 1.2]));
    }
    pts
}

/// Two identical pillars `period` apart; the moving scan sees only one of them, so a shift by one period explains it as well as the
/// truth: the voxel-scale distance limit of the first version hid this rival (a pure shift along a repeated structure).
fn assert_shift_ambiguous(periods: &[f64], seeds: std::ops::RangeInclusive<u64>, iterations: u32) {
    let inverse = linalg::invert_affine(&truth()).unwrap();
    for &period in periods {
        let fixed = bay(1, period, 2);
        let moving: Vec<Vec3> = bay(2, period, 2)
            .iter()
            .filter(|p| p[0] >= 0.5 && p[0] <= 2.3 + 0.6 * period && p[1] < 2.5)
            .map(|p| linalg::apply(&inverse, p))
            .collect();
        for seed in seeds.clone() {
            let result = register_global(&fixed, &moving, &GlobalSettings { voxel: None, iterations, seed }).unwrap();
            assert!(result.ambiguous && result.alternatives >= 1, "period {period} seed {seed}: {result:?}");
            let rival = result.strongest_alternative.as_ref().unwrap();
            assert!(rival.translation_m > 0.5 * period && rival.overlap > 0.9, "period {period} seed {seed}: {rival:?}");
        }
    }
}

#[test]
fn a_pure_shift_along_two_identical_pillars_is_ambiguous() {
    assert_shift_ambiguous(&[1.0], 1..=2, 5000);
}

#[test]
#[ignore = "slow tier: cargo test -p llull-cloud --release -- --ignored"]
fn a_pure_shift_along_two_identical_pillars_is_ambiguous_for_two_periods_and_three_seeds() {
    assert_shift_ambiguous(&[1.0, 1.2], 1..=3, 20000);
}

fn shifted(points: &[Vec3], offset: Vec3) -> Vec<Vec3> {
    points.iter().map(|p| [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]]).collect()
}

/// The same asymmetric scene far from the document origin, with the two frames far from each other too (a scanner-local station against a
/// georeferenced cloud): the pose in the scene's own frame (`S_f⁻¹ F S_m`) is the one found at offset 0, to round-off, and never ambiguous.
#[test]
fn the_pose_is_found_far_from_the_document_origin() {
    let identity = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let settings = GlobalSettings { voxel: None, iterations: 5000, seed: 7 };
    let in_scene = |fixed_offset: Vec3, moving_offset: Vec3| -> (Mat4, bool, usize) {
        let (fixed, moving) = (shifted(&scene(1), fixed_offset), shifted(&moving_room(0.0), moving_offset));
        let result = register_global(&fixed, &moving, &settings).unwrap();
        let (back, to) = (rigid(&identity, &fixed_offset.map(|v| -v)), rigid(&identity, &moving_offset));
        (linalg::multiply(&back, &linalg::multiply(&result.transform, &to)), result.ambiguous, result.alternatives)
    };
    let (near, ambiguous, _) = in_scene([0.0; 3], [0.0; 3]);
    assert!(!ambiguous);
    let (rotation, translation) = errors(&near, &truth());
    assert!(rotation < 2.0 && translation < 0.15, "{rotation} deg, {translation} m");
    let cases = [
        ([1e5, -1e5, 0.0], [1e5, -1e5, 0.0]),
        ([4.6e6, 4.6e6, 0.0], [4.6e6, 4.6e6, 0.0]),
        ([4.6e6, 4.6e6, 0.0], [0.0; 3]),
        ([0.0; 3], [100.0, 0.0, 0.0]),
        ([0.0; 3], [1e3, -1e3, 0.0]),
    ];
    for (fixed_offset, moving_offset) in cases {
        let (found, ambiguous, alternatives) = in_scene(fixed_offset, moving_offset);
        let (rotation, translation) = errors(&found, &near);
        assert!(
            !ambiguous && alternatives == 0 && rotation < 1e-4 && translation < 1e-4,
            "fixed {fixed_offset:?} moving {moving_offset:?}: {rotation} deg, {translation} m, ambiguous {ambiguous} ({alternatives})"
        );
    }
}
