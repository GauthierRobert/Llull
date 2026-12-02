//! One kernel session: the `KernelOps` request vocabulary of `server/src/occtWorkerProtocol.ts`, answered natively.
//!
//! Wire format (one JSON object per line, both directions; `docs/aerospace/01-exact-brep-kernel/TECHNICAL_SPEC.md` §13.D):
//! request `{"id": n, "op": "<op>", "args": [...]}`, reply `{"id": n, "result": <value|null>, "error"?: "<CODE>: <message>"}`.
//! Shapes travel as handles `{"key": "<host recipe key>", "recipe"?: <ShapeRecipe>}`; a key-only handle whose shape is gone answers
//! `shape not cached: <key>` (the host resends the recipe). `tessellate` returns `{"encoding": "base64-le", "positions": <f64[]>,
//! "indices": <u32[]>}`; an optional second argument `{ linearDeflection, angularDeflection }` (absolute, positive) replaces the size-scaled display deflection. Error codes: `NATIVE_UNSUPPORTED` (op / recipe node not native yet: the host falls back), `NATIVE_BAD_REQUEST`,
//! `NATIVE_OCC_FAILURE` (OCCT threw; result null), `NATIVE_PANIC`, `NATIVE_TESSELLATION_BUDGET` (an explicit tessellation finer than the diagonal / 1e6 budget).

use crate::exchange::{self, EXCHANGE_OPS};
use crate::meshbrep::{self, MESH_BREP_CAPABILITIES, MESH_BREP_OPS};
use crate::pairs::{self, PAIR_CAPABILITIES, PAIR_OPS};
use crate::queries::{self, QUERY_CAPABILITIES, QUERY_OPS};
use base64::Engine;
use llull_kernel_occt::lru::Lru;
use llull_kernel_occt::recipe::{EvalError, Evaluator, RECIPE_OPS, SOLID_KINDS};
use llull_kernel_occt::{
    analyze, bounding_diagonal, export_step, mass_properties,
    mesh::{display_mesh, mesh_at, MAX_DIAGONAL_PER_DEFLECTION},
    occt_version, shape_bounds, Shape,
};
use serde_json::{json, Value};
use std::rc::Rc;

pub const UNSUPPORTED: &str = "NATIVE_UNSUPPORTED";
pub const BAD_REQUEST: &str = "NATIVE_BAD_REQUEST";
pub const OCC_FAILURE: &str = "NATIVE_OCC_FAILURE";
pub const PANIC: &str = "NATIVE_PANIC";
/// The call reached its deadline (request `deadlineMs`) or was cancelled: `KRN_TIMEOUT: stage=<stage> fraction=<0..1>`; the process stays alive.
pub const TIMEOUT: &str = "KRN_TIMEOUT";
pub const TESSELLATION_BUDGET: &str = "NATIVE_TESSELLATION_BUDGET";
/// Same prefix as `SHAPE_NOT_CACHED` in `packages/core/src/geometry/shapeKernel.ts`.
pub const NOT_CACHED: &str = "shape not cached";

/// Operations answered natively besides `queries::QUERY_OPS`; every other op replies `NATIVE_UNSUPPORTED`.
pub const OPS: [&str; 10] = [
    "info",
    "evaluate",
    "tessellate",
    "shapeBounds",
    "massProperties",
    "analyze",
    "exportStep",
    "blendReport",
    "deformReport",
    "booleanReport",
];

/// Every op the session answers (`info().ops`).
pub fn native_ops() -> Vec<&'static str> {
    OPS.iter().chain(QUERY_OPS.iter()).chain(EXCHANGE_OPS.iter()).chain(MESH_BREP_OPS.iter()).chain(PAIR_OPS.iter()).copied().collect()
}

/// Shapes kept alive by recipe (sub-recipes) and by host key (handles).
const CAPACITY: usize = 256;

pub struct Reply {
    pub result: Value,
    pub error: Option<String>,
}

