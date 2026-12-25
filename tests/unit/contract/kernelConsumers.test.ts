import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { getCommand } from '@core/commands/registry';

/**
 * Static scan (TR-INT-09): a command that consumes the geometry kernel must be `requiresKernel` or `kernelOptional`, or `execute` stamps no
 * provenance on its result. A block of a `defineCommand(` file consumes the kernel when it reads `ctx.kernel` / `currentContext().kernel`
 * or calls one of KERNEL_HELPERS (exported helpers that take a `GeometryKernel` or read it from `ctx`). A hit before the file's first
 * `defineCommand(` (a file-level helper) counts for every command of the file.
 */
const KERNEL_HELPERS: readonly string[] = [
  'rebuildDerivedMeshes', // commands/persistence/derivedMeshes: re-evaluates omitted kernel-result meshes (load_document is kernelOptional)
  'resolveMassProperties', // geometry/resolveMassProperties: exact mass through ctx.kernel
  'bodyMassProperties', // geometry/bodyMassProperties: rigid-body mass through a kernel
  'surfaceSource', // domain-cae process/overhangSource: exact planar faces through a kernel, else facets (check_am_overhang is kernelOptional)
  'runFlight', // domain-dynamics flight/flightRun: the flight model's mass properties through a kernel
  'prepareVehicle', // domain-dynamics flight/flightRun: the same vehicle set-up (trim, linearisation) through a kernel
  'trustedResult', // domain-aero cfd/queryInput: the trusted CFD result (flow-surface staleness hash through a kernel when present), used by the host CFD query tools (no registry command)
  'compileSitlVehicle', // domain-dynamics flight/sitl/sitlVehicle: the SITL bridge's vehicle (prepareVehicle) through a kernel; host transport; sitl_bridge calls it with a null kernel, like the bridge
  'kernelEntityBounds', // geometry/kernelBounds: the kernel's tight box of a placed entity (measure_bounding_box is kernelOptional)
  'createBoundsReader', // geometry/kernelBounds: kernelEntityBounds per entity with a mesh-box fallback (align, distribute, stack_on, find_contacts, find_entities, section_box_report are kernelOptional)
  'exactLeafVolume',
  'massProvenance',
  'buildSimulationModel', // domain-dynamics: body mass properties through a kernel
  'staticChecks', // domain-dynamics
  'sourceMeshOf', // deform
  'tessellateAt', // geometry/exactMesh: kernel mesh at explicit deflections
  'withExactMesh', // geometry/exactMesh
  'exactOrMesh',
  'exactRecipe',
  'evaluateRecipe',
  'operandRecipe',
  'collectParts', // geometry/assemblyParts
  'recipeOfPart', // geometry/assemblyParts: an instance's solids as one recipe (boolean operands)
  'kernelContacts', // domain-cae corrosion/exactContacts: AABB contacts resolved through the kernel distance
  'openSolid', // geometry/pmiFeatures
  'createSolidLookup', // pmi/refresh
  'kernelStampOf', // persistence/kernelStamp
  'runModelChecks',
  'featureReferenceIssues',
  'blendStepIssue',
  'buildSurface', // domain-aero cfd
  'prepareSurface', // domain-aero cfd
  'flowQueryInput', // domain-aero cfd result queries (staleness re-prepares through the kernel)
  'recognitionOf',
  'machinedPart',
  'resolveFace',
  'facesNearPoints', // domain-cae vibroacoustics/faceResolve: exposure points to faces through a kernel
  'pickFaces',
  'applyReconcile', // plugins/host: extensions re-derive through the running command's kernel (called by execute / replay only)
  'bindFaces', // domain-cae shared/faceBinding: names of the faces under the points of an FE target
  'followFaces', // domain-cae shared/faceBinding
  'lostFaceCount', // domain-cae shared/faceBinding
  'followParts', // domain-cae shared/followParts: the plugin's reconcile
  'lostTargets', // domain-cae shared/followParts: conditions on faces that are gone (check_analysis is kernelOptional)
  'buildBodies',
  'lawIndex',
  'checkBlendFaces',
  'spokeReachOf',
  'shapeFindings',
  'readChamferLegs',
  'readProfileNotes',
  'diagonalOf',
  'modifyFailure',
  'realiseJoint',
  'overlapOf',
  'validateParts',
  'analyzeDeformed',
  'attachPmi',
  'blendRefusal',
  'blendSectionsOf',
  'buildFlowJob',
  'buildStepExport',
  'chainOf',
  'checkRadius',
  'checkVolume',
  'chordsToRadii',
  'classifyPair',
  'cliffEdgeOf',
  'cliffOutcome',
  'commitKernelResult',
  'creaseOfCorners',
  'depthToFace',
  'exportLegacyStep',
  'importProductPmi',
  'midsurfaceOf',
  'modificationFeature',
  'overshootFindings',
  'pairedMidsurface',
  'partMidsurfaceGeometry',
  'planExchange',
  'planStepAssembly',
  'planeStressDomain',
  'prepareCase',
  'prepareCaseWithStage',
  'prepareProfile',
  'resolveExtents',
  'resolveFeature',
  'resolvePlaneStress',
  'resolveShell',
  'resolveToolFace',
  'resultStaleness',
  'runAssemblyCheck',
  'sideFaces',
  'spineStations',
  'unionRecipe',
  'withFrames',
  // helpers that take the ExecutionContext and read ctx.kernel
  'runFaceBlend',
  'runFaceOp',
  'filletEach',
  'loadTarget',
  'extrudeText',
  'thinExtrude',
  'solidVolume',
  'limitPatchEntity',
  'childVolume',
  'exactKernel',
  'openFace',
  'wrapFaceAt',
  'solidTarget',
  'resolveOn',
  'placementFor',
];

