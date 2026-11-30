//! `<id>.bin` of a tile (RV1 §5d), little-endian: `"LLMT"`, u32 version, u32 vertexCount, u32 triangleCount, f32 positions (xyz per
//! vertex), u32 indices (three per triangle), u8 sRGB rgb per vertex, and in version 2 (a job with a member channel) a u32 member id per
//! vertex after the colours. Version 1 has no member channel (the whole tile is one member, not hideable); a tile without members is
//! always written as version 1, byte-identical to the format before the channel. Triangle colours and members become vertex values by
//! giving each (vertex, colour, member) triple its own vertex, in first-use order.

use crate::simplify::TileMesh;
use std::collections::HashMap;

pub const MAGIC: &[u8; 4] = b"LLMT";
pub const VERSION: u32 = 1;
/// The version of a tile that carries the per-vertex member id channel.
pub const VERSION_MEMBERS: u32 = 2;

/// The encoded tile and the box of the positions it stores (f32 values, widened).
pub struct Encoded {
    pub bytes: Vec<u8>,
    pub min: [f64; 3],
    pub max: [f64; 3],
}

pub fn encode(mesh: &TileMesh) -> Encoded {
    let with_members = !mesh.members.is_empty();
    let mut vertex_of: HashMap<(u32, u32, u32), u32> = HashMap::with_capacity(mesh.positions.len() / 3);
    let mut corners: Vec<(u32, u32, u32)> = Vec::new();
    let mut indices = Vec::with_capacity(mesh.triangles.len());
    for (t, triangle) in mesh.triangles.chunks_exact(3).enumerate() {
        let color = mesh.colors.get(t).copied().unwrap_or(0x808080) & 0x00ff_ffff;
        let member = if with_members { mesh.members.get(t).copied().unwrap_or(u32::MAX) } else { 0 };
        for &v in triangle {
            let id = *vertex_of.entry((v, color, member)).or_insert_with(|| {
                corners.push((v, color, member));
                (corners.len() - 1) as u32
            });
            indices.push(id);
        }
    }
    let mut bytes = Vec::with_capacity(16 + corners.len() * 19 + indices.len() * 4);
    bytes.extend_from_slice(MAGIC);
    for word in [if with_members { VERSION_MEMBERS } else { VERSION }, corners.len() as u32, (indices.len() / 3) as u32] {
        bytes.extend_from_slice(&word.to_le_bytes());
    }
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for &(v, _, _) in &corners {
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
    for &(_, color, _) in &corners {
        bytes.extend_from_slice(&[(color >> 16) as u8, (color >> 8) as u8, color as u8]);
    }
    if with_members {
        for &(_, _, member) in &corners {
            bytes.extend_from_slice(&member.to_le_bytes());
        }
    }
    Encoded { bytes, min, max }
}

/// A decoded tile (tests and tools): positions, indices and rgb, or None for a malformed file.
pub type Decoded = (Vec<f32>, Vec<u32>, Vec<[u8; 3]>);

pub fn decode(bytes: &[u8]) -> Option<Decoded> {
    decode_with_members(bytes).map(|(positions, indices, colors, _)| (positions, indices, colors))
}

/// A decoded tile with its per-vertex member ids: None inside for a version 1 tile (no channel).
pub type DecodedMembers = (Vec<f32>, Vec<u32>, Vec<[u8; 3]>, Option<Vec<u32>>);

pub fn decode_with_members(bytes: &[u8]) -> Option<DecodedMembers> {
    let word = |at: usize| bytes.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    if bytes.get(..4)? != MAGIC {
        return None;
    }
    let version = word(4)?;
    if version != VERSION && version != VERSION_MEMBERS {
        return None;
    }
    let (vertices, triangles) = (word(8)? as usize, word(12)? as usize);
    let (positions_end, indices_end) = (16 + vertices * 12, 16 + vertices * 12 + triangles * 12);
    let colors_end = indices_end + vertices * 3;
    if bytes.len() != colors_end + if version == VERSION_MEMBERS { vertices * 4 } else { 0 } {
        return None;
    }
    let positions = bytes[16..positions_end].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let indices = bytes[positions_end..indices_end].chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let colors = bytes[indices_end..colors_end].chunks_exact(3).map(|b| [b[0], b[1], b[2]]).collect();
    let members = (version == VERSION_MEMBERS)
        .then(|| bytes[colors_end..].chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect());
    Some((positions, indices, colors, members))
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
            members: Vec::new(),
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

    #[test]
    fn members_split_vertices_and_round_trip_in_version_two() {
        let mesh = TileMesh {
            positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.5],
            triangles: vec![0, 1, 2, 1, 3, 2],
            colors: vec![0xff0000, 0xff0000],
            members: vec![7, 9],
        };
        let encoded = encode(&mesh);
        assert_eq!(u32::from_le_bytes(encoded.bytes[4..8].try_into().unwrap()), VERSION_MEMBERS);
        let (positions, indices, colors, members) = decode_with_members(&encoded.bytes).unwrap();
        assert_eq!(positions.len(), 6 * 3);
        assert_eq!(indices, [0, 1, 2, 3, 4, 5]);
        assert_eq!(colors.len(), 6);
        assert_eq!(members.unwrap(), [7, 7, 7, 9, 9, 9]);
        assert!(decode_with_members(&encoded.bytes[..encoded.bytes.len() - 1]).is_none());
    }

    #[test]
    fn a_tile_without_members_stays_version_one_and_reads_without_a_channel() {
        let mesh = TileMesh { positions: vec![0.0; 9], triangles: vec![0, 1, 2], colors: vec![0x123456], members: Vec::new() };
        let encoded = encode(&mesh);
        assert_eq!(u32::from_le_bytes(encoded.bytes[4..8].try_into().unwrap()), VERSION);
        assert_eq!(encoded.bytes.len(), 16 + 3 * 12 + 12 + 3 * 3);
        assert!(decode_with_members(&encoded.bytes).unwrap().3.is_none());
    }

    #[test]
    fn an_unknown_version_is_refused() {
        let mut bytes = encode(&TileMesh { positions: vec![0.0; 9], triangles: vec![0, 1, 2], colors: vec![0], members: Vec::new() }).bytes;
        bytes[4] = 3;
        assert!(decode_with_members(&bytes).is_none());
    }
}
