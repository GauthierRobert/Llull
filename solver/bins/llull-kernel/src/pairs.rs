//! `checkPairs` (ASC D7, TECHNICAL_SPEC 13.6): the narrow phase of `check_assembly` for many candidate pairs in one request.
//! Request `[{ shapes: [handle], pairs: [[a, b, volumeA, volumeB]], tolerances: { clearance, epsTouch, volumeRelative, containmentRatio }, threads?, proximity? }]`
//! (`a`, `b` index `shapes`); reply: one entry per pair, in order, `null` (the kernel cannot tell) or `{ kind, distance?, volume?, penetration?, pointA?, pointB? }`
//! with `kind` one of `clear`, `touch`, `clearance`, `hard`, `containment`. A pair naming a refused shape answers null. The request deadline / cancel stops the
//! batch: pairs not finished answer `{ "kind": "pending" }` and the reply carries both the list and `KRN_TIMEOUT: stage=check_pairs fraction=<done>`.

use crate::session::{timeout_reply, Reply, Session, BAD_REQUEST, OCC_FAILURE, TIMEOUT};
use llull_kernel_occt::pairs::{check_pairs, PairQuery, PairTolerances};
use llull_kernel_occt::Shape;
use serde_json::Value;

/// Most shapes and most pairs one request may carry (the TypeScript side caps a check at 20,000 parts and 200,000 pairs).
const MAX_SHAPES: usize = 100_000;
const MAX_PAIRS: usize = 1_000_000;
/// Threads the batch may ask for; the native side bounds it again.
const MAX_THREADS: f64 = 64.0;

pub const PAIR_OPS: [&str; 1] = ["checkPairs"];
pub const PAIR_CAPABILITIES: [&str; 1] = ["checkPairs"];

fn bad(message: impl std::fmt::Display) -> Reply {
    Reply::fail(BAD_REQUEST, message)
}

fn index(value: &Value, count: usize) -> Option<usize> {
    let number = value.as_f64()?;
    (number.fract() == 0.0 && number >= 0.0 && number < count as f64).then_some(number as usize)
}

fn non_negative(value: &Value) -> Option<f64> {
    value.as_f64().filter(|number| number.is_finite() && *number >= 0.0)
}

fn tolerances(value: &Value) -> Option<PairTolerances> {
    let read = |name: &str| non_negative(value.get(name)?);
    Some(PairTolerances {
        clearance: read("clearance")?,
        eps_touch: read("epsTouch")?,
        volume_relative: read("volumeRelative")?,
        containment_ratio: read("containmentRatio")?,
    })
}

/// `[a, b, volumeA, volumeB]` of each pair, validated against `count` shapes.
fn queries(value: &Value, count: usize) -> Result<Vec<PairQuery>, String> {
    let Some(list) = value.as_array().filter(|list| list.len() <= MAX_PAIRS) else {
        return Err(format!("checkPairs expects at most {MAX_PAIRS} pairs"));
    };
    list.iter()
        .map(|entry| {
            let fields = entry.as_array().filter(|fields| fields.len() == 4)?;
            let (a, b) = (index(&fields[0], count)?, index(&fields[1], count)?);
            // a part never pairs with itself
            (a != b).then_some(())?;
            Some(PairQuery { a, b, volume_a: non_negative(&fields[2])?, volume_b: non_negative(&fields[3])? })
        })
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| "checkPairs pairs are [a, b, volumeA, volumeB] with a != b indices of shapes and finite volumes >= 0".to_string())
}

