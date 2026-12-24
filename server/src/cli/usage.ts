/** `llull help` prints the core text; `llull help <topic>` the niche sections (native solvers, PLM, fuzz). */
export const USAGE = `llull — the CAD command registry from a shell (same commands as the desktop app).

Usage: llull <subcommand> [args] [flags]

Discover
  list [toolset]              every command, one line each (toolsets: llull toolsets)
  search <words…>             rank commands by keywords        [--limit N]
  describe <command…>         full description + params schema
  toolsets                    toolset names and command counts
  guide                       CAD modeling conventions (units, axes, ids, plans)
  status                      is the desktop app running? which document would --doc use?
  crashes list|show ID|dir    local crash reports (document, command log, error; nothing is sent)

Act (on --doc FILE, default $LLULL_DOC or model.llull.json; created on first change)
  exec <command> [params]     run one command; params are key=value pairs (values parsed as
                              JSON unless the param is a string: size=[1,2,3] name=123),
                              one JSON object,
                              @params.json or - (stdin); --param-file FILE (or -) takes the
                              params from a JSON object file, key=value pairs override its keys;
                              a value @img:scan.png is
                              read as an image data URL (add_image_underlay dataUrl=…)
  <command> [params]          shorthand for exec
                              exchange tools too (export_step, import_step, import_dwg,
                              import_code): file=PATH reads a local file into their content
  fea_* / native solvers, scan, material libraries   llull help native
  run <plan.json | ->         build_project: an actions array or { actions, onError }
                              [--validate] dry-run check  [--continue] onError=continue
  new [--force]               write an empty document
  undo | redo                 local: swap with FILE.bak (one level); server: shared history
  keys | release | lotar | vault | audit   signed releases and the local vault (09 PLM)   llull help plm
  fuzz | fuzz-one | run_benchmarks | compare_expected   robustness fuzz and validation benchmarks   llull help fuzz

Agent skills
  skills list | path          the shipped skills; skills install [--dir D] [--force] copies them into ~/.claude/skills

Flags
  --app                      act on the running llull desktop app (what the user sees;
                              found via ~/.llull/desktop.json, token included)
  --confirm-key KEYID         sign a human-only PLM act with a trusted key (llull help plm); without it: PLM_HUMAN_GATE
  --doc FILE                  local document file
  --server URL                act on a running llull server's live document instead
                              ($LLULL_SERVER; --token T or $LLULL_TOKEN for Bearer auth)
  --dry-run                   run against the local file but never write it
  --force-overwrite           save even though the file changed on disk since it was loaded (DSF_SAVE_CONFLICT)
  --no-fit                    run: keep the camera as it is (by default a plan that never sets it is framed with fit_view)
  --save PATH                 write the file a command returns (export_stl, export_3mf, export_code,
                              export_step_ap242, export_iges, sheets, export_urdf, export_nc_files → a directory);
                              PATH.png rasterizes an svg (render_view)
  --json                      print one JSON object instead of text
  --quiet                     print nothing on success
  --progress                  stream one stderr line per plan step ([12/189] boolean … 3.2s) and, for a long
                              native mesh job (quad_remesh, decimate_mesh, smooth_mesh, deviation), its stage, share done and
                              estimated time left ([quad_remesh] max flow 15% (stage 7/12), 16.5s elapsed, ~1m33s left;
                              also with --app / --server); automatic when stderr is a terminal. Steps over 10 s always warn, and
                              every step's durationMs is in the --json report (local runs only). Ctrl-C cancels the job and the
                              command (nothing is applied); stdout stays clean JSON
  --timeout SEC               stop a whole run after SEC seconds: exit 1 with a clear message, nothing
                              saved. Local: checked between plan steps, a hard kill 5 s later for a
                              step that never ends; --server: whole-request limit (default: none; 120 s with no report)
  --kernel manifold|occt-native  geometry kernel for local runs (default: the native llull-kernel when found, else
                              Manifold with a warning; $LLULL_KERNEL; manifold is a diagnostic override)

Exit codes: 0 ok · 1 the command failed, a plan step failed, or a change command changed
nothing · 2 bad usage (unknown flag) or unreadable input

More: llull help native | plm | fuzz | sitl   (vault is under plm)`;

