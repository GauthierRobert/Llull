# Viewport interaction (UI behaviour)

Presentation only: every change still goes through one registered command (`store.dispatch`).

## Workspaces and panels (UX-4)

The rule: **pick what you are doing, and everything for it is on screen by name.** Decision: `docs/decisions/UX4-workspaces-and-guided-studies.md`.

- **Workspaces** (header, `workspaces/WorkspaceSwitch.tsx`): **Design**, **Analyze**, **Building & site**, **Make**. The rail on the left shows
  every panel of the current workspace (icon + name, no overflow menu, no pinning); switching back returns to the panel left there.
- **One registry**: `viewModel/workspacePanels.ts` (which panel belongs where), `panelRegistry.ts` (name, icon, one-line purpose, count, the
  commands it needs) and `panelComponents.tsx` (the component, loaded on first use). The rail, the palette and the study list read it.
  **Adding a panel = one entry in each**; `layoutStore.openPanel(id)` opens it from anywhere.
- **A panel says what it is**: `PanelHeader` prints the registry name and purpose (`kit/panelIdentity.ts`), so rail, header and palette agree.
  Creation forms fold behind "+ New …" (`panels/NewItem.tsx`), open only while the list is empty. Empty states offer explained choices.
- Several objects selected: Properties shows their count, overall size and mass, and a material for all (`panels/SelectionSummary.tsx`).

## Where UI code goes

Lower layers never import higher ones; `npm run arch` refuses it (`ui-*` laws).

| Folder (low to high)                                         | Holds                                                                                                     |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `viewModel/`                                                 | pure view logic shared by the store, the views and the panels (a finding, a study condition, a cage pick) |
| `store/`                                                     | the document store and the presentation stores                                                            |
| `services/`, `hooks/`, `kit/`                                | backend queries and captures; shared hooks; shared widgets (`PanelParts`, `Icon`, labelled fields)        |
| `viewport/`                                                  | the 3D and 2D views. **Never imports a panel**: a panel writes a store, the view draws it                 |
| `panels/`, `studies/`, `workspaces/`, `components/` (chrome) | what the user reads and clicks                                                                            |

## Guided studies (UX-4)

