//! Per-element shell time histories (PHY-19 EXP-TH-c, src/history_element.rs): closed forms and consistency with the part extremes.
//! - uniform stretch at ν = 0: N11 = E ε t and the fibre von Mises = E ε at every point and skin, no moment, no plastic strain;
//! - pure bending (a prescribed uniform rotation gradient over one cycle): M11 = E t³ κ / 12 per unit width, no membrane force, skin = 6 M / t²;
//! - the part extremes equal the extremes over the listed elements; recording never changes the solution; refusals.

mod common;

use common::{controls, model, steel};
use llull_explicit::history::{check, Quantity, Request, Series, Target};
use llull_explicit::model::Model;
use llull_explicit::shells::Shells;
use llull_explicit::solver::{run, Outcome};

fn solve(model: &Model) -> Outcome {
    run(model, &mut |_| {}).expect("the run succeeds")
}

fn series<'a>(outcome: &'a Outcome, name: &str, quantity: Quantity) -> &'a Series {
    outcome.histories.iter().find(|series| series.name == name && series.quantity == quantity).expect("the series was recorded")
}

fn request(name: &str, target: Target, quantities: &[Quantity]) -> Request {
    Request { name: name.to_string(), target, quantities: quantities.to_vec(), interval: None }
}

/// A flat strip of `nx × ny` shells over [0, length] × [0, width] at z = 0, thickness `t`, ν = 0, one part.
fn strip(length: f64, width: f64, t: f64, (nx, ny): (usize, usize), end: f64) -> Model {
    let mut coordinates = Vec::new();
    for j in 0..=ny {
        for i in 0..=nx {
            coordinates.extend_from_slice(&[length * i as f64 / nx as f64, width * j as f64 / ny as f64, 0.0]);
        }
    }
    let node = |i: usize, j: usize| (i + (nx + 1) * j) as u32;
    let mut shell4 = Vec::new();
    for j in 0..ny {
        for i in 0..nx {
            shell4.extend_from_slice(&[node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1)]);
        }
    }
    let (shells, nodes) = (nx * ny, coordinates.len() / 3);
    let mut shelled = model(coordinates, vec![], vec![], steel(0.0, None), [0.0; 3], controls(end, end / 2.0));
    shelled.shell4 = shell4;
    shelled.shell_thickness = vec![t; shells];
    shelled.element_material = vec![0; shells];
    shelled.element_part = vec![0; shells];
    shelled.initial_velocity = vec![0.0; 3 * nodes];
    shelled
}

const ALL: [Quantity; 4] = [Quantity::ElementMembrane, Quantity::ElementBending, Quantity::ElementVonMises, Quantity::ElementPlasticStrain];

#[test]
fn a_uniformly_stretched_strip_has_n11_equal_to_e_epsilon_t_in_every_listed_element() {
    let (t, rate, end) = (2.0, 100.0, 1e-6);
    let mut stretched = strip(40.0, 10.0, t, (8, 2), end);
    stretched.initial_velocity = stretched.coordinates.chunks_exact(3).flat_map(|x| [rate * x[0], 0.0, 0.0]).collect();
    let listed: Vec<usize> = vec![0, 3, 8, 15];
    stretched.histories = vec![
        request("elements", Target::Elements(0, listed.clone()), &ALL),
        request("part", Target::Part(0), &[Quantity::MembraneResultantMax, Quantity::VonMisesMax]),
    ];
    let outcome = solve(&stretched);
    assert!(outcome.normal, "{}", outcome.message);
    let strain = rate * end / 2.0;
    let (n, vm) = (series(&outcome, "elements", Quantity::ElementMembrane), series(&outcome, "elements", Quantity::ElementVonMises));
    assert_eq!((n.components, vm.components), (12, 4 * 4), "3 per element; 2 points + 2 skins per element");
    let sample = 1; // t = end / 2
    let (expected_n, expected_sigma) = (200_000.0 * strain * t, 200_000.0 * strain);
    let (mut worst_n, mut worst_vm) = (0.0_f64, 0.0_f64);
    for k in 0..listed.len() {
        let at = |series: &Series, c: usize| series.values[sample * series.components + c];
        worst_n = worst_n.max((at(n, 3 * k) / expected_n - 1.0).abs());
        assert!(at(n, 3 * k + 1).abs() < 1e-9 * expected_n && at(n, 3 * k + 2).abs() < 1e-9 * expected_n, "uniaxial: N22 = N12 = 0");
        for c in 0..4 {
            worst_vm = worst_vm.max((at(vm, 4 * k + c) / expected_sigma - 1.0).abs());
        }
        let bending = series(&outcome, "elements", Quantity::ElementBending);
        assert!((0..3).all(|c| at(bending, 3 * k + c).abs() < 1e-6 * expected_n), "no bending in a membrane stretch");
    }
    eprintln!("stretch: worst N11 error {worst_n:.3e}, worst von Mises error {worst_vm:.3e}");
    assert!(worst_n < 0.01 && worst_vm < 0.01, "N11 = E eps t and sigma = E eps within 1 %");
    assert!(series(&outcome, "elements", Quantity::ElementPlasticStrain).values.iter().all(|&e| e == 0.0));
    let part = series(&outcome, "part", Quantity::MembraneResultantMax).values[sample];
    assert!((part / at_max(n, sample) - 1.0).abs() < 1e-9, "the part extreme is the largest listed element value");
}

