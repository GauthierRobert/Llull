//! Time histories of shell parts and of contacts (PHY-19 EXP-TH-b, src/history.rs): closed forms and conservation balances.
//! - a shell plate in free flight: mass = ρ A t, momentum = m v, kinetic energy = ½ m v², no stress;
//! - a shell strip stretched at a uniform rate (ν = 0): resultant N = E ε t and fibre stress σ = E ε before the end waves arrive;
//! - a cantilever strip: the part's kinetic + internal energy equals the energy history, bending moments are of the static order;
//! - two bars in contact: the contact's normal impulse equals the momentum the bar received, its energy is the contact column of the
//!   energy history, its peak force is of the wave-theory order ρ c v A / 2;
//! - two shell plates: momentum lost by one plate = the contact impulse.

#![allow(clippy::needless_range_loop)]

mod common;

use common::{controls, hex_grid, model, steel};
use llull_explicit::contact::Contacts;
use llull_explicit::history::{Quantity, Request, Series, Target};
use llull_explicit::model::{Contact, ContactKind, Friction, Model};
use llull_explicit::solver::{run, Outcome};

fn solve(model: &Model) -> Outcome {
    run(model, &mut |_| {}).expect("the run succeeds")
}

fn series<'a>(outcome: &'a Outcome, name: &str, quantity: Quantity) -> &'a Series {
    outcome.histories.iter().find(|series| series.name == name && series.quantity == quantity).expect("the series was recorded")
}

fn request(name: &str, target: Target, quantities: &[Quantity], interval: Option<f64>) -> Request {
    Request { name: name.to_string(), target, quantities: quantities.to_vec(), interval }
}

fn last(series: &Series) -> f64 {
    *series.values.last().expect("samples")
}

/// A flat strip of `nx × ny` shells over [0, length] × [0, width] at height z, thickness `t`; nodes numbered from `first`.
fn strip(length: f64, width: f64, t: f64, (nx, ny): (usize, usize), z: f64, first: u32) -> (Vec<f64>, Vec<u32>) {
    let mut coordinates = Vec::new();
    for j in 0..=ny {
        for i in 0..=nx {
            coordinates.extend_from_slice(&[length * i as f64 / nx as f64, width * j as f64 / ny as f64, z]);
        }
    }
    let node = |i: usize, j: usize| first + (i + (nx + 1) * j) as u32;
    let mut shell4 = Vec::new();
    for j in 0..ny {
        for i in 0..nx {
            shell4.extend_from_slice(&[node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1)]);
        }
    }
    let _ = t;
    (coordinates, shell4)
}

fn shell_model(coordinates: Vec<f64>, shell4: Vec<u32>, t: f64, poisson: f64, end: f64, interval: f64) -> Model {
    let shells = shell4.len() / 4;
    let nodes = coordinates.len() / 3;
    let mut shelled = model(coordinates, vec![], vec![], steel(poisson, None), [0.0; 3], controls(end, interval));
    shelled.shell4 = shell4;
    shelled.shell_thickness = vec![t; shells];
    shelled.element_material = vec![0; shells];
    shelled.element_part = vec![0; shells];
    shelled.initial_velocity = vec![0.0; 3 * nodes];
    shelled
}

#[test]
fn a_flying_shell_plate_has_mass_momentum_and_kinetic_energy_in_closed_form() {
    let (length, width, t) = (20.0, 10.0, 1.0);
    let (coordinates, shell4) = strip(length, width, t, (4, 2), 0.0, 0);
    let mut plate = shell_model(coordinates, shell4, t, 0.3, 1e-4, 1e-5);
    let v = [300.0, -200.0, 100.0];
    plate.initial_velocity = (0..plate.node_count()).flat_map(|_| v).collect();
    plate.histories = vec![request(
        "plate",
        Target::Part(0),
        &[
            Quantity::Mass,
            Quantity::Momentum,
            Quantity::KineticEnergy,
            Quantity::InternalEnergy,
            Quantity::VonMisesMax,
            Quantity::PlasticStrainMax,
            Quantity::MembraneResultantMax,
            Quantity::BendingMomentMax,
        ],
        None,
    )];
    let outcome = solve(&plate);
    assert!(outcome.normal, "{}", outcome.message);
    let mass = 7.85e-9 * length * width * t;
    let speed2: f64 = v.iter().map(|c| c * c).sum();
    let near = |value: f64, expected: f64, what: &str| {
        assert!((value - expected).abs() <= 1e-9 * expected.abs().max(1e-30), "{what}: {value} vs {expected}")
    };
    for sample in 0..series(&outcome, "plate", Quantity::Mass).times.len() {
        near(series(&outcome, "plate", Quantity::Mass).values[sample], mass, "mass");
        let momentum = &series(&outcome, "plate", Quantity::Momentum).values[3 * sample..3 * sample + 3];
        for i in 0..3 {
            near(momentum[i], mass * v[i], "momentum");
        }
        near(series(&outcome, "plate", Quantity::KineticEnergy).values[sample], 0.5 * mass * speed2, "kinetic energy");
    }
    for quantity in [
        Quantity::InternalEnergy,
        Quantity::VonMisesMax,
        Quantity::PlasticStrainMax,
        Quantity::MembraneResultantMax,
        Quantity::BendingMomentMax,
    ] {
        assert!(last(series(&outcome, "plate", quantity)).abs() < 1e-9, "{quantity:?} is zero in rigid flight");
    }
}

