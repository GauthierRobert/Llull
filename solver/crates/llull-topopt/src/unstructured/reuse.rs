//! The AMG hierarchy carried from one analysis of a run to the next, checkpoint-aware (UNSTRUCTURED_SPEC §15.3).
//!
//! The stiffness pattern never changes during a run, only its values. With reuse the aggregates and the tentative and smoothed prolongators
//! of a **full build** are kept and each later analysis recomputes only the Galerkin products `Pᵀ A P` (plus the diagonals, the smoother's
//! spectral bound and the coarse Cholesky): a refreshed hierarchy is a pure function of the matrix of the last full build and the current
//! matrix. The prolongators go stale as the design moves; the **staleness test** is: a PCG solve whose convergence rate (iterations per
//! decade of residual reduction) exceeds `stale_factor` times the best rate any solve of that load case had since the last full build, or a
//! solve that failed, makes the next analysis build a new hierarchy (re-aggregate, re-smooth).
//!
//! A checkpoint therefore carries [`AmgCheckpoint`]: the element scales of the last full build, the per-load-case reference rates and the
//! stale / disabled flags. A resumed run rebuilds the hierarchy at the saved scales and refreshes it at the current ones, which gives the
//! same bits as the uninterrupted run.

use super::amg::pattern::FinePattern;
use super::amg::{Amg, AmgSettings};
use super::operator::MeshOperator;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// Reuse policy: `enabled` keeps the hierarchy between analyses, `stale_factor` is the rate ratio of the staleness test.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AmgReuse {
    pub enabled: bool,
    pub stale_factor: f64,
}

impl Default for AmgReuse {
    fn default() -> AmgReuse {
        AmgReuse { enabled: true, stale_factor: 2.0 }
    }
}

/// A solve that gained fewer decades than this says nothing about the preconditioner (the warm start was already close).
const MIN_DECADES: f64 = 1.0;

/// What a checkpoint keeps of the hierarchy so that a resumed run reproduces the uninterrupted one (`state.json` key `amg`).
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AmgCheckpoint {
    /// Element stiffness scales of the last full build (absent before the first build).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_scales: Option<Vec<f64>>,
    /// Per load case the best iterations-per-decade rate since that build (`null` = none yet).
    pub reference: Vec<Option<f64>>,
    /// The next analysis builds a new hierarchy.
    pub stale: bool,
    /// An AMG setup failed: the run uses Jacobi.
    pub disabled: bool,
    /// `amgPrecision` the run was written with (`f64` when absent: states of earlier binaries); a resume with another value is refused.
    #[serde(default = "f64_name", skip_serializing_if = "is_f64")]
    pub precision: String,
}

fn f64_name() -> String {
    "f64".to_string()
}

fn is_f64(name: &String) -> bool {
    name == "f64"
}

impl AmgCheckpoint {
    /// A resume must use the `amgPrecision` the checkpoint was written with.
    pub fn require_precision(&self, wanted: &str) -> Result<(), String> {
        if self.precision == wanted {
            return Ok(());
        }
        Err(format!("start state: amg checkpoint was written with amgPrecision {}, this job asks for {wanted}", self.precision))
    }
}

/// The kept hierarchy and its bookkeeping.
pub struct Reuse {
    pub policy: AmgReuse,
    kept: Option<Amg>,
    build_scales: Option<Arc<Vec<f64>>>,
    stale: bool,
    /// Per load case the best rate since the last full build (`INFINITY` = none yet).
    reference: Vec<f64>,
    resume: Option<AmgCheckpoint>,
    snapshot: Option<AmgCheckpoint>,
    pub builds: usize,
    pub refreshes: usize,
    pub refresh_failures: usize,
}

impl Reuse {
    pub fn new(policy: AmgReuse) -> Reuse {
        Reuse {
            policy,
            kept: None,
            build_scales: None,
            stale: false,
            reference: Vec::new(),
            resume: None,
            snapshot: None,
            builds: 0,
            refreshes: 0,
            refresh_failures: 0,
        }
    }

    /// Continues from a checkpoint: the first analysis restores the hierarchy of its last full build (ignored when reuse is off).
    pub fn resume_from(&mut self, checkpoint: AmgCheckpoint) {
        self.resume = Some(checkpoint);
    }

    /// The state a checkpoint written now would carry: set before every analysis, so after a run it is the state before the run's final
    /// (reporting) analysis, which the uninterrupted run never performs. `None` without reuse.
    pub fn checkpoint(&self) -> Option<&AmgCheckpoint> {
        self.snapshot.as_ref()
    }

    /// Records the state before an analysis.
    pub fn record(&mut self, disabled: bool) {
        self.snapshot = self.policy.enabled.then(|| AmgCheckpoint {
            build_scales: self.build_scales.as_deref().cloned(),
            reference: self.reference.iter().map(|r| r.is_finite().then_some(*r)).collect(),
            stale: self.stale,
            disabled,
            precision: f64_name(),
        });
    }

    /// The hierarchy for the matrix of `op` (already at `scales`): the kept one refreshed, a restored one refreshed, or a new build.
    pub fn prepare(
        &mut self,
        op: &mut MeshOperator,
        pattern: &FinePattern,
        settings: AmgSettings,
        scales: &[f64],
        cases: usize,
    ) -> Result<Amg, String> {
        if let Some(resume) = self.resume.take() {
            self.stale = resume.stale;
            self.reference = resume.reference.iter().map(|r| r.unwrap_or(f64::INFINITY)).collect();
            if let (true, false, Some(build)) = (self.policy.enabled, resume.stale, resume.build_scales) {
                op.set_scale(build.clone());
                let rebuilt = Amg::new(op, pattern, settings);
                op.set_scale(scales.to_vec());
                match rebuilt {
                    Ok(amg) => (self.kept, self.build_scales) = (Some(amg), Some(Arc::new(build))),
                    Err(_) => self.stale = true,
                }
            }
        }
        let kept = if self.policy.enabled && !self.stale { self.kept.take() } else { None };
        self.kept = None;
        let refreshed = kept.and_then(|mut amg| match amg.refresh(op, pattern) {
            Ok(()) => Some(amg),
            Err(_) => {
                self.refresh_failures += 1;
                None
            }
        });
        if let Some(amg) = refreshed {
            self.refreshes += 1;
            return Ok(amg);
        }
        let amg = Amg::new(op, pattern, settings)?;
        self.builds += 1;
        self.stale = false;
        self.reference = vec![f64::INFINITY; cases];
        self.build_scales = Some(Arc::new(scales.to_vec()));
        Ok(amg)
    }

    /// Takes the hierarchy back after the analysis.
    pub fn keep(&mut self, amg: Option<Amg>) {
        self.kept = amg;
    }

    /// A solve failed with this hierarchy: the next analysis builds a new one.
    pub fn mark_stale(&mut self) {
        self.stale = true;
    }

    /// The staleness test after a solve of load case `case` that took `iterations` PCG iterations to gain `decades` of residual.
    pub fn note(&mut self, case: usize, iterations: usize, decades: f64) {
        if !self.policy.enabled || self.stale || decades.is_nan() || decades < MIN_DECADES {
            return;
        }
        let rate = iterations as f64 / decades;
        let Some(reference) = self.reference.get_mut(case) else { return };
        if reference.is_finite() && rate > self.policy.stale_factor * *reference {
            self.stale = true;
        }
        *reference = reference.min(rate);
    }
}
