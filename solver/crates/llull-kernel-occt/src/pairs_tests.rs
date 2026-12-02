//! ASC D7: the batch pair check (`cpp/check_pairs.cxx`, `pairs.rs`): classes on known geometry, agreement with the per-pair queries, bit-identical
//! answers for every thread count, the deadline, and hostile input.

use crate::pairs::{check_pairs, PairQuery, PairTolerances};
use crate::{analyze, boolean, make_box, make_cylinder, make_sphere, BooleanOp, Shape};
use serde_json::{json, Value};

const TOLERANCES: PairTolerances = PairTolerances { clearance: 0.0, eps_touch: 1e-6, volume_relative: 1e-6, containment_ratio: 0.95 };

fn block(origin: [f64; 3], size: [f64; 3]) -> Shape {
    make_box(origin, size).unwrap().unwrap()
}

fn volume(shape: &Shape) -> f64 {
    analyze(shape).unwrap().lumps[0]
}

fn pair(shapes: &[Shape], a: usize, b: usize) -> PairQuery {
    PairQuery { a, b, volume_a: volume(&shapes[a]), volume_b: volume(&shapes[b]) }
}

fn run(shapes: &[Shape], pairs: &[PairQuery], tolerances: PairTolerances, threads: i32, proximity: bool) -> Vec<Value> {
    let borrowed: Vec<&Shape> = shapes.iter().collect();
    check_pairs(&borrowed, pairs, tolerances, threads, proximity).unwrap().as_array().unwrap().clone()
}

fn kind(answer: &Value) -> &str {
    answer["kind"].as_str().unwrap()
}

fn close(value: &Value, expected: f64) -> bool {
    (value.as_f64().unwrap() - expected).abs() < 1e-9
}

#[test]
fn known_geometry_is_classified_with_its_evidence() {
    let _serial = crate::serial_blends();
    let shapes = vec![
        block([0.0; 3], [10.0, 10.0, 10.0]),
        block([8.0, 0.0, 0.0], [10.0, 10.0, 10.0]), // overlaps the first by 2 x 10 x 10
        block([10.0, 0.0, 0.0], [5.0, 10.0, 10.0]), // shares the face x = 10
        block([11.0, 0.0, 0.0], [5.0, 10.0, 10.0]), // 1 apart from the first
        block([2.0, 2.0, 2.0], [3.0, 3.0, 3.0]),    // inside the first
        block([100.0, 0.0, 0.0], [1.0, 1.0, 1.0]),  // far away
    ];
    let pairs: Vec<PairQuery> = [(0, 1), (0, 2), (0, 3), (0, 4), (0, 5)].iter().map(|&(a, b)| pair(&shapes, a, b)).collect();
    let answers = run(&shapes, &pairs, PairTolerances { clearance: 2.0, ..TOLERANCES }, 1, true);
    assert_eq!(kind(&answers[0]), "hard");
    assert!(close(&answers[0]["volume"], 200.0));
    assert!(close(&answers[0]["penetration"], 2.0), "{}", answers[0]["penetration"]);
    assert!(close(&answers[0]["distance"], 0.0));
    assert_eq!(kind(&answers[1]), "touch");
    assert!(close(&answers[1]["volume"], 0.0));
    assert_eq!(kind(&answers[2]), "clearance");
    assert!(close(&answers[2]["distance"], 1.0));
    assert!(close(&answers[2]["pointA"][0], 10.0) && close(&answers[2]["pointB"][0], 11.0));
    assert_eq!(kind(&answers[3]), "containment");
    assert!(close(&answers[3]["volume"], 27.0));
    assert_eq!(kind(&answers[4]), "clear");
    assert!(answers[4].get("distance").is_none());
    // without a required clearance the 1 mm gap is clear
    let relaxed = run(&shapes, &pairs[2..3], TOLERANCES, 1, true);
    assert_eq!(kind(&relaxed[0]), "clear");
}

#[test]
fn a_batch_agrees_with_the_per_pair_queries() {
    let _serial = crate::serial_blends();
    let shapes = vec![
        block([0.0; 3], [4.0, 4.0, 4.0]),
        make_sphere(2.0).unwrap().unwrap(),
        make_cylinder(1.0, 6.0).unwrap().unwrap(),
        block([3.0, 3.0, 0.0], [4.0, 4.0, 4.0]),
    ];
    let pairs: Vec<PairQuery> = [(0, 1), (0, 2), (1, 2), (0, 3), (1, 3), (2, 3)].iter().map(|&(a, b)| pair(&shapes, a, b)).collect();
    let answers = run(&shapes, &pairs, PairTolerances { clearance: 0.5, ..TOLERANCES }, 2, true);
    for (query, answer) in pairs.iter().zip(&answers) {
        let (a, b) = (&shapes[query.a], &shapes[query.b]);
        let found = crate::queries::shape_distance(a, b).unwrap();
        let distance = found["distance"].as_f64().unwrap();
        let overlapping = found["inside"] == json!(true) || distance <= 1e-12;
        if overlapping {
            let common = boolean(BooleanOp::Intersect, a, b, true).unwrap().unwrap();
            let expected = analyze(&common).unwrap().lumps.chunks(8).map(|lump| lump[0]).sum::<f64>();
            if kind(answer) != "touch" {
                assert!((answer["volume"].as_f64().unwrap() - expected).abs() <= 1e-9 * expected.max(1.0), "{answer} vs {expected}");
            }
            assert!(["hard", "containment", "touch"].contains(&kind(answer)), "{answer}");
        } else if distance < 0.5 + 1e-6 {
            assert_eq!(answer["distance"], found["distance"], "{answer}");
            assert_eq!(answer["pointA"], found["pointA"]);
        } else {
            assert_eq!(kind(answer), "clear");
        }
    }
}