#[test]
fn a_uniformly_stretched_strip_shows_n_equals_e_epsilon_t_before_the_end_waves() {
    let (length, width, t) = (40.0, 10.0, 2.0);
    let (coordinates, shell4) = strip(length, width, t, (8, 2), 0.0, 0);
    let mut stretched = shell_model(coordinates, shell4, t, 0.0, 1e-6, 5e-7);
    let rate = 100.0; // 1/s
    stretched.initial_velocity = stretched.coordinates.chunks_exact(3).flat_map(|x| [rate * x[0], 0.0, 0.0]).collect();
    stretched.histories = vec![request(
        "plate",
        Target::Part(0),
        &[Quantity::VonMisesMax, Quantity::PlasticStrainMax, Quantity::MembraneResultantMax, Quantity::BendingMomentMax],
        None,
    )];
    let outcome = solve(&stretched);
    assert!(outcome.normal, "{}", outcome.message);
    let at = series(&outcome, "plate", Quantity::MembraneResultantMax);
    assert!((at.times[1] - 5e-7).abs() < 1e-15);
    let strain = rate * 5e-7;
    // The stress at the sample is the state of the last step before it: within one step (a few 1e-8 s) of the exact ramp.
    let expected = 200_000.0 * strain * t;
    let n = at.values[1];
    eprintln!("stretched strip: N {n:.5} N/mm vs E eps t {expected:.5}");
    assert!((n / expected - 1.0).abs() < 0.01, "membrane resultant within 1 % of E ε t");
    let sigma = series(&outcome, "plate", Quantity::VonMisesMax).values[1];
    assert!((sigma / (200_000.0 * strain) - 1.0).abs() < 0.01, "uniaxial fibre stress within 1 % of E ε");
    assert!(series(&outcome, "plate", Quantity::BendingMomentMax).values[1] < 1e-6 * n, "no bending in a membrane stretch");
    assert_eq!(series(&outcome, "plate", Quantity::PlasticStrainMax).values[1], 0.0);
}

#[test]
fn a_cantilever_part_energy_equals_the_energy_history_and_its_moments_are_of_the_static_order() {
    let (length, width, t) = (100.0, 10.0, 1.0);
    let (coordinates, shell4) = strip(length, width, t, (20, 2), 0.0, 0);
    let inertia = width * t.powi(3) / 12.0;
    let f1 = 1.8751_f64.powi(2) / (2.0 * std::f64::consts::PI) * (200_000.0 * inertia / (7.85e-9 * width * t * length.powi(4))).sqrt();
    let mut cantilever = shell_model(coordinates, shell4, t, 0.0, 0.5 / f1, 1e-2 / f1);
    let nodes = cantilever.node_count();
    let root: Vec<bool> = (0..nodes).map(|n| cantilever.coordinates[3 * n] == 0.0).collect();
    cantilever.fixed = (0..3 * nodes).map(|k| root[k / 3]).collect();
    cantilever.fixed_rotation = cantilever.fixed.clone();
    cantilever.gravity = [0.0, 0.0, -9806.65];
    cantilever.histories = vec![request(
        "beam",
        Target::Part(0),
        &[
            Quantity::KineticEnergy,
            Quantity::InternalEnergy,
            Quantity::BendingMomentMax,
            Quantity::MembraneResultantMax,
            Quantity::VonMisesMax,
        ],
        None,
    )];
    let outcome = solve(&cantilever);
    assert!(outcome.normal, "{}", outcome.message);
    let row = outcome.energy.last().expect("rows");
    let (kinetic, internal) =
        (last(series(&outcome, "beam", Quantity::KineticEnergy)), last(series(&outcome, "beam", Quantity::InternalEnergy)));
    eprintln!("cantilever: KE {kinetic:e} vs {:e}, IE {internal:e} vs {:e}", row.kinetic, row.internal);
    assert!((kinetic - row.kinetic).abs() <= 1e-9 * row.kinetic.abs(), "part kinetic energy = energy history");
    assert!((internal - row.internal).abs() <= 1e-9 * row.internal.abs(), "part internal energy = energy history");
    let static_root = 7.85e-9 * 9806.65 * t * length * length / 2.0; // ρ g t L² / 2 per unit width, N mm / mm
    let peak = series(&outcome, "beam", Quantity::BendingMomentMax).values.iter().copied().fold(0.0, f64::max);
    eprintln!("cantilever: peak element moment {peak:e} vs static root {static_root:e}");
    let moments = &series(&outcome, "beam", Quantity::BendingMomentMax).values;
    let at_peak = moments.iter().position(|&m| m == peak).expect("peak sample");
    let skin = series(&outcome, "beam", Quantity::VonMisesMax).values[at_peak];
    let expected = 6.0 * peak / (t * t);
    eprintln!("cantilever: skin von Mises {skin:e} vs 6 M / t^2 {expected:e}");
    assert!((skin / expected - 1.0).abs() < 0.05, "the skin stress is the extrapolated 6 M / t^2, not the 0.577 t/2 Gauss-point value");
    assert!(peak > 0.3 * static_root && peak < 2.5 * static_root, "moment of the static order (dynamic factor up to 2)");
}