const NATIVE = `Native solvers and file tools (run where the document lives: --doc, --app, --server)
  fea_mesh analysisId=ID      mesh an FE analysis (Netgen) and record it; needs llull-mesh
  fea_solve analysisId=ID     solve it with CalculiX (ccx)  [timeoutS=600]; then: analysis_report analysisId=ID
  fea_stop analysisId=ID      kill the running fea_mesh / fea_solve of the case in this host (use --app for the desktop backend); nothing is recorded
  fea_export analysisId=ID [format=calculix_inp|nastran_bdf|vtu]   the solver deck (CalculiX .inp, Nastran .bdf) or a VTU of mesh + results (text + sha256)  [--save deck.inp]
  fea_import_results analysisId=ID format=frd|op2 file=R.op2   external results of the current mesh -> record_fea_results
  fea_import_field analysisId=ID file=T.csv coordinatesUnit=mm temperatureUnit=degC   temperature table x,y,z,T -> thermo_static field
                              (works locally and with --app / --server; artifacts: $LLULL_FEA_CACHE)
  run_convergence_study analysisId=ID quantity='{"kind":"probe","probeId":"p-1"}' [refinement=h|dt|p levels=3 ratio=2 finest=SIZE]   convergence study (re-mesh + re-solve at 3-6 mesh sizes, time steps (heat_transient) or element orders);
                              then: check_verification analysisId=ID gciTarget=0.02  (GCI = estimated discretisation error)
  am_calibrate_inherent_strain analysisId=ID measured='{"probe":"p-1","value":20,"unit":"um","source":"coupon C-1"}' fit=scalar bounds='{"min":-0.01,"max":0.01}' [ratios='{"exx":1,"eyy":0,"ezz":0}' phase=NAME tolerance=0.001]   fit the inherent strain of a coupon (am_build_distortion, meshed, with a probe) to a measured distortion: 2-3 solves on a private copy, reports the strain + residual, stores nothing.
                              (needs ccx; timeoutS is per solve, up to 6 solves; never stores: make the returned set_inherent_strain call yourself)
  fatigue_field caseId=ID     native llull-compute: rainflow + Miner damage on every FE node, then compute_fatigue
                              [timeoutS=600]  (--doc, --app, --server: runs where the document lives; $LLULL_COMPUTE)
  fea_map_field analysisId=ID native llull-compute: interpolate the thermal result onto the mechanical mesh
                              (fea_solve does it itself from $LLULL_NATIVE_MAP_MIN_NODES nodes)
  fea_render analysisId=ID [render_fea_results params] raster=auto|ts|cpu|gpu --save plot.png
                              the same plot with the pixel raster in llull-compute (cpu = bit-identical twin, gpu = picture)
  topology_solve studyId=ID   native llull-compute topology optimization of a study (create_topology_study), recorded with
                              record_topology_result  [timeoutS=1800 resumeFromLast=true device=cpu|gpu|auto]; --progress prints one
                              line per iteration; without llull-compute only 2D studies up to 2000 voxels (TypeScript), else
                              TOP_TOOL_MISSING; then: topology_report studyId=ID, check_topology studyId=ID
  cfd_solve caseId=ID         native llull-compute lattice-Boltzmann flow solve of a low-speed case (create_cfd_case, Mach < 0.3), recorded
                              with record_cfd_results  [timeoutS=3600 device=cpu|gpu|auto maxSteps=200000 latticeMach=0.1 deviceMemoryBytes=N les=true gridStudy=true quantity=cd|cl|cdAM2 safetyFactor=1.25];
                              gridStudy=true: solves n, n/2, n/4 cells per length and records the grid-convergence study;
                              --progress prints one line per drag sample; without llull-compute: CFD_SOLVER_MISSING; then: cfd_report caseId=ID
  cfd_stop caseId=ID          kill the running cfd_solve of the case in this host (use --app for the desktop backend); nothing is recorded
  cfd_probe caseId=ID points='[[x,y,z]]'      velocity / speed / p / cp / U/U∞ at world points (metres) on the recorded field
  cfd_slice caseId=ID origin='[x,y,z]' normal='[0,1,0]'   [field=speed|p|cp|ux|uy|uz spacingM=… extentM=…] plane patch -> LLSL file
  cfd_streamlines caseId=ID rake='{"kind":"line","start":[…],"end":[…],"count":32}'   [direction=both device=auto|gpu|cpu stepM maxLengthM
                              maxSteps] RK4 streamlines (GPU f32 or CPU f64 deterministic) -> LLST file; queries refuse stale / untrusted results
  cfd_surface caseId=ID       the stored flow surface (Cp / speed per triangle) of the recorded result -> LLSG file (data.file.sha256), read-only;
                              colour the body: render_view overlay=cfd overlayOptions='{"cfd":{"caseId":"ID","surfaceFile":"<sha256>","surfaceField":"cp"}}'
  cfd_render caseId=ID slice='{"origin":[…],"normal":[…],"field":"speed"}' streamlines='{"rake":{…}}' [render_view params: view width height …]
                              render_view with the recorded flow drawn over it (slice colour patch and / or speed-coloured streamlines, legend),
                              projected with the render camera, not depth-tested; --save view.png; refused without a current result
  mtest_run mtest=SCRIPT      OPTIONAL MFront / MTest (user-installed, never bundled: $LLULL_MTEST, $LLULL_MFRONT; needs LLULL_ALLOW_CODE_EXECUTION=1):
                              run an MTest script [mfront={name,source} timeoutS=120 probe=true]; absent tools -> MFRONT_TOOL_MISSING with the reason
  auto_route lineId=ID from='{"portId":"tie-1.1"}' to='{"portId":"tie-2.1"}' [route_problem params]
                              native llull-compute pipe auto-routing (plant 02 RTE V2), committed by auto_route_pipe after
                              validation  [timeoutS=60 maxExpansions=2000000 per first-move candidate]; without llull-compute: NATIVE_TOOL_MISSING
                              (auto_route_pipe alone runs the TypeScript search up to 200000 expansions per candidate)
  auto_route lines='[{"lineId":..,"from":..,"to":..},..]' [common='{..}' partial=true maxAttempts=4 transactionTimeoutS=600]
                              several lines in one transaction (automatic order, each routed run an obstacle for the next, bounded retry,
                              all-or-nothing unless partial): planned on a scratch copy with one native search per line, committed once by
                              auto_route_lines; the small-grid in-process form is auto_route_lines, the order alone is route_lines_order
  stackup_monte_carlo [analyze_stackup params] samples=N   native llull-compute (stats, Philox4x32-10): Monte Carlo above the 2e6 TS cap, up to 2^40
                              samples, bit-identical on any thread count  [timeoutS=600 verify=true]; without llull-compute: NATIVE_TOOL_MISSING
  vortex_lattice_solve [analyze_vortex_lattice params]   native llull-compute: vortex lattice above the 1000-panel TS cap
                              (influence + dense LU, faer; up to 20000 panels)  [timeoutS=600 verify=true]
  pack OUT.zip [--doc FILE] [--with-scans]   the document + the point-cloud assets it references as one zip (pack and go);
                              unpack ARCHIVE.zip [--to FILE] [--store DIR] [--force]  installs the assets on this machine (sha256 checked)
  pack OUT.llullz [--doc FILE] [--with-results] [--fea-store DIR] [--max-bytes N] [--max-entries N]   "Save with results": the document + the FE / CFD result artifacts it references (content-hash
                              verified, deterministic zip); unpack X.llullz [--to FILE] [--force] restores them into $LLULL_FEA_CACHE and writes the .llull
  scan import FILE [sourceUnit=mm columns=xyzi …]   point cloud (E57 / LAS / LAZ / PLY / XYZ / PTS / CSV) -> native llull-compute octree
                              asset in $LLULL_SCAN_CACHE (~/.llull/cache/pointcloud); prints assetKey; then attach_point_cloud
                              assetKey=KEY. scan list = the stored assets. Toolset scan (llull list scan)
  register_material_library file=LIB.llull-matlib.json   copy a material library into $LLULL_LIBRARIES_DIR (~/.llull/libraries); then
                              import_material_library libraryId=ID version=V sha256=H, and resolve_material_libraries after a load
  (piping libraries)          copy an llull-piping-catalog file to $LLULL_PIPING_LIBRARIES_DIR (~/.llull/piping-libraries)/ID@VERSION.llull-piping.json;
                              then import_piping_library libraryId=ID version=VERSION (a missing file answers PSC_LIBRARY_UNRESOLVED)`;

