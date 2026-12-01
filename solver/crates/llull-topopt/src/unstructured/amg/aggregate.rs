//! Aggregation of the block (node) graph of a level: strength of connection from the block norms, then the three-phase greedy
//! aggregation of Vaněk, Mandel and Brezina (sequential in ascending block order, so deterministic).

use super::csr::Csr;
use llull_voxfe::MIN_LEN;
use rayon::prelude::*;

/// Marks a block that belongs to no aggregate (no strong connection: a void island).
pub const NO_AGGREGATE: u32 = u32::MAX;

/// Blocks of consecutive rows: block `b` owns rows `ptr[b]..ptr[b + 1]`.
#[derive(Clone)]
pub struct Blocks {
    pub ptr: Vec<usize>,
}

impl Blocks {
    pub fn count(&self) -> usize {
        self.ptr.len() - 1
    }

    pub fn rows(&self) -> usize {
        self.ptr[self.ptr.len() - 1]
    }

    pub fn of_row(&self) -> Vec<u32> {
        let mut of = vec![0u32; self.rows()];
        for b in 0..self.count() {
            of[self.ptr[b]..self.ptr[b + 1]].fill(b as u32);
        }
        of
    }
}

/// The strong block graph: for block `I`, its strongly connected other blocks (ascending) and the squared Frobenius norm of `A_IJ`.
struct StrongGraph {
    ptr: Vec<usize>,
    neighbour: Vec<u32>,
    strength: Vec<f64>,
}

impl StrongGraph {
    fn of(&self, block: usize) -> (&[u32], &[f64]) {
        let range = self.ptr[block]..self.ptr[block + 1];
        (&self.neighbour[range.clone()], &self.strength[range])
    }
}

/// `‖A_IJ‖_F ≥ θ sqrt(‖A_II‖_F ‖A_JJ‖_F)` for `J ≠ I`.
fn strong_graph(a: &Csr, blocks: &Blocks, block_of: &[u32], theta: f64) -> StrongGraph {
    let count = blocks.count();
    let diagonal: Vec<f64> = (0..count)
        .into_par_iter()
        .with_min_len(MIN_LEN / 8)
        .map(|b| {
            let mut sum = 0.0;
            for row in blocks.ptr[b]..blocks.ptr[b + 1] {
                let (cols, values) = a.row(row);
                for (c, v) in cols.iter().zip(values) {
                    if block_of[*c as usize] as usize == b {
                        sum += v * v;
                    }
                }
            }
            sum.sqrt()
        })
        .collect();
    let lists: Vec<Vec<(u32, f64)>> = (0..count)
        .into_par_iter()
        .with_min_len(MIN_LEN / 8)
        .map(|b| {
            let mut pairs: Vec<(u32, f64)> = Vec::new();
            for row in blocks.ptr[b]..blocks.ptr[b + 1] {
                let (cols, values) = a.row(row);
                for (c, v) in cols.iter().zip(values) {
                    let other = block_of[*c as usize];
                    if other as usize != b {
                        pairs.push((other, v * v));
                    }
                }
            }
            pairs.sort_by_key(|p| p.0);
            let mut merged: Vec<(u32, f64)> = Vec::new();
            for (other, square) in pairs {
                match merged.last_mut() {
                    Some(last) if last.0 == other => last.1 += square,
                    _ => merged.push((other, square)),
                }
            }
            merged.retain(|(other, square)| *square > 0.0 && *square >= theta * theta * diagonal[b] * diagonal[*other as usize]);
            merged
        })
        .collect();
    let mut graph = StrongGraph { ptr: vec![0], neighbour: Vec::new(), strength: Vec::new() };
    for list in lists {
        for (other, square) in list {
            graph.neighbour.push(other);
            graph.strength.push(square);
        }
        graph.ptr.push(graph.neighbour.len());
    }
    graph
}

/// Aggregate index per block (or [`NO_AGGREGATE`]) and the aggregate count.
pub fn aggregate(a: &Csr, blocks: &Blocks, theta: f64) -> (Vec<u32>, usize) {
    let block_of = blocks.of_row();
    let graph = strong_graph(a, blocks, &block_of, theta);
    let count = blocks.count();
    let mut aggregate_of = vec![NO_AGGREGATE; count];
    let mut next = 0u32;
    for b in 0..count {
        let (others, _) = graph.of(b);
        if aggregate_of[b] == NO_AGGREGATE && !others.is_empty() && others.iter().all(|&o| aggregate_of[o as usize] == NO_AGGREGATE) {
            aggregate_of[b] = next;
            for &o in others {
                aggregate_of[o as usize] = next;
            }
            next += 1;
        }
    }
    let snapshot = aggregate_of.clone();
    for (b, slot) in aggregate_of.iter_mut().enumerate() {
        if *slot != NO_AGGREGATE {
            continue;
        }
        let (others, strengths) = graph.of(b);
        let mut best: Option<(u32, f64)> = None;
        for (&o, &s) in others.iter().zip(strengths) {
            let g = snapshot[o as usize];
            if g != NO_AGGREGATE && best.is_none_or(|(_, bs)| s > bs) {
                best = Some((g, s));
            }
        }
        if let Some((g, _)) = best {
            *slot = g;
        }
    }
    (aggregate_of, next as usize)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A path of 6 scalar blocks with a weak link between blocks 2 and 3.
    fn chain() -> (Csr, Blocks) {
        let weak = 1e-6;
        let links = [1.0, 1.0, weak, 1.0, 1.0];
        let n = 6;
        let (mut row_ptr, mut col_idx, mut values) = (vec![0usize], Vec::new(), Vec::new());
        for i in 0..n {
            if i > 0 {
                col_idx.push(i as u32 - 1);
                values.push(-links[i - 1]);
            }
            col_idx.push(i as u32);
            values.push(2.0);
            if i + 1 < n {
                col_idx.push(i as u32 + 1);
                values.push(-links[i]);
            }
            row_ptr.push(col_idx.len());
        }
        (Csr { rows: n, cols: n, row_ptr: row_ptr.into(), col_idx: col_idx.into(), values }, Blocks { ptr: (0..=n).collect() })
    }

    #[test]
    fn a_weak_link_separates_aggregates_and_every_block_is_covered() {
        let (a, blocks) = chain();
        let (of, count) = aggregate(&a, &blocks, 0.01);
        assert!(of.iter().all(|&g| g != NO_AGGREGATE && (g as usize) < count), "{of:?}");
        assert_ne!(of[2], of[3], "{of:?}");
        assert!(count >= 2);
    }

    #[test]
    fn an_isolated_block_stays_out() {
        let a = Csr { rows: 2, cols: 2, row_ptr: vec![0, 1, 2].into(), col_idx: vec![0, 1].into(), values: vec![1.0, 1.0] };
        let (of, count) = aggregate(&a, &Blocks { ptr: vec![0, 1, 2] }, 0.0);
        assert_eq!((of, count), (vec![NO_AGGREGATE; 2], 0));
    }
}
