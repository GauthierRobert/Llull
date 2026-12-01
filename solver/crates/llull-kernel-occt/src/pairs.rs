//! Batch pair check (ASC D7, `cpp/check_pairs.cxx`): the narrow phase of `check_assembly` for many candidate pairs in one call, on a bounded thread pool.
//! Each pair is classified as `clear`, `touch`, `clearance`, `hard` or `containment` with the distance, the common volume, the penetration depth estimate
//! and the closest points the TypeScript `classifyPair` reports; a pair the kernel cannot tell is `null`. The output order is the input order, and every
//! answer is bit-identical for every thread count.

use crate::{inner, occt, OcctResult, Shape};
use serde_json::Value;

/// The tolerances of `classifyPair` (document units, and the two fractions of the smaller volume).
#[derive(Clone, Copy, Debug)]
pub struct PairTolerances {
    pub clearance: f64,
    pub eps_touch: f64,
    pub volume_relative: f64,
    pub containment_ratio: f64,
}

/// One candidate pair: indices into the shape list and the volume of each part (the caller's `analyze` volumes).
#[derive(Clone, Copy, Debug)]
pub struct PairQuery {
    pub a: usize,
    pub b: usize,
    pub volume_a: f64,
    pub volume_b: f64,
}

/// A JSON array with one entry per pair of `pairs`; `threads` <= 0 = the hardware default (at most 8); `proximity` turns the mesh pre-filter on.
/// A deadline or cancel is an `Err` starting `KRN_TIMEOUT`.
pub fn check_pairs(shapes: &[&Shape], pairs: &[PairQuery], tolerances: PairTolerances, threads: i32, proximity: bool) -> OcctResult<Value> {
    let mut list = crate::ffi::new_tool_list();
    for shape in shapes {
        crate::ffi::tool_list_push(list.pin_mut(), inner(shape)?);
    }
    let mut indices = Vec::with_capacity(pairs.len() * 2);
    let mut volumes = Vec::with_capacity(pairs.len() * 2);
    for pair in pairs {
        // an index no shape has answers null in the facade
        let index = |value: usize| i32::try_from(value).unwrap_or(-1);
        indices.extend([index(pair.a), index(pair.b)]);
        volumes.extend([pair.volume_a, pair.volume_b]);
    }
    let tolerances = [tolerances.clearance, tolerances.eps_touch, tolerances.volume_relative, tolerances.containment_ratio];
    let text = occt(crate::ffi::check_pairs_json(&list, &indices, &volumes, &tolerances, threads, proximity))?;
    serde_json::from_str(&text).map_err(|error| format!("check_pairs answered unreadable JSON: {error}"))
}