const PLM = `PLM (09): signing keys, releases, LOTAR, the local vault, the audit chain
  keys list | create --user ID --name NAME | revoke KEYID   enroll a local signing key (09 PLM; $LLULL_KEYS_DIR, default ~/.llull/keys;
                              private key encrypted with the passphrase in $LLULL_KEY_PASSPHRASE or --passphrase-env VAR, >= 12 characters). An enrolled key is NOT trusted:
                              only the llull desktop app can trust it (Keys); revoke withdraws trust
  release pack --revision R --out DIR [--attach --confirm-key KEYID]   write the signed, read-only release package of a
                              frozen revision (--doc; --attach records its hash with attach_release_package, a human-only act)
  release verify DIR          re-verify a package: member hashes, manifest hash, Ed25519 signatures, key trust (works without a document)
  release sign --revision R --key KEYID [--kind release|iteration] [--apply]   sign release_manifest with a local key; --apply records it
                              with record_signature (the key must be trusted), else prints the params
  lotar pack --revision R --out DIR [--organization-id ID --organization-name NAME] [--export-confirmation FILE] [--attach --confirm-key KEYID]
                              EN 9300 archive package of a frozen revision (--doc): the release package plus the AP242 PDM file, validation properties,
                              PLM records (baselines, as-built, MBOM, FAI results) and VERIFY.txt
  lotar verify DIR [--manifest-sha256 HASH | --doc FILE]   everything release verify checks, plus the validation properties re-derived from the
                              archived definition, the PDM read-back and the sealed records
  (import a QIF 3.0 results file as FAI results: llull exec import_qif_results xml=@text:results.qif revision=A --confirm-key KEYID)
  vault init | status [PN] | checkout PN | checkin | renew PN | break-lock PN | verify   the local vault (09 PLM; --vault DIR or $LLULL_VAULT, --doc FILE):
                              checkout takes the exclusive lock and writes the head document, checkin checkpoints, stores frozen snapshots as
                              content-addressed objects, updates refs and frees the lock; PLM_VAULT_LOCKED names the holder; break-lock only a stale lock
  audit verify [DIR]          recompute the hash-chained audit log (default ~/.llull/audit); exit 1 on a broken chain`;