/// 6 x 4 grid of 24 mixed solids with neighbours that overlap, touch, nearly touch and stand apart.
fn grid() -> (Vec<Shape>, Vec<PairQuery>) {
    let mut shapes = Vec::new();
    for k in 0..24 {
        let (x, y) = ((k % 6) as f64 * 2.8, (k / 6) as f64 * 2.8);
        shapes.push(match k % 3 {
            0 => block([x, y, 0.0], [3.0, 3.0, 3.0]),
            1 => crate::placed(&make_cylinder(1.6, 3.0).unwrap().unwrap(), [0.0; 3], [x + 1.5, y + 1.5, 0.0], [0.0; 3]).unwrap().unwrap(),
            _ => crate::placed(&make_sphere(1.55).unwrap().unwrap(), [0.0; 3], [x + 1.5, y + 1.5, 1.5], [0.0; 3]).unwrap().unwrap(),
        });
    }
    let mut pairs = Vec::new();
    for a in 0..shapes.len() {
        for b in a + 1..shapes.len() {
            pairs.push(pair(&shapes, a, b));
        }
    }
    (shapes, pairs)
}

#[test]
fn the_answers_are_bit_identical_for_every_thread_count() {
    let _serial = crate::serial_blends();
    let (shapes, pairs) = grid();
    assert!(pairs.len() > 200);
    let tolerances = PairTolerances { clearance: 0.3, ..TOLERANCES };
    let one = run(&shapes, &pairs, tolerances, 1, true);
    for threads in [2, 4, 0, 1000] {
        assert_eq!(run(&shapes, &pairs, tolerances, threads, true), one, "{threads} threads");
    }
    let kinds: std::collections::BTreeSet<&str> = one.iter().filter(|answer| !answer.is_null()).map(kind).collect();
    assert!(kinds.contains("hard") && kinds.contains("clear"), "{kinds:?}");
    // the mesh pre-filter only ever answers `clear`, and only where the exact search agrees
    let exact = run(&shapes, &pairs, tolerances, 4, false);
    for (filtered, plain) in one.iter().zip(&exact) {
        if kind(filtered) != kind(plain) {
            panic!("proximity changed a class: {filtered} vs {plain}");
        }
    }
}

#[test]
fn a_deadline_leaves_unfinished_pairs_pending_and_the_next_batch_runs() {
    let _serial = crate::serial_blends();
    let (shapes, pairs) = grid();
    crate::set_deadline_ms(1e-6);
    let borrowed: Vec<&Shape> = shapes.iter().collect();
    let stopped = check_pairs(&borrowed, &pairs, TOLERANCES, 4, true);
    crate::clear_deadline();
    let answers = stopped.unwrap();
    let answers = answers.as_array().unwrap();
    assert_eq!(answers.len(), pairs.len());
    assert!(answers.iter().all(|answer| kind(answer) == "pending"), "an expired deadline finishes nothing");
    assert_eq!(run(&shapes, &pairs[..10], TOLERANCES, 4, true).iter().filter(|answer| kind(answer) != "pending").count(), 10);
}

#[test]
fn a_curved_part_nested_in_a_box_with_a_gap_is_containment_with_or_without_the_pre_filter() {
    let _serial = crate::serial_blends();
    let outer = block([-10.0; 3], [20.0; 3]);
    let ball = make_sphere(3.0).unwrap().unwrap();
    let ring = crate::make_torus(4.0, 1.0).unwrap().unwrap();
    let shapes = vec![outer, ball, ring];
    let pairs = [pair(&shapes, 0, 1), pair(&shapes, 0, 2)];
    for proximity in [true, false] {
        // the gap (about 6 mm) is far above twice the clearance (1 mm)
        let answers = run(&shapes, &pairs, PairTolerances { clearance: 1.0, ..TOLERANCES }, 2, proximity);
        assert!(answers.iter().all(|answer| kind(answer) == "containment"), "proximity {proximity}: {answers:?}");
    }
}

#[test]
fn hostile_input_answers_null_or_refuses_without_crashing() {
    let _serial = crate::serial_blends();
    let shapes = vec![block([0.0; 3], [1.0, 1.0, 1.0]), block([0.5, 0.0, 0.0], [1.0, 1.0, 1.0])];
    assert!(run(&shapes, &[], TOLERANCES, 4, true).is_empty());
    let bad = [
        PairQuery { a: 0, b: 7, volume_a: 1.0, volume_b: 1.0 },
        PairQuery { a: usize::MAX, b: 1, volume_a: 1.0, volume_b: 1.0 },
        PairQuery { a: 0, b: 0, volume_a: 1.0, volume_b: 1.0 },
        PairQuery { a: 0, b: 1, volume_a: f64::NAN, volume_b: f64::INFINITY },
        PairQuery { a: 0, b: 1, volume_a: -1.0, volume_b: 0.0 },
    ];
    let answers = run(
        &shapes,
        &bad,
        PairTolerances { clearance: f64::NAN, eps_touch: -1.0, volume_relative: f64::NAN, containment_ratio: 1e300 },
        3,
        true,
    );
    assert_eq!(answers.len(), 5);
    assert!(answers[0].is_null() && answers[1].is_null());
    assert!(answers[2].is_null(), "a part never pairs with itself: {}", answers[2]);
    assert!(run(&shapes, &bad[..1], TOLERANCES, -5, false)[0].is_null());
}