fn at_max(series: &Series, sample: usize) -> f64 {
    (0..series.components / 3).map(|k| series.values[sample * series.components + 3 * k].abs()).fold(0.0, f64::max)
}

#[test]
fn recording_elements_leaves_the_solution_bit_identical_and_the_part_extremes_match_all_elements() {
    let mut plain = strip(40.0, 10.0, 2.0, (8, 2), 1e-6);
    plain.initial_velocity = plain.coordinates.chunks_exact(3).flat_map(|x| [100.0 * x[0], 0.0, 3.0 * x[1]]).collect();
    let mut recorded = plain.clone();
    recorded.histories = vec![
        request(
            "all",
            Target::Elements(0, (0..16).collect()),
            &[Quantity::ElementMembrane, Quantity::ElementBending, Quantity::ElementVonMises],
        ),
        request("part", Target::Part(0), &[Quantity::MembraneResultantMax, Quantity::BendingMomentMax, Quantity::VonMisesMax]),
    ];
    let (with, without) = (solve(&recorded), solve(&plain));
    assert_eq!((&with.velocities, &with.coordinates, &with.fields), (&without.velocities, &without.coordinates, &without.fields));
    let principal = |t: [f64; 3]| (0.5 * (t[0] + t[1])).abs() + (0.25 * (t[0] - t[1]).powi(2) + t[2] * t[2]).sqrt();
    let (n, m, vm) = (
        series(&with, "all", Quantity::ElementMembrane),
        series(&with, "all", Quantity::ElementBending),
        series(&with, "all", Quantity::ElementVonMises),
    );
    for sample in 0..n.times.len() {
        let row = |series: &Series| series.values[sample * series.components..(sample + 1) * series.components].to_vec();
        let (rn, rm, rv) = (row(n), row(m), row(vm));
        let top = |values: &[f64], width: usize, each: &dyn Fn(&[f64]) -> f64| values.chunks(width).map(each).fold(0.0, f64::max);
        let pairs = [
            (top(&rn, 3, &|c| principal([c[0], c[1], c[2]])), series(&with, "part", Quantity::MembraneResultantMax).values[sample]),
            (top(&rm, 3, &|c| principal([c[0], c[1], c[2]])), series(&with, "part", Quantity::BendingMomentMax).values[sample]),
            (top(&rv, 4, &|c| c.iter().copied().fold(0.0, f64::max)), series(&with, "part", Quantity::VonMisesMax).values[sample]),
        ];
        for (elements, part) in pairs {
            assert!((elements - part).abs() <= 1e-12 * part.abs().max(1.0), "element {elements} vs part {part} at sample {sample}");
        }
    }
    assert!(series(&with, "part", Quantity::VonMisesMax).values.iter().any(|&v| v > 0.0), "the strip is stressed");
}

