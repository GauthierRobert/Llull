//! The tile tree: an octree over the triangle centroids, split at the centre of each node's centroid box until a leaf holds at most the
//! budget (the `llull-cloud` octree, by centroid instead of by point). Triangles are assigned whole, never clipped or re-meshed, so the
//! leaves partition the input exactly. Centroids that cannot be separated (one box of zero size, or past [`MAX_DEPTH`]) are split into
//! consecutive runs of the budget. Nodes are numbered breadth first (the root is 0), children in octant order.

/// Deepest octant split; below it a node splits into runs.
pub const MAX_DEPTH: u32 = 40;

#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    pub level: u32,
    pub parent: Option<usize>,
    pub children: Vec<usize>,
    /// The input triangles of a leaf (ascending); empty for an inner node.
    pub triangles: Vec<u32>,
}

fn centroid_box(centroids: &[[f64; 3]], triangles: &[u32]) -> ([f64; 3], [f64; 3]) {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for &t in triangles {
        let c = centroids[t as usize];
        for axis in 0..3 {
            min[axis] = min[axis].min(c[axis]);
            max[axis] = max[axis].max(c[axis]);
        }
    }
    (min, max)
}

/// The groups `triangles` splits into (each keeps ascending order): the non-empty octants, or runs of `budget` when the octants do not
/// separate them.
fn split(centroids: &[[f64; 3]], triangles: &[u32], budget: usize, depth: u32) -> Vec<Vec<u32>> {
    let (min, max) = centroid_box(centroids, triangles);
    let centre = [0.5 * (min[0] + max[0]), 0.5 * (min[1] + max[1]), 0.5 * (min[2] + max[2])];
    if depth < MAX_DEPTH && (0..3).any(|axis| max[axis] > min[axis]) {
        let mut octants: [Vec<u32>; 8] = Default::default();
        for &t in triangles {
            let c = centroids[t as usize];
            let octant = usize::from(c[0] > centre[0]) | (usize::from(c[1] > centre[1]) << 1) | (usize::from(c[2] > centre[2]) << 2);
            octants[octant].push(t);
        }
        let groups: Vec<Vec<u32>> = octants.into_iter().filter(|group| !group.is_empty()).collect();
        if groups.len() > 1 {
            return groups;
        }
    }
    triangles.chunks(budget).map(<[u32]>::to_vec).collect()
}

/// Builds the tree over `centroids` (one per input triangle) with at most `budget` triangles per leaf.
pub fn build(centroids: &[[f64; 3]], budget: usize) -> Vec<Node> {
    let all: Vec<u32> = (0..centroids.len() as u32).collect();
    let mut nodes = vec![Node { level: 0, parent: None, children: Vec::new(), triangles: Vec::new() }];
    // breadth first: `pending[i]` holds the triangles of node `i` until it is split
    let mut pending: Vec<Vec<u32>> = vec![all];
    let mut next = 0;
    while next < nodes.len() {
        let triangles = std::mem::take(&mut pending[next]);
        if triangles.len() <= budget {
            nodes[next].triangles = triangles;
        } else {
            let level = nodes[next].level;
            for group in split(centroids, &triangles, budget, level) {
                let id = nodes.len();
                nodes.push(Node { level: level + 1, parent: Some(next), children: Vec::new(), triangles: Vec::new() });
                pending.push(group);
                nodes[next].children.push(id);
            }
        }
        next += 1;
    }
    nodes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_partition_the_triangles_within_the_budget() {
        let centroids: Vec<[f64; 3]> = (0..1000).map(|i| [f64::from(i % 10), f64::from((i / 10) % 10), f64::from(i / 100)]).collect();
        let nodes = build(&centroids, 37);
        let mut seen: Vec<u32> = nodes.iter().flat_map(|node| node.triangles.iter().copied()).collect();
        seen.sort_unstable();
        assert_eq!(seen, (0..1000).collect::<Vec<u32>>());
        for (id, node) in nodes.iter().enumerate() {
            assert!(node.triangles.len() <= 37);
            assert!(node.children.is_empty() != node.triangles.is_empty());
            for &child in &node.children {
                assert_eq!((nodes[child].parent, nodes[child].level), (Some(id), node.level + 1));
                assert!(child > id);
            }
        }
    }

    #[test]
    fn coincident_centroids_split_into_runs() {
        let nodes = build(&vec![[1.0, 2.0, 3.0]; 100], 30);
        assert_eq!(nodes.len(), 5);
        assert_eq!(nodes[0].children, [1, 2, 3, 4]);
        assert_eq!(nodes[4].triangles, (90..100).collect::<Vec<u32>>());
    }
}
