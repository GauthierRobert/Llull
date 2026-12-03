# 09 EXP — Exploded mode (one-click exploded view) — functional specification

Status: written 2026-12-02, built the same day (see TECHNICAL_SPEC §7 "As built") · owner request: "a button to switch into exploded
mode where I can see a split view of the 3D object".

## 1. What exists before this pack

SC-F4 gave llull stored exploded views: `create_exploded_view` (explicit offsets, or auto along one axis in assembly order),
`set_active_exploded_view`, `delete_exploded_view`. Offsets are display-only document data; the 3D viewport and `render_view` add them
to the drawn positions. Gaps:

| Gap                                                 | Effect                                                                      |
| --------------------------------------------------- | --------------------------------------------------------------------------- |
| No UI entry point                                   | the views can only be made and switched from the CLI                        |
| Auto explode needs an axis, a spacing and instances | a model made of plain solids (no components) cannot be exploded in one call |
| No distance control after creation                  | changing how far the parts separate means deleting and re-creating the view |

## 2. The feature in other CAD tools

Sources and grades: [`validation/sources.md`](validation/sources.md). The vendor pages were read as search extracts (direct fetch was
blocked on 2026-12-02), so every row is grade B unless noted; "unverified" = no source found.

| Tool                  | Switch on / off                                                                                                                                   | Changes real positions?                 | How offsets are computed                                                                                                  | Distance slider        | Steps / animation                                | Scope                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------ | ------------------------------------------ |
| AutoCAD (plain)       | no exploded view. `EXPLODE` / `XPLODE` break a compound object into its components (a destructive edit); users copy parts and `MOVE` them by hand | yes                                     | by hand                                                                                                                   | no                     | no                                               | —                                          |
| Inventor              | separate presentation file (.ipn) of the assembly                                                                                                 | no (other document)                     | manual tweaks; Auto Explode with a distance, one level to all levels                                                      | distance value         | storyboard timeline, snapshot views, trails      | assemblies                                 |
| Fusion                | Animation workspace → Transform                                                                                                                   | no (own workspace)                      | Auto Explode One Level / All Levels; Manual Explode along an axis                                                         | yes (Explosion Scale)  | one-step or sequential; trail lines              | components only (bodies must be converted) |
| SOLIDWORKS            | Explode / Collapse on the Exploded View feature of a configuration                                                                                | no (stored per configuration)           | manual explode steps; radial step about an axis; auto-space along an axis from bounding-box centres                       | no (eDrawings has one) | steps; animate explode / collapse; explode lines | assemblies and multibody parts             |
| Onshape               | named Exploded views in the assembly, activated from the panel                                                                                    | no (view state)                         | manual drag, one step per drag                                                                                            | no                     | named, reorderable steps; explode lines          | assemblies                                 |
| FreeCAD 1.0           | Assembly workbench "Exploded View"                                                                                                                | no (display-only)                       | stored moves, a radial move type exists                                                                                   | unverified             | TechDraw insertion                               | assemblies                                 |
| Creo                  | View Manager → Explode tab, toggle                                                                                                                | no ("appearance only")                  | Edit Position (manual)                                                                                                    | no                     | named explode states; offset lines               | assemblies                                 |
| CATIA V5              | Explode command                                                                                                                                   | appears to (kept on exit; not explicit) | automatic directions and distances; depth first level / all levels                                                        | yes (Scroll Explode)   | scenes                                           | products                                   |
| NX                    | exploded views bound to model views                                                                                                               | unverified                              | auto-explode with a distance (unverified)                                                                                 | unverified             | tracelines                                       | assemblies                                 |
| eDrawings             | Explode button                                                                                                                                    | no                                      | replays the authored views                                                                                                | yes                    | plays steps                                      | assemblies                                 |
| Autodesk (APS) Viewer | toolbar button with a slider                                                                                                                      | no                                      | radial from the model centre, per fragment                                                                                | yes, 0..1              | none                                             | any model                                  |
| HOOPS Communicator    | API                                                                                                                                               | no                                      | centre = centre of the bounding box of the exploded nodes; magnitude scales each part's distance from it (1.0 doubles it) | yes                    | none                                             | any model                                  |

Patterns:

1. **Authored views** (SOLIDWORKS, Onshape, Inventor, Creo): named, step-based, stored with the model, toggled. llull already has this
   (SC-F4).
2. **Automatic explode** (Inventor, Fusion, CATIA): one call, by hierarchy level, with a distance or scale.
3. **Viewer explode** (APS Viewer, HOOPS, eDrawings): one button plus a slider, radial from the centre, display-only, works on any
   model without preparation. This is what "a button to switch into exploded mode" asks for.
4. Every tool except plain AutoCAD keeps the real placements; only SOLIDWORKS documents exploding the bodies of a multibody part.

Decision: build pattern 3 on top of llull's stored views (pattern 1), with the axis option of pattern 2. The radial formula is the
HOOPS one: `offset = (part centre − model centre) × factor`. It works on plain solids, so a multibody model needs no components.

## 3. Use cases

