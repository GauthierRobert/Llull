//! Rounded shell edges in contact (opt-in `shell_rounded_edges`, [E2] §29.8.3 as llull models it: `contact_edge.rs`) and the contact surfaces
//! following the shell thickness (§29.8.2). A free edge of a shell of thickness t contacts as a half cylinder of radius t/2 around the edge line:
//! the force on a node beyond the edge points radially from the edge, grows continuously (no sharp-corner jump at the parametric cut-off of the
//! flat rule) and a ball arriving tangentially to the edge is not pushed along it.

mod common;

use common::{controls, hex_grid, steel};
use llull_explicit::contact::Contacts;
use llull_explicit::model::{Contact, ContactKind, Friction, Model};
use llull_explicit::solver::run;

/// A fixed 10 x 10 mm plate of 2 x 2 shells (thickness 1) at z = 0 with a 1-element cube of side `side` whose minimum corner is `at`.
/// Elements: the cube first (part 1), then the four shells (part 0); nodes 0..9 the plate, 9..17 the cube. Contact: cube nodes on the plate.
fn scene(at: [f64; 3], side: f64, rounded: bool) -> Model {
    let mut coordinates = Vec::new();
    for j in 0..3 {
        for i in 0..3 {
            coordinates.extend_from_slice(&[5.0 * i as f64, 5.0 * j as f64, 0.0]);
        }
    }
    let (cube, hex8) = hex_grid(at, [side; 3], [1, 1, 1]);
    coordinates.extend_from_slice(&cube);
    let hex8: Vec<u32> = hex8.iter().map(|n| n + 9).collect();
    let node = |i: u32, j: u32| i + 3 * j;
    let mut model = common::model(coordinates, hex8, vec![], steel(0.0, None), [0.0; 3], controls(1.5e-3, 1e-5));
    for j in 0..2 {
        for i in 0..2 {
            model.shell4.extend_from_slice(&[node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1)]);
        }
    }
    model.shell_thickness = vec![1.0; 4];
    model.element_material = vec![0; 5];
    model.element_part = vec![1, 0, 0, 0, 0];
    model.fixed = (0..51).map(|k| k < 27).collect();
    model.contacts.push(Contact {
        name: "edge".into(),
        kind: ContactKind::NodesToSurface { slave: vec![1], master: vec![0] },
        friction: Friction::default(),
        penalty_scale: 0.1,
    });
    model.shell_rounded_edges = rounded;
    model
}

fn contacts_of(model: &Model) -> Contacts {
    let volume = (0..3).map(|i| model.coordinates[3 * 15 + i] - model.coordinates[3 * 9 + i]).product::<f64>();
    Contacts::new(model, &model.coordinates, &[volume]).expect("a contact")
}

fn cube_force(forces: &[f64]) -> [f64; 3] {
    std::array::from_fn(|i| (9..17).map(|n| forces[3 * n + i]).sum())
}

#[test]
fn the_force_on_a_node_beyond_a_free_edge_is_radial_from_the_edge_line() {
    // Cube of 1 um at x = 10.3, z = 0.2, mid-way along the first shell's edge (y = 2.5): distance to the edge line (10, y, 0) is 0.3606 < 0.5.
    let model = scene([10.3, 2.4995, 0.2], 1e-3, true);
    let mut contacts = contacts_of(&model);
    let forces = contacts.forces(&model.coordinates, 1e-7);
    let f = cube_force(&forces);
    let size = f.iter().map(|c| c * c).sum::<f64>().sqrt();
    let radial = [0.3 / 0.13_f64.sqrt(), 0.0, 0.2 / 0.13_f64.sqrt()];
    eprintln!("edge: force direction {:?}, radial {radial:?}, |F| {size:e}", f.map(|c| c / size));
    assert!(size > 0.0);
    for i in 0..3 {
        assert!((f[i] / size - radial[i]).abs() < 1e-3, "component {i}: {} vs {}", f[i] / size, radial[i]);
    }
    assert!(f[1].abs() < 1e-3 * size, "no force along the edge line");
    // Equal and opposite on the two edge nodes (y = 0 and 5) of the shell, half each; nothing else moves.
    let total: Vec<f64> = (0..3).map(|i| forces.iter().skip(i).step_by(3).sum()).collect();
    assert!(total.iter().all(|c| c.abs() < 1e-9 * size), "momentum: net force {total:?}");
    for edge_node in [2usize, 5] {
        for i in 0..3 {
            assert!((forces[3 * edge_node + i] + 0.5 * f[i]).abs() < 2e-3 * size);
        }
    }
    // Penetration depth: the half cylinder radius t/2 = 0.5 against the distance 0.3606.
    let expected = 0.5 - 0.13_f64.sqrt();
    let k = size / 8.0 / expected;
    eprintln!("edge: penalty stiffness implied {k:e}");
    assert!(k > 0.0);
}

