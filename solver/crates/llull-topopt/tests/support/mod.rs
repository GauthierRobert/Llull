//! Test support for the unstructured (mesh) tests: a structured tetrahedral mesh generator (6 Kuhn tetrahedra per hexahedron,
//! conforming, optionally promoted to C3D10), face loads and a job-folder writer. No mesher is needed.
#![allow(dead_code)]

use llull_topopt::simp::Objective;
use llull_topopt::unstructured::{ElementType, MeshLoadCase, MeshProblem, Role};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

/// Mid-side nodes of a tetrahedron as corner pairs (Abaqus / CalculiX order, nodes 5..10).
pub const MID_SIDE: [(usize, usize); 6] = [(0, 1), (1, 2), (2, 0), (0, 3), (1, 3), (2, 3)];

pub struct TetMesh {
    pub nodes: Vec<[f64; 3]>,
    /// 4 (C3D4) or 10 (C3D10) node indices per element.
    pub connectivity: Vec<u32>,
    pub kind: ElementType,
    pub cells: [usize; 3],
    pub size: [f64; 3],
}

fn det(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> f64 {
    a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

impl TetMesh {
    /// `nx × ny × nz` hexahedra of edge `size`, each split into 6 tetrahedra along the 000–111 diagonal. Hexahedron `v = i + nx (j + ny k)`
    /// owns the tetrahedra `6 v .. 6 v + 6`. Node `(i, j, k)` has index `i + (nx+1)(j + (ny+1) k)`.
    pub fn structured(cells: [usize; 3], size: [f64; 3]) -> TetMesh {
        let [nx, ny, nz] = cells;
        let node = |i: usize, j: usize, k: usize| (i + (nx + 1) * (j + (ny + 1) * k)) as u32;
        let mut nodes = Vec::new();
        for k in 0..=nz {
            for j in 0..=ny {
                for i in 0..=nx {
                    nodes.push([i as f64 * size[0], j as f64 * size[1], k as f64 * size[2]]);
                }
            }
        }
        let paths = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
        let mut connectivity = Vec::new();
        for k in 0..nz {
            for j in 0..ny {
                for i in 0..nx {
                    for path in paths {
                        let mut at = [i, j, k];
                        let mut tet = vec![node(at[0], at[1], at[2])];
                        for axis in path {
                            at[axis] += 1;
                            tet.push(node(at[0], at[1], at[2]));
                        }
                        let p = |n: u32| nodes[n as usize];
                        if det(sub(p(tet[1]), p(tet[0])), sub(p(tet[2]), p(tet[0])), sub(p(tet[3]), p(tet[0]))) < 0.0 {
                            tet.swap(1, 2);
                        }
                        connectivity.extend(tet);
                    }
                }
            }
        }
        TetMesh { nodes, connectivity, kind: ElementType::C3D4, cells, size }
    }

    pub fn elements(&self) -> usize {
        self.connectivity.len() / self.kind.nodes()
    }

    /// The mesh plus its mirror image about the plane `coordinate = at` of axis `axis` (C3D4 only; the nodes on the plane are shared, the
    /// mirrored tetrahedra are re-oriented). The result is mirror-symmetric about that plane when `at` is the max of the input mesh.
    pub fn mirrored(&self, axis: usize, at: f64) -> TetMesh {
        assert_eq!(self.kind, ElementType::C3D4);
        let mut nodes = self.nodes.clone();
        let mut image: Vec<u32> = Vec::with_capacity(self.nodes.len());
        for (n, p) in self.nodes.iter().enumerate() {
            if (p[axis] - at).abs() < 1e-12 {
                image.push(n as u32);
            } else {
                let mut q = *p;
                q[axis] = 2.0 * at - p[axis];
                image.push(nodes.len() as u32);
                nodes.push(q);
            }
        }
        let mut connectivity = self.connectivity.clone();
        for tet in self.connectivity.chunks(4) {
            let mut mirror: Vec<u32> = tet.iter().map(|&n| image[n as usize]).collect();
            mirror.swap(1, 2);
            connectivity.extend(mirror);
        }
        TetMesh { nodes, connectivity, kind: ElementType::C3D4, cells: self.cells, size: self.size }
    }

    pub fn node(&self, i: usize, j: usize, k: usize) -> usize {
        i + (self.cells[0] + 1) * (j + (self.cells[1] + 1) * k)
    }

    /// Adds the mid-side nodes at the edge midpoints (straight edges) and turns the elements into C3D10.
    pub fn into_c3d10(mut self) -> TetMesh {
        assert_eq!(self.kind, ElementType::C3D4);
        let mut edges: BTreeMap<(u32, u32), u32> = BTreeMap::new();
        let mut connectivity = Vec::new();
        for tet in self.connectivity.chunks(4) {
            connectivity.extend_from_slice(tet);
            for (a, b) in MID_SIDE {
                let key = (tet[a].min(tet[b]), tet[a].max(tet[b]));
                let next = self.nodes.len() as u32;
                let id = *edges.entry(key).or_insert(next);
                if id == next {
                    let (p, q) = (self.nodes[key.0 as usize], self.nodes[key.1 as usize]);
                    self.nodes.push([0, 1, 2].map(|k| 0.5 * (p[k] + q[k])));
                }
                connectivity.push(id);
            }
        }
        self.connectivity = connectivity;
        self.kind = ElementType::C3D10;
        self
    }

    /// Consistent nodal forces of a uniform traction `total` (a 3-vector) over the boundary faces whose corners all satisfy `on`:
    /// 1/3 of the face area per corner for C3D4; 0 at corners and 1/3 at mid-side nodes for C3D10.
    pub fn face_load(&self, on: impl Fn([f64; 3]) -> bool, total: [f64; 3]) -> Vec<f64> {
        let npe = self.kind.nodes();
        let mut faces: Vec<([usize; 3], Option<[usize; 3]>, f64)> = Vec::new();
        for tet in self.connectivity.chunks(npe) {
            for (corners, mids) in [([0, 1, 2], [4, 5, 6]), ([0, 1, 3], [4, 8, 7]), ([1, 2, 3], [5, 9, 8]), ([0, 2, 3], [6, 9, 7])] {
                let ids = corners.map(|c| tet[c] as usize);
                if ids.iter().all(|&n| on(self.nodes[n])) {
                    let (p, q, r) = (self.nodes[ids[0]], self.nodes[ids[1]], self.nodes[ids[2]]);
                    let (u, v) = (sub(q, p), sub(r, p));
                    let cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
                    let area = 0.5 * (cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2]).sqrt();
                    let mid = (npe == 10).then(|| mids.map(|m| tet[m] as usize));
                    faces.push((ids, mid, area));
                }
            }
        }
        let area: f64 = faces.iter().map(|f| f.2).sum();
        let mut forces = vec![0.0; 3 * self.nodes.len()];
        for (ids, mids, a) in faces {
            let share = a / area / 3.0;
            for n in mids.unwrap_or(ids) {
                for c in 0..3 {
                    forces[3 * n + c] += share * total[c];
                }
            }
        }
        forces
    }

    /// DOFs of every node satisfying `on`, components `0..3` selected by `components`.
    pub fn fixed_where(&self, on: impl Fn([f64; 3]) -> bool, components: [bool; 3]) -> Vec<bool> {
        let mut fixed = vec![false; 3 * self.nodes.len()];
        for (n, &p) in self.nodes.iter().enumerate() {
            if on(p) {
                for c in 0..3 {
                    fixed[3 * n + c] = components[c];
                }
            }
        }
        fixed
    }

    pub fn centroids(&self) -> Vec<[f64; 3]> {
        let npe = self.kind.nodes();
        self.connectivity
            .chunks(npe)
            .map(|t| [0, 1, 2].map(|k| t[..4].iter().map(|&n| self.nodes[n as usize][k]).sum::<f64>() / 4.0))
            .collect()
    }
}

/// A fresh job folder.
pub fn folder(name: &str) -> PathBuf {
    static COUNTER: AtomicUsize = AtomicUsize::new(0);
    let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("llull-topopt-mesh-{name}-{}-{unique}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Writes `nodes.f64`, `elements.u32` and `design_mask.u8` of `mesh` into `dir`.
pub fn write_mesh(dir: &Path, mesh: &TetMesh, mask: &[u8]) {
    let nodes: Vec<u8> = mesh.nodes.iter().flatten().flat_map(|v| v.to_le_bytes()).collect();
    let elements: Vec<u8> = mesh.connectivity.iter().flat_map(|v| v.to_le_bytes()).collect();
    std::fs::write(dir.join("nodes.f64"), nodes).unwrap();
    std::fs::write(dir.join("elements.u32"), elements).unwrap();
    std::fs::write(dir.join("design_mask.u8"), mask).unwrap();
}

pub const NU: f64 = 0.3;

/// A cantilever of `cells` elements of edge `h`: clamped at x = 0, a unit downward uniform traction on the free face (consistent nodal forces,
/// so the compliance converges under refinement, unlike a point or line load).
pub fn face_cantilever(cells: [usize; 3], h: f64, kind: ElementType, volume_fraction: f64) -> MeshProblem {
    sized_cantilever(cells, [h; 3], kind, volume_fraction)
}

/// [`face_cantilever`] with a different edge length per axis.
pub fn sized_cantilever(cells: [usize; 3], size: [f64; 3], kind: ElementType, volume_fraction: f64) -> MeshProblem {
    let mut mesh = TetMesh::structured(cells, size);
    if kind == ElementType::C3D10 {
        mesh = mesh.into_c3d10();
    }
    let length = cells[0] as f64 * size[0];
    MeshProblem {
        nodes: mesh.nodes.clone(),
        connectivity: mesh.connectivity.clone(),
        element_type: kind,
        roles: vec![Role::Design; mesh.elements()],
        fixed: mesh.fixed_where(|p| p[0] < 1e-9, [true; 3]),
        load_cases: vec![MeshLoadCase {
            name: "tip".into(),
            weight: 1.0,
            forces: mesh.face_load(|p| (p[0] - length).abs() < 1e-9, [0.0, -1.0, 0.0]),
            gravity: None,
        }],
        e0: 1.0,
        nu: NU,
        density: 0.0,
        volume_fraction,
        objective: Objective::MinCompliance,
    }
}

/// A clamped (x = 0) C3D4 cantilever problem on any C3D4 mesh: `traction` over the free face (x = max), all elements design.
pub fn clamped_problem(mesh: &TetMesh, traction: [f64; 3], volume_fraction: f64) -> MeshProblem {
    let length = mesh.nodes.iter().fold(0.0_f64, |m, p| m.max(p[0]));
    MeshProblem {
        nodes: mesh.nodes.clone(),
        connectivity: mesh.connectivity.clone(),
        element_type: mesh.kind,
        roles: vec![Role::Design; mesh.elements()],
        fixed: mesh.fixed_where(|p| p[0] < 1e-9, [true; 3]),
        load_cases: vec![MeshLoadCase {
            name: "tip".into(),
            weight: 1.0,
            forces: mesh.face_load(|p| (p[0] - length).abs() < 1e-9, traction),
            gravity: None,
        }],
        e0: 1.0,
        nu: NU,
        density: 0.0,
        volume_fraction,
        objective: Objective::MinCompliance,
    }
}

/// Writes the mesh files of `problem` into `dir` and returns its `job.json` (fixed DOFs and loads inline) with `settings`.
pub fn write_job(dir: &Path, problem: &MeshProblem, settings: Value) -> Value {
    let nodes: Vec<u8> = problem.nodes.iter().flatten().flat_map(|v| v.to_le_bytes()).collect();
    let elements: Vec<u8> = problem.connectivity.iter().flat_map(|v| v.to_le_bytes()).collect();
    let mask: Vec<u8> = problem
        .roles
        .iter()
        .map(|r| match r {
            Role::FixedSolid => 0,
            Role::Design => 1,
            Role::KeepIn => 2,
            Role::KeepOut => 3,
        })
        .collect();
    std::fs::write(dir.join("nodes.f64"), nodes).unwrap();
    std::fs::write(dir.join("elements.u32"), elements).unwrap();
    std::fs::write(dir.join("design_mask.u8"), mask).unwrap();
    let fixed: Vec<usize> = (0..problem.fixed.len()).filter(|&d| problem.fixed[d]).collect();
    let cases: Vec<Value> = problem
        .load_cases
        .iter()
        .map(|c| {
            let loads: Vec<Value> =
                (0..c.forces.len()).filter(|&d| c.forces[d] != 0.0).map(|d| json!({ "dof": d, "value": c.forces[d] })).collect();
            json!({ "name": c.name, "weight": c.weight, "loads": loads })
        })
        .collect();
    json!({
        "version": 1, "discretization": "mesh",
        "mesh": { "nodes": "nodes.f64", "elements": "elements.u32", "elementType": problem.element_type.name(), "designMask": "design_mask.u8" },
        "material": { "e0": problem.e0, "nu": problem.nu }, "volumeFraction": problem.volume_fraction,
        "fixed": fixed, "loadCases": cases, "settings": settings
    })
}

fn run_job(
    dir: &Path,
    problem: &MeshProblem,
    top: &Value,
    settings: Value,
) -> Result<Vec<llull_protocol::Output>, llull_topopt::simp::TopError> {
    let mut json = write_job(dir, problem, settings);
    json.as_object_mut().unwrap().extend(top.as_object().unwrap().clone());
    std::fs::write(dir.join("job.json"), json.to_string()).unwrap();
    llull_topopt::job::run(dir, &mut Vec::new())
}

fn result_of(dir: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(dir.join("result.json")).unwrap()).unwrap()
}

fn files_of(dir: &Path, names: &[&str]) -> Vec<Vec<u8>> {
    names.iter().map(|n| std::fs::read(dir.join(n)).unwrap()).collect()
}

/// Runs `settings` whole, then as `legs` one-iteration `deadlineS: 0` checkpoints chained through their files plus a final resume: the outputs
/// agree byte for byte (the AMG hierarchy bookkeeping travels in `state.json`).
pub fn checkpoint_equals_whole(name: &str, problem: &MeshProblem, top: Value, settings: Value, total: usize, legs: usize) {
    let kind = problem.element_type;
    let mut whole = settings.clone();
    whole["maxIterations"] = json!(total);
    let full = folder(&format!("{name}-full"));
    run_job(&full, problem, &top, whole.clone()).unwrap();
    let part = folder(&format!("{name}-part"));
    let mut first = whole;
    first["deadlineS"] = json!(0);
    run_job(&part, problem, &top, first).unwrap();
    for leg in 1..=legs {
        let checkpoint = result_of(&part);
        assert_eq!(checkpoint["status"], "checkpoint", "{checkpoint}");
        assert_eq!(checkpoint["iterations"], 1);
        assert!(checkpoint["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "TOP_DEADLINE"), "{checkpoint}");
        for (from, to) in [("design.f64", "start.f64"), ("displacements.f64", "start_u.f64"), ("state.json", "start_state.json")] {
            std::fs::copy(part.join(from), part.join(to)).unwrap();
        }
        if part.join("mma.f64").exists() {
            std::fs::copy(part.join("mma.f64"), part.join("start_mma.f64")).unwrap();
        }
        let last = leg == legs;
        let mut rest = settings.clone();
        rest["maxIterations"] = json!(total - leg);
        rest["startIteration"] = json!(leg);
        if !last {
            rest["deadlineS"] = json!(0);
        }
        let mut resumed = write_job(&part, problem, rest);
        resumed.as_object_mut().unwrap().extend(top.as_object().unwrap().clone());
        resumed["startDesign"] = json!("start.f64");
        resumed["startDisplacements"] = json!("start_u.f64");
        resumed["startState"] = json!("start_state.json");
        std::fs::write(part.join("job.json"), resumed.to_string()).unwrap();
        llull_topopt::job::run(&part, &mut Vec::new()).unwrap_or_else(|e| panic!("{}: {}", e.code, e.message));
    }
    assert_eq!(result_of(&part)["iterations"], total - legs);
    let names = ["x.f32", "xPhys.f32", "design.f64", "displacements.f64"];
    assert_eq!(files_of(&full, &names), files_of(&part, &names), "{name}");
    let state = |dir: &Path| -> Value { serde_json::from_slice(&std::fs::read(dir.join("state.json")).unwrap()).unwrap() };
    assert_eq!(state(&full)["iteration"], total);
    assert_eq!(state(&part)["iteration"], total);
    assert_eq!(state(&full)["projectionLevel"], state(&part)["projectionLevel"]);
    if kind == ElementType::C3D10 {
        assert!(state(&full)["amg"]["buildScales"].is_array(), "the checkpoint keeps the scales of the last full build");
    }
    for d in [full, part] {
        let _ = std::fs::remove_dir_all(d);
    }
}
