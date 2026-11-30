/** Guide section 26 of `llull guide` (material selection, PHY-12); composed last in guide.ts. Every command named here must exist (conventions test). */

export const MATERIALS_GUIDE_SECTION: string = `
## 26. Material selection (toolset materials, PHY-12)

Every selection command is a read-only query over STORED, sourced material values (set_material_property / import_material_library): llull never imputes a property, never picks an allowable
and every answer is "computed by llull from the stored values, not an allowable comparison - a qualified engineer must decide". Typical / supplier / legacy values are flagged unverified (SEL_VALUE_UNVERIFIED).

1. Rank: \`material_index\` (indices beam_stiffness, beam_strength with strengthProperty Fty | Ftu | Fcy (no default), ...) then \`compare_materials\` { materials, objectives [{ index, weight }], constraints [{ property, min | max }] }.
   Candidates missing a needed value are listed under excluded with the missing property (SEL_PROPERTY_MISSING), never ranked on a guess; mixed bases warn (SEL_BASIS_MIXED).
2. Chart: \`material_chart_data\` returns the points, axes and index guide lines (slopes 1, 2, 3, 2 for E-based cases) of an Ashby chart; plot it yourself or hand it to the UI.
3. Composites: a 06 lamina material is never an isotropic E. Name its layup in \`layups\` { <candidate>: { laminate: "[0/+-45/90]s" } } or { part, point } (the ply stack of a 06 composite part at a world point, a zone of the part):
   E becomes the laminate in-plane Ex (analyze_laminate) with SEL_ANISOTROPIC; strengths of a laminate are a first-ply-failure result (analyze_laminate), not a scalar. A lamina without layup is SEL_LAYUP_REQUIRED.
4. Swap: \`substitute_material\` { entityIds, from, to, designRule, include [mass, stiffness, margins] } is a what-if (designRule is required: same_geometry, equal_stiffness_tie / beam / panel, equal_strength...);
   it changes nothing. Apply a choice only after a human decision with \`assign_material\`. margins need a solved 05 analysis (SEL_NO_ANALYSIS, SEL_MARGINS_NEED_RESOLVE: run data.margins.resolvePlan on a copy).
5. Audit: \`check_material_selection\` lists the materials in use whose values are unverified, mixed-basis or missing.
`;