impl Reply {
    pub fn ok(result: Value) -> Self {
        Self { result, error: None }
    }

    pub fn fail(code: &str, message: impl std::fmt::Display) -> Self {
        Self { result: Value::Null, error: Some(format!("{code}: {message}")) }
    }
}

enum HandleState {
    Built(Option<Rc<Shape>>),
    Unsupported(String),
}

pub struct Session {
    evaluator: Evaluator,
    handles: Lru<HandleState>,
}

/// The optional absolute deflections `{ linearDeflection, angularDeflection }` of a `tessellate` request (positive and finite); `None` when absent.
fn explicit_deflection(options: Option<&Value>) -> Result<Option<(f64, f64)>, String> {
    let Some(options) = options.filter(|value| !value.is_null()) else { return Ok(None) };
    let read = |key: &str| options.get(key).and_then(Value::as_f64).filter(|value| value.is_finite() && *value > 0.0);
    match (read("linearDeflection"), read("angularDeflection")) {
        (Some(linear), Some(angular)) => Ok(Some((linear, angular))),
        _ => Err("tessellate options need positive finite linearDeflection and angularDeflection".to_string()),
    }
}

fn base64_of<T: Copy, const N: usize>(values: &[T], bytes: impl Fn(T) -> [u8; N]) -> String {
    let raw: Vec<u8> = values.iter().flat_map(|value| bytes(*value)).collect();
    base64::engine::general_purpose::STANDARD.encode(raw)
}

fn bounds_json(values: &[f64]) -> Value {
    match values {
        [x0, y0, z0, x1, y1, z1] => json!({ "min": [x0, y0, z0], "max": [x1, y1, z1] }),
        _ => Value::Null,
    }
}

fn info() -> Value {
    let capabilities: Vec<&str> = [
        "analyze",
        "shapeBounds",
        "massProperties",
        "exportStep",
        "bsplineSections",
        "nurbsSurface",
        "faceSlab",
        "sheetSolid",
        "helixEdge",
        "pipeShell",
        "gtransform",
        "deform",
        // region.infinite (header slot 15 of the warp spec): a sidecar without it would build the clamped warp
        "deform-infinite",
        // flowCurve laws with a base curve (the extra station table after the target's)
        "deform-base-curve",
        // lattice laws with spline degrees and / or box axes (the trailer after the offsets)
        "deform-lattice-spline",
        // flowSurface laws with a base sheet table after the target's
        "deform-base-sheet",
        // output.preserveAnalytic: faces that stayed a plane / cylinder / cone / sphere are rebuilt analytic (the report has `analyticFaces`)
        "deform-analytic",
        "emboss",
        // a `boolean` node with `many`: one General Fuse / Cut of the tools (`booleanReport` says how it ran); request `deadlineMs` + `{"cancel": <id>}` stop a
        // boolean at its next progress poll with KRN_TIMEOUT
        "booleanMany",
        // tessellate takes a second argument { linearDeflection, angularDeflection }: a sidecar without it would answer the display mesh
        "tessellateOptions",
    ]
    .into_iter()
    .chain(QUERY_CAPABILITIES)
    .chain(exchange::capabilities())
    .chain(MESH_BREP_CAPABILITIES)
    .chain(PAIR_CAPABILITIES)
    .collect();
    json!({
        "occtVersion": occt_version(),
        "build": format!("llull-kernel@{}", env!("CARGO_PKG_VERSION")),
        "capabilities": capabilities,
        "ops": native_ops(),
        "recipeOps": RECIPE_OPS,
        "solidKinds": SOLID_KINDS,
    })
}

impl Default for Session {
    fn default() -> Self {
        Self::new()
    }
}

impl Session {
    pub fn new() -> Self {
        Self { evaluator: Evaluator::new(CAPACITY), handles: Lru::new(CAPACITY) }
    }

