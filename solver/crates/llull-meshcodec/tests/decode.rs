//! llull-meshcodec against the reference encoders (fixtures: meshoptimizer's own wasm encoder + decoder, the Khronos Draco samples),
//! round trips through the Rust encoders, the job folder contract, the limits, and hostile input (truncated / garbled streams).

use draco_core::{DataType, EncoderBuffer, EncoderOptions, FaceIndex, GeometryAttributeType, Mesh, MeshEncoder, PointAttribute};
use llull_meshcodec::job::{Filter, MeshoptRequest, Mode};
use llull_meshcodec::{draco, meshopt, run};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)).unwrap()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    count: u64,
    byte_stride: u64,
    mode: Mode,
    filter: Filter,
}

fn cases() -> Vec<Case> {
    serde_json::from_slice(&fixture("meshopt-cases.json")).unwrap()
}

fn request(case: &Case) -> MeshoptRequest {
    MeshoptRequest { file: String::new(), count: case.count, byte_stride: case.byte_stride, mode: case.mode, filter: case.filter }
}

/// Deterministic xorshift for the garbling tests.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

#[test]
fn meshopt_matches_the_reference_decoder_on_every_mode_and_filter() {
    let cases = cases();
    assert_eq!(cases.len(), 10);
    for case in &cases {
        let decoded = meshopt::decode(&fixture(&format!("meshopt-{}.bin", case.name)), &request(case)).unwrap();
        let expected = fixture(&format!("meshopt-{}.expected", case.name));
        assert_eq!(decoded.len() as u64, case.count * case.byte_stride, "{}", case.name);
        // The octahedral / quaternion filters are float maths that meshoptimizer's SIMD and scalar paths round differently by up to one
        // unit of the stored integer (upstream allows it); everything else must be bit-identical.
        let tolerance = if matches!(case.filter, Filter::Octahedral | Filter::Quaternion) { 1 } else { 0 };
        let component = if case.filter == Filter::Octahedral && case.byte_stride == 4 { 1 } else { 2 };
        let value =
            |bytes: &[u8]| if component == 1 { i32::from(bytes[0] as i8) } else { i32::from(i16::from_le_bytes([bytes[0], bytes[1]])) };
        let worst = decoded.chunks_exact(component).zip(expected.chunks_exact(component)).map(|(a, b)| (value(a) - value(b)).abs()).max();
        assert!(worst.unwrap_or(0) <= tolerance, "{} differs from meshoptimizer's own decoder by {worst:?}", case.name);
    }
}

#[test]
fn meshopt_round_trips_through_the_rust_encoders() {
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    let count = 1000;
    let stride = 16;
    let raw: Vec<u8> =
        (0..count * stride).map(|i| if i % 4 == 3 { 0 } else { ((rng.next() % 7) as u8).wrapping_add((i / stride) as u8) }).collect();
    let bound = meshoptimizer::encode_vertex_buffer_bound(count, stride).unwrap();
    let mut encoded = vec![0u8; bound];
    let size = meshoptimizer::encode_vertex_buffer(&mut encoded, bound, &raw, count, stride).unwrap();
    let req = MeshoptRequest {
        file: String::new(),
        count: count as u64,
        byte_stride: stride as u64,
        mode: Mode::Attributes,
        filter: Filter::None,
    };
    assert_eq!(meshopt::decode(&encoded[..size], &req).unwrap(), raw);

    let indices: Vec<u32> = (0..300u32).flat_map(|t| [t, t + 1, t + 2]).collect();
    let bound = meshoptimizer::encode_index_buffer_bound(indices.len(), 302).unwrap();
    let mut encoded = vec![0u8; bound];
    let size = meshoptimizer::encode_index_buffer(&mut encoded, bound, &indices, indices.len()).unwrap();
    let req =
        MeshoptRequest { file: String::new(), count: indices.len() as u64, byte_stride: 4, mode: Mode::Triangles, filter: Filter::None };
    let decoded = meshopt::decode(&encoded[..size], &req).unwrap();
    let back: Vec<u32> = decoded.chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    // the index codec keeps each triangle but may rotate its corners
    let canonical = |t: &[u32]| {
        let first = (0..3).min_by_key(|k| t[*k]).unwrap_or(0);
        [t[first], t[(first + 1) % 3], t[(first + 2) % 3]]
    };
    let rotated: Vec<[u32; 3]> = back.chunks_exact(3).map(canonical).collect();
    assert_eq!(rotated, indices.chunks_exact(3).map(canonical).collect::<Vec<_>>());
}

