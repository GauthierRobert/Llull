//! The shells of a model in the time loop: their nodal masses and rotary inertias, angular velocities, and one step of every shell
//! (parallel per shell, assembled in shell order so the result is deterministic). Formulation: `shell.rs`.

use crate::model::Model;
use crate::shell::{masses, step, thickness_points, ShellState};
use rayon::prelude::*;

pub struct Shells {
    pub(crate) corners: Vec<[usize; 4]>,
    pub(crate) material: Vec<usize>,
    pub(crate) thickness: Vec<f64>,
    pub(crate) states: Vec<ShellState>,
    /// Rotary inertia per node (0 for nodes without a shell).
    pub inertia: Vec<f64>,
    /// Angular velocity at n−½, 3 per node.
    pub omega: Vec<f64>,
    /// Internal moments, 3 per node.
    pub moments: Vec<f64>,
    /// Translational mass and rotary inertia each corner of a shell carries.
    corner_mass: Vec<f64>,
    corner_inertia: Vec<f64>,
    /// Stress work of each shell so far (hourglass excluded).
    pub internal_work: Vec<f64>,
    points: usize,
}

/// One cycle of the shells: internal forces to add (3 per node), the work and the smallest stable step.
pub struct ShellCycle {
    pub forces: Vec<f64>,
    pub internal_work: f64,
    pub hourglass_work: f64,
    pub dt: f64,
}

fn corners_of(corners: &[usize; 4], x: &[f64]) -> [[f64; 3]; 4] {
    std::array::from_fn(|k| [x[3 * corners[k]], x[3 * corners[k] + 1], x[3 * corners[k] + 2]])
}

impl Shells {
    /// The shells of `model` (None without any); adds their translational masses to `masses` and returns their total mass too.
    pub fn new(model: &Model, x: &[f64], masses_by_node: &mut [f64]) -> Option<(Shells, f64)> {
        if model.shell4.is_empty() {
            return None;
        }
        let solids = model.hex_count() + model.tet_count();
        let nodes = model.node_count();
        let mut shells = Shells {
            corners: model.shell4.chunks_exact(4).map(|c| [c[0] as usize, c[1] as usize, c[2] as usize, c[3] as usize]).collect(),
            material: (0..model.shell4.len() / 4).map(|s| model.element_material[solids + s] as usize).collect(),
            thickness: model.shell_thickness.clone(),
            states: (0..model.shell4.len() / 4)
                .map(|s| ShellState::new(model.shell_points, model.initial_temperature_of(model.element_material[solids + s] as usize)))
                .collect(),
            inertia: vec![0.0; nodes],
            omega: vec![0.0; 3 * nodes],
            moments: vec![0.0; 3 * nodes],
            corner_mass: vec![],
            corner_inertia: vec![],
            internal_work: vec![0.0; model.shell4.len() / 4],
            points: model.shell_points,
        };
        let mut total = 0.0;
        for s in 0..shells.corners.len() {
            let density = model.materials[shells.material[s]].density;
            let (mass, inertia) = masses(&corners_of(&shells.corners[s], x), shells.thickness[s], density);
            for &node in &shells.corners[s] {
                masses_by_node[node] += mass;
                shells.inertia[node] += inertia;
            }
            shells.corner_mass.push(mass);
            shells.corner_inertia.push(inertia);
            total += 4.0 * mass;
        }
        Some((shells, total))
    }

    /// Smallest stable step of the shells at `x` (no deformation).
    pub fn initial_step(&self, model: &Model, x: &[f64]) -> f64 {
        let zero = [[0.0; 3]; 4];
        (0..self.corners.len())
            .map(|s| {
                let c = corners_of(&self.corners[s], x);
                step(&model.materials[self.material[s]], self.thickness[s], &self.states[s], &c, &c, &zero, &zero, 1e-30, None).dt
            })
            .fold(f64::INFINITY, f64::min)
    }

    /// Unit nodal normals of the mid-step shell surface: the sum of the adjacent shells' diagonal cross products (area weighted).
    fn nodal_normals(&self, x0: &[f64], x1: &[f64]) -> Vec<[f64; 3]> {
        let mut sum = vec![[0.0; 3]; x0.len() / 3];
        for corners in &self.corners {
            let p = corners.map(|n| std::array::from_fn::<f64, 3, _>(|i| 0.5 * (x0[3 * n + i] + x1[3 * n + i])));
            let d1: [f64; 3] = std::array::from_fn(|i| p[2][i] - p[0][i]);
            let d2: [f64; 3] = std::array::from_fn(|i| p[3][i] - p[1][i]);
            let n = [d1[1] * d2[2] - d1[2] * d2[1], d1[2] * d2[0] - d1[0] * d2[2], d1[0] * d2[1] - d1[1] * d2[0]];
            for &node in corners {
                for i in 0..3 {
                    sum[node][i] += n[i];
                }
            }
        }
        sum.into_iter()
            .map(|n| {
                let length = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
                if length > 0.0 {
                    n.map(|c| c / length)
                } else {
                    n
                }
            })
            .collect()
    }