    /// Answers one request line; the reply always carries the request id (null when unreadable).
    pub fn handle_line(&mut self, line: &str) -> Value {
        let request: Value = match crate::request::parse_request(line) {
            Ok(value) => value,
            Err(error) => return reply_json(Value::Null, Reply::fail(BAD_REQUEST, format!("unreadable request: {error}"))),
        };
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let op = request.get("op").and_then(Value::as_str).unwrap_or("").to_string();
        let args = request.get("args").and_then(Value::as_array).cloned().unwrap_or_default();
        let deadline = request.get("deadlineMs").and_then(Value::as_f64).filter(|ms| ms.is_finite() && *ms > 0.0).unwrap_or(0.0);
        llull_kernel_occt::set_request_id(request.get("id").and_then(Value::as_i64).unwrap_or(0));
        llull_kernel_occt::set_deadline_ms(deadline);
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.dispatch(&op, &args)));
        llull_kernel_occt::clear_deadline();
        let reply = outcome.unwrap_or_else(|_| Reply::fail(PANIC, format!("{op} panicked")));
        reply_json(id, reply)
    }

    fn dispatch(&mut self, op: &str, args: &[Value]) -> Reply {
        let first = args.first().unwrap_or(&Value::Null);
        match op {
            "info" => Reply::ok(info()),
            "evaluate" => self.with_shape(first, |_| Ok(json!({ "key": first.get("key") }))),
            "tessellate" => {
                let explicit = match explicit_deflection(args.get(1)) {
                    Ok(found) => found,
                    Err(message) => return Reply::fail(BAD_REQUEST, message),
                };
                let shape = match self.resolve(first) {
                    Ok(Some(shape)) => shape,
                    Ok(None) => return Reply::ok(Value::Null),
                    Err(reply) => return reply,
                };
                let made = match explicit {
                    Some((linear, angular)) => match bounding_diagonal(&shape) {
                        Ok(diagonal) if diagonal / linear > MAX_DIAGONAL_PER_DEFLECTION => {
                            return Reply::fail(
                                TESSELLATION_BUDGET,
                                format!(
                                    "a linear deflection of {linear} on a shape of diagonal {diagonal} is over the budget (diagonal / deflection <= {MAX_DIAGONAL_PER_DEFLECTION}); use a deflection of at least {}",
                                    diagonal / MAX_DIAGONAL_PER_DEFLECTION
                                ),
                            )
                        }
                        Ok(_) => mesh_at(&shape, linear, angular),
                        Err(error) => Err(error),
                    },
                    None => display_mesh(&shape),
                };
                match made {
                    Ok(mesh) => Reply::ok(mesh.map_or(Value::Null, |mesh| {
                        json!({
                            "encoding": "base64-le",
                            "positions": base64_of(&mesh.positions, f64::to_le_bytes),
                            "indices": base64_of(&mesh.indices, u32::to_le_bytes),
                        })
                    })),
                    Err(error) => Reply::fail(OCC_FAILURE, error),
                }
            }
            "shapeBounds" => self.with_shape(first, |shape| Ok(shape_bounds(shape)?.map_or(Value::Null, |values| bounds_json(&values)))),
            "massProperties" => self.with_shape(first, |shape| {
                let mass = mass_properties(shape)?;
                let finite = [mass.volume, mass.area].iter().chain(&mass.centroid).chain(&mass.inertia).all(|value| value.is_finite());
                if !finite || mass.volume <= 0.0 {
                    return Ok(Value::Null);
                }
                let mut result = json!({
                    "volume": mass.volume,
                    "area": mass.area,
                    "centroid": mass.centroid,
                    "inertiaAtCentroid": mass.inertia,
                    "bounds": bounds_json(&mass.bounds),
                });
                if mass.rel_error.is_finite() && mass.rel_error >= 0.0 {
                    result["relError"] = json!(mass.rel_error);
                }
                if !mass.note.is_empty() {
                    result["note"] = json!(mass.note);
                }
                Ok(result)
            }),
            "analyze" => self.with_shape(first, |shape| {
                let report = analyze(shape)?;
                let lumps: Vec<Value> = report
                    .lumps
                    .chunks_exact(8)
                    .map(|lump| json!({ "volume": lump[0], "area": lump[1], "bounds": bounds_json(&lump[2..]) }))
                    .collect();
                let volume: f64 = report.lumps.chunks_exact(8).map(|lump| lump[0]).sum();
                Ok(json!({
                    "valid": report.valid,
                    "status": if report.valid { "valid" } else { "BRepCheck_Analyzer reports an invalid shape" },
                    "closed": report.valid && report.solids > 0 && report.free_faces == 0 && report.free_edges == 0,
                    "volume": volume,
                    "area": report.area,
                    "lumps": lumps,
                    "freeFaces": report.free_faces,
                }))
            }),
            "exportStep" => self.export_with(first, "exportStep", export_step),
            "blendReport" => self.blend_report(first),
            "deformReport" => self.deform_report(first),
            "booleanReport" => self.boolean_report(first),
            "checkPairs" => pairs::dispatch(self, args),
            other => exchange::dispatch(self, other, args)
                .or_else(|| meshbrep::dispatch(other, args))
                .or_else(|| queries::dispatch(self, other, args))
                .unwrap_or_else(|| Reply::fail(UNSUPPORTED, format!("op '{other}'"))),
        }
    }

    /// `blendReport`: the OCCT diagnostics of a `fillet` recipe handle `{ key, recipe }` (BLD M0); null for another recipe or a refused source.
    fn blend_report(&mut self, handle: &Value) -> Reply {
        let Some(recipe) = handle.get("recipe") else { return Reply::fail(BAD_REQUEST, "blendReport expects a { key, recipe } handle") };
        match self.evaluator.blend_report(recipe) {
            Ok(report) => Reply::ok(report),
            Err(EvalError::Unsupported(reason)) => Reply::fail(UNSUPPORTED, reason),
            Err(EvalError::Failure(error)) => Reply::fail(OCC_FAILURE, error),
        }
    }

    /// `deformReport`: how the `deform` recipe handle `{ key, recipe }` built or why it was refused (01 DEF M2); null for another recipe.
    fn deform_report(&mut self, handle: &Value) -> Reply {
        let Some(recipe) = handle.get("recipe") else { return Reply::fail(BAD_REQUEST, "deformReport expects a { key, recipe } handle") };
        match self.evaluator.deform_report(recipe) {
            Ok(report) => Reply::ok(report),
            Err(EvalError::Unsupported(reason)) => Reply::fail(UNSUPPORTED, reason),
            Err(EvalError::Failure(error)) => Reply::fail(OCC_FAILURE, error),
        }
    }

    /// `booleanReport`: how the multi-tool `boolean` handle `{ key, recipe }` ran (ASC M1a): `{ mode, tools, fallback?, code?, reason? }`; null for another node.
    fn boolean_report(&mut self, handle: &Value) -> Reply {
        let Some(recipe) = handle.get("recipe") else { return Reply::fail(BAD_REQUEST, "booleanReport expects a { key, recipe } handle") };
        match self.evaluator.boolean_report(recipe) {
            Ok(report) => Reply::ok(report),
            Err(EvalError::Unsupported(reason)) => Reply::fail(UNSUPPORTED, reason),
            Err(EvalError::Failure(error)) if error.starts_with(TIMEOUT) => timeout_reply(&error),
            Err(EvalError::Failure(error)) => Reply::fail(OCC_FAILURE, error),
        }
    }

    /// `exportStep`: the exchange text of the resolved handles, null when one is refused or the writer refuses.
    fn export_with(&mut self, handles: &Value, op: &str, write: fn(&[&Shape]) -> Result<Option<String>, String>) -> Reply {
        let Some(list) = handles.as_array() else { return Reply::fail(BAD_REQUEST, format!("{op} expects [handles]")) };
        let mut shapes = Vec::with_capacity(list.len());
        for handle in list {
            match self.resolve(handle) {
                Ok(Some(shape)) => shapes.push(shape),
                Ok(None) => return Reply::ok(Value::Null),
                Err(reply) => return reply,
            }
        }
        let borrowed: Vec<&Shape> = shapes.iter().map(Rc::as_ref).collect();
        match write(&borrowed) {
            Ok(text) => Reply::ok(text.map_or(Value::Null, Value::String)),
            Err(error) => Reply::fail(OCC_FAILURE, error),
        }
    }

    /// Keeps a document blob for `brep` leaves and forgets refused handles (one may have been "blob missing"); false on a hash mismatch.
    pub fn load_blob(&mut self, sha256: &str, text: &str) -> bool {
        let loaded = self.evaluator.load_blob(sha256, text);
        if loaded {
            self.handles.retain(|state| !matches!(state, HandleState::Built(None)));
        }
        loaded
    }

    /// Runs `query` on the handle's shape; a refused shape answers null, an OCCT throw `NATIVE_OCC_FAILURE`.
    pub fn with_shape(&mut self, handle: &Value, query: impl FnOnce(&Shape) -> Result<Value, String>) -> Reply {
        match self.resolve(handle) {
            Ok(Some(shape)) => match query(&shape) {
                Ok(result) => Reply::ok(result),
                Err(error) => Reply::fail(OCC_FAILURE, error),
            },
            Ok(None) => Reply::ok(Value::Null),
            Err(reply) => reply,
        }
    }

    pub fn resolve(&mut self, handle: &Value) -> Result<Option<Rc<Shape>>, Reply> {
        let Some(key) = handle.get("key").and_then(Value::as_str).map(str::to_string) else {
            return Err(Reply::fail(BAD_REQUEST, "a shape handle needs a string key"));
        };
        let Some(recipe) = handle.get("recipe") else {
            return match self.handles.get(&key) {
                None => Err(Reply::fail(NOT_CACHED, &key)),
                Some(HandleState::Unsupported(reason)) => Err(Reply::fail(UNSUPPORTED, reason)),
                Some(HandleState::Built(shape)) => Ok(shape.clone()),
            };
        };
        match self.evaluator.evaluate(recipe) {
            Ok(shape) => {
                self.handles.insert(key, HandleState::Built(shape.clone()));
                Ok(shape)
            }
            Err(EvalError::Unsupported(reason)) => {
                self.handles.insert(key, HandleState::Unsupported(reason.clone()));
                Err(Reply::fail(UNSUPPORTED, reason))
            }
            Err(EvalError::Failure(error)) if error.starts_with(TIMEOUT) => Err(timeout_reply(&error)),
            Err(EvalError::Failure(error)) => {
                self.handles.insert(key, HandleState::Built(None));
                Err(Reply::fail(OCC_FAILURE, error))
            }
        }
    }
}