const FUZZ = `Validation tools
  run_benchmarks [packs=a,b]  judge every docs/physics/*/validation/expected_results.json case
                              (harness recipes + unit-test measurements); exit 1 on an A-grade
                              fail/error  [grades=A,B caseIds=… measurements=FILE root=DIR]
  compare_expected ANSWER.json EXPECTED.json CASE [pointer=/data/…] [unit=U]
                              judge one value of a saved --json answer (llull creep_report … --json) against
                              one expected_results.json case (its tolerance and grade; pointer -1 = last item,
                              default the case harness pointer); exit 1 on fail/error, 2 on a usage problem

Robustness fuzz (local kernel; seeded designs on a 2.5 mm grid, checked after every step)
  fuzz [--from N] [--count K] [--jobs J] [--out DIR] [--report FILE] [--kinds join,cut,…] [--max-steps M]
                              run seeds N..N+K-1: base (box / extrusion / revolve) + up to 8 joins, cuts, fillets,
                              chamfers, shells, holes, patterns (fillet/chamfer/shell only on a kernel that has them);
                              every body a valid closed solid of positive volume, cuts never add and joins never
                              remove volume, plus V(A∪B)+V(A∩B)=V(A)+V(B) and V(A−B)=V(A)−V(A∩B) within 0.2 %.
                              --out writes each failing seed's plan, --report the JSON report; exit 1 on a failure
  fuzz-one <seed> [--minimise] [--out FILE]
                              one seed step by step; --minimise delta-debugs the steps to a minimal failing
                              build_project plan (printed, or written to FILE; replay with llull run FILE)`;