    /// Updates the angular velocities to n+½ from the moments of the last cycle (central difference, lumped scalar inertia).
    pub fn kick(&mut self, dt_prev: f64, dt: f64, fixed_rotation: &[bool]) {
        for (k, omega) in self.omega.iter_mut().enumerate() {
            let inertia = self.inertia[k / 3];
            if inertia > 0.0 {
                *omega -= 0.5 * (dt_prev + dt) * self.moments[k] / inertia;
            }
            if fixed_rotation.get(k).copied().unwrap_or(false) {
                *omega = 0.0;
            }
        }
    }

    /// Rotational kinetic energy at the integer step between `previous` and the current angular velocities.
    pub fn kinetic(&self, previous: &[f64]) -> f64 {
        (0..self.omega.len()).map(|k| 0.5 * self.inertia[k / 3] * (0.5 * (previous[k] + self.omega[k])).powi(2)).sum()
    }

    /// One step of every shell from `x0` to `x1` with translational velocities `v` (n+½); stores the new moments.
    pub fn cycle(&mut self, model: &Model, x0: &[f64], x1: &[f64], v: &[f64], dt: f64) -> ShellCycle {
        let omega = &self.omega;
        let normals = model.shell_warping.then(|| self.nodal_normals(x0, x1));
        let steps: Vec<_> = (0..self.corners.len())
            .into_par_iter()
            .map(|s| {
                let corners = &self.corners[s];
                let at = |values: &[f64]| corners_of(corners, values);
                step(
                    &model.materials[self.material[s]],
                    self.thickness[s],
                    &self.states[s],
                    &at(x0),
                    &at(x1),
                    &at(v),
                    &at(omega),
                    dt,
                    normals.as_ref().map(|normals| corners.map(|node| normals[node])).as_ref(),
                )
            })
            .collect();
        let mut forces = vec![0.0; x0.len()];
        self.moments.iter_mut().for_each(|value| *value = 0.0);
        let (mut internal_work, mut hourglass_work, mut smallest) = (0.0, 0.0, f64::INFINITY);
        for (s, result) in steps.into_iter().enumerate() {
            for (k, &node) in self.corners[s].iter().enumerate() {
                for i in 0..3 {
                    forces[3 * node + i] += result.forces[k][i];
                    self.moments[3 * node + i] += result.moments[k][i];
                }
            }
            internal_work += result.internal_work;
            self.internal_work[s] += result.internal_work;
            hourglass_work += result.hourglass_work;
            smallest = smallest.min(result.dt);
            self.states[s] = result.state;
            if model.shell_thickness_change && result.thickness_ratio.is_finite() && result.thickness_ratio > 0.0 {
                // Nodal mass and rotary inertia (`max(t²/12, A/8)`) stay at their initial values: t is capped at 2 t0 so a thickened shell
                // never outgrows the inertia it was sized with.
                self.thickness[s] = (self.thickness[s] * result.thickness_ratio).min(2.0 * model.shell_thickness[s]);
            }
        }
        ShellCycle { forces, internal_work, hourglass_work, dt: smallest }
    }

    /// Per-shell fields `[von Mises, plastic strain, failed, temperature, centroid x, y, z]` (largest over the thickness points; failed
    /// when every point failed).
    pub fn fields(&self, x: &[f64]) -> Vec<f64> {
        let mut fields = Vec::with_capacity(crate::solver::FIELD_STRIDE * self.corners.len());
        for (s, corners) in self.corners.iter().enumerate() {
            let c = corners_of(corners, x);
            let centre: [f64; 3] = std::array::from_fn(|i| (c[0][i] + c[1][i] + c[2][i] + c[3][i]) / 4.0);
            let vm = self.states[s].points.iter().map(|p| crate::material::von_mises(&p.stress)).fold(0.0, f64::max);
            let eps = self.states[s].points.iter().map(|p| p.plastic_strain).fold(0.0, f64::max);
            let temperature = self.states[s].points.iter().map(|p| p.temperature).fold(f64::NEG_INFINITY, f64::max);
            let failed = if self.states[s].points.iter().all(|p| p.failed) { 1.0 } else { 0.0 };
            fields.extend_from_slice(&[vm, eps, failed, temperature, centre[0], centre[1], centre[2]]);
        }
        fields
    }