/// `KRN_TIMEOUT stage=<s> fraction=<f>` (the facade's text) as the reply `KRN_TIMEOUT: stage=<s> fraction=<f>`.
pub(crate) fn timeout_reply(error: &str) -> Reply {
    Reply::fail(TIMEOUT, error.trim_start_matches(TIMEOUT).trim())
}

fn reply_json(id: Value, reply: Reply) -> Value {
    let mut out = json!({ "id": id, "result": reply.result });
    if let Some(error) = reply.error {
        out["error"] = Value::String(error);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn box_recipe(size: f64) -> Value {
        json!({ "op": "solid", "entity": { "id": "b", "kind": "box", "position": [0, 0, 0], "rotation": [0, 0, 0], "size": [size, size, size] } })
    }

    fn call(session: &mut Session, op: &str, args: Value) -> Value {
        session.handle_line(&json!({ "id": 7, "op": op, "args": args }).to_string())
    }

    fn sphere_recipe(radius: f64) -> Value {
        json!({ "op": "solid", "entity": { "id": "s", "kind": "sphere", "position": [0, 0, 0], "rotation": [0, 0, 0], "radius": radius } })
    }

    fn triangle_count(reply: &Value) -> usize {
        let indices = base64::engine::general_purpose::STANDARD.decode(reply["result"]["indices"].as_str().unwrap()).unwrap();
        indices.len() / 12
    }

    #[test]
    fn explicit_deflections_replace_the_size_scaled_display_deflection() {
        let mut session = Session::new();
        call(&mut session, "evaluate", json!([{ "key": "big", "recipe": sphere_recipe(1000.0) }]));
        let display = triangle_count(&call(&mut session, "tessellate", json!([{ "key": "big" }])));
        let fine = triangle_count(&call(
            &mut session,
            "tessellate",
            json!([{ "key": "big" }, { "linearDeflection": 0.1, "angularDeflection": 0.5 }]),
        ));
        assert!(fine > 20 * display, "display {display} triangles, explicit 0.1 mm {fine}");
        let again = triangle_count(&call(&mut session, "tessellate", json!([{ "key": "big" }])));
        assert_eq!(again, display, "an explicit request does not change the display mesh");
    }

    #[test]
    fn an_explicit_deflection_beyond_the_budget_is_refused_by_name() {
        let mut session = Session::new();
        call(&mut session, "evaluate", json!([{ "key": "big", "recipe": sphere_recipe(1000.0) }]));
        let refused = call(&mut session, "tessellate", json!([{ "key": "big" }, { "linearDeflection": 1e-4, "angularDeflection": 0.5 }]));
        assert!(refused["error"].as_str().unwrap().starts_with(TESSELLATION_BUDGET), "{refused}");
        assert_eq!(refused["result"], Value::Null);
        let allowed = call(&mut session, "tessellate", json!([{ "key": "big" }, { "linearDeflection": 5.0, "angularDeflection": 0.5 }]));
        assert!(allowed["error"].is_null(), "{allowed}");
    }
    #[test]
    fn bad_tessellation_options_are_refused() {
        let mut session = Session::new();
        call(&mut session, "evaluate", json!([{ "key": "k1", "recipe": box_recipe(2.0) }]));
        for options in [json!({}), json!({ "linearDeflection": 0.1 }), json!({ "linearDeflection": -1, "angularDeflection": 0.5 })] {
            let reply = call(&mut session, "tessellate", json!([{ "key": "k1" }, options]));
            assert!(reply["error"].as_str().unwrap().starts_with(BAD_REQUEST), "{reply}");
        }
        assert!(call(&mut session, "tessellate", json!([{ "key": "k1" }, null]))["error"].is_null());
    }
    #[test]
    fn evaluates_then_answers_key_only_handles() {
        let mut session = Session::new();
        let evaluated = call(&mut session, "evaluate", json!([{ "key": "k1", "recipe": box_recipe(2.0) }]));
        assert_eq!(evaluated, json!({ "id": 7, "result": { "key": "k1" } }));
        let mass = call(&mut session, "massProperties", json!([{ "key": "k1" }]));
        assert!((mass["result"]["volume"].as_f64().unwrap() - 8.0).abs() < 1e-9);
        let bounds = call(&mut session, "shapeBounds", json!([{ "key": "k1" }]));
        for k in 0..3 {
            assert!(
                (bounds["result"]["min"][k].as_f64().unwrap() + 1.0).abs() < 1e-6
                    && (bounds["result"]["max"][k].as_f64().unwrap() - 1.0).abs() < 1e-6,
                "{bounds}"
            );
        }
        assert!(native_ops().contains(&"shapeBounds"));
        let mesh = call(&mut session, "tessellate", json!([{ "key": "k1" }]));
        let indices = base64::engine::general_purpose::STANDARD.decode(mesh["result"]["indices"].as_str().unwrap()).unwrap();
        assert_eq!(indices.len(), 36 * 4);
    }

    #[test]
    fn a_forgotten_key_asks_for_the_recipe() {
        let mut session = Session::new();
        let reply = call(&mut session, "tessellate", json!([{ "key": "missing" }]));
        assert_eq!(reply["error"], json!("shape not cached: missing"));
        assert_eq!(reply["result"], Value::Null);
    }

    #[test]
    fn unsupported_ops_and_recipes_name_the_gap() {
        let mut session = Session::new();
        assert_eq!(call(&mut session, "frobnicate", json!([]))["error"], json!("NATIVE_UNSUPPORTED: op 'frobnicate'"));
        let feature = json!({ "op": "feature", "source": box_recipe(1.0) });
        let reply = call(&mut session, "evaluate", json!([{ "key": "f", "recipe": feature }]));
        assert_eq!(reply["error"], json!("NATIVE_UNSUPPORTED: recipe op 'feature'"));
        assert_eq!(call(&mut session, "tessellate", json!([{ "key": "f" }]))["error"], reply["error"]);
    }

    #[test]
    fn reports_bad_requests_and_info() {
        let mut session = Session::new();
        assert!(session.handle_line("not json")["error"].as_str().unwrap().starts_with(BAD_REQUEST));
        assert!(call(&mut session, "evaluate", json!([{}]))["error"].as_str().unwrap().starts_with(BAD_REQUEST));
        let described = call(&mut session, "info", json!([]));
        assert_eq!(described["result"]["occtVersion"], json!("7.9.2"));
        assert_eq!(described["result"]["ops"], json!(native_ops()));
        let capabilities = described["result"]["capabilities"].as_array().unwrap();
        for name in [
            "bsplineSections",
            "nurbsSurface",
            "faceSlab",
            "sheetSolid",
            "helixEdge",
            "pipeShell",
            "gtransform",
            "deform",
            "deform-infinite",
            "deform-base-curve",
            "deform-lattice-spline",
            "deform-base-sheet",
            "deform-analytic",
            "emboss",
            "tessellateOptions",
        ] {
            assert!(capabilities.contains(&json!(name)), "{name}");
        }
    }

    #[test]
    fn explains_a_fillet_with_blend_report() {
        let mut session = Session::new();
        let fillet = |size: f64| json!({ "op": "fillet", "source": box_recipe(4.0), "edges": [0], "size": size });
        let ok = call(&mut session, "blendReport", json!([{ "key": "a", "recipe": fillet(1.0) }]));
        assert_eq!(ok["result"]["stage"], json!("none"));
        let too_big = call(&mut session, "blendReport", json!([{ "key": "b", "recipe": fillet(9.0) }]));
        assert_eq!(too_big["result"]["stage"], json!("contours"));
        assert_eq!(too_big["result"]["contours"][0]["status"], json!("startsol_failure"));
        let other = call(&mut session, "blendReport", json!([{ "key": "c", "recipe": box_recipe(1.0) }]));
        assert_eq!(other["result"], Value::Null);
        assert!(call(&mut session, "blendReport", json!([{ "key": "c" }]))["error"].as_str().unwrap().starts_with(BAD_REQUEST));
        assert!(native_ops().contains(&"blendReport"));
    }

    #[test]
    fn warps_a_box_and_reports_how_it_built() {
        let mut session = Session::new();
        let twist = |tolerance: f64| {
            json!({
                "op": "deform", "source": box_recipe(4.0),
                "law": { "kind": "twist", "angleRad": 1.0 },
                "frame": { "origin": [0, 0, 0], "axis": [0, 0, 1], "reference": [1, 0, 0] },
                "region": { "start": -2, "end": 2, "falloff": "smooth", "beyond": "rigid" },
                "output": { "mode": "exact", "tolerance": tolerance, "preserveAnalytic": false },
            })
        };
        let built = call(&mut session, "deformReport", json!([{ "key": "a", "recipe": twist(0.001) }]));
        assert_eq!(built["result"]["ok"], json!(true));
        assert_eq!(built["result"]["faces"], json!(6));
        let refused = call(&mut session, "deformReport", json!([{ "key": "b", "recipe": twist(-1.0) }]));
        assert_eq!(refused["result"]["code"], json!("DEF_KERNEL_REFUSED"));
        let other = call(&mut session, "deformReport", json!([{ "key": "c", "recipe": box_recipe(1.0) }]));
        assert_eq!(other["result"], Value::Null);
        assert!(native_ops().contains(&"deformReport"));
    }

    #[test]
    fn analyzes_and_writes_step() {
        let mut session = Session::new();
        let report = call(&mut session, "analyze", json!([{ "key": "a", "recipe": box_recipe(1.0) }]));
        assert_eq!(report["result"]["closed"], json!(true));
        assert_eq!(report["result"]["lumps"].as_array().map(Vec::len), Some(1));
        let step = call(&mut session, "exportStep", json!([[{ "key": "a" }]]));
        assert!(step["result"].as_str().unwrap().starts_with("ISO-10303-21;"));
    }
    fn drilled_plate(many: bool) -> Value {
        let cylinder = |k: usize| json!({ "op": "solid", "entity": { "id": "c", "kind": "cylinder", "position": [4.0 * k as f64 + 2.0, 2.0, 0], "rotation": [0, 0, 0], "radius": 1, "height": 6 } });
        let union = |a: Value, b: Value| json!({ "op": "boolean", "boolean": "union", "a": a, "b": b });
        let tools = union(union(cylinder(0), cylinder(1)), union(cylinder(2), cylinder(3)));
        let mut node = json!({ "op": "boolean", "boolean": "subtract", "a": box_recipe(1.0), "b": tools });
        node["a"]["entity"]["size"] = json!([16, 4, 2]);
        node["a"]["entity"]["position"] = json!([8, 2, 0]);
        if many {
            node["many"] = json!(4);
        }
        node
    }

    #[test]
    fn a_multi_tool_boolean_reports_how_it_ran_and_matches_the_tree() {
        let mut session = Session::new();
        let tree = call(&mut session, "massProperties", json!([{ "key": "tree", "recipe": drilled_plate(false) }]));
        let many = call(&mut session, "massProperties", json!([{ "key": "many", "recipe": drilled_plate(true) }]));
        let (a, b) = (tree["result"]["volume"].as_f64().unwrap(), many["result"]["volume"].as_f64().unwrap());
        assert!((a - b).abs() < 1e-6 * a, "{a} vs {b}");
        let report = call(&mut session, "booleanReport", json!([{ "key": "many", "recipe": drilled_plate(true) }]));
        assert_eq!(report["result"]["mode"], "general-fuse", "{report}");
        assert!(native_ops().contains(&"booleanReport"));
    }

    #[test]
    fn a_deadline_answers_krn_timeout_and_the_session_answers_the_next_request() {
        let mut session = Session::new();
        let late = session.handle_line(
            &json!({ "id": 3, "op": "massProperties", "deadlineMs": 0.001, "args": [{ "key": "late", "recipe": drilled_plate(true) }] })
                .to_string(),
        );
        assert_eq!(late["id"], 3);
        assert!(late["error"].as_str().unwrap().starts_with("KRN_TIMEOUT: stage="), "{late}");
        assert_eq!(late["result"], Value::Null);
        // the refusal is not cached: the same handle builds on the next request, which has no deadline
        let next = call(&mut session, "massProperties", json!([{ "key": "late", "recipe": drilled_plate(true) }]));
        assert!(next["error"].is_null() && next["result"]["volume"].as_f64().unwrap() > 0.0, "{next}");
    }
}