/// Two 10 x 10 x 100 mm bars (2 x 2 x 40 hex8), bar A at +10 m/s, 0.1 mm from bar B; one surface-to-surface contact.
fn two_bars() -> (Model, Vec<f64>) {
    let (mut coordinates, mut hex8) = hex_grid([0.0, 0.0, 0.0], [10.0, 10.0, 100.0], [2, 2, 40]);
    let (b_coordinates, b_hex8) = hex_grid([0.0, 0.0, 100.1], [10.0, 10.0, 100.0], [2, 2, 40]);
    let a_nodes = coordinates.len() / 3;
    let a_elements = hex8.len() / 8;
    coordinates.extend_from_slice(&b_coordinates);
    hex8.extend(b_hex8.iter().map(|node| node + a_nodes as u32));
    let elements = hex8.len() / 8;
    let mut bars = model(coordinates, hex8, vec![], steel(0.0, None), [0.0; 3], controls(6.5e-5, 1e-6));
    for node in 0..a_nodes {
        bars.initial_velocity[3 * node + 2] = 10_000.0;
    }
    bars.element_part = (0..elements).map(|e| if e < a_elements { 0 } else { 1 }).collect();
    bars.contacts.push(Contact {
        name: "impact".into(),
        kind: ContactKind::SurfaceToSurface { a: vec![0], b: vec![1] },
        friction: Friction::default(),
        penalty_scale: 0.1,
    });
    // Row-sum lumped masses: every hex shares its mass equally among its 8 nodes.
    let mut masses = vec![0.0; bars.node_count()];
    for hex in bars.hex8.chunks_exact(8) {
        let volume = (0..3).map(|i| bars.coordinates[3 * hex[6] as usize + i] - bars.coordinates[3 * hex[0] as usize + i]).product::<f64>();
        hex.iter().for_each(|&n| masses[n as usize] += 7.85e-9 * volume / 8.0);
    }
    (bars, masses)
}

#[test]
fn a_contact_impulse_is_the_momentum_the_bar_received_and_its_energy_the_contact_column() {
    let (mut bars, masses) = two_bars();
    bars.histories = vec![request("impact", Target::Contact(0), &[Quantity::NormalForce, Quantity::NormalImpulse, Quantity::Energy], None)];
    let outcome = solve(&bars);
    assert!(outcome.normal, "{}", outcome.message);
    let a_nodes = bars.node_count() / 2;
    let received: f64 = (a_nodes..2 * a_nodes).map(|n| masses[n] * outcome.velocities[3 * n + 2]).sum();
    let impulse = last(series(&outcome, "impact", Quantity::NormalImpulse));
    eprintln!("two bars: impulse {impulse:.6} N s, momentum of bar B {received:.6} N s");
    assert!((impulse / received - 1.0).abs() < 1e-4, "normal impulse = momentum change of the struck bar (1e-4)");
    let row = outcome.energy.last().expect("rows");
    let energy = series(&outcome, "impact", Quantity::Energy);
    assert!((last(energy) - row.contact).abs() <= 1e-9 * row.kinetic, "per-contact energy = the contact column (one contact)");
    assert!(energy.values.iter().copied().fold(0.0, f64::max) > 0.0, "the springs loaded");
    let force = series(&outcome, "impact", Quantity::NormalForce);
    assert!(force.values.iter().all(|&f| f >= 0.0), "a normal force is never tensile");
    let peak = force.values.iter().copied().fold(0.0, f64::max);
    let wave = 7.85e-9 * (200_000.0_f64 / 7.85e-9).sqrt() * 10_000.0 / 2.0 * 100.0;
    eprintln!("two bars: peak force {peak:.1} N, wave theory rho c v A / 2 = {wave:.1} N");
    assert!((peak / wave - 1.0).abs() < 0.05, "peak force within 5 % of rho c v A / 2");
}

