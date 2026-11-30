//! llull-meshtile: manifest invariants (children inside their parent, the leaves partition the input exactly, every tile within the budget,
//! errors non-increasing with the level), determinism across thread counts and runs, a small part dropped by clustering counted in the
//! error, the job folder and the store (cache hit, atomic layout), refusals, a non-manifold soup, and a ~1M-triangle build.

use llull_meshtile::input::{content_key, Input};
use llull_meshtile::store::Manifest;
use llull_meshtile::{build, run, tile, Built};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// A wavy height-field grid of `side` x `side` vertices with a colour per row band.
fn grid(side: u32) -> (Vec<f32>, Vec<u32>, Vec<u32>) {
    let mut positions = Vec::new();
    for y in 0..side {
        for x in 0..side {
            let (fx, fy) = (x as f32 * 0.1, y as f32 * 0.1);
            positions.extend_from_slice(&[fx, fy, (fx * 1.3).sin() * (fy * 0.7).cos()]);
        }
    }
    let mut indices = Vec::new();
    let mut colors = Vec::new();
    for y in 0..side - 1 {
        for x in 0..side - 1 {
            let a = y * side + x;
            indices.extend_from_slice(&[a, a + 1, a + side, a + 1, a + side + 1, a + side]);
            let color = if (y / 16) % 2 == 0 { 0xc05030 } else { 0x3070c0 };
            colors.extend_from_slice(&[color, color]);
        }
    }
    (positions, indices, colors)
}

fn bytes_of<T: Copy>(values: &[T], to: fn(T) -> [u8; 4]) -> Vec<u8> {
    values.iter().flat_map(|v| to(*v)).collect()
}

fn input(positions: &[f32], indices: &[u32], colors: &[u32], budget: u32) -> Input {
    input_with_members(positions, indices, colors, &[], budget)
}

fn input_with_members(positions: &[f32], indices: &[u32], colors: &[u32], members: &[u32], budget: u32) -> Input {
    let key = content_key(
        &bytes_of(positions, f32::to_le_bytes),
        &bytes_of(indices, u32::to_le_bytes),
        &bytes_of(colors, u32::to_le_bytes),
        &bytes_of(members, u32::to_le_bytes),
        budget,
    );
    Input {
        positions: positions.iter().map(|v| f64::from(*v)).collect(),
        indices: indices.to_vec(),
        colors: colors.to_vec(),
        members: members.to_vec(),
        max_triangles_per_tile: budget,
        store: PathBuf::new(),
        key,
    }
}

type Triangle = [[u32; 3]; 3];

/// A triangle as its corner positions (bit patterns), rotated so the smallest corner comes first (winding kept).
fn canonical(corners: [[f32; 3]; 3]) -> Triangle {
    let bits = corners.map(|c| c.map(f32::to_bits));
    let first = (0..3).min_by_key(|k| bits[*k]).unwrap();
    [bits[first], bits[(first + 1) % 3], bits[(first + 2) % 3]]
}