- **UC-1 Look inside.** The user clicks **Explode** over the 3D viewport; the parts move apart radially; a second click reassembles.
- **UC-2 Tune the separation.** While exploded, a **Distance** slider moves the parts between assembled (0) and three times the
  default separation, live.
- **UC-3 Stack explode.** Parts stacked along one axis (a bolted stack, a shaft line) are exploded along X, Y or Z only.
- **UC-4 Agent / CLI.** `llull run auto_explode` then `render_view` gives an exploded picture; the app shows the same state.
- **UC-5 Authored views.** A view made with `create_exploded_view` can be picked in the same control and scaled with the same slider.

## 4. Functional requirements

| Id        | Requirement                                                                                                                                                                                                                                                                                                                                        |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-EXP-01 | A command `auto_explode` computes an exploded view of the top-level bodies of the document in one call and (by default) shows it. Bodies = solids, meshes, instances and sheets on a visible layer (a linked document hidden by its override is skipped); image underlays, 2D shapes, curves, lights and cameras are not exploded and do not move. |
| FR-EXP-02 | Radial layout (default): each body moves by `factor × (c − C)`, with `c` the centre of the body's world bounding box and `C` the centre of the bounding box of all exploded bodies. `factor` defaults to 1 (every body doubles its distance from `C`).                                                                                             |
| FR-EXP-03 | Axis layout: with `axis` (`"x"`, `"y"`, `"z"` or a vector) the displacement is the radial one projected on that axis.                                                                                                                                                                                                                              |
| FR-EXP-04 | `ids` restricts the explosion to the named bodies (the centre is then theirs); an unknown or non-body id refuses.                                                                                                                                                                                                                                  |
| FR-EXP-05 | The result is stored as ONE view with the fixed id `explode-auto` (name "Auto"), replaced by each call (the id is reserved: `create_exploded_view` refuses it); the view records how it was computed (`auto: { factor, axis? }`). Real placements never change.                                                                                    |
| FR-EXP-06 | A body whose centre coincides with `C` (within 1e-9 of the model size) stays put and gets no offset. Fewer than 2 bodies, or no body that moves, refuses with a message that names the alternative (`axis`, or `create_exploded_view` with explicit offsets).                                                                                      |
| FR-EXP-07 | More than 5,000 bodies refuses (`ids` narrows it). Exploded bodies stay batched (TR-EXP-13).                                                                                                                                                                                                                                                       |
| FR-EXP-08 | `set_active_exploded_view` accepts `scale` (≥ 0, ≤ 100, default 1): every offset of the shown view is multiplied by it, in the viewport and in `render_view` / `visible_entity_ids`. Scale 0 draws the assembled model while the view stays active. Works for authored views too.                                                                  |
| FR-EXP-09 | `auto_explode` on an already shown auto view keeps its `scale`; `activate: false` computes the view without showing it.                                                                                                                                                                                                                            |
| FR-EXP-10 | The 3D viewport toolbar has an **Explode** toggle button (pressed while a view is shown). On: `auto_explode`. Off: `set_active_exploded_view {}`.                                                                                                                                                                                                  |
| FR-EXP-11 | While a view is shown a popover offers: **Direction** (Radial / X / Y / Z, auto view only), **Distance** slider 0–3 (the `scale`), and **View** (Auto + the authored views) when the document has authored views.                                                                                                                                  |
| FR-EXP-12 | Dragging the slider previews live without touching the document (a translation of the drawn bodies, no re-render); ONE `set_active_exploded_view` is dispatched when the drag ends.                                                                                                                                                                |
| FR-EXP-13 | A refusal (single body, concentric parts) leaves the button unpressed and shows the command's message in the status bar.                                                                                                                                                                                                                           |
| FR-EXP-14 | Documents saved with a `scale` or an `auto` record load; a negative or non-finite `scale` is reported by the document validator.                                                                                                                                                                                                                   |

## 5. Out of scope (recorded, not built)

- Exploding the members of an instance ("all levels", Fusion / Inventor / CATIA): the renderers offset top-level entities only.
- Splitting ONE solid into pieces: an exploded view moves bodies, it never cuts them (same in every tool of §2). Use the section plane
  to look inside a single body.
- Trail / explode lines, animation of the explosion, a keyboard shortcut (`E` is the 2D Explode tool).
- Bodies drawn by the GPU implicit preview are not offset in the viewport (that renderer never applied exploded offsets); `render_view`
  offsets them.
- Deleting an exploded body leaves its offset in the view (true of every exploded view since SC-F4); renderers skip unknown targets and
  the next `auto_explode` rebuilds the view.
- Collision-free automatic directions from joints (Inventor uses the constraints).

## 6. Open questions

| Id        | Question                                                                                                                                                                              | Current answer                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| OQ-EXP-01 | Each toggle and each slider release is a recorded command (a history step, undoable), like `set_active_exploded_view` since SC-F4. Should view state move out of the feature history? | kept as is; changing it touches L8 and is the owner's call |
| OQ-EXP-02 | Concentric parts (shaft in a housing) do not separate radially. Auto-pick the axis of largest spread, or use joint axes?                                                              | refusal names `axis`; revisit with user feedback           |
