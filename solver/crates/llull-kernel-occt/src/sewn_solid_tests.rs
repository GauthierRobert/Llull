//! `make_sewn_solid` on meshes holding several shells: disjoint bodies become separate solids, a shell inside another is a void of it,
//! and inward-wound triangles still enclose a positive volume.
use crate::{analyze, make_sewn_solid, mass_properties, Shape};

type Point = [f64; 3];

#[derive(Default)]
struct Mesh {
    positions: Vec<f64>,
    indices: Vec<u32>,
}

impl Mesh {
    fn triangle(&mut self, corners: [Point; 3]) {
        let base = (self.positions.len() / 3) as u32;
        for corner in corners {
            self.positions.extend(corner);
        }
        self.indices.extend([base, base + 1, base + 2]);
    }

    /// Two triangles; counter-clockwise seen from the side the quad faces.
    fn quad(&mut self, [a, b, c, d]: [Point; 4]) {
        self.triangle([a, b, c]);
        self.triangle([a, c, d]);
    }

    /// Axis-aligned box, faces wound outward.
    fn cube(&mut self, min: Point, max: Point) {
        let p = |x: usize, y: usize, z: usize| [[min[0], max[0]][x], [min[1], max[1]][y], [min[2], max[2]][z]];
        self.quad([p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)]);
        self.quad([p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)]);
        self.quad([p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)]);
        self.quad([p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)]);
        self.quad([p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)]);
        self.quad([p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]);
    }

    /// Square tube along +Z at `x`: outer side `side`, wall `wall`, height `height` (one closed shell of genus 1), wound outward.
    fn tube(&mut self, x: f64, side: f64, wall: f64, height: f64) {
        self.tube_at(x, 0.0, side, wall, height);
    }

    /// The same tube with its bottom at `bottom`.
    fn tube_at(&mut self, x: f64, bottom: f64, side: f64, wall: f64, height: f64) {
        let ring =
            |inset: f64| [[x + inset, inset], [x + side - inset, inset], [x + side - inset, side - inset], [x + inset, side - inset]];
        let (outer, inner) = (ring(0.0), ring(wall));
        let at = |point: [f64; 2], z: f64| [point[0], point[1], bottom + z];
        for i in 0..4 {
            let j = (i + 1) % 4;
            self.quad([at(outer[i], height), at(outer[j], height), at(inner[j], height), at(inner[i], height)]);
            self.quad([at(outer[j], 0.0), at(outer[i], 0.0), at(inner[i], 0.0), at(inner[j], 0.0)]);
            self.quad([at(outer[i], 0.0), at(outer[j], 0.0), at(outer[j], height), at(outer[i], height)]);
            self.quad([at(inner[j], 0.0), at(inner[i], 0.0), at(inner[i], height), at(inner[j], height)]);
        }
    }

    fn reversed(mut self) -> Self {
        for triangle in self.indices.chunks_mut(3) {
            triangle.swap(1, 2);
        }
        self
    }

    fn sewn(&self) -> Shape {
        make_sewn_solid(&self.positions, &self.indices).unwrap().unwrap()
    }
}

fn assert_body(shape: &Shape, solids: i32, volume: f64) {
    let analysis = analyze(shape).unwrap();
    assert!(analysis.valid, "BRepCheck fails");
    assert_eq!(analysis.solids, solids);
    let measured = mass_properties(shape).unwrap().volume;
    assert!((measured - volume).abs() < 1e-6 * volume, "volume {measured}, expected {volume}");
}

#[test]
fn disjoint_tubes_in_one_mesh_are_separate_valid_solids() {
    let mut mesh = Mesh::default();
    mesh.tube(0.0, 10.0, 2.0, 20.0);
    mesh.tube(30.0, 10.0, 2.0, 20.0);
    // each tube: (10^2 - 6^2) * 20
    assert_body(&mesh.sewn(), 2, 2.0 * 1280.0);
}

#[test]
fn a_hollow_box_is_one_solid_with_its_void() {
    let mut mesh = Mesh::default();
    mesh.cube([0.0; 3], [10.0; 3]);
    mesh.cube([3.0; 3], [7.0; 3]);
    assert_body(&mesh.sewn(), 1, 1000.0 - 64.0);
    // a body floating in the cavity is a solid of its own (nesting depth 2)
    mesh.cube([4.0; 3], [6.0; 3]);
    assert_body(&mesh.sewn(), 2, 1000.0 - 64.0 + 8.0);
}

#[test]
fn inward_wound_triangles_enclose_a_positive_volume() {
    let mut mesh = Mesh::default();
    mesh.cube([0.0; 3], [10.0; 3]);
    assert_body(&mesh.reversed().sewn(), 1, 1000.0);
    let mut tubes = Mesh::default();
    tubes.tube(0.0, 10.0, 2.0, 20.0);
    tubes.tube(30.0, 10.0, 2.0, 20.0);
    assert_body(&tubes.reversed().sewn(), 2, 2560.0);
}

#[test]
fn overlapping_bodies_that_share_no_vertex_are_not_sewn_together() {
    // two posts at the same place, the second one sliding 5 up into the first: their vertical edges overlap along 15 mm
    let mut mesh = Mesh::default();
    mesh.tube_at(0.0, 0.0, 10.0, 2.0, 20.0);
    mesh.tube_at(0.0, 5.0, 10.0, 2.0, 20.0);
    assert_body(&mesh.sewn(), 2, 2.0 * 1280.0);
}
