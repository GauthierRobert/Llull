/**
 * Independent reference for the rotating uniform cantilever (Euler-Bernoulli, no shear or rotary inertia): the Ritz solution of
 *   EI w'''' - (T w')' + rho A w_tt = 0 (flap, bending parallel to the rotation axis), T(x) = rho A Omega^2 [e L (L - x) + (L^2 - x^2) / 2],
 * and, for bending in the rotation plane (lag), the extra softening term - rho A Omega^2 w. Basis xi^(i+2) (clamped end), exact integrals.
 * In nondimensional form (K0 + gamma Kg) a = lambda M a with lambda = omega^2 rho A L^4 / EI, gamma = Omega^2 rho A L^4 / EI, e = hub radius / L.
 * Southwell: omega^2 = omega0^2 + K Omega^2 with K = 1.1933 for the first flap mode at e = 0 (Wright, Smith, Thresher, Wang, J. Appl. Mech. 49, 1982, 197-202).
 */

const BASIS = 7;

/** Eigenvalues of the symmetric pencil (K, M), ascending: Cholesky of M, then cyclic Jacobi on L^-1 K L^-T. */
function pencilEigenvalues(K: number[][], M: number[][]): number[] {
  const n = K.length;
  const L = Array.from({ length: n }, () => Array<number>(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let sum = M[i]?.[j] ?? 0;
      for (let k = 0; k < j; k++) sum -= (L[i]?.[k] ?? 0) * (L[j]?.[k] ?? 0);
      (L[i] as number[])[j] = i === j ? Math.sqrt(sum) : sum / (L[j]?.[j] ?? 1);
    }
  const forward = (b: number[]): number[] => {
    const x = Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) {
      let sum = b[i] ?? 0;
      for (let k = 0; k < i; k++) sum -= (L[i]?.[k] ?? 0) * (x[k] ?? 0);
      x[i] = sum / (L[i]?.[i] ?? 1);
    }
    return x;
  };
  const columns = Array.from({ length: n }, (_, j) => forward(K.map((row) => row[j] ?? 0)));
  const C = Array.from({ length: n }, (_, i) => forward(columns.map((column) => column[i] ?? 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        const cpq = C[p]?.[q] ?? 0;
        off += cpq * cpq;
        if (cpq === 0) continue;
        const theta = ((C[q]?.[q] ?? 0) - (C[p]?.[p] ?? 0)) / (2 * cpq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const [a, b] = [C[k]?.[p] ?? 0, C[k]?.[q] ?? 0];
          (C[k] as number[])[p] = c * a - s * b;
          (C[k] as number[])[q] = s * a + c * b;
        }
        for (let k = 0; k < n; k++) {
          const [a, b] = [C[p]?.[k] ?? 0, C[q]?.[k] ?? 0];
          (C[p] as number[])[k] = c * a - s * b;
          (C[q] as number[])[k] = s * a + c * b;
        }
      }
    if (off < 1e-30) break;
  }
  return C.map((row, i) => row[i] ?? 0).sort((a, b) => a - b);
}

/** Lowest nondimensional eigenvalue lambda = omega^2 rho A L^4 / (EI) at gamma = Omega^2 rho A L^4 / (EI), hub ratio e, flap or lag bending. */
export function rotatingBeamLambda(hubRatio: number, gamma: number, plane: 'flap' | 'lag'): number {
  const K: number[][] = [];
  const M: number[][] = [];
  for (let i = 0; i < BASIS; i++) {
    K.push([]);
    M.push([]);
    for (let j = 0; j < BASIS; j++) {
      const a = i + 2;
      const b = j + 2;
      const m = a + b - 2;
      const stiffness = (a * (a - 1) * b * (b - 1)) / (a + b - 3);
      const tension = a * b * (hubRatio * (1 / (m + 1) - 1 / (m + 2)) + 0.5 * (1 / (m + 1) - 1 / (m + 3)));
      const mass = 1 / (a + b + 1);
      (K[i] as number[]).push(stiffness + gamma * tension - (plane === 'lag' ? gamma * mass : 0));
      (M[i] as number[]).push(mass);
    }
  }
  return pencilEigenvalues(K, M)[0] ?? Number.NaN;
}

/** Frequency of the rotating cantilever, Hz, for SI-consistent inputs (any one unit system): E, rho, section area / second moment, length, hub radius, speed in rev/min. */
export function rotatingBeamHz(input: {
  E: number;
  rho: number;
  area: number;
  inertia: number;
  length: number;
  hub: number;
  rpm: number;
  plane: 'flap' | 'lag';
}): number {
  const omega = (2 * Math.PI * input.rpm) / 60;
  const scale = (input.rho * input.area * input.length ** 4) / (input.E * input.inertia);
  const lambda = rotatingBeamLambda(input.hub / input.length, omega * omega * scale, input.plane);
  return Math.sqrt(Math.max(0, lambda) / scale) / (2 * Math.PI);
}
