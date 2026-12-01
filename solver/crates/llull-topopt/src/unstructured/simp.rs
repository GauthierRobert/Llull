//! The SIMP loop over a [`Discretization`] (unstructured counterpart of `simp::optimise`; same algorithm, same checkpoint contract).
//!
//! Per iteration: `s_e = Emin + xPhys_e^p (E0 − Emin)` → analysis (one PCG solve per load case, warm-started) → `dc_e = −p (E0 −
//! Emin) xPhys_e^(p−1) Σ_lc w_lc u_eᵀ Ke u_e` on the free elements, `dv_e = v_e` → projection slope → filter chain → OC or MMA → `change
//! = max|x_new − x|`. The volume is volume weighted: `V = Σ v_e xPhys_e / Σ v_e` over the design domain (UNSTRUCTURED_SPEC D7), the OC
//! bisection and the MMA rows use `Σ v_e xPhys_e ≤ volumeFraction · Σ v_e`. Stops at `changeTol` on the final projection β, at
//! `maxIterations`, or at the wall-clock deadline (a checkpoint a resumed run continues bit for bit). Extrusion columns and symmetry orbits are design groups ([`super::groups`], `Discretization::groups`); no displacement rows on a mesh. A load case
//! with gravity adds `2 u_eᵀ f_e` to `dc_e` (the design-dependent body force of [`super::gravity`]).

use super::groups::{DesignGroups, GroupedFilter};
use crate::discretization::{Discretization, FieldFilter};
use crate::filter::FilterKind;
use crate::mma::{Bounds, Mma};
use crate::oc::{self, Design, Limits};
use crate::simp::{
    collapse_backtrack, Constraint, Engine, HistoryRow, Objective, Optimizer, Outcome, Settings, Start, Status, TopError,
    CONSTRAINT_TOLERANCE,
};
use crate::solver::BACKTRACK_PREFIX;
use llull_gpu::reduce::{max_abs, sum};
use std::time::Instant;

/// Checks the loop settings that apply to a mesh (the job reader reports these as `NATIVE_JOB_INPUT`).
pub fn validate(settings: &Settings, e0: f64, nu: f64, volume_fraction: f64, objective: Objective) -> Result<(), String> {
    let positive = [e0, settings.move_limit, settings.oc_tolerance, settings.pcg_tolerance, settings.radius];
    if positive.iter().any(|v| !(v.is_finite() && *v > 0.0)) {
        return Err("E0, filter radius, move, OC and PCG tolerances must be positive".to_string());
    }
    if !(volume_fraction > 0.0 && volume_fraction < 1.0) {
        return Err("volumeFraction must lie in (0, 1)".to_string());
    }
    if !(nu > -1.0 && nu < 0.5)
        || settings.penal.is_nan()
        || settings.penal < 1.0
        || !(settings.emin_ratio > 0.0 && settings.emin_ratio < 1.0)
    {
        return Err("nu out of range, penal < 1, or eminRatio not in (0, 1)".to_string());
    }
    if settings.change_tol.is_nan() || settings.change_tol < 0.0 || settings.max_iterations == 0 || settings.pcg_max_iterations == 0 {
        return Err("changeTol < 0 or a zero iteration cap".to_string());
    }
    if let Objective::MinVolume { max_compliance } = objective {
        if !(max_compliance.is_finite() && max_compliance > 0.0) {
            return Err("objective minVolume needs maxCompliance > 0".to_string());
        }
        if settings.optimizer != Optimizer::Mma {
            return Err("objective minVolume needs optimizer mma (OC handles the volume constraint only)".to_string());
        }
    }
    if let Some(projection) = settings.projection {
        if settings.filter != FilterKind::Density {
            return Err("projection needs the density filter".to_string());
        }
        if !(projection.beta_start > 0.0 && projection.beta >= projection.beta_start && projection.beta.is_finite())
            || !(projection.eta > 0.0 && projection.eta < 1.0)
            || projection.beta_every == 0
        {
            return Err("projection needs 0 < betaStart ≤ beta, eta in (0, 1) and betaEvery ≥ 1".to_string());
        }
    }
    if settings.extrusion.is_some() {
        return Err(
            "Settings.extrusion is the voxel column axis; mesh extrusion goes through MeshDiscretization::with_manufacturing".to_string()
        );
    }
    if settings.deadline_s.is_some_and(|d| !(d.is_finite() && d >= 0.0)) {
        return Err("deadlineS must be a finite number ≥ 0".to_string());
    }
    Ok(())
}