#[test]
fn recording_never_changes_the_solution_and_tracks_only_the_recorded_contacts() {
    let (mut bars, _) = two_bars();
    bars.contacts.push(Contact {
        name: "other".into(),
        kind: ContactKind::SurfaceToSurface { a: vec![0], b: vec![1] },
        friction: Friction::default(),
        penalty_scale: 0.1,
    });
    bars.histories = vec![request("only_second", Target::Contact(1), &[Quantity::Energy], None)];
    let outcome = solve(&bars);
    let (plain, _) = two_bars();
    let mut plain_two = plain;
    plain_two.contacts = bars.contacts.clone();
    assert_eq!(solve(&plain_two).velocities, outcome.velocities, "recording never changes the solution");
    let volumes = vec![1.0; bars.hex_count()];
    let mut set = Contacts::new(&bars, &bars.coordinates, &volumes).expect("contacts");
    set.track_forces(&[1]);
    assert_eq!(set.tracked(), &[1], "only the recorded contact keeps force entries");
    let _ = set.forces(&bars.coordinates, 1e-6);
    assert!(set.normal_sum.iter().all(|&f| f == 0.0), "no penetration at t = 0 (0.1 mm gap)");
}

/// Three 10 x 10 x 100 mm bars in a row with 0.1 mm gaps; A (part 0) moves at +10 m/s; contacts A-B and B-C.
fn bar_chain(cells: usize) -> (Model, Vec<f64>) {
    let mut coordinates = Vec::new();
    let mut hex8 = Vec::new();
    let mut part_of_element = Vec::new();
    for bar in 0..3u32 {
        let (c, h) = hex_grid([0.0, 0.0, 100.1 * f64::from(bar)], [10.0, 10.0, 100.0], [cells, cells, 40]);
        let offset = (coordinates.len() / 3) as u32;
        coordinates.extend_from_slice(&c);
        hex8.extend(h.iter().map(|node| node + offset));
        part_of_element.extend(std::iter::repeat_n(bar, h.len() / 8));
    }
    let mut chain = model(coordinates, hex8, vec![], steel(0.0, None), [0.0; 3], controls(2.0e-4, 1e-6));
    for node in 0..chain.node_count() / 3 {
        chain.initial_velocity[3 * node + 2] = 10_000.0;
    }
    chain.element_part = part_of_element;
    for (name, a, b) in [("ab", 0, 1), ("bc", 1, 2)] {
        chain.contacts.push(Contact {
            name: name.into(),
            kind: ContactKind::SurfaceToSurface { a: vec![a], b: vec![b] },
            friction: Friction::default(),
            penalty_scale: 0.1,
        });
    }
    let mut masses = vec![0.0; chain.node_count()];
    for hex in chain.hex8.chunks_exact(8) {
        let volume =
            (0..3).map(|i| chain.coordinates[3 * hex[6] as usize + i] - chain.coordinates[3 * hex[0] as usize + i]).product::<f64>();
        hex.iter().for_each(|&n| masses[n as usize] += 7.85e-9 * volume / 8.0);
    }
    (chain, masses)
}

/// Runs the chain and returns (i_ab, i_bc, e_ab, e_bc, contact column, initial KE, momentum of C).
fn run_chain(cells: usize) -> [f64; 7] {
    let (mut chain, masses) = bar_chain(cells);
    let per_bar = chain.node_count() / 3;
    let initial: f64 = (0..per_bar).map(|n| 0.5 * masses[n] * 1e8).sum();
    chain.histories = vec![
        request("ab", Target::Contact(0), &[Quantity::NormalImpulse, Quantity::Energy], None),
        request("bc", Target::Contact(1), &[Quantity::NormalImpulse, Quantity::Energy], None),
    ];
    let outcome = solve(&chain);
    assert!(outcome.normal, "{}", outcome.message);
    let momentum_c: f64 = (2 * per_bar..3 * per_bar).map(|n| masses[n] * outcome.velocities[3 * n + 2]).sum();
    let row = outcome.energy.last().expect("rows");
    [
        last(series(&outcome, "ab", Quantity::NormalImpulse)),
        last(series(&outcome, "bc", Quantity::NormalImpulse)),
        last(series(&outcome, "ab", Quantity::Energy)),
        last(series(&outcome, "bc", Quantity::Energy)),
        row.contact,
        initial,
        momentum_c,
    ]
}

