//! The synthetic closed room of the bundle tests: an 8 x 6 x 3 m room with a cabinet, a ramp and a column, scanned from four stations.

use llull_cloud::cloud::Vec3;
use llull_cloud::kdtree::Rng;
use llull_cloud::linalg::{self, invert_affine, multiply, rigid, rotation_angle_deg, Mat4};
use llull_cloud::register::quaternion_matrix;

pub fn sample(rng: &mut Rng, n: usize, f: impl Fn(f64, f64) -> Vec3) -> Vec<Vec3> {
    (0..n).map(|_| f(rng.unit(), rng.unit())).collect()
}

/// An 8 x 6 x 3 room (floor, ceiling, four walls) with a cabinet, a ramp and a round column, 2 mm noise.
pub fn room() -> Vec<Vec3> {
    let mut rng = Rng::new(7);
    let mut p = Vec::new();
    p.extend(sample(&mut rng, 14000, |u, v| [u * 8.0, v * 6.0, 0.0]));
    p.extend(sample(&mut rng, 9000, |u, v| [u * 8.0, v * 6.0, 3.0]));
    p.extend(sample(&mut rng, 8000, |u, v| [u * 8.0, 0.0, v * 3.0]));
    p.extend(sample(&mut rng, 8000, |u, v| [u * 8.0, 6.0, v * 3.0]));
    p.extend(sample(&mut rng, 6000, |u, v| [0.0, u * 6.0, v * 3.0]));
    p.extend(sample(&mut rng, 6000, |u, v| [8.0, u * 6.0, v * 3.0]));
    p.extend(sample(&mut rng, 3000, |u, v| [2.0 + u * 1.2, 1.0 + v * 0.8, 1.1]));
    p.extend(sample(&mut rng, 2500, |u, v| [2.0 + u * 1.2, 1.0, v * 1.1]));
    p.extend(sample(&mut rng, 2000, |u, v| [2.0, 1.0 + u * 0.8, v * 1.1]));
    p.extend(sample(&mut rng, 4000, |u, v| [5.0 + u * 2.0, 3.5 + v * 1.5, u * 1.0]));
    p.extend(sample(&mut rng, 3000, |u, v| {
        let t = std::f64::consts::TAU * u;
        [6.0 + 0.35 * t.cos(), 1.5 + 0.35 * t.sin(), v * 3.0]
    }));
    let mut noise = Rng::new(99);
    p.iter()
        .map(|q| [q[0] + 0.004 * (noise.unit() - 0.5), q[1] + 0.004 * (noise.unit() - 0.5), q[2] + 0.004 * (noise.unit() - 0.5)])
        .collect()
}

pub const STATIONS: [([f64; 3], f64); 4] =
    [([1.5, 1.5, 1.2], 0.0), ([6.5, 1.5, 1.2], 70.0), ([6.5, 4.5, 1.2], 150.0), ([1.5, 4.5, 1.2], -100.0)];

/// Station k's frame in the room: rotation about z (with a small tilt) at its position.
pub fn station_pose(k: usize) -> Mat4 {
    let (position, yaw) = STATIONS[k];
    let half = yaw.to_radians() / 2.0;
    let tilt = 0.01 * k as f64;
    let q = [half.cos(), tilt, -tilt / 2.0, half.sin()];
    let length = q.iter().map(|v| v * v).sum::<f64>().sqrt();
    rigid(&quaternion_matrix(q.map(|v| v / length)), &position)
}

/// Station clouds as placed (each in its own frame, visibility ball radius 5.2 m) and the true correction of each to station 0's frame.
pub fn scene() -> (Vec<Vec<Vec3>>, Vec<Mat4>) {
    let world = room();
    let clouds = (0..4)
        .map(|k| {
            let inverse = invert_affine(&station_pose(k)).unwrap();
            world.iter().filter(|p| linalg::distance(p, &STATIONS[k].0) <= 5.2).map(|p| linalg::apply(&inverse, p)).collect()
        })
        .collect();
    let first = invert_affine(&station_pose(0)).unwrap();
    (clouds, (0..4).map(|k| multiply(&first, &station_pose(k))).collect())
}

pub fn relative(truth: &[Mat4], a: usize, b: usize) -> Mat4 {
    multiply(&invert_affine(&truth[a]).unwrap(), &truth[b])
}

/// Rotation (degrees) and translation (metres) of `found` against `truth`.
pub fn error(found: &Mat4, truth: &Mat4) -> (f64, f64) {
    let delta = multiply(&invert_affine(truth).unwrap(), found);
    (rotation_angle_deg(&delta), linalg::norm(&[delta[3], delta[7], delta[11]]))
}

fn surface(rng: &mut Rng, n: usize, f: impl Fn(f64, f64) -> Vec3) -> Vec<Vec3> {
    (0..n).map(|_| f(rng.unit(), rng.unit())).collect()
}