fn check_invariants(built: &Built, positions: &[f32], indices: &[u32], colors: &[u32], budget: u64) {
    let manifest = &built.manifest;
    let files: HashMap<&str, &Vec<u8>> = built.files.iter().map(|(name, bytes)| (name.as_str(), bytes)).collect();
    assert_eq!(manifest.tiles[0].parent, None);
    assert_eq!(manifest.triangles, (indices.len() / 3) as u64);
    assert_eq!(manifest.root_error, manifest.tiles[0].geometric_error);
    let mut leaves: Vec<(Triangle, [u8; 3])> = Vec::new();
    for (id, tile) in manifest.tiles.iter().enumerate() {
        assert_eq!(tile.id as usize, id);
        assert_eq!(tile.file, format!("{id}.bin"));
        assert!(tile.triangles <= budget, "tile {id} holds {} triangles", tile.triangles);
        let (p, i, c) = tile::decode(files[tile.file.as_str()]).unwrap();
        assert_eq!((i.len() / 3) as u64, tile.triangles);
        for v in p.chunks_exact(3) {
            assert!((0..3).all(|axis| tile.bounds.min[axis] <= f64::from(v[axis]) && f64::from(v[axis]) <= tile.bounds.max[axis]));
        }
        for &child in &tile.children {
            let child = &manifest.tiles[child as usize];
            assert_eq!((child.parent, child.level), (Some(tile.id), tile.level + 1));
            assert!(tile.bounds.contains(&child.bounds), "child {} is outside tile {id}", child.id);
            assert!(child.geometric_error <= tile.geometric_error, "the error grows from tile {id} to {}", child.id);
        }
        if tile.children.is_empty() {
            assert_eq!(tile.geometric_error, 0.0);
            for t in i.chunks_exact(3) {
                let corner = |k: usize| [p[t[k] as usize * 3], p[t[k] as usize * 3 + 1], p[t[k] as usize * 3 + 2]];
                leaves.push((canonical([corner(0), corner(1), corner(2)]), c[t[0] as usize]));
            }
        } else {
            assert!(tile.geometric_error >= 0.0 && tile.geometric_error.is_finite());
        }
    }
    let mut expected: Vec<(Triangle, [u8; 3])> = indices
        .chunks_exact(3)
        .zip(colors)
        .map(|(t, color)| {
            let corner = |k: usize| [positions[t[k] as usize * 3], positions[t[k] as usize * 3 + 1], positions[t[k] as usize * 3 + 2]];
            (canonical([corner(0), corner(1), corner(2)]), [(color >> 16) as u8, (color >> 8) as u8, *color as u8])
        })
        .collect();
    leaves.sort_unstable();
    expected.sort_unstable();
    assert!(leaves == expected, "the leaves do not partition the input triangles");
}

#[test]
fn a_small_grid_tiles_with_every_manifest_invariant() {
    let (positions, indices, colors) = grid(101);
    let built = build(&input(&positions, &indices, &colors, 1024), &mut |_, _| {});
    assert!(built.manifest.levels() >= 3, "{} levels", built.manifest.levels());
    check_invariants(&built, &positions, &indices, &colors, 1024);
    let diag = 14.2;
    assert!(built.manifest.root_error > 0.0 && built.manifest.root_error < 0.05 * diag, "root error {}", built.manifest.root_error);
}

#[test]
fn the_build_does_not_depend_on_the_thread_count() {
    let (positions, indices, colors) = grid(64);
    assert_same_on_one_and_four_threads(&input(&positions, &indices, &colors, 512));
}

fn built_with(job: &Input, threads: usize) -> Built {
    let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
    pool.install(|| build(job, &mut |_, _| {}))
}

fn assert_same_on_one_and_four_threads(job: &Input) {
    let (one, four) = (built_with(job, 1), built_with(job, 4));
    assert_eq!(serde_json::to_string(&one.manifest).unwrap(), serde_json::to_string(&four.manifest).unwrap());
    assert!(one.files == four.files);
}

#[test]
fn a_non_manifold_soup_is_tiled_within_the_budget() {
    let (positions, indices, colors) = grid(60);
    // every triangle twice, the copy flipped: edges with four faces
    let flipped: Vec<u32> = indices.chunks_exact(3).flat_map(|t| [t[0], t[2], t[1]]).collect();
    let soup = [indices.clone(), flipped].concat();
    let soup_colors = [colors.clone(), colors.clone()].concat();
    let built = build(&input(&positions, &soup, &soup_colors, 600), &mut |_, _| {});
    check_invariants(&built, &positions, &soup, &soup_colors, 600);
}

/// A flat `side` x `side` plate of unit cells at z = 0 (two triangles per cell) plus a tiny flat square of `extent` lying 0.001 above its
/// middle whose two triangles are given twice (a non-manifold soup, so every merge holding it is clustered, and clustering drops it).
fn plate_with_a_tiny_part(side: u32, extent: f32) -> (Vec<f32>, Vec<u32>, Vec<u32>) {
    let mut positions = Vec::new();
    for y in 0..=side {
        for x in 0..=side {
            positions.extend_from_slice(&[x as f32, y as f32, 0.0]);
        }
    }
    let row = side + 1;
    let mut indices = Vec::new();
    for y in 0..side {
        for x in 0..side {
            let a = y * row + x;
            indices.extend_from_slice(&[a, a + 1, a + row, a + 1, a + row + 1, a + row]);
        }
    }
    let base = (positions.len() / 3) as u32;
    let (cx, cy) = (side as f32 * 0.5 + 0.25, side as f32 * 0.5 + 0.25);
    for (dx, dy) in [(0.0, 0.0), (extent, 0.0), (0.0, extent), (extent, extent)] {
        positions.extend_from_slice(&[cx + dx, cy + dy, 0.001]);
    }
    for _ in 0..2 {
        indices.extend_from_slice(&[base, base + 1, base + 2, base + 1, base + 3, base + 2]);
    }
    let colors = vec![0x808080; indices.len() / 3];
    (positions, indices, colors)
}

