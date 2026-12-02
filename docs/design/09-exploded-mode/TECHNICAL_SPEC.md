# 09 EXP — Exploded mode — technical specification

Functional spec: [`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md) · validation: [`validation/README.md`](validation/README.md).

## 1. Layering

| Concern                                                | Layer                  | File                                                                       |
| ------------------------------------------------------ | ---------------------- | -------------------------------------------------------------------------- |
| Layout math (which bodies, centre, offsets)            | core geometry, pure    | `packages/core/src/geometry/explodeLayout.ts`                              |
| Scale applied to the shown view                        | core geometry, pure    | `packages/core/src/geometry/explodedOffsets.ts`                            |
| Model: `ActiveExplodedView.scale`, `ExplodedView.auto` | core model             | `packages/core/src/model/joints.ts`                                        |
| Command `auto_explode`                                 | core, assembly catalog | `packages/core/src/commands/assembly/autoExplode.ts`                       |
| `scale` on `set_active_exploded_view`                  | core                   | `packages/core/src/commands/assembly/explodedViews.ts`                     |
| Load-time value checks                                 | core persistence       | `packages/core/src/commands/persistence/mechanismValidation.ts`            |
| Toolset listing                                        | protocol               | `packages/protocol/src/toolsets.ts` (assembly), generated bindings         |
| Button, popover, slider                                | UI                     | `src/ui/viewport/3d/ExplodeControl.tsx`, mounted in `ViewportControls.tsx` |
| Live slider preview (render-only)                      | UI store               | `viewportStore.explodeScalePreview`, read by `Entities.tsx`                |

No law is bent: the document changes only through `auto_explode` / `set_active_exploded_view` (L1, L4); the UI gathers parameters and
keeps one render-only number (the preview scale), like the section plane.

## 2. Technical requirements

| Id        | Requirement                                                                                                                                                                                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TR-EXP-01 | `explodeLayout(doc, { factor, unitAxis?, ids? })` is pure and returns `{ ok: true, offsets, center, bodies, maxDistance }` or `{ ok: false, code, ids }`. Bounds come from `entityBoundsInDoc` (instances resolved through their component). The command turns `axis` into a unit vector with `unitAxisOrNull` (null ⇒ `EXP_INVALID_AXIS`). |
| TR-EXP-02 | Body filter: `(is3D(e) && e.kind !== 'image') \|\| isSheet(e)`, layer not `visible: false`, not the instance of a link with `overrides.visible: false`; document order is kept, so offsets are deterministic.                                                                                                                               |
| TR-EXP-03 | Offsets: `v = factor × P(c − C)`, `P` = identity (radial) or projection on the unit axis. A length of `v` at or below `1e-9 × max(1, diagonal of the union box)` ⇒ no offset. All offsets have `step: 1`.                                                                                                                                   |
| TR-EXP-04 | `auto_explode` params: `factor` (finite, > 0, ≤ 100, default 1), `axis?`, `ids?` (≤ MAX_BATCH_IDS), `activate` (default true). No kernel, no id minted (fixed view id `explode-auto`), so replay is identical. Annotation `idempotent`.                                                                                                     |
| TR-EXP-05 | Refusals are coded: `EXP_TOO_FEW_BODIES`, `EXP_NOT_A_BODY`, `EXP_NOTHING_MOVES`, `EXP_TOO_MANY_BODIES` (> `MAX_EXPLODE_BODIES` = 5,000), `EXP_INVALID_AXIS`; document unchanged, `affected: []`.                                                                                                                                            |
| TR-EXP-06 | Result `data`: `{ viewId, bodies, moved, center, maxDistance, layout: 'radial' \| 'axis' }`; `affected: [viewId]`.                                                                                                                                                                                                                          |
| TR-EXP-07 | `activeExplodeOffsets(views, active, scaleOverride?)` multiplies by `scaleOverride ?? active.scale ?? 1`; scale 1 returns the stored vectors unchanged (same references, no float drift). `withExplodedPositions` therefore honours the scale in `render_view`.                                                                             |
| TR-EXP-08 | `set_active_exploded_view.scale`: finite, 0 ≤ scale ≤ 100; stored only when given and ≠ 1 (documents without it stay byte-identical to SC-F4).                                                                                                                                                                                              |
| TR-EXP-09 | Validator: `activeExplodedView.scale`, when present, is a finite number in [0, 100]; `explodedView.auto`, when present, is `{ factor: finite in (0, 100], axis?: Vec3 }` (`MAX_EXPLODE_SCALE`, shared with the commands).                                                                                                                   |
| TR-EXP-10 | UI: the slider keeps its value in `viewportStore.explodeScalePreview` while dragging; on release it dispatches once and clears the preview from the dispatch's `onResult` (no flash back to the old scale while the backend answers).                                                                                                       |
| TR-EXP-11 | The purity test covers `auto_explode`; the `toToolSchemas()` contract snapshot, the generated bindings and `docs/FEATURES.md` are regenerated.                                                                                                                                                                                              |
| TR-EXP-12 | `create_exploded_view` refuses the reserved id `explode-auto`. The popover clears the preview scale when it unmounts. A direction change passes the view's stored factor.                                                                                                                                                                   |

## 3. Algorithm

```
bodies  = ids given ? the named bodies : every visible-layer body in doc.order
boxes   = entityBoundsInDoc(doc, body)
C       = centre(union(boxes))
for each body:  d = centre(box) − C
                v = axis ? axiŝ · (d · axiŝ) · factor : d · factor
                keep { target, vector: v, step: 1 } when |v| > ε
```

Cost: one bounding box per body, O(n). The 5,000-body cap bounds the per-entity draw path the exploded bodies fall back to
(`Entities.tsx` `needsOwnPath`).

## 4. Data model

```ts
interface ActiveExplodedView {
  id: string;
  step?: number;
  scale?: number;
} // scale new, absent = 1
interface ExplodedView {
  id: string;
  name: string;
  offsets: ExplodeOffset[];
  auto?: { factor: number; axis?: Vec3 };
} // auto new
```

Both additions are optional, so existing documents, goldens and the live-sync log are unaffected.

## 5. UI behaviour

| State               | Button                 | Popover                                                                      |
| ------------------- | ---------------------- | ---------------------------------------------------------------------------- |
| No view shown       | "Explode", not pressed | none                                                                         |
| Auto view shown     | pressed                | Direction select · Distance slider (+ View select when authored views exist) |
| Authored view shown | pressed                | View select · Distance slider                                                |

Direction change ⇒ `auto_explode { axis }` (scale kept, FR-EXP-09). View change ⇒ `auto_explode` (Auto) or
`set_active_exploded_view { id }`. Slider release ⇒ `set_active_exploded_view { id, step, scale }`.

## 6. Tests

| Suite                                           | Covers                                                                                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/autoExplode.test.ts`                | every VC of the validation pack that is closed-form (reads `validation/expected_results.json`), refusals, purity, scale, validator |
| `tests/unit/contract/**`                        | tool schema snapshot, bindings, toolsets, purity sweep                                                                             |
| `tests/golden` plan `exploded_mode_auto_radial` | replay equality of `auto_explode` + scaled activation                                                                              |
| `tests/component/ExplodeControl.test.tsx`       | button, popover, direction, slider commit, refusal                                                                                 |

## 7. As built (2026-12-02)

Built as specified, with these notes:

- Offsets are stored without negative zeros (`+ 0` on every component), so a stored view survives a JSON round trip unchanged.
- The slider commits on pointer release, key release and blur: a keyboard user dispatches one command per arrow key (0.05 per key).
- The viewport toolbar is the one behind the eye button ("Show view options"), next to Section; `auto_explode` is also found by the
  command search.
- Verified on 2026-12-02 in the desktop app (Electron with its backend, under xvfb) by `tests/e2e/explodedMode.spec.ts`: three bodies
  sent with `llull --app`, Explode on (button pressed, popover shown, the viewport pixels change), one slider step (scale 1.05),
  Direction Along Z (scale kept), view switched off from the CLI (button released over live sync), no page error. VC-EXP-16 passed.