#[test]
fn pure_bending_gives_m11_equal_to_e_i_kappa_per_width_and_no_membrane_force() {
    let (t, kappa_rate, dt) = (2.0, 50.0, 1e-8);
    let bent = strip(40.0, 10.0, t, (8, 2), 1e-6);
    let mut masses = vec![0.0; bent.node_count()];
    let (mut set, _) = Shells::new(&bent, &bent.coordinates, &mut masses).expect("shells");
    for node in 0..bent.node_count() {
        set.omega[3 * node + 1] = kappa_rate * bent.coordinates[3 * node];
    }
    // v_z = kappa' x^2 / 2 makes the transverse shear w' - theta vanish: pure bending.
    let mut velocity = vec![0.0; 3 * bent.node_count()];
    for node in 0..bent.node_count() {
        velocity[3 * node + 2] = -0.5 * kappa_rate * bent.coordinates[3 * node].powi(2);
    }
    set.cycle(&bent, &bent.coordinates, &bent.coordinates, &velocity, dt);
    let kappa = kappa_rate * dt;
    let expected = 200_000.0 * t.powi(3) / 12.0 * kappa;
    let skin = 6.0 * expected / (t * t);
    for s in 0..16 {
        let (n, m) = set.resultants(s);
        eprintln!("bending shell {s}: M11 {:.6e} vs {expected:.6e}, N11 {:.3e}", m[0], n[0]);
        assert!(
            (m[0] / -expected - 1.0).abs() < 1e-9,
            "M11 = -E t^3 kappa / 12: tension at the top face (+e3) is a negative moment (M = -Σ w z σ)"
        );
        assert!(m[1].abs() < 1e-9 * expected && m[2].abs() < 1e-9 * expected, "M22 = M12 = 0 at nu = 0");
        assert!(n.iter().all(|&value| value.abs() < 1e-9 * expected), "no membrane force in pure bending");
        let profile = set.von_mises_profile(s);
        assert!((profile[0] / skin - 1.0).abs() < 1e-9 && (profile[3] / skin - 1.0).abs() < 1e-9, "skins carry 6 M / t^2");
        assert!((profile[1] / skin - 1.0 / 3.0_f64.sqrt()).abs() < 1e-9, "Gauss points carry 0.577 of the skin stress");
    }
}

#[test]
fn element_requests_are_checked_against_the_model() {
    let shelled = strip(40.0, 10.0, 2.0, (8, 2), 1e-6);
    let element = |part: u32, listed: Vec<usize>, quantities: &[Quantity]| request("e", Target::Elements(part, listed), quantities);
    assert!(check(&element(0, vec![0, 15], &ALL), &shelled).is_ok());
    for (bad, why) in [
        (element(0, vec![16], &ALL), "outside"),
        (element(0, vec![1, 1], &ALL), "twice"),
        (element(0, vec![], &ALL), "between 1 and 16"),
        (element(0, (0..17).collect(), &ALL), "between 1 and 16"),
        (element(7, vec![0], &ALL), "do not exist"),
        (element(0, vec![0], &[Quantity::ElementVonMises, Quantity::ElementVonMises]), "once"),
    ] {
        let error = check(&bad, &shelled).expect_err("refused");
        assert!(error.contains(why), "{error} should mention {why}");
    }
    let mut solid = shelled.clone();
    solid.hex8 = vec![0; 8];
    solid.element_part = [vec![0], vec![0; 16]].concat();
    assert!(check(&element(0, vec![0], &ALL), &solid).unwrap_err().contains("shells"));
    assert!(!Target::Elements(0, vec![0]).allows(Quantity::Mass) && !Target::Part(0).allows(Quantity::ElementBending));
}

#[test]
fn the_job_form_of_an_element_request_parses_and_refuses_mixed_targets() {
    use llull_explicit::history::RequestSpec;
    let parse = |json: &str| serde_json::from_str::<RequestSpec>(json).expect("spec").into_request();
    let request =
        parse(r#"{"name":"e","kind":"element","part":0,"elements":[2,5],"quantities":["membrane_force","von_mises"]}"#).expect("ok");
    assert_eq!(request.target, Target::Elements(0, vec![2, 5]));
    assert_eq!(request.quantities, vec![Quantity::ElementMembrane, Quantity::ElementVonMises]);
    assert!(parse(r#"{"name":"e","kind":"part","part":0,"elements":[2],"quantities":["mass"]}"#).is_err(), "part takes no elements");
    assert!(parse(r#"{"name":"e","kind":"element","part":0,"nodes":[1],"elements":[2],"quantities":["von_mises"]}"#).is_err());
    assert!(
        parse(r#"{"name":"e","kind":"element","part":0,"elements":[2],"quantities":["mass"]}"#).is_err(),
        "mass is not an element quantity"
    );
}