/// The error of every inner tile holding the tiny part is at least the part's size, though no tile surface is far from the input (the
/// part vanished: a one-sided tile-to-input distance misses it).
#[test]
fn a_part_dropped_by_clustering_raises_the_error_to_its_size() {
    let extent = 0.3;
    let (positions, indices, colors) = plate_with_a_tiny_part(16, extent);
    let built = build(&input(&positions, &indices, &colors, 64), &mut |_, _| {});
    check_invariants(&built, &positions, &indices, &colors, 64);
    let root = &built.manifest.tiles[0];
    let (p, _, _) = tile::decode(&built.files[0].1).unwrap();
    assert!(p.chunks_exact(3).all(|v| v[2].abs() < 0.002), "the root keeps only the plate");
    assert!(root.geometric_error >= f64::from(extent), "root error {} is below the tiny part's size {extent}", root.geometric_error);
}

/// The same input twice, and on one or four threads, gives the same manifest and the same tile bytes.
#[test]
fn the_build_is_deterministic() {
    let (positions, indices, colors) = plate_with_a_tiny_part(16, 0.3);
    let job = input(&positions, &indices, &colors, 64);
    let (first, second) = (build(&job, &mut |_, _| {}), build(&job, &mut |_, _| {}));
    assert_eq!(first.manifest, second.manifest);
    assert!(first.files == second.files);
    assert_same_on_one_and_four_threads(&job);
}

/// A flat `side` x `side` plate at z = 0 plus a tiny closed tetrahedron (edge 0.05) floating `height` above its middle, its faces given
/// twice (non-manifold: every merge holding it is clustered, which collapses it).
fn plate_with_a_far_part(side: u32, height: f32) -> (Vec<f32>, Vec<u32>, Vec<u32>) {
    let (mut positions, mut indices, _) = plate_with_a_tiny_part(side, 0.0);
    indices.truncate((side * side * 6) as usize);
    positions.truncate(((side + 1) * (side + 1) * 3) as usize);
    let base = (positions.len() / 3) as u32;
    let (cx, cy) = (side as f32 * 0.5 + 0.3, side as f32 * 0.5 + 0.3);
    for (dx, dy, dz) in [(0.0, 0.0, 0.0), (0.05, 0.0, 0.0), (0.0, 0.05, 0.0), (0.0, 0.0, 0.05)] {
        positions.extend_from_slice(&[cx + dx, cy + dy, height + dz]);
    }
    for _ in 0..2 {
        indices.extend_from_slice(&[
            base,
            base + 2,
            base + 1,
            base,
            base + 1,
            base + 3,
            base + 1,
            base + 2,
            base + 3,
            base,
            base + 3,
            base + 2,
        ]);
    }
    let colors = vec![0x808080; indices.len() / 3];
    (positions, indices, colors)
}

/// A part lost far from the kept surface (5 above a plate of 32,768 triangles, more than the input-to-tile samples cover one by one):
/// the root error is at least its distance. (`measure` tests the case where no strided sample lands on the part.)
#[test]
fn a_part_dropped_far_from_the_kept_surface_raises_the_error_to_its_distance() {
    let height = 5.0;
    let (positions, indices, colors) = plate_with_a_far_part(128, height);
    let built = build(&input(&positions, &indices, &colors, 4096), &mut |_, _| {});
    check_invariants(&built, &positions, &indices, &colors, 4096);
    let (p, _, _) = tile::decode(&built.files[0].1).unwrap();
    assert!(p.chunks_exact(3).all(|v| v[2].abs() < 0.002), "the root keeps only the plate");
    let root = &built.manifest.tiles[0];
    assert!(root.geometric_error >= f64::from(height), "root error {} is below the part's distance {height}", root.geometric_error);
}