#[test]
fn meshopt_refuses_requests_that_contradict_the_stream_or_the_limits() {
    let data = fixture("meshopt-positions-v1.bin");
    let base = MeshoptRequest { file: String::new(), count: 576, byte_stride: 12, mode: Mode::Attributes, filter: Filter::None };
    let with = |change: &dyn Fn(&mut MeshoptRequest)| {
        let mut request = base.clone();
        change(&mut request);
        meshopt::decode(&data, &request).unwrap_err()
    };
    assert_eq!(with(&|r| r.byte_stride = 6).code, "MESH_CODEC_CORRUPT");
    assert_eq!(with(&|r| r.byte_stride = 260).code, "MESH_CODEC_CORRUPT");
    assert_eq!(with(&|r| r.count = 5000).code, "MESH_CODEC_CORRUPT");
    assert_eq!(with(&|r| r.filter = Filter::Quaternion).code, "MESH_CODEC_CORRUPT");
    assert_eq!(with(&|r| r.count = 6_000_000).code, "MESH_CODEC_LIMIT");
    assert_eq!(with(&|r| r.count = u64::MAX).code, "MESH_CODEC_LIMIT");
    assert_eq!(with(&|r| (r.mode, r.byte_stride, r.count) = (Mode::Triangles, 4, 7)).code, "MESH_CODEC_CORRUPT");
    assert_eq!(with(&|r| (r.mode, r.byte_stride, r.count) = (Mode::Triangles, 4, 6_000_003)).code, "MESH_CODEC_LIMIT");
    assert_eq!(with(&|r| (r.mode, r.byte_stride, r.filter) = (Mode::Indices, 2, Filter::Octahedral)).code, "MESH_CODEC_CORRUPT");
    assert_eq!(with(&|r| (r.mode, r.byte_stride) = (Mode::Indices, 3)).code, "MESH_CODEC_CORRUPT");
    assert!(meshopt::decode(&[], &MeshoptRequest { count: 0, ..base.clone() }).unwrap().is_empty());
}

#[test]
fn draco_decodes_the_khronos_box_and_duck_within_their_accessor_bounds() {
    let semantics = |pairs: &[(&str, u32)]| pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect::<BTreeMap<_, _>>();
    let boxed = draco::decode(&fixture("khronos-box.drc"), &semantics(&[("NORMAL", 0), ("POSITION", 1)])).unwrap();
    assert_eq!((boxed.indices.len(), boxed.vertex_count), (36, 24));
    let position = &boxed.attributes["POSITION"];
    assert_eq!(position.components, 3);
    assert!(position.values.iter().all(|v| v.abs() <= 0.500_489 && v.abs() >= 0.499_5), "{:?}", position.values);
    for normal in boxed.attributes["NORMAL"].values.chunks_exact(3) {
        assert!((normal.iter().map(|v| v * v).sum::<f32>().sqrt() - 1.0).abs() < 0.01);
    }
    let duck = draco::decode(&fixture("khronos-duck.drc"), &semantics(&[("NORMAL", 0), ("POSITION", 1), ("TEXCOORD_0", 2)])).unwrap();
    assert_eq!((duck.indices.len(), duck.vertex_count), (12636, 2399));
    let (min, max) = ([-69.379_34f32, 9.848_53, -61.409_04], [96.260_74f32, 164.090_25, 54.029_73]);
    for p in duck.attributes["POSITION"].values.chunks_exact(3) {
        for axis in 0..3 {
            assert!(p[axis] >= min[axis] - 1e-3 && p[axis] <= max[axis] + 1e-3);
        }
    }
    let uv = &duck.attributes["TEXCOORD_0"];
    assert_eq!(uv.components, 2);
    assert!(uv.values.iter().all(|v| (0.019..=0.985).contains(v)));
    assert!(duck.indices.iter().all(|i| *i < 2399));
    let missing = draco::decode(&fixture("khronos-box.drc"), &semantics(&[("POSITION", 7)])).unwrap_err();
    assert_eq!(missing.code, "MESH_CODEC_CORRUPT");
}