/// An asymmetric 6 x 4 x 2.5 m corner room (floor, two walls, a box, a ramp, a column, a slab), 2 mm noise; `seed` makes another sampling.
pub fn corner_room(seed: u64) -> Vec<Vec3> {
    let mut rng = Rng::new(seed);
    let mut pts = Vec::new();
    pts.extend(surface(&mut rng, 9000, |u, v| [u * 6.0, v * 4.0, 0.0]));
    pts.extend(surface(&mut rng, 6000, |u, v| [u * 6.0, 0.0, v * 2.5]));
    pts.extend(surface(&mut rng, 3000, |u, v| [0.0, u * 4.0, v * 2.5]));
    pts.extend(surface(&mut rng, 3000, |u, v| [2.0 + u, 1.0 + v * 1.5, 0.8]));
    pts.extend(surface(&mut rng, 3000, |u, v| [4.0 + u * 1.5, 2.0 + v, 0.1 + u * 1.2]));
    pts.extend(surface(&mut rng, 2000, |u, v| [2.0 + u, 1.0, v * 0.8]));
    pts.extend(surface(&mut rng, 2500, |u, v| {
        let t = std::f64::consts::TAU * u;
        [1.0 + 0.3 * t.cos(), 3.0 + 0.3 * t.sin(), v * 2.2]
    }));
    pts.extend(surface(&mut rng, 1500, |u, v| [4.8 + u * 0.15, 3.2 + v * 0.7, 0.05 + u * 0.1]));
    pts.extend(surface(&mut rng, 2000, |u, v| [5.5 + u * 0.5, 0.2 + v * 0.5, 0.05 * u]));
    let mut noise = Rng::new(seed ^ 0xABCD);
    pts.iter()
        .map(|p| [p[0] + 0.002 * (noise.unit() - 0.5), p[1] + 0.002 * (noise.unit() - 0.5), p[2] + 0.002 * (noise.unit() - 0.5)])
        .collect()
}

/// Windows (x0, x1, y0, y1) of the corner room each station sees; every pair of them shares at least half of the room.
const WINDOWS: [[f64; 4]; 5] =
    [[0.0, 6.0, 0.0, 4.0], [0.0, 4.5, 0.0, 4.0], [1.5, 6.0, 0.0, 4.0], [0.0, 6.0, 0.0, 3.0], [0.0, 6.0, 1.0, 4.0]];

/// Station k's frame in the room: a seeded rotation of up to about 70 degrees about a seeded axis and a shift of up to 4 m, so the stations
/// as placed are far from their truth.
pub fn corner_pose(k: usize) -> Mat4 {
    let mut rng = Rng::new(40 + k as u64);
    let axis = [rng.unit() - 0.5, rng.unit() - 0.5, rng.unit() + 0.5];
    let length = linalg::norm(&axis);
    let half = (20.0 + 50.0 * rng.unit()).to_radians() / 2.0;
    let q = [half.cos(), half.sin() * axis[0] / length, half.sin() * axis[1] / length, half.sin() * axis[2] / length];
    rigid(&quaternion_matrix(q), &[8.0 * (rng.unit() - 0.5), 8.0 * (rng.unit() - 0.5), 4.0 * (rng.unit() - 0.5)])
}

/// The five stations of the corner room, each in its own frame (a fresh sampling per station, cropped to its window), and the true correction of
/// each to station 0's frame.
pub fn corner_stations() -> (Vec<Vec<Vec3>>, Vec<Mat4>) {
    let clouds = (0..WINDOWS.len())
        .map(|k| {
            let inverse = invert_affine(&corner_pose(k)).unwrap();
            let w = WINDOWS[k];
            corner_room(k as u64 + 1)
                .iter()
                .filter(|p| p[0] >= w[0] && p[0] <= w[1] && p[1] >= w[2] && p[1] <= w[3])
                .map(|p| linalg::apply(&inverse, p))
                .collect()
        })
        .collect();
    let first = invert_affine(&corner_pose(0)).unwrap();
    (clouds, (0..WINDOWS.len()).map(|k| multiply(&first, &corner_pose(k))).collect())
}

/// Writes each station as an asset under `root` (through a CSV, 6 decimals) and returns the op job's `clouds` specs (identity `toDocument`).
pub fn station_specs(root: &std::path::Path, clouds: &[Vec<Vec3>]) -> Vec<serde_json::Value> {
    use llull_cloud::read::{read, ImportOptions};
    let mut specs = Vec::new();
    for (k, cloud) in clouds.iter().enumerate() {
        let key = k.to_string().repeat(64);
        let file = root.join(format!("s{k}.csv"));
        let text: String = std::iter::once("x_m,y_m,z_m".to_string())
            .chain(cloud.iter().map(|p| format!("{:.6},{:.6},{:.6}", p[0], p[1], p[2])))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&file, text).unwrap();
        let read_back = read(&file, &ImportOptions::default()).unwrap();
        let built = llull_cloud::asset::build(&read_back, &key, &"0".repeat(64), "s.csv", &ImportOptions::default()).unwrap();
        llull_cloud::asset::write(&built, &root.join(&key)).unwrap();
        specs.push(serde_json::json!({ "assetKey": key, "dir": root.join(&key), "toDocument": linalg::IDENTITY.to_vec() }));
    }
    specs
}

/// Runs one op job over `specs` and returns its parsed `result.json`.
pub fn run_job(
    root: &std::path::Path,
    specs: &[serde_json::Value],
    kind: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, llull_cloud::error::CloudError> {
    let job = serde_json::json!({ "version": 1, "kind": kind, "clouds": specs, "params": params });
    let folder = root.join(format!("job-{kind}"));
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("job.json"), job.to_string()).unwrap();
    llull_cloud::ops::run(&folder, &mut std::io::sink())
        .map(|_| serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(folder.join("result.json")).unwrap()).unwrap())
}