fn job_folder(tag: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("llull-meshtile-test-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    folder
}

fn write_job(folder: &Path, positions: &[f32], indices: &[u32], colors: &[u32], budget: u32, store: &Path) {
    std::fs::write(folder.join("positions.f32"), bytes_of(positions, f32::to_le_bytes)).unwrap();
    std::fs::write(folder.join("indices.u32"), bytes_of(indices, u32::to_le_bytes)).unwrap();
    std::fs::write(folder.join("colors.u32"), bytes_of(colors, u32::to_le_bytes)).unwrap();
    let job = serde_json::json!({ "version": 1, "maxTrianglesPerTile": budget, "store": store.to_str().unwrap() });
    std::fs::write(folder.join("job.json"), job.to_string()).unwrap();
}

#[test]
fn the_job_writes_the_set_into_the_store_and_a_rebuild_is_a_cache_hit() {
    let folder = job_folder("store");
    let store = folder.join("store");
    let (positions, indices, colors) = grid(40);
    write_job(&folder, &positions, &indices, &colors, 256, &store);
    let mut events = Vec::new();
    let outputs = run(&folder, &mut events).unwrap();
    assert_eq!(outputs[0].path, "result.json");
    let result: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("result.json")).unwrap()).unwrap();
    let key = result["key"].as_str().unwrap().to_string();
    assert_eq!(key.len(), 64);
    assert_eq!((result["cached"].as_bool(), result["triangles"].as_u64()), (Some(false), Some(39 * 39 * 2)));
    let set = store.join(&key);
    let manifest: Manifest = serde_json::from_slice(&std::fs::read(set.join("manifest.json")).unwrap()).unwrap();
    assert_eq!(result["tiles"].as_u64(), Some(manifest.tiles.len() as u64));
    assert_eq!(result["levels"].as_u64(), Some(u64::from(manifest.levels())));
    assert_eq!(result["rootError"].as_f64(), Some(manifest.root_error));
    for tile in &manifest.tiles {
        assert!(set.join(&tile.file).is_file());
    }
    let entries: Vec<String> = std::fs::read_dir(&store).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    assert_eq!(entries, std::slice::from_ref(&key), "no temporary folder is left behind");
    assert!(String::from_utf8(events).unwrap().lines().any(|line| line.contains("\"level 0\"")));

    let stamp = std::fs::metadata(set.join("manifest.json")).unwrap().modified().unwrap();
    run(&folder, &mut Vec::new()).unwrap();
    let again: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("result.json")).unwrap()).unwrap();
    assert_eq!((again["key"].as_str(), again["cached"].as_bool()), (Some(key.as_str()), Some(true)));
    assert_eq!(std::fs::metadata(set.join("manifest.json")).unwrap().modified().unwrap(), stamp);

    // other options are another key
    write_job(&folder, &positions, &indices, &colors, 512, &store);
    run(&folder, &mut Vec::new()).unwrap();
    let other: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("result.json")).unwrap()).unwrap();
    assert_ne!(other["key"].as_str(), Some(key.as_str()));
    std::fs::remove_dir_all(&folder).unwrap();
}

#[test]
fn malformed_jobs_are_refused_with_a_named_code() {
    let folder = job_folder("bad");
    let store = folder.join("store");
    let (positions, indices, colors) = grid(5);
    let refuse = |positions: &[f32], indices: &[u32], colors: &[u32], budget: u32| {
        write_job(&folder, positions, indices, colors, budget, &store);
        run(&folder, &mut Vec::new()).unwrap_err()
    };
    assert_eq!(refuse(&positions, &indices, &colors, 8).code, "MESH_TILES_INPUT");
    assert_eq!(refuse(&positions, &indices, &colors[1..], 256).code, "MESH_TILES_INPUT");
    assert_eq!(refuse(&positions, &[0, 1, 999], &[0], 256).code, "MESH_TILES_INPUT");
    assert_eq!(refuse(&positions, &[], &[], 256).code, "MESH_TILES_INPUT");
    let mut nan = positions.clone();
    nan[4] = f32::NAN;
    assert!(refuse(&nan, &indices, &colors, 256).message.contains("not finite"));
    std::fs::write(folder.join("job.json"), "{\"version\":2,\"maxTrianglesPerTile\":256,\"store\":\"x\"}").unwrap();
    assert_eq!(run(&folder, &mut Vec::new()).unwrap_err().code, "MESH_TILES_INPUT");
    assert!(!store.exists());
    std::fs::remove_dir_all(&folder).unwrap();
}