#[test]
fn the_edge_force_grows_without_the_jump_of_the_flat_rule() {
    // A node slides in -x at height 0.2 (inside the slab thickness) across the edge x = 10 and onto the plate: the contact force of the rounded
    // edge is continuous (the cylinder joins the flat slab at ξ = 1), the flat rule jumps at the MAXPAR cut-off 1.025 (x = 10.125).
    let sweep = |rounded: bool| -> Vec<f64> {
        let mut values = Vec::new();
        let mut x = 10.8;
        while x > 9.9 {
            let model = scene([x, 2.4995, 0.2], 1e-3, rounded);
            let mut contacts = contacts_of(&model);
            contacts.forces(&model.coordinates, 1e-7);
            values.push(contacts.normal_sum[0]);
            x -= 5e-4;
        }
        values
    };
    let jump = |values: &[f64]| {
        let peak = values.iter().copied().fold(0.0, f64::max);
        (values.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0.0, f64::max) / peak, peak)
    };
    let (rounded, peak_rounded) = jump(&sweep(true));
    let (flat, peak_flat) = jump(&sweep(false));
    eprintln!("sweep: largest step / peak: rounded {rounded:.4} (peak {peak_rounded:e}), flat {flat:.4} (peak {peak_flat:e})");
    assert!(rounded < 0.01, "rounded edge: continuous force");
    assert!(flat > 0.5, "flat rule: the force jumps at the cut-off");
    assert!((peak_rounded / peak_flat - 1.0).abs() < 0.01, "both reach the same slab penalty on the plate");
}

#[test]
fn a_ball_arriving_tangentially_to_the_edge_bounces_off_without_being_pushed_along_it() {
    // Unit cube beside the plate edge, moving along the edge (+y), down (-z) and a little towards the plate (-x): it bounces off the rounded
    // edge; with the flat rule it is beyond MAXPAR (x > 10.125) and no contact acts while it descends to the plate level.
    let velocity = [-200.0, 1000.0, -1000.0];
    let outcome_of = |rounded: bool, end: f64| {
        let mut model = scene([10.3, 2.0, 1.0], 1.0, rounded);
        for n in 9..17 {
            model.initial_velocity[3 * n..3 * n + 3].copy_from_slice(&velocity);
        }
        model.controls.end_time = end;
        let outcome = run(&model, &mut |_| {}).expect("the run succeeds");
        assert!(outcome.normal, "{}", outcome.message);
        let mass = 7.85e-9 / 8.0;
        let momentum: [f64; 3] = std::array::from_fn(|i| (9..17).map(|n| mass * outcome.velocities[3 * n + i]).sum());
        let last = outcome.energy.last().expect("rows");
        eprintln!(
            "energy rows: kinetic {:e} internal {:e} hourglass {:e} contact {:e}",
            last.kinetic, last.internal, last.hourglass, last.contact
        );
        (momentum, last.kinetic + last.internal + last.hourglass, mass)
    };
    let (momentum, kinetic, mass) = outcome_of(true, 1.5e-3);
    let initial = 0.5 * 8.0 * mass * velocity.iter().map(|c| c * c).sum::<f64>();
    let per_mass = [momentum[0] / (8.0 * mass), momentum[1] / (8.0 * mass), momentum[2] / (8.0 * mass)];
    eprintln!("ball: mean velocity {per_mass:?}, kinetic {kinetic:e} of {initial:e}");
    assert!((per_mass[1] / velocity[1] - 1.0).abs() < 1e-9, "tangential momentum conserved: {}", per_mass[1]);
    assert!(per_mass[2] > 0.0 && per_mass[0] > velocity[0], "bounced up and out: {per_mass:?}");
    assert!((kinetic / initial - 1.0).abs() < 0.03, "elastic bounce: kinetic energy {kinetic:e} of {initial:e}");
    let (flat, _, _) = outcome_of(false, 6.5e-4);
    eprintln!("ball without rounding: mean vz {}", flat[2] / (8.0 * mass));
    assert!((flat[2] / (8.0 * mass) + 1000.0).abs() < 1e-6, "the flat rule never touches it before the cube is beyond the cut-off");
}