const SITL = `ArduPilot JSON / PX4 SITL (13 FLT M6): the flight model of --doc as the physics backend of ArduPilot (UDP) or PX4 (MAVLink HIL over TCP), loopback only
  sitl ardupilot [--scenario ID] [--body ID] [--rotors r1,r2,..] [--max-rpm N] [--port 9002] [--ground-z M | --no-ground]
                              [--ground-friction MU] [--rolling C] [--slope-deg D [--downhill-deg D | --downhill-bearing-deg B]] [--wind-ned N,E,D]
                              [--quaternion] [--frames N] [--idle-s S] [--start-s S]
                              rotors = servo outputs 1..N in the order given (default: rotor ids sorted); PWM 1000..2000 = 0..max rpm;
                              prints the hover PWM per output.
                              Battery sag: an add_battery + add_flight_powertrain document caps the rotor speed at what the sagging pack
                              voltage sustains and reports "battery" (V, A). Wind: the scenario's wind (steady, gusts, seeded Dryden / von
                              Karman turbulence), --wind-ned replaces the steady part; reports "velocity_wind". Ground: Coulomb friction
                              (--ground-friction, default 0.6, static = kinetic) holds the vehicle on a plane, flat or sloped (--slope-deg, --downhill-deg CCW from +X, or --downhill-bearing-deg compass bearing clockwise from north); --rolling C (default 0) is extra resistance while it moves. Copter only: no airspeed is sent. Frames: north = +Y rotated by the site north angle, Z up; body FLU <-> NED / FRD.
                              Run ArduPilot with: sim_vehicle.py -v ArduCopter --model JSON  (docs/aerospace/13-flight-dynamics/SITL.md)
  sitl px4 [same vehicle / ground / wind flags] [--port 4560] [--step-us 4000] [--home LAT,LON,ALT_M] [--sensor-noise [--noise-seed N]]
                              [--frames N] [--idle-s S] [--start-s S]
                              llull listens on TCP (default 4560), PX4's simulator_mavlink connects (HIL_ACTUATOR_CONTROLS in; HIL_SENSOR,
                              HIL_GPS, HIL_STATE_QUATERNION out, one lock-step per message, default 4 ms). Motor outputs 1..N = the rotors in
                              the order given, 0..1 = 0..max rpm, 0 when not armed. Sensors ideal unless --sensor-noise (seeded). NED / FRD.
                              Run PX4 with: make px4_sitl none_iris  (no simulator started) or simulator_mavlink start -c 4560
                              Not verified against a real PX4 in CI (owner check: SITL.md).`;

const TOPICS: Readonly<Record<string, string>> = { native: NATIVE, plm: PLM, vault: PLM, fuzz: FUZZ, sitl: SITL };

/** The help text of one topic, or null for an unknown name. */
export function helpTopic(name: string): string | null {
  return TOPICS[name] ?? null;
}

export const HELP_TOPICS: readonly string[] = ['native', 'plm', 'fuzz', 'sitl'];