/// ~1M triangles at the default budget (65,536): the scale RV-M5 links tile at. Prints the build time.
#[test]
fn a_million_triangles_tile_at_the_default_budget() {
    let (positions, indices, colors) = grid(708);
    let started = std::time::Instant::now();
    let built = build(&input(&positions, &indices, &colors, 65_536), &mut |_, _| {});
    let seconds = started.elapsed().as_secs_f64();
    eprintln!(
        "meshtiles: {} triangles -> {} tiles, {} levels, root error {:.5} in {seconds:.2} s",
        indices.len() / 3,
        built.manifest.tiles.len(),
        built.manifest.levels(),
        built.manifest.root_error
    );
    check_invariants(&built, &positions, &indices, &colors, 65_536);
    assert!(built.manifest.tiles.len() > 16);
}

/// The member of the grid's triangle `t`: the row band of 16 quads, so every member is a connected strip.
fn band_members(side: u32) -> Vec<u32> {
    (0..side - 1).flat_map(|y| std::iter::repeat_n(y / 16, 2 * (side - 1) as usize)).collect()
}

#[test]
fn a_member_channel_reaches_every_tile_and_changes_the_key_only_when_present() {
    let (positions, indices, colors) = grid(65);
    let members = band_members(65);
    let plain = input(&positions, &indices, &colors, 512);
    let tagged = input_with_members(&positions, &indices, &colors, &members, 512);
    assert_ne!(plain.key, tagged.key);
    let (built_plain, built) = (build(&plain, &mut |_, _| {}), build(&tagged, &mut |_, _| {}));
    assert!(!built_plain.manifest.members && built.manifest.members);
    let again = build(&tagged, &mut |_, _| {});
    assert_eq!(built.files, again.files);
    let files: HashMap<&str, &Vec<u8>> = built.files.iter().map(|(name, bytes)| (name.as_str(), bytes)).collect();
    let plain_files: HashMap<&str, &Vec<u8>> = built_plain.files.iter().map(|(name, bytes)| (name.as_str(), bytes)).collect();
    assert!(built.manifest.tiles.len() > 1);
    for tile_entry in &built.manifest.tiles {
        let (p, i, _, members) = tile::decode_with_members(files[tile_entry.file.as_str()]).unwrap();
        let members = members.expect("a job with members writes version 2 tiles");
        assert_eq!(members.len(), p.len() / 3);
        assert!(members.iter().all(|m| *m < 4), "every vertex names one of the 4 bands");
        assert_eq!(i.len() / 3, tile_entry.triangles as usize);
        assert!(tile::decode_with_members(plain_files[tile_entry.file.as_str()]).unwrap().3.is_none());
    }
    // leaves hold the exact input members: the leaf triangles' members, counted, equal the input's
    let mut seen = [0u64; 4];
    for tile_entry in built.manifest.tiles.iter().filter(|t| t.children.is_empty()) {
        let (_, i, _, members) = tile::decode_with_members(files[tile_entry.file.as_str()]).unwrap();
        let members = members.unwrap();
        for corner in i.chunks_exact(3) {
            seen[members[corner[0] as usize] as usize] += 1;
        }
    }
    let mut expected = [0u64; 4];
    for m in &members {
        expected[*m as usize] += 1;
    }
    assert_eq!(seen, expected);
}

#[test]
fn the_job_folder_reads_members_u32_and_refuses_a_wrong_count() {
    let folder = job_folder("members");
    let store = folder.join("store");
    let (positions, indices, colors) = grid(5);
    write_job(&folder, &positions, &indices, &colors, 256, &store);
    let members: Vec<u32> = (0..colors.len() as u32).map(|t| t % 3).collect();
    std::fs::write(folder.join("members.u32"), bytes_of(&members, u32::to_le_bytes)).unwrap();
    run(&folder, &mut Vec::new()).unwrap();
    let result = std::fs::read_to_string(folder.join("result.json")).unwrap();
    assert!(result.contains("\"members\":true"), "{result}");
    std::fs::write(folder.join("members.u32"), bytes_of(&members[1..], u32::to_le_bytes)).unwrap();
    let error = run(&folder, &mut Vec::new()).unwrap_err();
    assert_eq!(error.code, "MESH_TILES_INPUT");
    assert!(error.message.contains("members.u32"));
    std::fs::remove_dir_all(&folder).unwrap();
}
