//! Dense Cholesky factorisation for the coarsest level (a few hundred DOFs).

pub struct Cholesky {
    n: usize,
    /// Lower triangle, row-major `n × n` (the strict upper part is unused).
    lower: Vec<f64>,
}

impl Cholesky {
    /// Bytes of the stored factor.
    pub fn bytes(&self) -> usize {
        self.lower.len() * 8
    }

    /// Factors the symmetric positive definite `a` (`n × n`, row-major); `None` when a pivot is not positive and finite.
    pub fn new(n: usize, mut a: Vec<f64>) -> Option<Cholesky> {
        for j in 0..n {
            let mut d = a[j * n + j];
            for k in 0..j {
                d -= a[j * n + k] * a[j * n + k];
            }
            if !(d > 0.0 && d.is_finite()) {
                return None;
            }
            let d = d.sqrt();
            a[j * n + j] = d;
            for i in j + 1..n {
                let mut s = a[i * n + j];
                for k in 0..j {
                    s -= a[i * n + k] * a[j * n + k];
                }
                a[i * n + j] = s / d;
            }
        }
        Some(Cholesky { n, lower: a })
    }

    pub fn solve(&self, b: &[f64]) -> Vec<f64> {
        let n = self.n;
        let mut y = b.to_vec();
        for i in 0..n {
            let s = y[i] - y[..i].iter().enumerate().map(|(k, v)| self.lower[i * n + k] * v).sum::<f64>();
            y[i] = s / self.lower[i * n + i];
        }
        for i in (0..n).rev() {
            let s = y[i] - y[i + 1..].iter().enumerate().map(|(k, v)| self.lower[(i + 1 + k) * n + i] * v).sum::<f64>();
            y[i] = s / self.lower[i * n + i];
        }
        y
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solves_a_small_spd_system_and_refuses_an_indefinite_one() {
        let a = vec![4.0, 1.0, 0.0, 1.0, 3.0, 1.0, 0.0, 1.0, 2.0];
        let x = Cholesky::new(3, a.clone()).unwrap().solve(&[1.0, 2.0, 3.0]);
        for i in 0..3 {
            let row: f64 = (0..3).map(|j| a[i * 3 + j] * x[j]).sum();
            assert!((row - [1.0, 2.0, 3.0][i]).abs() < 1e-12);
        }
        assert!(Cholesky::new(2, vec![1.0, 2.0, 2.0, 1.0]).is_none());
    }
}