- **Studies panel** (`studies/StudiesPanel.tsx`): the studies already in the model with their state, then questions ("Will it hold?", "Will it
  vibrate?") from `studies/studyCatalog.ts`. The command bar's **Analyze** group and the palette read the same list.
- **A part study** (strength, vibration, buckling, heat) starts on the selected solid, or the only one, else asks which. `startStudy.ts` creates the
  case, its part and a mesh size in one `build_project` (one Undo).
- **Material step**: common materials in one click (`studyMaterials.ts`): nominal handbook values recorded with basis `typical`, so the checks keep
  calling them unverified until a sourced allowable replaces them.
- **Click the faces**: supports, loads and thermal conditions are set by clicking faces (`viewport/3d/studyPick/`) and choosing how in the bar above the
  tools (`StudyPickBar.tsx`). A force is the total, shared by area; "into the face" follows each face. `pickedConditions.ts` builds the commands.
- **Verdict** (`AnalysisVerdict.tsx`): one plain sentence above the numbers ("Yes, it should hold. Safety factor 5…"), from the peak stress and the yield
  strength, then what to aim for and what the estimate leaves out: a pass is never worded as a promise. A reading aid: the margins table stays the reference for a certified check.
- **A flow study** starts on the only solid, with a domain and a uniform grid sized for the machine (`panels/flow/flowReference.ts`: _Quick look_
  about 0.5 M cells, _Detailed_ about 12 M), on the GPU when there is one. When the solve ends the slice, streamlines and body colours draw
  themselves; a grid too coarse for forces shows none.
- **A slow command says so** (`components/WorkingNotice.tsx`): its name and Cancel, once it has run for half a second.
- **A run belongs to the case, not to the panel** (`store/feaRunStore.ts`): open another panel meanwhile; **Stop** (`fea_stop`) ends it.
- **A mesh too coarse for the wall** (`FEA_MESH_INADEQUATE`) turns the verdict into "Not certain yet" and offers **Refine the mesh and run again**.
- **Missing solver**: `GET /capabilities` (`store/engineToolsStore.ts`) is asked before a run; a missing engine is named with what to install.

## Shell: where things are (UX-1)

The rule: **a tool the user needs is visible by name; what a selection can become is offered next to it.** Nothing a newcomer needs
sits behind an unlabelled icon. Rationale and references: `docs/decisions/UX1-discoverable-shell.md`.

- **Command bar** (bottom centre, `components/toolbar/Toolbar.tsx`): `Select`, then the tool families `Sketch`, `Solid`, `Modify`,
  `Inspect`, `Analyze` (icon + name + caret), `Search commands` (the palette, Ctrl K) and Undo / Redo. A family opens a flyout of labelled
  tiles with their shortcut key; the flyout footer describes the pointed tool. With one flyout open, pointing at another family
  switches to it. The Sketch button carries the armed draw tool (icon + name); `Select` puts any tool down.
- **Modify / Inspect** list registry commands by plain name (`toolbar/commandTools.ts`): picking one opens that command's generated
  form with the selection filled in (`paletteStore.openCommand(name, presetParams)`); Union / Subtract / Intersect preset `op`, `a`
  (first selected solid) and `b` (the others). Extrude / Fillet / Shell start the drag handle when the sole selection offers it.
- **Analyze** lists the studies of the study catalog (see Guided studies); picking one starts it.
- **Selection bar** (above the command bar, only while something is selected, `toolbar/SelectionBar.tsx`): the selection's name or
  count (click to clear), Move / Rotate / Scale, then what THIS selection offers (Extrude for a sketch; Fillet, Shell, Edit faces
  for a solid; Union, Subtract, Intersect for several solids), Duplicate, Hide, Delete and More (the palette).
- **Command palette**: an empty query opens on "Suggested for the selection" (`commandPalette/paletteSuggestions.ts`), then recents,
  then the whole catalog.
- **Header**: left, side panel toggle + project › selection; middle, the workspaces; right, the always-visible **3D | 2D** switch, Help (shortcut sheet) and **File** (open, save, exchange, settings).
- **Switching 3D | 2D** keeps each view once visited (`viewport/ViewportStack.tsx`), so neither scene is built again; a drawing sheet hides both. On a large model the 2D drawing is computed in its worker while the 3D view rests, so the first switch is quick too.
  A heavy mesh shows as its bounding box until the geometry worker has built it (`viewport/3d/meshStream/`).
- **Start card** (empty document): Sketch a shape / Drop a solid / Find a command, examples (one opens a bracket whose strength study only needs running), the agent route, and how to orbit,
  pan, zoom and fit.
- Keys added with it: **Ctrl A** selects everything visible, **F** (3D) zooms to fit. A solid added from the UI keeps the model in
  view (local mode only: online the camera is shared).

## Panels read in one look (UX-2)

The rule: **a panel answers "where am I, what is wrong, what do I do next" before any scrolling.** Shared anatomy in
`kit/PanelParts.tsx`: `WorkflowStrip` (the steps of a job in one row, each done / to do / needs attention, with its headline
fact), `PanelTabs` (one view at a time instead of one long scroll), a `PanelSection` `action` slot (the "+" that adds to that
section), `StatusChip` and `KpiStrip`. A button with no variant is drawn as a secondary button (it used to look like plain text).

- **Analysis panel** (`panels/analysis/`): verdict chip (Set-up incomplete / Ready to run / Solved / Out of date),
  the workflow strip Parts → Material → Supports → Loads (or Thermal) → Mesh → Solve built by `analysisWorkflow.ts` from the case type and its
  verified state, one sentence saying where the case stands, and ONE primary button for the next action: choose a material, click
  faces on the model, or **Run the study**, which runs the `fea_mesh` / `fea_solve` host transports over `POST /exchange`
  (`useFeaRun.ts`), with progress and a one-line failure (details one click away). Offline the button is disabled with its reason.
- Below it four views: **Set-up** (parts, supports, loads, thermal conditions, mesh, each with its "+"), **Results** (headline
  numbers, plot, modes, margins, probes; "No results yet" until solved), **Checks** (plain-words findings with the fix and the code;
  the tab badge counts them) and **More** (verification, topology studies, owner decisions). The view follows the case (results
  once solved) until the user picks one; clicking a workflow step opens its view. Inactive views stay mounted so plot choices survive.
- Findings the run itself resolves (no mesh yet, no results yet) are not counted as "problems to review".
- **Other panels** follow the same anatomy: an empty list inside a section is a quiet dashed slot with the button that fills it (never
  a command name to type); controls dropped in a section keep the section gutter. **Flow** carries the strip Case → Solve → On model
  and opens the new-case form while there is no case. **History** shows each step as a readable title with what it named (the raw
  command name is the tooltip). A **layer** reads on two lines: who it is, then how it draws; filters are one select.

## Loads and supports on the model (UX-3)

One drawing-office symbol per kind, so the set-up reads without the list (`viewport/3d/analysis/AnalysisGlyphs.tsx`; shared
shapes in `viewport/3d/arrows/`, used by every overlay and handle):

- **Force**: a slim arrow whose tip lands on the point. **Pressure**: a field of five short arrows pushing on the face from a shared
  plate. **Moment**: a three-quarter ring about its axis. **Gravity / inertial**: an arrow from the part centre.
- **Fixed**: a hatched ground plate on the face. **Pinned**: a cone whose apex touches the point, on a plate. **Symmetry**: a mirror
  disc. **Imposed displacement**: a diamond, with an arrow along the imposed translation.
- Supports and pressures stand on the surface: `analysisItems.ts` estimates the outward normal at each target point from the part's
  bounds (the bounding face the point lies on, else away from the centre). It is a drawing aid, not solver input.
- Every glyph has a dark rim (it is drawn over the model, so the rim is what separates it from any model or result colour) and is not
  tone-mapped. The value pill puts the value first and the name behind it in a quieter tone, away from the point the glyph marks.

## 3D rendering defaults (UX-1)

- **Curved solids** are tessellated with 48 to 128 radial segments (`viewport/3d/lodSegments.ts`): a cylinder reads as round.
- **Feature edges and the selection outline** (`effects/EdgeOverlayPass.ts`) are on by default in Standard up to 200 entities;
  **ambient occlusion** up to 50. Selected solids are also on `SELECTION_LAYER`; the pass draws their outer rim in the selection
  colour over everything, so a part hidden behind another still shows where it is. Low / Draft keep the plain render (emissive tint).
- **Edge quality**: the edge pass averages four sub-pixel evaluations per pixel on a multisampled normal/depth target (normals on
  half-texel arms = one-pixel creases, depth on full-texel arms = slightly heavier silhouettes) and an FXAA pass ends the chain.
  One all-or-nothing evaluation per pixel drew stair-stepped lines of uneven weight.
- **Wire** display mode is a hidden-line view: surfaces are unlit paper in the background colour (`hiddenLineSurface`) and the edge
  pass, forced on, draws the part in the theme's `wireLine` colour. A triangle wireframe showed the tessellation, not the part.
- **Shadows**: the key light's frustum hugs the scene (`keyLightRig.ts`), comes from the front-left of the default view, and a
  shadow catcher on the ground shows its shadow. Softness is three's own PCF blur (`shadowRadius`): drei's PCSS patch produced no
  shadow at all with three r186, where the shadow map is a comparison texture.

## Live previews and drag handles (SC-A2)

- **Preview** = the command with the current params run on the current document through the same `execute`
  (pure, so nothing is mutated) by `src/ui/preview/`. The result entities are drawn as a translucent ghost
  (`PreviewLayer`), the entities the command would replace fade. Debounced (120 ms), a newer request cancels the
  older one, and **nothing is dispatched until the user commits**.
- **Command palette dialogs** preview automatically for any mutating, non-destructive command with a numeric
  field (extrude depth, fillet radius, shell thickness, move distance, ...). A refused preview shows the command's
  own refusal under the fields ("Preview unavailable ...").
- **Handles**: select one sketch profile (circle, rectangle, ellipse, polyline, spline) and press **Extrude**, or
  one solid and press **Fillet** / **Shell** (in the selection bar above the command bar, or under Modify). An arrow handle appears:
  drag it, or type in the on-canvas value box. Releasing the handle or pressing Enter commits ONE dispatch;
  Esc / Cancel discards the preview.
- **Join / cut** for an extrusion that reaches an existing solid: Auto = outward (along the profile normal) joins,
  inward (negative distance) cuts; New / Join / Cut override it. `extrude_profile` has no boolean param, so a
  join / cut commits as a single `build_project` (`extrude_profile` then `boolean`), i.e. one Undo step. The
  body in reach is the first solid whose bounding box meets the swept profile box.
- The preview runs in the renderer with the renderer's kernel (Manifold). Kernel-bound commands (fillet, chamfer,
  shell need the native OCCT kernel) therefore refuse in the preview when that kernel is not installed in the
  renderer; the refusal is shown and the commit button does not dispatch a refused plan.

