//! EXT_meshopt_compression buffer views through `meshopt-pure` (the meshoptimizer v1.3 decoders): ATTRIBUTES (vertex codec v0 / v1 and
//! a filter), TRIANGLES (index codec) and INDICES (index sequence codec). The output is exactly `count * byteStride` bytes in the
//! layout the buffer view declares (u16 or u32 little-endian indices for the index modes).

use crate::job::{Filter, MeshoptRequest, Mode};
use crate::{corrupt, limit, CodecError, MAX_REQUEST_BYTES, MAX_TRIANGLES};

fn codec_error(stage: &str, error: meshoptimizer::Error) -> CodecError {
    corrupt(format!("{stage}: {error}"))
}

/// The shape checks EXT_meshopt_compression puts on a buffer view, and the request limits.
fn check(request: &MeshoptRequest, input: usize) -> Result<(usize, usize), CodecError> {
    let (count, stride) = (request.count, request.byte_stride);
    match request.mode {
        Mode::Attributes if stride == 0 || stride > 256 || !stride.is_multiple_of(4) => {
            return Err(corrupt(format!("ATTRIBUTES byteStride {stride} is not a multiple of 4 in 4..256")));
        }
        Mode::Triangles | Mode::Indices if stride != 2 && stride != 4 => {
            return Err(corrupt(format!("{:?} byteStride {stride} is not 2 or 4", request.mode)));
        }
        Mode::Triangles if !count.is_multiple_of(3) => return Err(corrupt(format!("TRIANGLES count {count} is not a multiple of 3"))),
        Mode::Triangles if count / 3 > MAX_TRIANGLES => {
            return Err(limit(format!("{} triangles are over the {MAX_TRIANGLES}-triangle request limit", count / 3)));
        }
        _ => {}
    }
    if request.filter != Filter::None && request.mode != Mode::Attributes {
        return Err(corrupt(format!("filter {:?} on a {:?} buffer view (filters apply to ATTRIBUTES only)", request.filter, request.mode)));
    }
    if count.checked_mul(stride).is_none_or(|bytes| bytes > MAX_REQUEST_BYTES) {
        return Err(limit(format!("{count} x {stride} bytes is over the {MAX_REQUEST_BYTES}-byte request limit")));
    }
    if input as u64 > MAX_REQUEST_BYTES {
        return Err(limit(format!("the {input}-byte stream is over the {MAX_REQUEST_BYTES}-byte request limit")));
    }
    Ok((count as usize, stride as usize))
}

fn apply_filter(filter: Filter, buffer: &mut [u8], count: usize, stride: usize) -> Result<(), CodecError> {
    let result = match filter {
        Filter::None => Ok(()),
        Filter::Octahedral => meshoptimizer::decode_filter_oct(buffer, count, stride),
        Filter::Quaternion => meshoptimizer::decode_filter_quat(buffer, count, stride),
        Filter::Exponential => meshoptimizer::decode_filter_exp(buffer, count, stride),
    };
    result.map_err(|error| codec_error(&format!("{filter:?} filter"), error))
}

fn index_bytes<T: meshoptimizer::IndexType>(indices: &[T]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(indices.len() * T::SIZE);
    for index in indices {
        let value = index.to_u32();
        bytes.extend_from_slice(&value.to_le_bytes()[..T::SIZE]);
    }
    bytes
}

fn decode_indices<T: meshoptimizer::IndexType>(data: &[u8], count: usize, mode: Mode) -> Result<Vec<u8>, CodecError> {
    let mut indices = vec![T::default(); count];
    let result = if mode == Mode::Triangles {
        meshoptimizer::decode_index_buffer(&mut indices, count, data, data.len())
    } else {
        meshoptimizer::decode_index_sequence(&mut indices, count, data, data.len())
    };
    result.map_err(|error| codec_error(&format!("{mode:?} index stream"), error))?;
    Ok(index_bytes(&indices))
}

/// Decodes one buffer view.
/// @failure stream / request mismatch or a bad stream -> MESH_CODEC_CORRUPT; over the request limits -> MESH_CODEC_LIMIT
pub fn decode(data: &[u8], request: &MeshoptRequest) -> Result<Vec<u8>, CodecError> {
    let (count, stride) = check(request, data.len())?;
    if count == 0 {
        return Ok(Vec::new());
    }
    match (request.mode, stride) {
        (Mode::Attributes, _) => {
            let mut buffer = vec![0u8; count * stride];
            meshoptimizer::decode_vertex_buffer(&mut buffer, count, stride, data, data.len())
                .map_err(|error| codec_error("vertex stream", error))?;
            apply_filter(request.filter, &mut buffer, count, stride)?;
            Ok(buffer)
        }
        (mode, 2) => decode_indices::<u16>(data, count, mode),
        (mode, _) => decode_indices::<u32>(data, count, mode),
    }
}
