//! `<id>.bin` of a tile (RV1 §5d), little-endian: `"LLMT"`, u32 version 1, u32 vertexCount, u32 triangleCount, f32 positions (xyz per
//! vertex), u32 indices (three per triangle), u8 sRGB rgb per vertex. Triangle colours become vertex colours by giving each (vertex,
//! colour) pair its own vertex, in first-use order.

use crate::simplify::TileMesh;
use std::collections::HashMap;

pub const MAGIC: &[u8; 4] = b"LLMT";
pub const VERSION: u32 = 1;

/// The encoded tile and the box of the positions it stores (f32 values, widened).
pub struct Encoded {
    pub bytes: Vec<u8>,
    pub min: [f64; 3],
    pub max: [f64; 3],
}

pub fn encode(mesh: &TileMesh) -> Encoded {
    let mut vertex_of: HashMap<(u32, u32), u32> = HashMap::with_capacity(mesh.positions.len() / 3);
    let mut corners: Vec<(u32, u32)> = Vec::new();
    let mut indices = Vec::with_capacity(mesh.triangles.len());
    for (t, triangle) in mesh.triangles.chunks_exact(3).enumerate() {
        let color = mesh.colors.get(t).copied().unwrap_or(0x808080) & 0x00ff_ffff;
        for &v in triangle {
            let id = *vertex_of.entry((v, color)).or_insert_with(|| {
                corners.push((v, color));
                (corners.len() - 1) as u32
            });
            indices.push(id);
        }
    }
    let mut bytes = Vec::with_capacity(16 + corners.len() * 15 + indices.len() * 4);
    bytes.extend_from_slice(MAGIC);
    for word in [VERSION, corners.len() as u32, (indices.len() / 3) as u32] {
        bytes.extend_from_slice(&word.to_le_bytes());
    }
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for &(v, _) in &corners {
        for axis in 0..3 {
            let value = mesh.positions[v as usize * 3 + axis] as f32;
            bytes.extend_from_slice(&value.to_le_bytes());
            min[axis] = min[axis].min(f64::from(value));
            max[axis] = max[axis].max(f64::from(value));
        }
    }
    for index in &indices {
        bytes.extend_from_slice(&index.to_le_bytes());
    }
    for &(_, color) in &corners {
        bytes.extend_from_slice(&[(color >> 16) as u8, (color >> 8) as u8, color as u8]);
    }
    Encoded { bytes, min, max }
}

/// A decoded tile (tests and tools): positions, indices and rgb, or None for a malformed file.
pub type Decoded = (Vec<f32>, Vec<u32>, Vec<[u8; 3]>);

pub fn decode(bytes: &[u8]) -> Option<Decoded> {
    let word = |at: usize| bytes.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    if bytes.get(..4)? != MAGIC || word(4)? != VERSION {
        return None;
    }
    let (vertices, triangles) = (word(8)? as usize, word(12)? as usize);
    let (positions_end, indices_end) = (16 + vertices * 12, 16 + vertices * 12 + triangles * 12);
    if bytes.len() != indices_end + vertices * 3 {
        return None;
    }
    let positions = bytes[16..positions_end].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let indices = bytes[positions_end..indices_end].chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let colors = bytes[indices_end..].chunks_exact(3).map(|b| [b[0], b[1], b[2]]).collect();
    Some((positions, indices, colors))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_vertex_shared_by_two_colours_is_split() {
        let mesh = TileMesh {
            positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.5],
            triangles: vec![0, 1, 2, 1, 3, 2],
            colors: vec![0xff0000, 0x0000ff],
        };
        let encoded = encode(&mesh);
        let (positions, indices, colors) = decode(&encoded.bytes).unwrap();
        assert_eq!(positions.len(), 6 * 3);
        assert_eq!(indices, [0, 1, 2, 3, 4, 5]);
        assert_eq!(colors[0], [255, 0, 0]);
        assert_eq!(colors[5], [0, 0, 255]);
        assert_eq!((encoded.min, encoded.max), ([0.0, 0.0, 0.0], [1.0, 1.0, 0.5]));
        assert!(decode(&encoded.bytes[..encoded.bytes.len() - 1]).is_none());
    }
}