## Feedback, Escape and the transform gizmo

- **Refusals and failures are visible from every surface.** Each result is classified ok / refused / failed
  (`src/ui/store/resultOutcome.ts`); `resultFeedbackStore` shows a refused or failed result from the toolbar, keys,
  gizmo, 2D tools or panels in the result toast (top centre, clear of the command bar, "— not applied" / "— failed")
  until dismissed or replaced by the next successful command. The status-bar summary keeps its warning / error tone.
- **Escape closes only the innermost layer** (`useEscapeLayer`): an open menu, flyout, File menu, context menu, study face picking, feature
  drag session or gizmo drag takes Escape and marks it handled; only with nothing open does Escape clear the selection.
- **Ctrl+A** selects the visible, unlocked entities only (hidden layers, viewport-hidden layers / entities and locked
  layers are skipped), so Delete never removes geometry the user cannot see.
- **Transform gizmo** (`TransformGizmo.tsx`, `arrows/`): move arrows with plane tiles, rotation arcs, scale handles, all constant on screen. The part
  follows live during a drag (`useGizmoLivePreview`, `dragPreviewStore.ts`) with its value beside the pointer; Escape mid-drag restores it and
  commits nothing. **Shift** = fine move, 15° rotation steps, 0.1 scale steps. Scale is uniform (`scale_entity`). A multi-selection moves as one.
  The gizmo leaves while a feature handle or a study asks for clicks.