pub fn dispatch(session: &mut Session, args: &[Value]) -> Reply {
    let request = args.first().unwrap_or(&Value::Null);
    let Some(handles) = request.get("shapes").and_then(Value::as_array).filter(|handles| handles.len() <= MAX_SHAPES) else {
        return bad(format!("checkPairs expects shapes: at most {MAX_SHAPES} handles"));
    };
    let Some(tolerances) = request.get("tolerances").and_then(tolerances) else {
        return bad("checkPairs tolerances need finite clearance, epsTouch, volumeRelative and containmentRatio >= 0");
    };
    let pairs = match queries(request.get("pairs").unwrap_or(&Value::Null), handles.len()) {
        Ok(pairs) => pairs,
        Err(message) => return bad(message),
    };
    let threads = match request.get("threads") {
        None | Some(Value::Null) => 0.0,
        Some(value) => match value.as_f64().filter(|threads| threads.fract() == 0.0 && (0.0..=MAX_THREADS).contains(threads)) {
            Some(threads) => threads,
            None => return bad(format!("checkPairs threads is an integer from 0 to {MAX_THREADS}")),
        },
    };
    let proximity = request.get("proximity").and_then(Value::as_bool).unwrap_or(true);
    let mut resolved: Vec<Option<std::rc::Rc<Shape>>> = Vec::with_capacity(handles.len());
    for handle in handles {
        match session.resolve(handle) {
            Ok(shape) => resolved.push(shape),
            Err(reply) => return reply,
        }
    }
    // only the shapes of answerable pairs travel; a pair naming a refused shape answers null
    let mut compact = vec![usize::MAX; resolved.len()];
    let mut used: Vec<usize> = Vec::new();
    let mut sent: Vec<usize> = Vec::new();
    let mut queries: Vec<PairQuery> = Vec::new();
    for (at, pair) in pairs.iter().enumerate() {
        if resolved[pair.a].is_none() || resolved[pair.b].is_none() {
            continue;
        }
        for index in [pair.a, pair.b] {
            if compact[index] == usize::MAX {
                compact[index] = used.len();
                used.push(index);
            }
        }
        queries.push(PairQuery { a: compact[pair.a], b: compact[pair.b], ..*pair });
        sent.push(at);
    }
    let shapes: Vec<&Shape> = used.iter().filter_map(|&index| resolved[index].as_deref()).collect();
    match check_pairs(&shapes, &queries, tolerances, threads as i32, proximity) {
        Ok(Value::Array(answers)) => {
            let mut out = vec![Value::Null; pairs.len()];
            for (answer, at) in answers.into_iter().zip(sent) {
                out[at] = answer;
            }
            // a pair the deadline / cancel reached before it finished is `{ kind: "pending" }`: the finished ones keep their answers
            let pending = out.iter().filter(|answer| answer["kind"] == "pending").count();
            if pending > 0 {
                let done = 1.0 - pending as f64 / queries.len().max(1) as f64;
                let mut reply = timeout_reply(&format!("{TIMEOUT} stage=check_pairs fraction={done}"));
                reply.result = Value::Array(out);
                return reply;
            }
            Reply::ok(Value::Array(out))
        }
        Ok(_) => Reply::fail(OCC_FAILURE, "check_pairs answered no list"),
        Err(error) => Reply::fail(OCC_FAILURE, error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn solid(position: [f64; 3]) -> Value {
        json!({ "op": "solid", "entity": { "id": "b", "kind": "box", "position": position, "rotation": [0, 0, 0], "size": [2, 2, 2] } })
    }

    fn call(session: &mut Session, request: Value) -> Value {
        session.handle_line(&json!({ "id": 3, "op": "checkPairs", "args": [request] }).to_string())
    }

    fn tolerance() -> Value {
        json!({ "clearance": 0.5, "epsTouch": 1e-6, "volumeRelative": 1e-6, "containmentRatio": 0.95 })
    }

    #[test]
    fn a_batch_answers_in_pair_order_and_a_refused_shape_answers_null() {
        let mut session = Session::new();
        let shapes = json!([
            { "key": "a", "recipe": solid([0.0, 0.0, 0.0]) },
            { "key": "b", "recipe": solid([1.0, 0.0, 0.0]) },
            { "key": "c", "recipe": solid([3.25, 0.0, 0.0]) },
            { "key": "d", "recipe": { "op": "solid", "entity": { "id": "x", "kind": "box", "position": [0, 0, 0], "rotation": [0, 0, 0], "size": [-1, 1, 1] } } },
        ]);
        let reply = call(
            &mut session,
            json!({ "shapes": shapes, "pairs": [[0, 1, 8, 8], [1, 2, 8, 8], [0, 2, 8, 8], [0, 3, 8, 8]], "tolerances": tolerance(), "threads": 2 }),
        );
        assert!(reply.get("error").is_none(), "{reply}");
        let answers = reply["result"].as_array().unwrap();
        assert_eq!(answers.len(), 4);
        assert_eq!(answers[0]["kind"], "hard");
        assert_eq!(answers[1]["kind"], "clearance");
        assert_eq!(answers[2]["kind"], "clear");
        assert!(answers[3].is_null(), "{}", answers[3]);
        assert!(crate::session::native_ops().contains(&"checkPairs"));
    }

    #[test]
    fn hostile_requests_are_refused_by_name() {
        let mut session = Session::new();
        let shapes = json!([{ "key": "a", "recipe": solid([0.0, 0.0, 0.0]) }]);
        for request in [
            json!({}),
            json!({ "shapes": shapes, "pairs": [[0, 1, 1, 1]], "tolerances": tolerance() }),
            json!({ "shapes": shapes, "pairs": [[0, 0, -1, 1]], "tolerances": tolerance() }),
            json!({ "shapes": shapes, "pairs": [[0, 0, 1, 1]], "tolerances": tolerance() }),
            json!({ "shapes": shapes, "pairs": [[0.5, 0, 1, 1]], "tolerances": tolerance() }),
            json!({ "shapes": shapes, "pairs": [[0, 0, 1]], "tolerances": tolerance() }),
            json!({ "shapes": shapes, "pairs": [], "tolerances": { "clearance": -1 } }),
            json!({ "shapes": shapes, "pairs": [], "tolerances": tolerance(), "threads": 1e9 }),
            json!({ "shapes": "no", "pairs": [], "tolerances": tolerance() }),
        ] {
            let reply = call(&mut session, request.clone());
            assert!(reply["error"].as_str().unwrap_or("").starts_with(BAD_REQUEST), "{request}: {reply}");
        }
        let missing = call(&mut session, json!({ "shapes": [{ "key": "gone" }], "pairs": [], "tolerances": tolerance() }));
        assert!(missing["error"].as_str().unwrap().starts_with("shape not cached"), "{missing}");
        assert_eq!(call(&mut session, json!({ "shapes": [], "pairs": [], "tolerances": tolerance() }))["result"], json!([]));
    }
}
