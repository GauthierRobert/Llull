//! KHR_draco_mesh_compression primitives through `draco-core`: triangle indices and the requested attributes as f32 (quantized
//! attributes come back dequantized from the decoder; normalized integer attributes are mapped to [0, 1] / [-1, 1] as glTF reads them).

use crate::{corrupt, limit, CodecError, MAX_REQUEST_BYTES, MAX_TRIANGLES};
use draco_core::{DataType, DecodeLimits, DecoderBuffer, ErrorKind, Mesh, MeshDecoder, PointAttribute};
use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

/// One decoded attribute: `components` floats per vertex.
#[derive(Debug, Clone, PartialEq)]
pub struct Attribute {
    pub components: u32,
    pub values: Vec<f32>,
}

/// A decoded primitive: u32 triangle indices, the vertex count and the requested attributes by semantic (ascending).
#[derive(Debug, Clone, PartialEq)]
pub struct Decoded {
    pub indices: Vec<u32>,
    pub vertex_count: u32,
    pub attributes: BTreeMap<String, Attribute>,
}

/// The decoder's own ceilings, so a hostile header is refused before it allocates (points may exceed 3 x faces only on seams).
fn limits() -> DecodeLimits {
    DecodeLimits::default().with_max_faces(MAX_TRIANGLES).with_max_points(3 * MAX_TRIANGLES).with_max_decoded_bytes(MAX_REQUEST_BYTES)
}

/// The divisor glTF uses for a normalized integer component, or None for floats and plain integers.
fn normalizer(attribute: &PointAttribute) -> Option<(f32, bool)> {
    if !attribute.normalized() {
        return None;
    }
    match attribute.data_type() {
        DataType::Uint8 => Some((255.0, false)),
        DataType::Int8 => Some((127.0, true)),
        DataType::Uint16 => Some((65535.0, false)),
        DataType::Int16 => Some((32767.0, true)),
        DataType::Uint32 => Some((4_294_967_295.0, false)),
        DataType::Int32 => Some((2_147_483_647.0, true)),
        _ => None,
    }
}

fn read_attribute(mesh: &Mesh, semantic: &str, unique_id: u32) -> Result<Attribute, CodecError> {
    let Some(attribute) = mesh.attribute_by_unique_id(unique_id) else {
        return Err(corrupt(format!("the stream has no attribute with unique id {unique_id} (glTF {semantic})")));
    };
    let components = u32::from(attribute.num_components());
    if components == 0 || components > 16 {
        return Err(corrupt(format!("attribute {semantic} has {components} components")));
    }
    let mut values = attribute.read_f32s(mesh.num_points(), components as usize);
    if let Some((scale, signed)) = normalizer(attribute) {
        for value in &mut values {
            *value = if signed { (*value / scale).max(-1.0) } else { *value / scale };
        }
    }
    Ok(Attribute { components, values })
}

fn decode_mesh(data: &[u8]) -> Result<Mesh, CodecError> {
    let mut buffer = DecoderBuffer::new(data).with_limits(limits());
    let mut mesh = Mesh::new();
    // draco-core is safe Rust with bounds-checked reads; the unwind guard keeps a decoder bug a named failure in unwinding builds.
    let decoded = catch_unwind(AssertUnwindSafe(|| MeshDecoder::new().decode(&mut buffer, &mut mesh)));
    match decoded {
        Ok(Ok(())) => Ok(mesh),
        Ok(Err(error)) if error.kind() == ErrorKind::LimitExceeded => Err(limit(format!("Draco stream: {error}"))),
        Ok(Err(error)) => Err(corrupt(format!("Draco stream: {error}"))),
        Err(_) => Err(corrupt("Draco stream: the decoder failed on this input")),
    }
}

/// Decodes one primitive and reads `attributes` (glTF semantic -> Draco unique id).
/// @failure a bad stream or a missing attribute -> MESH_CODEC_CORRUPT; over the request limits -> MESH_CODEC_LIMIT
pub fn decode(data: &[u8], attributes: &BTreeMap<String, u32>) -> Result<Decoded, CodecError> {
    if data.len() as u64 > MAX_REQUEST_BYTES {
        return Err(limit(format!("the {}-byte stream is over the {MAX_REQUEST_BYTES}-byte request limit", data.len())));
    }
    let mesh = decode_mesh(data)?;
    let vertex_count = mesh.num_points();
    let faces = mesh.faces();
    if faces.len() as u64 > MAX_TRIANGLES {
        return Err(limit(format!("{} triangles are over the {MAX_TRIANGLES}-triangle request limit", faces.len())));
    }
    let per_vertex: u64 =
        attributes.values().map(|id| mesh.attribute_by_unique_id(*id).map_or(0, |attribute| u64::from(attribute.num_components()))).sum();
    let output_bytes = 4 * (3 * faces.len() as u64 + per_vertex * vertex_count as u64);
    if output_bytes > MAX_REQUEST_BYTES {
        return Err(limit(format!("the decoded primitive is {output_bytes} bytes, over the {MAX_REQUEST_BYTES}-byte request limit")));
    }
    let mut indices = Vec::with_capacity(faces.len() * 3);
    for face in faces {
        for point in face {
            if point.0 as usize >= vertex_count {
                return Err(corrupt(format!("a face references point {} of {vertex_count}", point.0)));
            }
            indices.push(point.0);
        }
    }
    let mut decoded_attributes = BTreeMap::new();
    for (semantic, unique_id) in attributes {
        decoded_attributes.insert(semantic.clone(), read_attribute(&mesh, semantic, *unique_id)?);
    }
    let vertex_count = u32::try_from(vertex_count).map_err(|_| limit("more than 2^32 decoded points"))?;
    Ok(Decoded { indices, vertex_count, attributes: decoded_attributes })
}

/// `draco-<i>.bin` (RV1 §5d): `u32 indexCount, u32 attributeCount`, the indices, then per attribute (ascending semantic)
/// `u32 nameLength, name utf8, u32 components, u32 vertexCount, f32 values`. Little-endian.
pub fn encode_output(decoded: &Decoded) -> Vec<u8> {
    let values: usize = decoded.attributes.values().map(|attribute| attribute.values.len()).sum();
    let mut out = Vec::with_capacity(8 + 4 * decoded.indices.len() + 4 * values + 64 * decoded.attributes.len());
    out.extend_from_slice(&(decoded.indices.len() as u32).to_le_bytes());
    out.extend_from_slice(&(decoded.attributes.len() as u32).to_le_bytes());
    for index in &decoded.indices {
        out.extend_from_slice(&index.to_le_bytes());
    }
    for (name, attribute) in &decoded.attributes {
        out.extend_from_slice(&(name.len() as u32).to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&attribute.components.to_le_bytes());
        out.extend_from_slice(&decoded.vertex_count.to_le_bytes());
        for value in &attribute.values {
            out.extend_from_slice(&value.to_le_bytes());
        }
    }
    out
}