fn grid(side: usize) -> (Vec<[f32; 3]>, Vec<u32>) {
    let mut points = Vec::new();
    for y in 0..side {
        for x in 0..side {
            points.push([x as f32 * 0.5, y as f32 * 0.5, ((x as f32) * 0.4).sin() * ((y as f32) * 0.3).cos()]);
        }
    }
    let mut triangles = Vec::new();
    for y in 0..side - 1 {
        for x in 0..side - 1 {
            let a = (y * side + x) as u32;
            let s = side as u32;
            triangles.extend_from_slice(&[a, a + s, a + 1, a + 1, a + s, a + s + 1]);
        }
    }
    (points, triangles)
}

fn encode_draco(points: &[[f32; 3]], triangles: &[u32], speed: i32) -> Vec<u8> {
    let mut mesh = Mesh::new();
    let mut positions = PointAttribute::new();
    positions.init(GeometryAttributeType::Position, 3, DataType::Float32, false, points.len());
    for (i, p) in points.iter().enumerate() {
        for (c, v) in p.iter().enumerate() {
            positions.buffer_mut().write((i * 3 + c) * 4, &v.to_le_bytes());
        }
    }
    mesh.add_attribute(positions);
    mesh.set_num_faces(triangles.len() / 3);
    for (f, t) in triangles.chunks_exact(3).enumerate() {
        mesh.set_face(FaceIndex(f as u32), [t[0].into(), t[1].into(), t[2].into()]);
    }
    let mut options = EncoderOptions::new();
    options.set_global_int("encoding_speed", speed);
    options.set_global_int("decoding_speed", speed);
    options.set_attribute_int(0, "quantization_bits", 16);
    let mut encoder = MeshEncoder::new();
    encoder.set_mesh(mesh);
    let mut buffer = EncoderBuffer::new();
    encoder.encode(&options, &mut buffer).unwrap();
    buffer.data().to_vec()
}

