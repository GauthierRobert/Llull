# llull desktop

The llull web app, the local backend (`server/`), the `llull` CLI and Python + CadQuery in one
installable offline app. Rationale: [`docs/decisions/KI6-desktop-app-cli-first.md`](../docs/decisions/KI6-desktop-app-cli-first.md).

```
Electron main (src/main.ts: wiring only)
  ├─ utilityProcess: server/dist/index.js on 127.0.0.1:<stable port>, per-launch token
  │     serves the web app (the renderer uses the page origin), /command, /live, /export
  │     LLULL_PYTHON = resources/python (CadQuery: import_code only, STEP is native (LC2);
  │     import_code runs arbitrary Python: only when the app is launched with LLULL_ALLOW_CODE_EXECUTION=1)
  │     LLULL_NATIVE_DIR = resources/native, only when bundled (llull-compute jobs; llull-kernel)
  │     LLULL_KERNEL = occt-native (native OCCT 7.9.2, KI7); without a bundled llull-kernel the backend falls back to Manifold with a warning;
  │       an inherited LLULL_KERNEL=manifold is kept as a diagnostic override
  ├─ BrowserWindow → http://127.0.0.1:<port>/#token=…   (sandboxed, navigation pinned)
  ├─ File menu → DocumentSession (load_document / clear_document / snapshot → .llull file)
  └─ ~/.llull/desktop.json → `llull --app …` (Claude Code drives the open document)
```

## Develop

```bash
npm install && npm --prefix server install && npm --prefix desktop install
npm --prefix desktop run build    # renderer bundle + server bundle + main process
npm --prefix desktop start        # Electron; LLULL_PYTHON=python3 to use a system CadQuery
npm --prefix desktop test         # Electron-free: real backend + File ops + CLI --app
npm --prefix desktop run typecheck
npm run test:e2e                  # repo root: Playwright drives this app in Electron (tests/e2e; xvfb-run -a without a display)
```

Without `npm run prepare:python`, development uses `desktop/build/python` if present, else set
`LLULL_PYTHON` (`import_code` reports the bridge as unavailable otherwise; STEP needs only `llull-kernel`).

## Graphics

The viewport (WebGL) asks for the discrete GPU: `src/graphics.ts` starts Chromium with `force_high_performance_gpu`, because on Windows a
laptop with two GPUs otherwise draws on the integrated one. Help › Graphics… names the GPU in use. Launch with `--force_low_power_gpu` to
stay on the integrated GPU (battery). On Linux the switch has no effect: use the driver's own selection (`prime-run llull`).

## Package

```bash
npm --prefix desktop run dist     # build → stage:server → prepare:python → prepare:native → electron-builder
```

- Run it on each target OS: the server's native modules and the Python wheels are per platform.
- `prepare:python` downloads python-build-standalone (pinned in the script; override with
  `LLULL_PYTHON_STANDALONE_URL`, verify with `LLULL_PYTHON_STANDALONE_SHA256`, or point
  `LLULL_PYTHON_STANDALONE_DIR` at an extracted tree), runs `pip install -r
server/python/requirements.txt`, and fails unless the bridge probe reports CadQuery.
- `prepare:native` (needs Rust; RS1) builds `llull-compute` (with the `gpu` feature: wgpu raster, CPU-twin fallback) and
  `llull-kernel` into `build/cargo-target`, builds or reuses the shared OCCT 7.9.2 (`solver/scripts/build-occt.mjs`, about an
  hour the first time; or `LLULL_OCCT_DIR`), and stages `build/native/{llull-compute,llull-kernel,occt/lib/*,licenses/}`
  (Windows: the OCCT DLLs next to the executables). `LLULL_NATIVE_PREBUILT_DIR` takes prebuilt binaries, `LLULL_NATIVE_GPU=0`
  drops wgpu, `LLULL_NATIVE_KERNEL=0` ships `llull-compute` only. With `llull-kernel` in the bundle the app runs the native kernel
  (`LLULL_KERNEL=occt-native`, [KI7](../docs/decisions/KI7-native-kernel-default.md): it passed the VC-KRN-25 reference suite);
  without it (`LLULL_NATIVE_KERNEL=0`) the backend logs a warning and runs Manifold (the WASM OCC kernel is retired, LC1 step 5). Launch with
  `LLULL_KERNEL=manifold` to compare against the mesh kernel.
  Linux and Windows (DLL staging) are exercised in CI (`native-kernel`, `native-bundle`); macOS (`@loader_path` rpath, dylib install names) is deferred.
- Output in `desktop/release/`: dmg/zip (macOS), nsis (Windows), AppImage/deb (Linux). `.llull`
  files open in the app.
- Signing: `CSC_LINK` / `CSC_KEY_PASSWORD`; macOS notarization: `APPLE_ID` /
  `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`.

## Claude Code

Help › Install Command Line Tool writes `~/.llull/bin/llull` (or `llull.cmd`), which runs the
bundled CLI with the app runtime. With the app open:

```bash
llull status                              # app running? which document?
llull add_box size=[40,30,10] --app       # change the open document (undo: Ctrl+Z / llull undo --app)
llull run plan.json --validate --app      # then without --validate
llull render_view --save view.png --app   # look at it
```

Without `--app` the CLI works on files (`--doc part.llull`). Procedure: `.claude/skills/llull-cli/SKILL.md`.