#[test]
fn the_contact_surfaces_follow_the_shell_thickness() {
    // Node 0.4 above the plate: touching at t = 1 (half 0.5), clear once the shells are 0.5 thick (half 0.25), touching again at 0.9.
    let model = scene([2.5, 2.5, 0.4], 1e-3, false);
    let mut contacts = contacts_of(&model);
    contacts.forces(&model.coordinates, 1e-7);
    assert!(contacts.normal_sum[0] > 0.0);
    contacts.set_shell_thickness(&[0.5; 4]);
    contacts.forces(&model.coordinates, 1e-7);
    assert_eq!(contacts.normal_sum[0], 0.0);
    contacts.set_shell_thickness(&[0.9; 4]);
    contacts.forces(&model.coordinates, 1e-7);
    assert!(contacts.normal_sum[0] > 0.0);
}

#[test]
fn a_node_near_the_shared_corner_of_two_edge_shells_is_contacted_once() {
    // The edge x = 10 is free for two shells that meet at y = 5: the node is handled by the shell it projects into, never by both.
    let force_at = |y: f64| {
        let model = scene([10.3, y - 0.0005, 0.2], 1e-3, true);
        let mut contacts = contacts_of(&model);
        contacts.forces(&model.coordinates, 1e-7);
        contacts.normal_sum[0]
    };
    let reference = force_at(2.5);
    let mut y = 4.9;
    while y < 5.1 {
        let value = force_at(y);
        assert!((value / reference - 1.0).abs() < 2e-2, "y {y}: {value} vs {reference}");
        y += 0.01;
    }
}

#[test]
fn a_flat_shell_contact_force_is_the_penalty_times_the_hand_computed_gap() {
    // Cube of side s = 0.05 over the middle of a 5 x 5 shell (t = 1, reach 0.5): bottom nodes at 0.4 (l = −0.1), top nodes at 0.45 (l = −0.05).
    // Stiffness: the smaller of the slave node's 0.1 K s (solid face K a²/V) and the shell's 0.1 K A / diagonal; K = E / 3 for ν = 0.
    let model = scene([2.475, 2.475, 0.4], 0.05, true);
    let volume = 0.05_f64.powi(3);
    let mut contacts = Contacts::new(&model, &model.coordinates, &[volume]).expect("a contact");
    contacts.forces(&model.coordinates, 1e-7);
    let bulk: f64 = 200_000.0 / 3.0;
    let k = (0.1 * bulk * 0.05).min(0.1 * bulk * 25.0 / 50.0_f64.sqrt());
    let expected = k * (4.0 * 0.1 + 4.0 * 0.05);
    assert!((contacts.normal_sum[0] / expected - 1.0).abs() < 1e-9, "{} vs {expected}", contacts.normal_sum[0]);
}

#[test]
fn flags_without_an_effect_leave_the_run_bit_identical() {
    // A cube sliding over the plate middle: no free edge is reached, so the rounded-edge flag changes nothing.
    let run_with = |rounded: bool| {
        let mut model = scene([2.0, 2.0, 0.6], 1.0, rounded);
        for n in 9..17 {
            model.initial_velocity[3 * n..3 * n + 3].copy_from_slice(&[100.0, 0.0, -300.0]);
        }
        model.controls.end_time = 5e-4;
        run(&model, &mut |_| {}).expect("the run succeeds")
    };
    let (off, on) = (run_with(false), run_with(true));
    assert_eq!(off.velocities, on.velocities);
    assert_eq!(off.coordinates, on.coordinates);
    assert_eq!(off.fields, on.fields);
}