fn seen<'a>(filter: &'a dyn FieldFilter, groups: &'a Option<DesignGroups>, weights: &'a [f64]) -> GroupedFilter<'a> {
    GroupedFilter::new(filter, groups.as_ref(), weights)
}

fn product(a: &[f64], b: &[f64]) -> Vec<f64> {
    a.iter().zip(b).map(|(a, b)| a * b).collect()
}

/// Runs the loop on `disc` from `start`. `objective` and `volume_fraction` come from the problem, `e0` is the solid modulus.
#[allow(clippy::too_many_lines)]
pub fn optimise<D: Discretization>(
    disc: &mut D,
    settings: &Settings,
    (e0, volume_fraction, objective): (f64, f64, Objective),
    start: Start<'_>,
    progress: &mut dyn FnMut(&HistoryRow),
) -> Result<Outcome, TopError> {
    let n = disc.elements();
    let design: Vec<Design> = disc.design().to_vec();
    let weights: Vec<f64> = disc.weights().to_vec();
    let total = sum(&weights);
    let target = volume_fraction * total;
    let emin = settings.emin_ratio * e0;
    let free_elements: Vec<usize> = (0..n).filter(|&e| design[e] == Design::Free).collect();
    if free_elements.is_empty() {
        return Err(TopError {
            code: "NATIVE_JOB_INPUT",
            message: "no design element: every element is fixed, keep-in or keep-out".to_string(),
        });
    }
    // symmetry orbits / extrusion columns: one variable (its first member) drives every member
    let groups: Option<DesignGroups> = disc.groups().cloned();
    let free: Vec<usize> = match &groups {
        Some(groups) => groups.representatives(&free_elements),
        None => free_elements,
    };
    let pin = |values: Vec<f64>| -> Vec<f64> {
        values.into_iter().zip(&design).map(|(v, d)| if let Design::Pinned(p) = d { *p } else { v }).collect()
    };
    let physical = |filter: &dyn FieldFilter, x: &[f64], beta: Option<f64>| -> Vec<f64> {
        let x = pin(x.to_vec());
        match settings.filter {
            FilterKind::Sensitivity => x,
            FilterKind::Density => {
                let tilde = filter.density(&x);
                match (settings.projection, beta) {
                    (Some(projection), Some(beta)) => pin(projection.apply(beta, &tilde)),
                    _ => pin(tilde),
                }
            }
        }
    };
    let scales = |x_phys: &[f64]| -> Vec<f64> { x_phys.iter().map(|&xp| emin + xp.powf(settings.penal) * (e0 - emin)).collect() };
    let initial = start.state.cloned().unwrap_or_default();
    let mut level = initial.projection_level;
    let beta_of = |level: u32| settings.projection.map(|p| p.beta_at(level));
    let mut beta = beta_of(level);
    let mut x: Vec<f64> = match start.design {
        Some(values) => pin(values.iter().map(|v| v.clamp(0.0, 1.0)).collect()),
        None => pin(vec![volume_fraction; n]),
    };
    if let Some(groups) = &groups {
        groups.consolidate(&mut x, &weights);
    }
    let mut x_phys = if start.design.is_some() || settings.projection.is_some() {
        physical(&seen(disc.filter(), &groups, &weights), &x, beta)
    } else {
        x.clone()
    };
    let rows = 1;
    let mut mma = match settings.optimizer {
        Optimizer::Oc => None,
        Optimizer::Mma => Some(match &initial.mma {
            Some((values, iteration)) => {
                Mma::restore(free.len(), rows, values, *iteration, initial.backtracks).ok_or_else(|| TopError {
                    code: "NATIVE_JOB_INPUT",
                    message: format!("mma.f64 length {} does not match {} free variables", values.len(), free.len()),
                })?
            }
            None => Mma::new(free.len(), rows),
        }),
    };
    let limits = Limits { move_limit: settings.move_limit, tolerance: settings.oc_tolerance, target };
    let mut objective_scale = initial.objective_scale;
    let mut backtracks = initial.backtracks;
    let (mut run_backtracks, mut first_backtrack) = (0usize, 0usize);
    let mut accepted_compliance = initial.accepted_compliance;
    let started = Instant::now();
    let mut history = Vec::new();
    let mut iterations = 0;
    let status = loop {
        if iterations >= settings.max_iterations {
            break Status::MaxIterations;
        }
        iterations += 1;
        let analysis = disc.analyse(&scales(&x_phys), &x_phys)?;
        let compliance = analysis.compliance;
        if let (Some(mma), Objective::MinVolume { max_compliance }) = (&mut mma, objective) {
            objective_scale.get_or_insert(compliance);
            let before = x.clone();
            if collapse_backtrack(mma, &free, &mut x, compliance, accepted_compliance, max_compliance) {
                if let Some(groups) = &groups {
                    groups.broadcast(&mut x);
                }
                if run_backtracks == 0 {
                    first_backtrack = settings.start_iteration + iterations;
                }
                (backtracks, run_backtracks) = (backtracks + 1, run_backtracks + 1);
                let change = max_abs(&x.iter().zip(&before).map(|(a, b)| a - b).collect::<Vec<f64>>());
                x_phys = physical(&seen(disc.filter(), &groups, &weights), &x, beta);
                let row = HistoryRow { it: iterations, compliance, volume: sum(&product(&weights, &x_phys)) / total, change };
                progress(&row);
                history.push(row);
                continue;
            }
            accepted_compliance = Some(compliance);
        }
        let factor = -settings.penal * (e0 - emin);
        let has_gravity = !analysis.gravity.is_empty();
        let mut dc: Vec<f64> = (0..n)
            .map(|e| {
                if design[e] != Design::Free {
                    return 0.0;
                }
                let stiffness = factor * x_phys[e].powf(settings.penal - 1.0) * analysis.energy[e];
                if has_gravity {
                    stiffness + 2.0 * analysis.gravity[e]
                } else {
                    stiffness
                }
            })
            .collect();
        let mut dv: Vec<f64> = (0..n).map(|e| if design[e] == Design::Free { weights[e] } else { 0.0 }).collect();
        let filter = seen(disc.filter(), &groups, &weights);
        match settings.filter {
            FilterKind::Sensitivity => dc = filter.sensitivity(&x, &dc),
            FilterKind::Density => {
                if let (Some(projection), Some(beta)) = (settings.projection, beta) {
                    let slope = projection.derivative(beta, &filter.density(&x));
                    dc = product(&dc, &slope);
                    dv = product(&dv, &slope);
                }
                dc = filter.density_adjoint(&dc);
                dv = filter.density_adjoint(&dv);
            }
        }
        for (e, d) in design.iter().enumerate() {
            if *d != Design::Free {
                (dc[e], dv[e]) = (0.0, 0.0);
            }
        }
        if let Some(groups) = &groups {
            groups.reduce_sum(&mut dc);
            groups.reduce_sum(&mut dv);
        }
        let weighted_physical = |v: &[f64]| product(&weights, &physical(&filter, v, beta));
        let next_x = match &mut mma {
            None => oc::update(&x, &dc, &dv, &design, limits, &weighted_physical).x,
            Some(mma) => {
                let scale = *objective_scale.get_or_insert(compliance);
                let pick = |values: &[f64]| -> Vec<f64> { free.iter().map(|&e| values[e]).collect() };
                let (xf, dc_f, dv_f) = (pick(&x), pick(&dc), pick(&dv));
                let volume_row = sum(&product(&weights, &x_phys));
                let (df0, f, df) = match objective {
                    Objective::MinCompliance => (
                        dc_f.iter().map(|d| d / scale).collect::<Vec<f64>>(),
                        vec![volume_row / target - 1.0],
                        vec![dv_f.iter().map(|d| d / target).collect::<Vec<f64>>()],
                    ),
                    Objective::MinVolume { max_compliance } => (
                        dv_f.iter().map(|d| d / total).collect::<Vec<f64>>(),
                        vec![compliance / max_compliance - 1.0],
                        vec![dc_f.iter().map(|d| d / max_compliance).collect::<Vec<f64>>()],
                    ),
                };
                let step = mma.step(&xf, &df0, &f, &df, Bounds { xmin: 0.0, xmax: 1.0, move_limit: settings.move_limit });
                let mut next = x.clone();
                for (k, &e) in free.iter().enumerate() {
                    next[e] = step[k];
                }
                if let Some(groups) = &groups {
                    groups.broadcast(&mut next);
                }
                next
            }
        };
        let next_phys = physical(&filter, &next_x, beta);
        let change = max_abs(&next_x.iter().zip(&x).map(|(a, b)| a - b).collect::<Vec<f64>>());
        x = next_x;
        x_phys = next_phys;
        let row = HistoryRow { it: iterations, compliance, volume: sum(&product(&weights, &x_phys)) / total, change };
        progress(&row);
        history.push(row);
        let at_final_beta = settings.projection.is_none_or(|p| p.is_final(level));
        let converged = change <= settings.change_tol && !mma.as_ref().is_some_and(Mma::settling);
        if converged && at_final_beta {
            break Status::Converged;
        }
        if converged
            || settings
                .projection
                .is_some_and(|p| !p.is_final(level) && (settings.start_iteration + iterations).is_multiple_of(p.beta_every))
        {
            level += 1;
            beta = beta_of(level);
            x_phys = physical(&seen(disc.filter(), &groups, &weights), &x, beta);
        }
        if iterations < settings.max_iterations && settings.deadline_s.is_some_and(|deadline| started.elapsed().as_secs_f64() >= deadline) {
            break Status::Checkpoint;
        }
    };
    let mut warnings = Vec::new();
    if run_backtracks > 0 {
        warnings.push(format!(
            "{BACKTRACK_PREFIX}backtracked {run_backtracks} time(s) in this run ({backtracks} in all; first of this run at iteration {first_backtrack}): a step disconnected the design (compliance over the limit and a jump of 100x on the last accepted design's, or 10x when already 100x over the limit); it was taken back and the moves shortened",
        ));
    }
    let displacements = disc.warm().to_vec();
    let final_analysis = disc.analyse(&scales(&x_phys), &x_phys)?;
    warnings.extend(disc.warnings());
    let compliance = final_analysis.compliance;
    let volume = sum(&product(&weights, &x_phys)) / total;
    let grey_terms: Vec<f64> = x_phys.iter().zip(&weights).map(|(x, w)| w * 4.0 * x * (1.0 - x)).collect();
    let (objective_value, constraints) = match objective {
        Objective::MinCompliance => (
            compliance,
            vec![Constraint {
                name: "volume",
                label: None,
                value: volume,
                limit: volume_fraction,
                satisfied: volume <= volume_fraction * (1.0 + CONSTRAINT_TOLERANCE),
            }],
        ),
        Objective::MinVolume { max_compliance } => (
            volume,
            vec![Constraint {
                name: "compliance",
                label: None,
                value: compliance,
                limit: max_compliance,
                satisfied: compliance <= max_compliance * (1.0 + CONSTRAINT_TOLERANCE),
            }],
        ),
    };
    Ok(Outcome {
        volume,
        grey: sum(&grey_terms) / total,
        x,
        x_phys,
        iterations,
        status,
        history,
        compliance,
        per_load_case: final_analysis.per_case,
        engine: Engine::Cpu,
        pcg_iterations: disc.pcg_iterations(),
        warnings,
        displacements,
        objective_value,
        constraints,
        beta,
        state: crate::simp::OptimizerState {
            mma: mma.as_ref().map(Mma::state),
            projection_level: level,
            objective_scale,
            backtracks,
            accepted_compliance,
        },
    })
}