- **View cube** (`viewCube/`, bottom right): click a face, edge or corner to look from there.

## 3D mouse (SC-A3, desktop app)

- 3Dconnexion SpaceMouse over **WebHID** (vendor `0x256f`, or `0x046d` for older units, multi-axis controller
  usage). `desktop/src/hid.ts` grants the HID permission to the app origin for those devices only and auto-selects
  one in the picker; the renderer reconnects an already granted device on start. **File > Connect a 3D mouse…**
  opens its settings; the **3D mouse** chip shows once one is connected.
- Reports: id 1 translation (or the combined 6-axis report of newer devices), id 2 rotation, id 3 buttons
  (parsed, unused). Defaults: sideways = pan, lift/press = pan up/down, push/pull = dolly, twist = orbit, tilt =
  orbit up/down; roll is unused. Settings (per-axis invert, pan / zoom / orbit speed, dominant-axis only) persist in
  `localStorage` (`llull-spacemouse`). Camera motion goes through the camera bridge (presentation only).
- Not verified on hardware: the axis sign conventions follow the 3Dconnexion HID layout; flip an axis with Invert
  if a device differs.
- **Linux spacenavd is not supported yet.** WebHID reads the hidraw node directly; if `spacenavd` / udev holds it
  the picker lists nothing.

## Reporting an internal failure (SC-A4)

When a command fails INTERNALLY (it threw: `<name> failed: …; document unchanged.` or `Command <name> failed:`, an HTTP 5xx, or a
kernel `OCC_FAILURE` / `PANIC`), the status bar shows **Report this…** next to the summary. Invalid params, guard refusals and
`NATIVE_UNSUPPORTED` ("not supported") are user-facing notices and never offer it (`src/ui/report/classifyFailure.ts`).

The dialog (`ReportIssueDialog`) shows exactly what would be included, all editable: title, description (error, command + params,
llull version, platform) and the **reproducer**, a minimal `build_project` plan (the document recipe up to the failing command, or
the backend crash report when `GET /crashes/latest` has one for this failure). Params are redacted like crash reports (human
signatures dropped, home directory becomes `~`). The reproducer can be unticked; the document itself is never attached.

- **Copy** puts the text on the clipboard; **Save reproducer…** downloads `llull-reproducer.json`; **Open GitHub issue draft**
  opens a prefilled `issues/new?title=&body=` link through `window.open` (the desktop window-open handler routes https links to
  the system browser). llull sends nothing itself and works offline (the crash report fetch is optional).
- The link is capped at 7000 characters: the reproducer, then the description, is cut and the text says to attach the saved file.
