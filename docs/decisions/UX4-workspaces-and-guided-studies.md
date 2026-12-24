# UX4: workspaces, guided studies and one panel registry

Status: accepted. Extends `UX1-discoverable-shell.md`; replaces its "More panels" picker and pinned tabs.

## Problem

- 24 panels shared one rail. Five were visible, the rest sat behind "More panels" and appeared once the document used them: a newcomer could not
  see that the app does stress, heat or flow at all.
- Starting a finite-element study meant filling five generated command forms with entity ids and face coordinates.
- A panel was declared in five places (label, icon, count, visibility, component), and they drifted.
- Four arrow implementations (gizmo, cage, feature handles, load glyphs) looked and behaved differently.

## Decision

1. **Four workspaces by activity** (Design, Analyze, Building & site, Make). Each rail holds at most nine panels, always the same ones.
2. **Studies start from a question** and are set up by clicking the model. The UI only gathers input: each step is one `build_project` of the existing
   `create_analysis`, `add_fea_constraint`, `add_fea_load`, `add_thermal_bc`… commands, so the CLI can do exactly the same. No new command.
3. **One panel registry** in `src/ui/workspaces/`. Components are in a separate table because panels read the registry (no import cycle).
4. **One arrow kit** in `src/ui/viewport/3d/arrows/`.

## Consequences

- Preset material values are nominal and recorded as `typical`: a verdict built on them is a design aid, never an allowable.
- The plain verdict compares the recorded peak stress with yield. A singular peak (a point load, a sharp inner corner) can read as "No": judge it with the Checks view.
- `layoutStore` no longer stores `pinnedTabs`; an old stored value is ignored.
- Rejected: an "expert / beginner" switch (two interfaces to maintain), and a wizard dialog (hides the model the user has to click).