/** Commands that read the kernel without being kernel-optional, each with the reason. */
const ALLOWLIST: Readonly<Record<string, string>> = {
  kernel_info: 'its data IS the kernel description (name, version, capabilities): a provenance on top would repeat it',
  set_modeling_tolerance: 'the kernel only names the stamp stored beside the tolerance; no geometry is computed',
  sitl_bridge:
    'compiles the vehicle with a null kernel (mesh mass properties), exactly as `llull sitl ardupilot` does, so the report is what the bridge flies; no kernel is read',
  set_mesh_storage: 'the kernel only names the stamp stored beside the setting; no geometry is computed',
};

const root = resolve(__dirname, '../../../packages');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry === 'node_modules' ? [] : sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

const files = readdirSync(root).flatMap((pkg) => {
  try {
    return sourceFiles(join(root, pkg, 'src'));
  } catch {
    return [];
  }
});

const KERNEL_READ = /(?:\bctx\??|\bcurrentContext\(\)\)?)\.kernel\b/;
const helperCall = new RegExp(`(?<!function )\\b(?:${KERNEL_HELPERS.join('|')})\\(`);

interface Consumer {
  readonly command: string;
  readonly file: string;
}

function commandName(text: string, expr: string): string {
  return /^'([^']+)'$/.exec(expr)?.[1] ?? new RegExp(`const ${expr} = '([^']+)'`).exec(text)?.[1] ?? expr;
}

interface Region {
  readonly name: string;
  readonly text: string;
}

/** The file cut at its top-level declarations (a line starting `function` / `const` / `export ...` at column 0). */
function regionsOf(text: string): Region[] {
  const heads = [...text.matchAll(/^(?:export )?(?:async )?(?:function|const|let) (\w+)/gm)];
  return heads.map((head, i) => ({ name: head[1] ?? '', text: text.slice(head.index, heads[i + 1]?.index ?? text.length) }));
}

/** Regions that read the kernel, directly or through another region of the file that does (fixpoint over same-file calls). */
function kernelRegions(regions: readonly Region[]): Set<string> {
  const reading = new Set(regions.filter((r) => KERNEL_READ.test(r.text) || helperCall.test(r.text)).map((r) => r.name));
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of regions) {
      if (reading.has(r.name)) continue;
      if ([...reading].some((name) => new RegExp(`(?<!function )\\b${name}\\(`).test(r.text))) grew = reading.add(r.name).has(r.name);
    }
  }
  return reading;
}

function consumers(): Consumer[] {
  const found: Consumer[] = [];
  for (const path of files) {
    const text = readFileSync(path, 'utf8');
    if (!text.includes('defineCommand(')) continue;
    const regions = regionsOf(text);
    const reading = kernelRegions(regions);
    const file = relative(root, path).split(sep).join('/');
    for (const region of regions) {
      if (!reading.has(region.name)) continue;
      for (const start of region.text.matchAll(/defineCommand\(\{\s*name: ([^,]+),/g)) {
        found.push({ command: commandName(text, (start[1] ?? '').trim()), file });
      }
    }
  }
  return found;
}

describe('kernel-consuming commands carry the kernel annotation (TR-INT-09)', () => {
  it('every command that reads the kernel is requiresKernel or kernelOptional, or allowlisted with a reason', () => {
    const missing = consumers().filter(({ command }) => {
      const annotations = getCommand(command)?.annotations;
      return annotations?.requiresKernel !== true && annotations?.kernelOptional !== true && ALLOWLIST[command] === undefined;
    });
    expect(missing.map(({ command, file }) => `${command} (${file})`).sort()).toEqual([]);
  });

  it('every allowlist entry names a real, unannotated command with a reason', () => {
    for (const [name, reason] of Object.entries(ALLOWLIST)) {
      expect(reason.length).toBeGreaterThan(10);
      const annotations = getCommand(name)?.annotations;
      expect(getCommand(name), name).toBeDefined();
      expect(annotations?.kernelOptional === true || annotations?.requiresKernel === true, name).toBe(false);
    }
  });

  it('KERNEL_HELPERS lists every exported function that takes a GeometryKernel parameter', () => {
    const exported = new Set<string>();
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      for (const m of text.matchAll(/export (?:async )?function (\w+)\s*(?:<[^>]*>)?\(([^)]*)\)/g)) {
        if (/\bkernel\??\s*:\s*(?:GeometryKernel|ExecutionContext)/.test(m[2] ?? '')) exported.add(m[1] ?? '');
      }
    }
    const unlisted = [...exported].filter((name) => !KERNEL_HELPERS.includes(name) && name !== 'guardedKernel'); // guardedKernel wraps the kernel, it does not consume it
    expect(unlisted.sort()).toEqual([]);
  });

  /** Files that define, forward or wrap tessellation itself (or only spell it in generated code): not consumers of a mesh's accuracy. */
  const MESH_INFRASTRUCTURE: ReadonlySet<string> = new Set([
    'core/src/geometry/entityTriangles.ts', // builds the triangles of an entity (and re-tessellates through withExactMesh)
    'core/src/geometry/exactMesh.ts', // the explicit-mesh helpers
    'core/src/geometry/shapeKernel.ts', // the caching kernel: forwards tessellate with its options
    'core/src/codegen/pythonRuntime.ts', // Python source text (CadQuery tessellate), not a kernel call
    'kernel-manifold/src/manifoldKernel.ts', // the Manifold kernel (ignores options; welded entityToTriangles input)
  ]);
  const MESH_CONSUMER = /\.tessellate\(|\bentityToTriangles\(|\bentityTrianglePositions\(/;
  const EXPLICIT_MESH = /\b(?:tessellateAt|withExactMesh)\b/;
  const DISPLAY_TAG = /@invariant display-mesh: \S.{20,}/;
  const relativePath = (path: string): string => relative(root, path).split(sep).join('/');

  it('every consumer of kernel.tessellate / entityToTriangles requests an explicit mesh (tessellateAt, withExactMesh) or states its accepted display-mesh bound', () => {
    const missing = files
      .map((path) => ({ path: relativePath(path), text: readFileSync(path, 'utf8') }))
      .filter(({ path, text }) => !MESH_INFRASTRUCTURE.has(path) && MESH_CONSUMER.test(text))
      .filter(({ text }) => !EXPLICIT_MESH.test(text) && !DISPLAY_TAG.test(text))
      .map(({ path }) => path);
    expect(missing).toEqual([]);
  });

  it('a display-mesh tag stays on a file that still reads a mesh (no stale bounds)', () => {
    const stale = files
      .map((path) => ({ path: relativePath(path), text: readFileSync(path, 'utf8') }))
      .filter(({ text }) => DISPLAY_TAG.test(text) && !MESH_CONSUMER.test(text))
      .map(({ path }) => path);
    expect(stale).toEqual([]);
  });
});