    /// Translational mass of shell `s` (four corners).
    pub fn mass_of(&self, s: usize) -> f64 {
        4.0 * self.corner_mass[s]
    }

    /// Kinetic energy of shell `s`: its corners' translations at `v` and rotations at `omega` (integer-step values, 3 per node).
    pub fn kinetic_of(&self, s: usize, v: &[f64], omega: &[f64]) -> f64 {
        self.corners[s]
            .iter()
            .map(|&node| {
                let square = |values: &[f64]| (0..3).map(|i| values[3 * node + i].powi(2)).sum::<f64>();
                0.5 * self.corner_mass[s] * square(v) + if omega.is_empty() { 0.0 } else { 0.5 * self.corner_inertia[s] * square(omega) }
            })
            .sum()
    }

    /// Linear momentum of shell `s` at the velocities `v`.
    pub fn momentum_of(&self, s: usize, v: &[f64]) -> [f64; 3] {
        std::array::from_fn(|i| self.corners[s].iter().map(|&node| self.corner_mass[s] * v[3 * node + i]).sum())
    }

    /// Von Mises of shell `s` at its two skins and its thickness points, bottom (`z = −t/2`) to top: `[skin, point 1 … point n, skin]`. A skin is the
    /// linear extrapolation of the two outermost points (the Gauss points of a 2-point rule sit at ±0.577 t/2, so a bending skin stress is
    /// otherwise under-reported by 42 %); with a single point both skins equal it. Elastic extrapolation: not capped at the flow stress.
    pub fn von_mises_profile(&self, s: usize) -> Vec<f64> {
        let points = &self.states[s].points;
        let at = thickness_points(self.points, self.thickness[s]);
        let at_points: Vec<f64> = points.iter().map(|p| crate::material::von_mises(&p.stress)).collect();
        let skin = |near: usize, next: usize, z: f64| {
            if points.len() < 2 {
                return at_points[near];
            }
            let (z0, z1) = (at[near].0, at[next].0);
            let t = (z - z0) / (z1 - z0);
            let stress: [f64; 6] = std::array::from_fn(|k| points[near].stress[k] + t * (points[next].stress[k] - points[near].stress[k]));
            crate::material::von_mises(&stress)
        };
        let (last, half) = (points.len() - 1, 0.5 * self.thickness[s]);
        let (bottom, top) = (skin(0, 1.min(last), -half), skin(last, last.saturating_sub(1), half));
        std::iter::once(bottom).chain(at_points).chain(std::iter::once(top)).collect()
    }

    /// Plastic strain of shell `s` at its thickness points, bottom to top.
    pub fn plastic_profile(&self, s: usize) -> Vec<f64> {
        self.states[s].points.iter().map(|p| p.plastic_strain).collect()
    }

    /// Membrane force `[N11, N22, N12] = Σ w σ` and moment `[M11, M22, M12] = −Σ w z σ` of shell `s` per unit width (element local axes).
    pub fn resultants(&self, s: usize) -> ([f64; 3], [f64; 3]) {
        let at = thickness_points(self.points, self.thickness[s]);
        let (mut n, mut m) = ([0.0; 3], [0.0; 3]);
        for (&(z, weight), point) in at.iter().zip(&self.states[s].points) {
            for (k, &component) in [0usize, 1, 3].iter().enumerate() {
                n[k] += weight * point.stress[component];
                m[k] -= weight * z * point.stress[component];
            }
        }
        (n, m)
    }

    /// `[von Mises, plastic strain, membrane resultant, bending moment]` of shell `s` at its current state: the largest von Mises over the
    /// thickness points AND the two skins (`von_mises_profile`), the largest plastic strain at the points, and the larger principal in-plane
    /// force and moment per unit width. A non-finite value in any point makes the result non-finite (never dropped by a max).
    pub fn extremes(&self, s: usize) -> [f64; 4] {
        let vm = self.von_mises_profile(s).into_iter().fold(0.0, max_keeping_nan);
        let eps = self.plastic_profile(s).into_iter().fold(0.0, max_keeping_nan);
        let (n, m) = self.resultants(s);
        let principal = |t: [f64; 3]| (0.5 * (t[0] + t[1])).abs() + (0.25 * (t[0] - t[1]).powi(2) + t[2] * t[2]).sqrt();
        [vm, eps, principal(n), principal(m)]
    }
}

/// `max` that keeps a NaN (`f64::max` returns the other operand).
fn max_keeping_nan(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}