#[test]
fn two_independent_contacts_split_the_energy_and_the_impulses_add_up() {
    let [i_ab, i_bc, e_ab, e_bc, column, initial, momentum_c] = run_chain(2);
    eprintln!("chain 2x2: impulses {i_ab:.6} {i_bc:.6}, momentum C {momentum_c:.6}, energies {e_ab:e} {e_bc:e}, contact column {column:e}");
    assert!((e_ab + e_bc - column).abs() <= 1e-9 * initial, "sum of per-contact energies = the contact column");
    // normal_impulse is the integral of the SUM of force magnitudes: never below the momentum transferred normal to the interface.
    let excess = i_bc / momentum_c - 1.0;
    assert!((0.0..2e-3).contains(&excess), "impulse of B-C is at least the momentum of C and within 2e-3 of it: {excess:e}");
    // Net penalty work can have either sign (springs release what they stored, friction-free): both stay within 1 % of the initial KE.
    assert!(
        i_ab > 0.0 && i_bc > 0.0 && e_ab.abs() <= 0.01 * initial && e_bc.abs() <= 0.01 * initial,
        "both contacts loaded, small net work"
    );
}

#[test]
fn a_one_cell_chain_with_flat_end_faces_matches_the_momentum_to_3e_5() {
    let [i_ab, i_bc, _, _, _, _, momentum_c] = run_chain(1);
    eprintln!("chain 1x1: impulses {i_ab:.6} {i_bc:.6}, momentum C {momentum_c:.6}");
    let excess = i_bc / momentum_c - 1.0;
    assert!((0.0..3e-5).contains(&excess), "flat interface: impulse of B-C = momentum of C to 3e-5 (measured 1.2e-5): {excess:e}");
}

#[test]
fn shell_plates_in_contact_the_impulse_is_the_momentum_one_plate_lost() {
    let (t, d, v) = (1.0, 3.0, 10_000.0);
    let (mut coordinates, mut shell4) = strip(10.0, 10.0, t, (2, 2), 0.0, 0);
    let (upper, upper_shells) = strip(10.0, 10.0, t, (2, 2), d, 9);
    coordinates.extend_from_slice(&upper);
    shell4.extend_from_slice(&upper_shells);
    let mut plates = shell_model(coordinates, shell4, t, 0.3, 4.5e-4, 1e-6);
    plates.element_part = vec![0, 0, 0, 0, 1, 1, 1, 1];
    plates.initial_velocity = (0..18).flat_map(|n| [0.0, 0.0, if n < 9 { v } else { 0.0 }]).collect();
    plates.contacts.push(Contact {
        name: "touch".into(),
        kind: ContactKind::SurfaceToSurface { a: vec![0], b: vec![1] },
        friction: Friction::default(),
        penalty_scale: 0.1,
    });
    plates.histories = vec![
        request("lower", Target::Part(0), &[Quantity::Momentum, Quantity::KineticEnergy, Quantity::Mass], None),
        request("upper", Target::Part(1), &[Quantity::Momentum], None),
        request("touch", Target::Contact(0), &[Quantity::NormalImpulse], None),
    ];
    let outcome = solve(&plates);
    assert!(outcome.normal, "{}", outcome.message);
    let lower = series(&outcome, "lower", Quantity::Momentum);
    let (first, final_z) = (lower.values[2], lower.values[lower.values.len() - 1]);
    let impulse = last(series(&outcome, "touch", Quantity::NormalImpulse));
    eprintln!("plates: lower momentum {first:.6} -> {final_z:.6}, impulse {impulse:.6}");
    assert!(((first - final_z) / impulse - 1.0).abs() < 1e-6, "momentum lost by the lower plate = the contact impulse");
    let upper = series(&outcome, "upper", Quantity::Momentum);
    assert!((first - final_z - upper.values[upper.values.len() - 1]).abs() < 1e-6 * first, "the upper plate gains what the lower lost");
    assert!((last(series(&outcome, "lower", Quantity::Mass)) - 7.85e-9 * 100.0 * t).abs() < 1e-18, "plate mass = ρ A t");
}
