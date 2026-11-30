//! Floating-point type of the CPU twin: f64 for the recorded / reference path (the validation cases reach second order at 64
//! cells only in f64: the forcing increments of a fine Poiseuille channel fall below the f32 resolution of the populations), f32
//! to mirror the WGSL kernels bit for bit in arithmetic (VC-CFD-26).

use std::fmt::Debug;
use std::ops::{Add, AddAssign, Div, Mul, Neg, Sub, SubAssign};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

/// f32 or f64.
pub trait Real:
    Copy
    + Send
    + Sync
    + Debug
    + PartialEq
    + PartialOrd
    + Add<Output = Self>
    + Sub<Output = Self>
    + Mul<Output = Self>
    + Div<Output = Self>
    + Neg<Output = Self>
    + AddAssign
    + SubAssign
    + 'static
{
    const ZERO: Self;
    /// Name of the precision in provenance.
    const NAME: &'static str;
    /// A shared slot holding one value: the in-place population array is written by many threads at provably disjoint
    /// slots (the AA pattern, `cpu.rs`); relaxed atomics keep that in safe Rust and compile to plain loads / stores.
    type Slot: Send + Sync;
    fn slot(value: Self) -> Self::Slot;
    fn load(slot: &Self::Slot) -> Self;
    fn store(slot: &Self::Slot, value: Self);
    fn of(value: f64) -> Self;
    fn to_f64(self) -> f64;
    fn to_f32(self) -> f32;
    fn sqrt(self) -> Self;
    fn is_finite(self) -> bool;
}

impl Real for f64 {
    const ZERO: f64 = 0.0;
    const NAME: &'static str = "f64";
    type Slot = AtomicU64;
    fn slot(value: f64) -> AtomicU64 {
        AtomicU64::new(value.to_bits())
    }
    fn load(slot: &AtomicU64) -> f64 {
        f64::from_bits(slot.load(Ordering::Relaxed))
    }
    fn store(slot: &AtomicU64, value: f64) {
        slot.store(value.to_bits(), Ordering::Relaxed);
    }
    fn of(value: f64) -> f64 {
        value
    }
    fn to_f64(self) -> f64 {
        self
    }
    fn to_f32(self) -> f32 {
        self as f32
    }
    fn sqrt(self) -> f64 {
        f64::sqrt(self)
    }
    fn is_finite(self) -> bool {
        f64::is_finite(self)
    }
}

impl Real for f32 {
    const ZERO: f32 = 0.0;
    const NAME: &'static str = "f32";
    type Slot = AtomicU32;
    fn slot(value: f32) -> AtomicU32 {
        AtomicU32::new(value.to_bits())
    }
    fn load(slot: &AtomicU32) -> f32 {
        f32::from_bits(slot.load(Ordering::Relaxed))
    }
    fn store(slot: &AtomicU32, value: f32) {
        slot.store(value.to_bits(), Ordering::Relaxed);
    }
    fn of(value: f64) -> f32 {
        value as f32
    }
    fn to_f64(self) -> f64 {
        f64::from(self)
    }
    fn to_f32(self) -> f32 {
        self
    }
    fn sqrt(self) -> f32 {
        f32::sqrt(self)
    }
    fn is_finite(self) -> bool {
        f32::is_finite(self)
    }
}