fn area(positions: &[f32], indices: &[u32]) -> f64 {
    let p = |i: u32| {
        let at = i as usize * 3;
        [f64::from(positions[at]), f64::from(positions[at + 1]), f64::from(positions[at + 2])]
    };
    indices
        .chunks_exact(3)
        .map(|t| {
            let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
            let (u, v) = ([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
            let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            0.5 * (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt()
        })
        .sum()
}

#[test]
fn draco_round_trips_through_the_rust_encoder_at_both_speed_extremes() {
    let (points, triangles) = grid(20);
    let flat: Vec<f32> = points.iter().flatten().copied().collect();
    let reference = area(&flat, &triangles);
    for speed in [0, 10] {
        let encoded = encode_draco(&points, &triangles, speed);
        let decoded = draco::decode(&encoded, &BTreeMap::from([("POSITION".to_string(), 0)])).unwrap();
        assert_eq!(decoded.indices.len(), triangles.len());
        let position = &decoded.attributes["POSITION"].values;
        // 16-bit quantization over a 9.5-unit extent: every decoded point lies on an input grid point within 2e-4.
        for p in position.chunks_exact(3) {
            let (x, y) = ((p[0] / 0.5).round() as usize, (p[1] / 0.5).round() as usize);
            let q = points[y * 20 + x];
            assert!((p[0] - q[0]).abs() < 2e-4 && (p[1] - q[1]).abs() < 2e-4 && (p[2] - q[2]).abs() < 2e-4);
        }
        assert!((area(position, &decoded.indices) - reference).abs() < 1e-3 * reference);
    }
}

/// Every prefix and thousands of garbled copies of every fixture must decode or fail with a named code; a panic fails the test.
#[test]
fn hostile_streams_fail_with_a_named_code_and_never_panic() {
    let mut rng = Rng(0x2545_f491_4f6c_dd1d);
    let check = |result: Result<usize, llull_meshcodec::CodecError>| {
        if let Err(error) = result {
            assert!(error.code == "MESH_CODEC_CORRUPT" || error.code == "MESH_CODEC_LIMIT", "{error:?}");
        }
    };
    let attributes = BTreeMap::from([("NORMAL".to_string(), 0), ("POSITION".to_string(), 1), ("TEXCOORD_0".to_string(), 2)]);
    for name in ["khronos-box.drc", "khronos-duck.drc"] {
        let stream = fixture(name);
        let step = (stream.len() / 400).max(1);
        for cut in (0..stream.len()).step_by(step) {
            check(draco::decode(&stream[..cut], &attributes).map(|d| d.indices.len()));
        }
        for _ in 0..1500 {
            let mut garbled = stream.clone();
            for _ in 0..1 + rng.next() % 8 {
                let at = (rng.next() as usize) % garbled.len();
                garbled[at] = rng.next() as u8;
            }
            check(draco::decode(&garbled, &attributes).map(|d| d.indices.len()));
        }
    }
    for case in cases() {
        let stream = fixture(&format!("meshopt-{}.bin", case.name));
        for cut in 0..stream.len() {
            check(meshopt::decode(&stream[..cut], &request(&case)).map(|d| d.len()));
        }
        for _ in 0..500 {
            let mut garbled = stream.clone();
            for _ in 0..1 + rng.next() % 8 {
                let at = (rng.next() as usize) % garbled.len();
                garbled[at] = rng.next() as u8;
            }
            check(meshopt::decode(&garbled, &request(&case)).map(|d| d.len()));
        }
    }
    let noise: Vec<u8> = (0..4096).map(|_| rng.next() as u8).collect();
    check(draco::decode(&noise, &attributes).map(|d| d.indices.len()));
    check(draco::decode(b"DRACO\x02\x02\x01\x01\x00\xff\xff\xff\xff\x0f", &attributes).map(|d| d.indices.len()));
}

fn job_folder(tag: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("llull-meshcodec-test-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    folder
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

#[test]
fn the_job_writes_one_output_per_request_in_the_contract_layout() {
    let folder = job_folder("ok");
    std::fs::write(folder.join("in-0"), fixture("meshopt-triangles-u16.bin")).unwrap();
    std::fs::write(folder.join("in-1"), fixture("khronos-box.drc")).unwrap();
    let job = serde_json::json!({
        "version": 1,
        "meshopt": [{ "file": "in-0", "count": 3174, "byteStride": 2, "mode": "TRIANGLES", "filter": "NONE" }],
        "draco": [{ "file": "in-1", "attributes": { "POSITION": 1, "NORMAL": 0 } }],
    });
    std::fs::write(folder.join("job.json"), job.to_string()).unwrap();
    let outputs = run(&folder).unwrap();
    assert_eq!(outputs.iter().map(|o| o.path.as_str()).collect::<Vec<_>>(), ["meshopt-0.bin", "draco-0.bin"]);
    assert_eq!(std::fs::read(folder.join("meshopt-0.bin")).unwrap(), fixture("meshopt-triangles-u16.expected"));
    let bin = std::fs::read(folder.join("draco-0.bin")).unwrap();
    assert_eq!((u32_at(&bin, 0), u32_at(&bin, 4)), (36, 2));
    let mut at = 8 + 36 * 4;
    for name in ["NORMAL", "POSITION"] {
        let length = u32_at(&bin, at) as usize;
        assert_eq!(&bin[at + 4..at + 4 + length], name.as_bytes());
        at += 4 + length;
        assert_eq!((u32_at(&bin, at), u32_at(&bin, at + 4)), (3, 24));
        at += 8 + 24 * 3 * 4;
    }
    assert_eq!(at, bin.len());
    assert_eq!(outputs[1].sha256, llull_protocol::sha256_hex(&bin));
    std::fs::remove_dir_all(&folder).unwrap();
}

#[test]
fn the_job_names_the_failing_request_and_refuses_paths_and_bad_versions() {
    let folder = job_folder("bad");
    std::fs::write(folder.join("in-0"), [0u8; 32]).unwrap();
    let write = |job: serde_json::Value| std::fs::write(folder.join("job.json"), job.to_string()).unwrap();
    write(serde_json::json!({ "version": 1, "meshopt": [], "draco": [{ "file": "in-0", "attributes": { "POSITION": 0 } }] }));
    let error = run(&folder).unwrap_err();
    assert_eq!(error.code, "MESH_CODEC_CORRUPT");
    assert!(error.message.starts_with("draco[0]: "), "{}", error.message);
    write(serde_json::json!({ "version": 1, "meshopt": [], "draco": [{ "file": "../in-0", "attributes": {} }] }));
    assert_eq!(run(&folder).unwrap_err().code, "MESH_CODEC_JOB_INVALID");
    write(serde_json::json!({ "version": 2, "meshopt": [], "draco": [] }));
    assert_eq!(run(&folder).unwrap_err().code, "MESH_CODEC_JOB_INVALID");
    write(
        serde_json::json!({ "version": 1, "meshopt": [{ "file": "in-0", "count": 1, "byteStride": 4, "mode": "SPLINES", "filter": "NONE" }], "draco": [] }),
    );
    assert_eq!(run(&folder).unwrap_err().code, "MESH_CODEC_JOB_INVALID");
    std::fs::remove_dir_all(&folder).unwrap();
}

/// `cargo test --release -p llull-meshcodec -- --ignored --nocapture throughput`: decode speed of the decoders on a 1M-triangle grid.
#[test]
#[ignore]
fn throughput() {
    let (points, triangles) = grid(708);
    let flat: Vec<u8> = points.iter().flatten().flat_map(|v| v.to_le_bytes()).collect();
    let count = points.len();
    let bound = meshoptimizer::encode_vertex_buffer_bound(count, 12).unwrap();
    let mut encoded = vec![0u8; bound];
    let size = meshoptimizer::encode_vertex_buffer(&mut encoded, bound, &flat, count, 12).unwrap();
    let req = MeshoptRequest { file: String::new(), count: count as u64, byte_stride: 12, mode: Mode::Attributes, filter: Filter::None };
    let started = std::time::Instant::now();
    meshopt::decode(&encoded[..size], &req).unwrap();
    let seconds = started.elapsed().as_secs_f64();
    eprintln!("meshopt vertex decode: {:.0} MB/s of output ({} vertices)", flat.len() as f64 / seconds / 1e6, count);
    let bound = meshoptimizer::encode_index_buffer_bound(triangles.len(), count).unwrap();
    let mut encoded = vec![0u8; bound];
    let size = meshoptimizer::encode_index_buffer(&mut encoded, bound, &triangles, triangles.len()).unwrap();
    let req =
        MeshoptRequest { file: String::new(), count: triangles.len() as u64, byte_stride: 4, mode: Mode::Triangles, filter: Filter::None };
    let started = std::time::Instant::now();
    meshopt::decode(&encoded[..size], &req).unwrap();
    let seconds = started.elapsed().as_secs_f64();
    eprintln!(
        "meshopt index decode: {:.0} MB/s of output ({} triangles)",
        triangles.len() as f64 * 4.0 / seconds / 1e6,
        triangles.len() / 3
    );
    let encoded = encode_draco(&points, &triangles, 5);
    let started = std::time::Instant::now();
    let decoded = draco::decode(&encoded, &BTreeMap::from([("POSITION".to_string(), 0)])).unwrap();
    let seconds = started.elapsed().as_secs_f64();
    let out = (decoded.indices.len() + decoded.attributes["POSITION"].values.len()) * 4;
    eprintln!(
        "draco decode: {:.0} MB/s of output, {:.1} MB/s of stream ({} triangles, {} stream bytes, {:.0} ms)",
        out as f64 / seconds / 1e6,
        encoded.len() as f64 / seconds / 1e6,
        decoded.indices.len() / 3,
        encoded.len(),
        seconds * 1e3
    );
}
