# Research D — generic HVAC / air-distribution module for llull

Date: 2026-11-30. Scope: ducted air systems in every context (offices, healthcare/cleanroom/lab, data centres, residential
MVHR, industrial/LEV, kitchens, car parks/tunnels, marine/offshore, process-plant HVAC).

## Method and limits (read first)

- **Page fetches were impossible in this session**: every WebFetch failed with DNS `ENOTFOUND` (en.wikipedia.org,
  engineeringtoolbox.com, help.autodesk.com, xp20.ashrae.org, ifc43-docs.standards.buildingsmart.org, kdusling.github.io).
  All facts below come from **search-result snippets** (the search tool's extracts of the pages), plus my own arithmetic.
  The web-search budget (shared, 200/turn) ran out near the end; NORSOK H-001 and a few cross-checks were not searched.
- Grades: **A** = two independent sources agree (or primary/official page excerpt seen in two places); **B** = one source
  (snippet); **C** = inferred / my own knowledge / arithmetic not stated in a source. Where only a snippet was seen, the grade
  never exceeds what the agreement supports.
- Paywalled standards (EN, SMACNA, DW/144, ASHRAE Handbook tables, HTM, ISO 7547, IEC 60079-13) were never read in full.
  Numeric table values from them are therefore B/C unless two secondary sources agree. **Ship table values as editable
  defaults with a `source` + `grade` field, never as hard-coded truths.**

---

## 1. Duct geometry and sizing

### 1.1 Standard sizes

| Fact | Value | Grade | Source |
|---|---|---|---|
| EN 1506 (circular sheet-metal ducts, dimensions) recommended nominal diameters run 63 … 1250 mm, marked "R" (recommended) and "A" (additional) | 63, 80, 100, 125, 160 seen in table excerpt; range end 1250 | A (range, R/A marking) | https://standards.iteh.ai/catalog/standards/cen/31607322-3223-483b-ba07-2e80bca4c831/en-1506-2007 ; https://cdn.standards.iteh.ai/samples/26547/fb14fb3ca1bd4acabd5f43da476af256/SIST-EN-1506-2007-en-.pdf |
| BS EN 1506 has **14 preferred sizes** (MEPworx default list) — consistent with the R20-ish series 63 80 100 125 160 200 250 315 400 500 630 800 1000 1250 | 14 sizes | B (count) / C (the intermediate values 200…1000) | https://ukcommunity.arkance.world/hc/en-us/articles/21548120349202-MEPworx-Duct-sizes-to-BSEN-1506 |
| EN 1506 covers dimensions only; strength/leakage of circular ducts = EN 12237 | — | A | iteh EN 1506 summary; https://standards.iteh.ai/catalog/standards/cen/48ac499a-5c94-4606-b0b9-cd1019ee7c51/en-12237-2003 |
| EN 1505 = dimensions of rectangular sheet-metal ducts & fittings (occupied buildings) | — | A | https://standards.iteh.ai/catalog/standards/cen/82b382a9-dd62-454f-a2e4-edf05a23b191/en-1505-1997 ; https://knowledge.bsigroup.com/products/ventilation-for-buildings-sheet-metal-air-ducts-and-fittings-with-rectangular-cross-section-dimensions |
| Common rectangular sides 100…1200 mm (Engineering ToolBox table; widths/heights 100,150,200,250,300,400,500,600,800,1000,1200) | — | B (table seen in snippet) / C (exact series) | https://www.engineeringtoolbox.com/rectangular-ducts-d_1010.html |
| Aspect ratio: design guides cap rectangular ducts at **4:1** (Univ. Michigan, Penn); SMACNA attribution second-hand; space often forces 2:1–6:1 | 4:1 max | A (4:1 in two design guides) | https://umaec.umich.edu/desguide/tech/23/DG230020.pdf ; https://www.eng-tips.com/threads/high-aspect-ratio-duct-ok.477973 |
| EN 1505 itself: no aspect-ratio limit found | — | — | (not found) |
| SMACNA round sizes are inch-based (3…60 in., typically 1-in. steps to 10 in., 2-in. steps above) | — | C | own knowledge |

### 1.2 Equivalent diameters

- **Huebscher (rectangular → round, equal flow, friction and length):** `De = 1.30·(a·b)^0.625 / (a+b)^0.25` (any length unit).
  Grade **A** — https://www.engineeringtoolbox.com/equivalent-diameter-d_205.html ; https://engineersedge.com/calculators/convert_rectangular_ducts_to_round_sizes_15792.htm .
  Worked: 300×500 mm → **420 mm** (ToolBox, recomputed 420.0). Square a×a → De = 1.3/2^0.25·a = 1.0932·a (250×250 → 273.3 mm; matches the
  ASHRAE equivalent-diameter table entry 273 mm — table value from memory, grade C).
- **Hydraulic diameter** `Dh = 2ab/(a+b)` is NOT the equivalent diameter (used for Re). Grade A (ToolBox d_205, d_1004 snippets).
- **Flat oval (Heyt & Diaz 1975):** `De = 1.55·A^0.625 / P^0.25`, `A = π·b²/4 + b·(a−b)`, `P = π·b + 2(a−b)` (a = major, b = minor).
  Grade **A** for the formula (ToolBox d_205 + Engineers Edge https://engineersedge.com/calculators/convert_flat_oval_ducts_to_round_sizes_15791.htm ;
  Engineers Edge prints exponent 0.325 — typo; ToolBox prints a different perimeter approximation). Use the exact perimeter above (C).

### 1.3 Sizing methods

| Method | Rule | Typical use | Grade | Source |
|---|---|---|---|---|
| Equal friction | constant Δp/L; supply ≈ **0.1 in wg/100 ft ≈ 0.82–0.85 Pa/m**, return ≈ 0.08 in/100 ft ≈ 0.65 Pa/m; most designers 0.08–0.10 in/100 ft | low-pressure supply/return, offices, residential | A | https://DOCS.BENTLEY.COM/LiveContent/web/AECOsim%20Building%20Designer%20Help-v5/en/GUID-6CF444E7-289C-4C29-A737-2FF402B66B0A.html ; https://www.energyvanguard.com/blog/duct-design-4-calculating-friction-rate/ |
| Static regain | size each downstream section so velocity-pressure regain at the take-off offsets that section's friction + fitting loss → near-equal static pressure at branches, minimal balancing dampers; lower total Δp, higher first cost | high-velocity / VAV supply mains | A (principle) | https://www.scribd.com/document/386621354/Static-Regain-Method-NEW ; https://www.achrnews.com/articles/147846-creating-high-performance-duct-systems |
| Velocity (assumed velocity) | pick velocity per section from a table, size A = Q/v | quick design, noise-led | B | ToolBox d_207 snippet |
| Constant velocity (≥ transport velocity) | keep v ≥ minimum transport velocity everywhere | exhaust carrying particulate / fume, LEV, kitchen grease | A | Bentley/scribd sizing snippets; OSHA eTools (below) |
| T-method (Tsal), optimisation | system-level cost optimisation | large systems | C | ASHRAE Fundamentals duct design chapter (not read) |

Revit: Equal Friction and Static Regain sizing use the **ASHRAE Duct Fitting Database v5.00.00**; also Velocity and Friction-only methods (4 methods). Grade A —
https://help.autodesk.com/cloudhelp/2026/ENU/Revit-MEPEng/files/GUID-6708486B-6D46-49DF-8438-14EAAA6F0818.htm ; https://help.autodesk.com/cloudhelp/2014/ENU/Revit/files/GUID-3D31AB56-ADDD-48F7-AA6F-C63A8BA821BD.htm

### 1.4 Minimum transport velocities (exhaust / LEV)

| Contaminant | Velocity | Grade | Source |
|---|---|---|---|
| Fume only (lead fume) | 2000–3500 fpm (10–18 m/s) | B (OSHA eTools, ACGIH-derived) | https://www.osha.gov/etools/battery-manufacturing/engineering-controls/local-exhaust-ventilation-diagrams |
| Dust + fume / lead particulate | 4200–4500 fpm (21–23 m/s) | B | same OSHA eTool |
| Generic dust/fume transport (UK IS24 note) | 18–20 m/s | B | https://www.scribd.com/doc/75016459/IS24-Local-Exhaust-Ventilation-LEV |
| Condensing vapours, fume, smoke (UK LEV report template, HSG258-style table) | ~10 m/s | B | https://www.ducting-express.co.uk/blog/wp-content/uploads/2020/06/example-lev-report.pdf |
| Gases/vapours (no particulate) | 5–10 m/s (economic, no minimum) | C | own knowledge (ACGIH "any desired velocity, 1000–2000 fpm economic") |
| Heavy/moist dust | 22.5–25 m/s (4500–5000 fpm) | C | own knowledge of ACGIH Table 3-2 |
| Kitchen grease duct | ≥ 500 fpm (2.54 m/s) per IMC / plan-check practice; range 500–2500 fpm; older code 1500–2200 fpm | A (500 fpm in two sources) / B (vendor says NFPA 96 itself does not prescribe it) | https://www.achrnews.com/articles/157351-up-the-commercial-kitchen-ventilation-hood-type-i-stack-no-problems-or-complaints ; https://www.captiveaire.com/Resources/Articles/CommercialKitchenExhaustDucts_ES_2015_Horton.pdf ; https://usmadesupply.com/resources/building-codes-standards/fire-suppression-standards/nfpa-96 |
| Kitchen discharge (UK planning practice) | 12–15 m/s at termination | B | https://planningdocs.exeter.gov.uk/servlets/direct/K6YlSz49ouBtRQWleEdHz/2/820209/1/1/AS_PDF_FILE |
| Plugging cause: v below transport or vapour condensing in duct | — | A | https://www.osha.gov/otm/section-3-health-hazards/chapter-3 (+ OSHA OTM mirror) |

Primary sources to obtain: ACGIH *Industrial Ventilation* §3.6 / Table 3-2, HSE HSG258 (free PDF https://books.hse.gov.uk/gempdf/hsg258.pdf — host not fetchable here).

### 1.5 Velocity limits by context

| Context | Value | Grade | Source |
|---|---|---|---|
| Velocity classes (ToolBox) | low 2–10 m/s, medium 10–12.5, high 12.5–15 m/s | B | https://www.engineeringtoolbox.com/duct-velocity-d_928.html |
| Nuaire: low-velocity 3–5 m/s, high-velocity 7.5–15 m/s | — | B | https://www.scribd.com/doc/296738664/Nuaire-Commercial-Useful-Info |
| CIBSE Guide B §3.10 (second-hand): domestic bedroom NR25: main ≈3.0, branch ≈2.5, run-out <2.0 m/s; **branch ≈ 80 % of main** | — | B | https://es.scribd.com/document/530860381 |
| AIRAH (systems >1000 L/s, absolute maxima): NR35 main 7.5 / branch 6.5 / run-out 5.0 m/s; NR45 main 9.0 / branch 7.0 | — | B | https://www.airah.org.au/Common/Uploaded%20files/Resources/SkillsWorkshop/sw123.pdf |
| ASHRAE Applications "Noise & Vibration" table (metric extract): NC45 duct in occupied space main 10.2 m/s (~2000 fpm), branch 8.2 m/s; branch = 80 % of main | — | A (80 % rule in 2 sources) / B (values) | https://es.scribd.com/document/530860381 ; https://jhfre.jhu.edu/wp-content/uploads/2024/12/SECTION-233100-HVAC-Ductwork-and-Accessories.pdf |
| Residential trunks 700–900 fpm (3.6–4.6 m/s), branches 500–700 fpm (2.5–3.6 m/s) | — | B | https://hvacrschool.com/air-velocity-quick-tips/ |
| Car-park / smoke extract duct design 3–5 m/s mentioned (vendor) | — | C | Colt webinar Q&A https://www.slideshare.net/Colt_UK/car-park-ventilation-webinar-qa |

### 1.6 Friction factor and Darcy

- **Darcy–Weisbach:** `Δp_f = f·(L/Dh)·ρ·V²/2`. ASHRAE Fundamentals (2001 ch. 34; 2017 ch. 21) pairs Darcy with **Altshul–Tsal**; AutoCAD MEP duct
  calculations use the same pairing. Grade **A** — https://www.osti.gov/servlets/purl/836654 ; https://help.autodesk.com/cloudhelp/2020/ENU/AutoCAD-MEP/files/GUID-0D61887B-31E6-483D-838E-43274CA944A8.htm (snippet).
- **Altshul–Tsal:** `f' = 0.11·(ε/Dh + 68/Re)^0.25`; `f = f'` if `f' ≥ 0.018`, else `f = 0.85·f' + 0.0028`. Grade **A** (Belgrade paper https://simlab.mas.bg.ac.rs/_media/istrazivanje/fme/vol39/2/04_mjaric.pdf
  + OSTI/LBNL paper). Within ~1.6 % of Colebrook (B, same Belgrade snippet). Validity Re 4·10³–10⁸, ε/D 0–0.05 (B). Not for the fully-rough regime of very rough
  (flex) ducts (B, OSTI 836654). The IP handbook form writes `12ε/Dh` because ε is in ft and Dh in inches (C — unit reasoning).
- **Colebrook–White:** `1/√f = −2·log10(ε/(3.7·D) + 2.51/(Re·√f))`, implicit; **Swamee–Jain** explicit: `f = 0.25/[log10(ε/(3.7D) + 5.74/Re^0.9)]²`
  (5·10³ ≤ Re ≤ 10⁸, 10⁻⁶ ≤ ε/D ≤ 10⁻²). Colebrook grade A (https://en.wikipedia.org/wiki/Darcy_friction_factor_formulae ; https://arxiv.org/pdf/2005.07021); Swamee–Jain constants grade C (snippet did not render the formula).
- `Re = ρ·V·Dh/μ` (air μ ≈ 1.81·10⁻⁵ Pa·s at 20 °C; ν ≈ 1.5·10⁻⁵ m²/s) — C.

### 1.7 Roughness by material

| Material | ε | Grade | Source |
|---|---|---|---|
| Galvanised steel, ASHRAE "average" category | **0.09 mm (0.0003 ft)** | A (ASHRAE eSociety + scribd handbook table) | https://www.ashrae.org/news/esociety/determining-the-absolute-roughness-of-phenolic-duct ; https://www.scribd.com/doc/136941232/Duct-Roughness |
| Galvanised (older 1948 data / ToolBox) | 0.15 mm | B | https://www.engineeringtoolbox.com/surface-roughness-ventilation-ducts-d_209.html |
| ASHRAE five categories: smooth, medium smooth, average, medium rough, rough | smooth 0.03 mm (PVC, aluminium), medium smooth 0.05 mm (spiral galvanised), average 0.09 mm (galvanised, longitudinal seams), medium rough 0.9 mm (rigid fibreglass), rough 3.0 mm (flex fully extended, concrete) | A (five categories) / C (values) | ASHRAE eSociety snippet; own knowledge |
| PVC / plastic pipe | 0.009–0.046 mm (0.00003–0.00015 ft) | B | https://host.engineersedge.com/fluid_flow/duct_roughness_factors_table_15789.htm |
| Flexible duct fully extended | 1.0–4.6 mm (0.0035–0.015 ft), "rough" | B | ASHRAE eSociety / scribd snippet |
| Fabric (textile) duct | not found; supplier-specific Δp data | — | — |
| Stainless steel | ≈0.015–0.05 mm (smooth/medium smooth) | C | own knowledge |

### 1.8 Air properties, altitude, temperature

- Standard air (ASHRAE SI): **ρ = 1.204 kg/m³** at 20 °C, 101.325 kPa (Trane test doc, ASHRAE duct-design scribd). Grade A — https://audio.manualsonline.com/manuals/mfg/trane/trgtrc013en.html?p=17 ; https://www.scribd.com/document/541522893/Ashrae-Duct-Design
- Velocity pressure `pv = ρ·V²/2` → 0.602·V² Pa at 1.204 kg/m³; IP `pv = (V/4005)²` in wg (V in fpm). Grade A (IP: ToolBox d_916, AIHA calculator https://www.aiha.org/ih-calculator-app/calcs/duct-velocity-and-vp.html, NEBB formula chart).
- **Barometric pressure** `p = 101.325·(1 − 2.25577·10⁻⁵·Z)^5.2559` kPa, Z in m (ASHRAE Fundamentals psychrometrics; EnergyPlus). Grade A —
  https://bigladdersoftware.com/epx/docs/9-6/input-output-reference/standard-energyplus-conditions.html (+ multiple EnergyPlus versions, Wikipedia barometric formula).
- Density `ρ = p/(R·T)`, R = 287.055 J/(kg·K) (dry air) — C (textbook).
- Friction correction for density: blog says linear `Δp_actual = Δp_std·ρ/ρ_std`; ToolBox uses a temperature compensating coefficient (≈0.83 at 100 °C);
  TAB practice: correct only above ~1500–2000 ft or > 100 °F. Grade B. Strictly, with Darcy at constant mass flow you just recompute with actual ρ, μ (C — recommended
  implementation: never apply a factor, evaluate Darcy with actual properties).
- Sensible heat: SI `q = 1.2·Q[L/s]·ΔT` W (ρ 1.2, cp 1.0); IP `q = 1.08·cfm·ΔT°F` Btu/h; 1.08 is density-dependent. Grade A —
  https://www.ashrae.org/File%20Library/Technical%20Resources/Publication%20Errata%20and%20Updates/PocketGuide1997-2001Corrections_SI-Air-Conditioning-Formulas.pdf ;
  https://www.engineeringtoolbox.com/cooling-heating-equations-d_747.html ; https://hpac.com/heating/article/21140452/the-heat-transfer-equations-constant-c-explained

---

## 2. Fittings and losses

- Total-pressure loss of a fitting: `Δp = C₀·pv` (C referenced to a stated section's velocity pressure; for junctions separate Cb/Cs referenced to
  branch/main or common section). Grade A (ASHRAE DFDB convention; Revit help; ASHRAE supplemental file).
- **ASHRAE Duct Fitting Database (DFDB)** naming: CD = common duct round, CR = rectangular; SD/SR supply, ED/ER exhaust; e.g. CD3-1 elbow die-stamped round,
  SD5-9 diverging tee, ER5-5 converging bullhead tee. Grade A (forum + DFDB extracts: https://pdfcoffee.com/duct-fitting-loss-coefficients-pdf-free.html ;
  https://forums.autodesk.com/t5/revit-mep-forum/duct-tee-pressure-drop/td-p/9567883 ; https://eng-tips.com/threads/calculation-of-pressure-drop-in-divided-flow-branches.107443).

### 2.1 Typical coefficients (use as defaults, override per catalogue)

| Fitting | C₀ | Grade | Source |
|---|---|---|---|
| CD3-1 die-stamped 90° round elbow, r/D = 1.5 | 0.30 (75 mm) → 0.11 (250 mm and larger); McGill 8-in. 1.5 r/D = 0.11 | A | https://pdfcoffee.com/duct-fitting-loss-coefficients-pdf-free.html ; https://www.mcgillairflow.com/pdf/productlit/ductSysDesign_guide.pdf |
| Smooth radius 90° (rect./round) by R/D (Mitsubishi table) | R/D 0.5: 0.73; 0.75: 0.38; 1.0: 0.26; 1.5: 0.17; 2.0: 0.15 | B | https://manualslib.com/manual/2322340/Mitsubishi-Electric-Lossnay-Lgh-100rx3-Can.html?page=46 |
| Smooth 90° bends (Bentley, generic) | R/D 1: 0.35–0.40; 2: 0.19–0.25; 4: 0.16–0.18 | B | https://docs.bentley.com/LiveContent/web/Bentley%20HAMMER%20SS6-v1/en/GUID-AE658DC6-1645-4F41-A3C1-BC1BC3531848.html |
| Mitred 90° square, no vanes | 1.2–1.4 (study guide); ToolBox 1.3 | A (≈1.2–1.3) | https://open-exam-prep.com/study-guides/pe-mechanical-hvac/air-side-systems-distribution/duct-fittings-dynamic-losses ; https://www.engineeringtoolbox.com/minor-loss-air-ducts-fittings-d_208.html |
| Mitred 90° with single-thickness vanes | 0.25–0.35 | B | open-exam-prep (above) |
| Mitred 90° with airfoil vanes | 0.15–0.22 | B | open-exam-prep |
| Diverging tee branch (SD5-9 example) | ≈1.2 at a forum case; course example Cb = 1.55 at Qb/Qc ≈ 0.23, Ab/Ac = 0.25 | B | Autodesk forum; https://www.scribd.com/doc/252007871/duct-design-st |
| Converging bullhead tee (ER5-5) example | Cb ≈ 1.94 | B | eng-tips thread |
| Junction coefficients can be negative (energy transfer between streams) — physically explained | — | B | https://informahealthcare.com/doi/abs/10.1080/23744731.2016.1210973 |
| Dampers, transitions, entries/exits | DFDB tables per angle/area ratio; not retrieved | — | ASHRAE DFDB / CIBSE Guide C §4 / SMACNA *HVAC Systems Duct Design* / Idelchik |

Primary datasets to license or re-derive: ASHRAE DFDB (≈230 fittings), CIBSE Guide C ch. 4 (pressure loss factors), SMACNA HVAC Systems Duct Design, Idelchik
*Handbook of Hydraulic Resistance*, VDI 3803. None were readable here; llull should ship a small open default table (above, graded) and a `C0` override per fitting.

### 2.2 How commercial tools model it

| Tool | Behaviour | Grade | Source |
|---|---|---|---|
| Revit MEP | per fitting/accessory loss method: *Coefficient from ASHRAE Table*, *Specific Coefficient*, *Specific Loss*, *Not Defined*; ASHRAE table only on a well-connected system with known flow direction; Specific Coefficient/Loss not available on fittings with >2 connectors; tee/wye → Junction, elbow → Elbow, damper → Damper; sizing Equal Friction / Static Regain use ASHRAE DFDB v5; duct pressure-loss report; users report wrong branch-tee losses | A | Revit help 2016–2026 (several versions) ; Autodesk forum |
| MagiCAD | sizing + balancing, pressure drop, extended flow analysis, VAV sizing/balancing, sound (A-, C-filter, NR); balancing default = minimum-pressure target → fan pressure demand; dampers nearest the fan adjusted first, then downstream dampers, then terminal; un-balanceable route flagged at the device; open ends break balancing | A (feature list on 2 pages) / B (2002 algorithm detail) | https://www.magicad.com/mep-design/resources/standards-and-localisation/ ; https://pdfcoffee.com/magicad-ventilation-calculations-pdf-free.html ; https://mycourses.aalto.fi/pluginfile.php/934871/mod_page/content/3/Magicad_demo_ventilation_aalto.pdf |
| Index run caveat | a route can pass the index-run check and still be far from balanced | B | https://www.pbctoday.co.uk/news/bim-news/bim-and-building-services/41022/ |
| Trimble/Stabicad | ventilation calculation per Dutch **ISSO** method | B | https://www.trimble.com/en/blog/construction/article/calculating-ventilation-according-to-isso-standard |
| DDS-CAD | design + calculation of pipe and duct systems in the building model; duct sizing | B | https://www.dds-cad.net/products/dds-cad-mechanical |
| CADMATIC HVAC | catalogue-driven 3D modelling, drawing/list extraction; sizing/Δp claims only from ranking sites | B | https://www.cadmatic.com/en/process-and-industry/design-applications/hvac-and-ducting/ |
| AVEVA E3D HVAC, Hexagon Smart 3D HVAC, AutoCAD MEP | not retrieved; known pattern: spec/catalogue-driven parametric components (SMACNA/DW144 specs), routing with auto-fittings, no or external Δp calculation (C); AutoCAD MEP uses Darcy + Altshul–Tsal (A, above) | C / A | own knowledge; AutoCAD MEP help snippet |
| LINEAR (Revit add-in) | air-volume calc to VDI 2052 kitchens; network calc dialog | B | https://www.linear.eu/en/services/knowledge-base-revit/v26/calculating-networks/about-the-air-duct-network-calculation/calculation/details-on-the-calculation-dialog-for-ventilation/ |

Balancing (C, synthesis): index run = path with largest Σ(Δp_friction + Δp_fittings + Δp_terminal); fan total pressure = index-run total + margin;
every other branch needs damper Δp = p_available − p_branch, damper setting from its Δp-vs-position curve (Kv/ζ-curve per product).

---

## 3. Construction and classes

### 3.1 Pressure classes

| Scheme | Classes | Grade | Source |
|---|---|---|---|
| SMACNA HVAC Duct Construction Standards (3rd ed. 2005) | ½, 1, 2, 3, 4, 6, 10 in wg = **125, 250, 500, 750, 1000, 1500, 2500 Pa**, positive and negative | A | https://usmadesupply.com/resources/guides/duct-sealing-requirements-guide ; https://shop.iccsafe.org/smacna-standard-ansi-smacna-006-hvac-duct-construction-standards-metal-and-flexible-3rd-edition-2005.html ; ASHRAE Systems ch. 19 |
| Duct classed by maximum operating (mean static) pressure | — | B | https://handbook.ashrae.org/Handbooks/S20/IP/s20_ch19/s20_ch19_ip.aspx |
| SMACNA Rectangular Industrial Duct (ANSI/SMACNA 1108-2008) | 4–20 in wg ±  | B | https://webstore.ansi.org/Standards/ANSI/SMACNA11082008 |
| DW/144 (1998): low ≤ 500 Pa, medium ≤ 1000 Pa, high ≤ 2000 Pa; 3rd ed. 2016 classes A–D (A ≤ 500 Pa … D ≤ 2000 Pa); ≤ 70 °C | — | A (bands) | https://www.scribd.com/document/554551338/Preview-DW144 ; https://www.thebesa.com/besa-blogs/ductwork-specification-guide |
| BESA leakage classes: A low-pressure ≤ 500 Pa; C up to 2000 Pa; D up to 2500 Pa | — | B | https://www.thebesa.com/besa-blogs/ductwork-leakage-classes |
| EN 1507 / EN 12237 strength (pressure) classes per leakage class (e.g. A: −200…+400 Pa, B: −500…+1000, C: −750…+2000) | — | C (not found; memory) | — |

### 3.2 Air-tightness / leakage

- **EN 12237 (circular), EN 1507 (rectangular), EN 17192 (non-metallic), EN 12599 (commissioning tests)**. Grade A (Wikipedia, INIVE snippets).
- Limit: `f_max = c·p_t^0.65` with f in **m³/(s·m²)** and c·10⁻³, i.e. **L/(s·m²)** with c:

| Old class (EN 12237/1507) | New EN 16798-3 | c [L/(s·m²·Pa^0.65)] | Grade |
|---|---|---|---|
| — | ATC 7 | not classified | A |
| — | ATC 6 | 2.5 × class A = 0.0675 | A (2.5×A in two INIVE/TightVent pages) / C (0.0675 arithmetic) |
| A | ATC 5 | 0.027 | A |
| B | ATC 4 | 0.009 | A |
| C | ATC 3 | 0.003 | A (TightVent FAQ table) |
| D | ATC 2 | 0.001 | A (Wikipedia + TightVent) |
| — | ATC 1 | 0.00033 | B |

  Sources: https://tightvent.eu/faqs/category/ductwork-airtighness ; https://inive.org/sites/default/files/TightVent_Webinar_20190425_Slides_0_0.pdf ;
  https://www.inive.org/resources/faqs/how-ductwork-airtightness-quantified ; https://en.wikipedia.org/wiki/Ductwork_airtightness (snippet). Old A–D labels to be withdrawn eventually (B).
  Class A is leakiest, D tightest (A). Estonia requires ATC 4 or better (B).
- **Conflict:** BESA DW/143 table quotes 2.75·10⁻³, 9.18·10⁻⁴, 3.05·10⁻⁴, 1.01·10⁻⁴ ×p^0.65 "L/s·m²" — ≈ 1/10 of the EN values above if the unit is
  read literally; probably m³/s per … or a units typo. Use EN values (grade A); flag BESA figures as unreconciled (C).
  https://www.thebesa.com/besa-blogs/ductwork-leakage-classes
- **SMACNA:** `F = CL·P^0.65`, F in cfm/100 ft² of duct surface, P in in wg (test pressure). Worked (ASHRAE Journal, Sept 2012): at 4 in wg, **CL 6 → 14.8 cfm/100 ft²,
  CL 4 → 9.8**. Typical CL: 3 round/flat-oval sealed, 6 rectangular sealed, 48 rectangular unsealed (average). 2021 IECC: systems ≥ 3 in wg tested to CL 4 or better.
  Grade A (formula + example in 2+ sources) — https://www.scribd.com/doc/282786052/Ashrae-d-Aj12sepen-20120907 ; https://codingace.net/statistics/smacna_duct_leakage.html ;
  https://usmadesupply.com/resources/guides/duct-sealing-requirements-guide ; https://aivc.org/sites/default/files/airbase_11867.pdf
- DW/144: leakage testing of high-pressure ductwork mandatory; low/medium not mandatory (B, BESA presentation snippet).
- AHU casing leakage (EN 1886 / EN 13053 L-classes) measured at −400 Pa and +700 Pa (B). https://www.scribd.com/document/192681675/AHU-Eurovent-ISKID-Part-1

### 3.3 Sheet gauge, reinforcement, supports

| Fact | Value | Grade | Source |
|---|---|---|---|
| DW/144 gives min sheet thickness by duct long side and pressure class; 2016 edition permits thinner sheet in some rectangular sizes | table not retrieved | A (structure) | BESA blogs https://www.thebesa.com/besa-blogs/sheet-metal-ductwork-standards ; https://www.thebesa.com/besa-blogs/what-is-rectangular-ductwork |
| Typical DW/144 low-pressure rectangular: 0.5 mm (≤400), 0.6 (≤600), 0.8 (≤1000), 1.0 (≤1500), 1.2 mm (>1500) long side | — | C (memory, unverified) | — |
| SMACNA gauge = f(pressure class, dimension, reinforcement spacing); tables in HVAC DCS ch. 2 | — | B | SMACNA DCS listings |
| Hanger spacing: rectangular ≤ 10 ft (3 m), round ≤ 12 ft (3.6 m) | — | A | https://www.engineeringtoolbox.com/ductwork-spacing-d_927.html ; https://www.achrnews.com/articles/151762-essentials-of-duct-supports |
| SMACNA alternative spacings 4/5/8/10 ft depending on duct size/gauge | — | B | https://mepacademy.com/?p=5869 |
| DW/144 horizontal support spacing ≈3 m | — | C | not confirmed |

### 3.4 Fire-rated ductwork and fire/smoke dampers

| Fact | Grade | Source |
|---|---|---|
| **EN 1366-1** fire-resistance test of ventilation ducts (duct A = fire outside & inside, duct B = fire outside); classified to EN 13501-3 (EI t (ve ho i↔o) S) | A | https://www.promat.com/siteassets/construction/ducting/promat_firerated-ductworks_20250718-1.pdf ; https://knowledge.bsigroup.com/products/fire-resistance-tests-for-service-installations-smoke-extraction-ducts |
| **EN 1366-8** multi-compartment smoke-extraction ducts (only ducts already passing EN 1366-1 A+B; duct A test pressure raised 300→500 Pa; four-sided; A1/A2-s1,d0); **EN 1366-9** single-compartment; classified to EN 13501-4; product standard **EN 12101-7** | A | BSI EN 1366-8 page; Promat; https://evs.ee/en/evs-en-12101-7-2011 |
| **EN 15650** fire dampers, tested to **EN 1366-2**, classified to **EN 13501-3**; e.g. Trox FK2-EU **EI 120 (ve ho i↔o) S**, up to EI 240; tested at 300 and 500 Pa underpressure; casing leakage separately per EN 1751 class C | A | https://www.trox.de/en/fire-dampers/fk2-eu-6a7ebbadc72c1037 ; https://www.beuth.de/en/standard/din-en-15650/122643741 ; Mandik FDMB manual |
| S criterion = smoke leakage ≤ 200 m³/(h·m²) at ambient and hot (EN 1366-2/13501-3) | C (knowledge, not found) | — |
| **EN 12101-8** smoke control dampers, tested to **EN 1366-10** (+ EN 1366-2, -8 for multi), classified to EN 13501-4; e.g. Trox EK-JZ **E600 120 (ved hod i↔o) S1500 Cmod AA single**; multi example EI 180 (ved i↔o) S1500 C300 AA multi; C300 = smoke-control-only, C10000 = combined, Cmod = modulating; single-compartment E600 | A | https://www.trox.de/en/smoke-control-damper/ek-jz-605db13990db172d ; https://www.swegon.com/uk/guides/smoke-control-dampers/product-classification ; https://mercor.com.pl/upload/download/3/attachments/60/ENG_HW_Mercor_Zestawienie_KLAPY%203xA4%20052023%20PRV.pdf |
| AA = automatic activation; S1500 = tested at 1500 Pa pressure level | C | — |

Insulation / condensation: no specific source retrieved. Rule (C): insulate when duct surface temperature ≤ ambient dew point + margin (supply air below
ambient dew point through unconditioned/humid spaces; outdoor-air and exhaust ducts downstream of heat recovery in cold climates); insulation thickness from
1-D heat balance so outer surface > dew point (EN ISO 12241).

---

## 4. Components

| Component | Key facts | Grade | Source |
|---|---|---|---|
| Air terminals | IFC: DIFFUSER, GRILLE, LOUVRE, REGISTER (grille with damper); performance from catalogue: throw, Δp, Lw/NR at airflow | A (IFC) | IFC 4.3 / IfcOpenShell / ODA docs |
| VAV/CAV boxes | IFC AirTerminalBox: CONSTANTFLOW, VARIABLEFLOWPRESSUREDEPENDANT, VARIABLEFLOWPRESSUREINDEPENDANT | A | https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcAirTerminalBoxTypeEnum.htm ; https://ifcopenshell.github.io/docs/rst_files/struct_ifc4_1_1_ifc_air_terminal_box_type_enum.html |
| Chilled beams | IFC4: IfcCooledBeam (ACTIVE/PASSIVE) | C | memory |
| Fire / smoke dampers | see 3.4 | A | |
| Volume control / balancing dampers | IFC Damper BALANCINGDAMPER, CONTROLDAMPER (BAS actuator), BACKDRAFTDAMPER (one direction), BLASTDAMPER (explosion overpressure — process plants), GRAVITYDAMPER, FUMEHOODEXHAUST, FIREDAMPER (fusible link), SMOKEDAMPER (smoke detector), FIRESMOKEDAMPER | A | https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcDamperTypeEnum.htm ; ifcopenshell; xbim |
| Silencers | IFC IfcDuctSilencer (Pset_DuctSilencerTypeCommon); insertion loss per octave from catalogue | A (pset exists) | IFC 4.3 pset page (search listing) |
| Filters | **ISO 16890**: groups ePM1, ePM2.5, ePM10 (≥ 50 % efficiency in that size range), ISO Coarse when ePM10 < 50 %; reported in 5 % steps (e.g. ePM1 55 %); tests 0.3–10 µm vs EN 779's 0.4 µm; no 1:1 mapping to EN 779 (approx. F7 ≈ ePM1 50–65 %, F9 ≈ ePM1 > 80 %, G4 → Coarse); HEPA/ULPA classified by **EN 1822 / ISO 29463** (H13, H14) | A | https://www.freudenberg-filter.com/en/markets/industrial/standards-and-certifications/classification-of-air-filters/iso-16890/ ; https://www.emcelfilters.co.uk/wp-content/uploads/2025/10/EBM068-BS-EN-ISO-16890-Standard-Overview-REV002-FINAL.pdf ; https://airfiltration.mann-hummel.com/en/insights/filtration/filter-classification/din-en-iso-16890.html |
| Coils | sensible `q = ṁ·cp·ΔT`; latent via humidity ratio; IFC IfcCoil | A (sensible) | §1.8 |
| Fans | operating point = intersection of fan curve and system curve `Δp = K·Q²`; affinity Q∝N, p∝N², P∝N³ (power least reliable, efficiency varies); speed change moves the point along the same system curve; select where fan-curve slope is opposite to the system curve (stable region) | A | https://easa.com/resources/trade_press/fan-laws-and-system-resistance-curves ; https://engineersedge.com/fluid_flow/selecting_the_right_fan_15576.htm ; https://content.ces.ncsu.edu/6-fans-and-ventilation |
| Fan types (IFC) | CENTRIFUGALFORWARDCURVED, CENTRIFUGALRADIAL, CENTRIFUGALBACKWARDINCLINEDCURVED, CENTRIFUGALAIRFOIL, TUBEAXIAL, VANEAXIAL, PROPELLORAXIAL; jet/impulse fans have no dedicated enum value (use USERDEFINED / PEnum_FanApplicationType) | A (values) / C (jet) | https://reference.aspose.com/cad/java/com.aspose.cad.fileformats.ifc.ifc4.types/IfcFanTypeEnum ; IFC 4.3 IfcFanTypeEnum |
| SFP | EN 16798-3 SFP categories in Annex A.3 (values not retrieved; my memory: SFP1 ≤ 500, SFP2 ≤ 750, SFP3 ≤ 1250, SFP4 ≤ 2000, SFP5 ≤ 3000, SFP6 ≤ 4500, SFP7 > 4500 W/(m³/s)); SFP units differ ×1000 between W/(m³/s) and kW/(m³/s); EN 16798-3 revised 2025 | B (annex location, units) / C (values) | https://www.din.de/de/mitwirken/normenausschuesse/nhrs/veroeffentlichungen/wdc-beuth:din21:265595146/toc-2784442/download ; https://www.cibsejournal.com/?p=18436 ; https://webstore.ansi.org/preview-pages/BSI/preview_30452451.pdf |
| AHUs | **EN 13053:2019** (supersedes 2006+A1:2011): velocity classes V1–V9 (fan-section casing), heat-recovery classes H1–H6 (added 2011), casing L-classes (EN 1886, −400/+700 Pa), thermal transmittance T1–T5 (T5 no requirement); limit values not retrieved | A (structure) / C (values) | https://dinmedia.de/en/standard/din-en-13053/143293044 ; Eurovent AHU scribd |
| Heat recovery | plate, rotary, run-around, heat pipe; efficiency per EN 13053/EN 308; IFC IfcAirToAirHeatRecovery | C | — |

---

## 5. Airflow determination

### 5.1 Outdoor-air rates

- **ASHRAE 62.1 VRP:** `Vbz = Rp·Pz + Ra·Az`, `Voz = Vbz/Ez`. Office space: **Rp = 5 cfm/person (2.5 L/s), Ra = 0.06 cfm/ft² (0.3 L/(s·m²)), default density
  5 /1000 ft² (5 /100 m²)** → 17 cfm/person (8.5 L/s). Table number: 6-1 (2007), 6.2.2.1 (2016+). Ez = 0.8 for ceiling supply of warm air etc. (worked example).
  Grade **A** — https://www.csemag.com/case-study-small-office-hvac-calculations/ ; https://osr.ashrae.org/Online-Comment-Database/ShowDoc2/Table/DocumentAttachments/FileName/4655-62.1w_1stPPR%20DraftFINAL.pdf/download/false ;
  https://www.ashrae.org/File%20Library/Technical%20Resources/Standards%20and%20Guidelines/Standards%20Addenda/62.1-2016/62_1_2016_s_20190726.pdf ; https://www.buildingenclosureonline.com/blogs/14-the-be-blog/post/87901-the-proper-ventilation-rate-for-an-indoor-environment
- **EN 16798-1** (method 1, per person + building emissions): per person Cat I 10, II 7, III 4, IV 2.5 L/s; building very-low-polluting Cat I 0.5, II 0.35,
  III 0.2, IV 0.15 L/(s·m²); low-polluting Cat I 1.0, non-low-polluting Cat I 2.0; never below 4 L/s per person; `q_tot = n·q_p + A·q_B`. Grade **A** (REHVA
  journal + Olesen REHVA paper) — https://www.rehva.eu/rehva-journal/chapter/european-standardisation-on-indoor-air-quality ; https://rehva.eu/fileadmin/user_upload/Olesen_HB_2015.pdf .
  Table numbering (B.6/B.7) not verified (C).
- **Residential (England ADF 2021 vol. 1)**: whole-dwelling 19/25/31/37/43 L/s for 1–5 bedrooms (MVHR & continuous extract); continuous extract kitchen 13, utility 8,
  bathroom 8, WC 6 L/s; intermittent kitchen 30 (hood to outside) / 60, utility 30, bathroom 15, WC 6 L/s. Grade A (≥2 secondary). 2010 edition floor-area minimum
  0.3 L/(s·m²): C. https://www.beama.org.uk/static/9f03d5e3-dd77-4424-96c138133b9b0cd5/BEAMA-guidance-on-Part-F-of-the-Building-Regulations-for-Dwellings-in-England.pdf ;
  https://www.planningportal.co.uk/applications/building-control-applications/building-control/approved-documents/part-f-ventilation ; https://assets.publishing.service.gov.uk/government/uploads/system/uploads/attachment_data/file/953700/AD_F_1.pdf

### 5.2 Healthcare, cleanrooms, labs

| Fact | Grade | Source |
|---|---|---|
| ASHRAE 170 OR: positive, **20 ACH total, 4 ACH outdoor** (addendum y, 2025: 20 ACH "not scientifically justified but not rejected" → risk assessment) | A | https://www.ashrae.org/technical-resources/ashrae-journal/featured-articles/computational-fluid-dynamics-cfd-analysis-of-hospital-operating-room-ventilation-systems-part-i-analysis-of-air-change-rates ; https://www.ashrae.org/file%20library/technical%20resources/standards%20and%20guidelines/standards%20addenda/170_2025_y_20260923.pdf |
| AIIR (CDC 2003/2005): **≥ 12 ACH** new (≥ 6 pre-2001), 2 ACH outdoor, **≥ 2.5 Pa (0.01 in wg) negative**, exhaust outdoors or HEPA recirculation | A | https://www.cdc.gov/infectioncontrol/guidelines/environmental/background/terms.html ; https://www.ncbi.nlm.nih.gov/books/NBK143287/ ; https://www.currytbcenter.ucsf.edu/sites/default/files/2023-12/IC_2023_AIIR_December_2023.pdf |
| HTM 03-01 (2021) general theatre: **≥ 22 ACH**, laminar/radial convergence, 0.2–0.3 m/s; 25 ACH only for converted negative-pressure theatres (HBN 04-01 supp. 1) | A (22 ACH in two) | https://www.architectsdatafile.co.uk/?p=289299 ; https://www.his.org.uk/media/lbzfsiht/momt-one-page-summary.pdf ; https://www.iheem.org.uk/wp-content/uploads/2021/05/73.-8th-July-2021-min.pdf |
| Oregon OAR table: Class A OR positive, 3 OA / 15 total ACH (jurisdiction variance) | B | https://www.oregon.gov:443/oha/PH/PROVIDERPARTNERRESOURCES/HEALTHCAREPROVIDERSFACILITIES/FACILITIESPLANNINGSAFETY/Documents/OARPermanentRulesAscTable1.pdf |
| Cleanroom ACH rules of thumb (not in ISO 14644-1): ISO 5 240–480 (or 240–600; UDAF), ISO 7 60–90 (or 30–150), ISO 8 5–48 (or 10–25) | A (ISO 5) / B (others, sources disagree) | https://www.terrauniversal.com/media/asset-library/i/s/iso_cleanroom_standards_and_federal_standard_209e-r1.pdf ; https://mecart-cleanrooms.com/?p=2824 |
| EU GMP Annex 1 (2022): **≥ 10 Pa** between adjacent rooms of different grade (guidance value); 10–15 Pa is FDA/industry practice | A | https://ispe.org/pharmaceutical-engineering/july-august-2024/room-differential-pressures-facility-design ; https://www.canada.ca/en/health-canada/services/drugs-health-products/compliance-enforcement/good-manufacturing-practices/guidance-documents/gmp-guidelines-annex-1-manufacture-sterile-drugs-0119/premises-equipment.html |
| Unidirectional Grade A: **0.36–0.54 m/s** (guidance) at working position; historic 0.45 m/s ±20 % (90 fpm) | A | https://www.news-medical.net/whitepaper/20260501/Isokinetic-sampling-in-unidirectional-flow-for-cleanroom-compliance.aspx ; https://www.pmeasuring.com/?p=137896 ; https://journal.pda.org/node/3230 |

### 5.3 Other contexts

| Context | Fact | Grade | Source |
|---|---|---|---|
| Data centre | ASHRAE TC 9.9 recommended inlet **18–27 °C**, dew point −9…15 °C; allowable 15–32 (A1) … 5–45 °C (A4) | A | https://www.datacenterfrontier.com/special-reports/article/11431300/understanding-data-center-temperature-guidelines ; https://www.upsite.com/blog/what-is-the-difference-between-ashraes-recommended-and-allowable-data-center-environmental-limits-part-4/ |
| Data centre airflow | `cfm = 3.16·W/ΔT°F` → **≈158 cfm/kW at 20 °F**, 316 at 10 °F; 5 kW @ 20 °F → 790 cfm | A | https://www.upsite.com/blog/equipment-delta-t-flow-rate-impact-data-center/ ; https://datacenterfrontier.com/understanding-the-physics-of-airflow-in-high-density-environments/ |
| Car park (UK) | ADF **6 ACH** normal, ADB **10 ACH** fire/smoke clearance; BS 7346-7:2013 for smoke control incl. impulse (jet) fans | A | https://www.cibsejournal.com/?p=655 ; https://2022.coltinfo.co.uk/files/CPD/Colt%20CPD%20presentation%20-%20Car%20park%20ventilation.pdf ; https://knowledge.bsigroup.com/products/components-for-smoke-and-heat-control-systems-code-of-practice-on-functional-recommendations-and-calculation-methods-for-smoke-and-heat-control-systems-for-covered-car-parks |
| Car park (US) | IMC 404: full **0.75 cfm/ft² (3.8 L/(s·m²))**, standby ≥ 0.05 cfm/ft², CO + NO₂ detection; MN: 25 ppm CO / 3 ppm NO₂ trigger; common trip 35 ppm | A | https://www.iccsafe.org/building-safety-journal/bsj-technical/code-corner-2024-imc-chapter-4-ventilation ; https://www.revisor.mn.gov/rules/1346.0404/version/2014-01-18%2001:24:55+00:00 |
| Kitchen | VDI 2052-1:2017 (extract from appliance heat/substance loads × simultaneity, hood height; control calc); EN 16282 series (components; based on VDI 2052); DW/172 UK spec; canopy light-load face velocity 0.25 m/s | A (VDI/EN 16282 relation) / B (0.25 m/s) | https://vdi.de/en/home/vdi-standards/details/vdi-2052-blatt-1-air-conditioning-kitchens-vdi-ventilation-code-of-practice ; https://www.linear.eu/en/services/knowledge-base-revit/v26/analyzing-buildings/ventilation/about-air-volume-calculation-for-residential-and-non-residential-buildings/about-the-calculation-method-vdi-2052-1-kitchens-04-2017/ ; https://www.havant.gov.uk/media/7463/download |
| Tunnels | longitudinal ventilation sized to critical velocity (prevents back-layering); NFPA 502 moving to "confinement velocity"; Kennedy equation in NFPA 502 Annex D; jet fans add momentum; ~3 m/s rule unconfirmed | A (concepts) | https://tunnels.piarc.org/sites/tunnels/files/public/wysiwyg/import/Chapters%20PIARC%20reports/2006%2005.16.B%20Chap%204.pdf ; https://link.springer.com/10.1007/s10694-024-01607-8 ; https://www.fhwa.dot.gov/bridge/tunnel/pubs/hif22021.pdf |
| Smoke control – pressurisation | EN 12101-6 (2005): classes A–E, 50 Pa stair differential, door-open velocity 0.75 or 2.0 m/s, door force ≤ 100 N; 2022 split → Part 6 (equipment) + Part 13 (design), reported 30 Pa and 1.0/2.0 m/s | B (each figure one source) | https://es.slideshare.net/Colt_UK/cpd-pressurisation-presentation ; https://www.trox.de/en/shopping-centre/pressurisation-systems-in-stairwells-63ef77d70cba1d6a ; https://www.smokecontrol.org.uk/client/files/Docs/Pressurization.pdf |
| Marine | ISO 7547:2022 (accommodation AC & ventilation, design conditions & calc basis; §4.4 outdoor air, §6.2 supply airflow); 1985 ed.: outdoor air ≥ 50 % of supply, +35 °C/70 % RH design | B | https://webstore.ansi.org/preview-pages/ISO/preview_ISO+7547-2022.pdf ; https://cdn.standards.iteh.ai/samples/14331/701056aa97a34e52a230bcb700673bee/ISO-7547-1985.pdf |
| Offshore | NORSOK H-001 (HVAC) — not searched (budget) | — | — |
| Process plant | IEC 61285:2015 analyser houses (fire/explosion/toxic), ventilation-calc annex; IEC/EN 60079-13 pressurised room "p" / artificially ventilated room "v"; NFPA 496 Type X/Y/Z, ≥ 0.1 in wg (≈25 Pa) enclosure overpressure, 4 volume purge (IEC 60079-2: 5) | A (standards scope) / B (25 Pa, purge counts) | https://knowledge.bsigroup.com/products/industrial-process-control-safety-of-analyzer-houses ; https://www.vde-verlag.de/iec-normen/preview-pdf/info_iec61285%7Bed3.0%7Db.pdf ; https://files.pepperl-fuchs.com/webcat/navi/productInfo/doct/tdoct7089__eng.pdf ; https://www.saginawcontrol.com/instman/Purged-Pressurized%20Enclosures.pdf |
| Smoke extract | EN 12101-6 (pressure differential), EN 12101-7 (smoke ducts), EN 12101-8 (smoke dampers), BS 7346-7 (car parks) | A | §3.4 sources |

### 5.4 Load link and room balance (closed form)

- Sensible supply airflow `Q = P/(ρ·cp·ΔT)` (A, §1.8).
- Air-change rate `Q = ACH·V/3600` (m³/s) (definition, C).
- Room pressure cascade: offset airflow ΔQ = Q_supply − Q_extract sets Δp via leakage paths `Q_leak = C·A·Δp^n` (n ≈ 0.5 orifice … 0.65 cracks) — C.

---

## 6. Data exchange

| Item | Fact | Grade | Source |
|---|---|---|---|
| IfcDuctSegment / Type | IfcDuctSegmentTypeEnum: RIGIDSEGMENT, FLEXIBLESEGMENT, USERDEFINED, NOTDEFINED | A | https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcDuctSegmentTypeEnum.htm ; https://reference.aspose.com/cad/java/com.aspose.cad.fileformats.ifc.ifc4.types/IfcDuctSegmentTypeEnum |
| IfcDuctFitting | IfcDuctFittingTypeEnum: BEND, CONNECTOR, ENTRY, EXIT, JUNCTION, OBSTRUCTION, TRANSITION, USERDEFINED, NOTDEFINED (coarse; subtypes not enumerated) | A | https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcDuctFittingTypeEnum.htm ; xbim |
| IfcDamper | BACKDRAFTDAMPER, BALANCINGDAMPER, BLASTDAMPER, CONTROLDAMPER, FIREDAMPER, FIRESMOKEDAMPER, FUMEHOODEXHAUST, GRAVITYDAMPER, GRAVITYRELIEFDAMPER, RELIEFDAMPER, SMOKEDAMPER, USERDEFINED, NOTDEFINED (13); Pset_DamperTypeFireSmokeDamper | A (most values) / C (RELIEF/GRAVITYRELIEF) | IFC 4.3 IfcDamperTypeEnum ; ifcopenshell |
| IfcAirTerminal | DIFFUSER, GRILLE, LOUVRE, REGISTER (+UD/ND); LOUVRE added IFC4, EYEBALL/IRIS/LINEAR* removed | A | IFC 4.3 IfcAirTerminalTypeEnum ; ODA docs |
| IfcAirTerminalBox | see §4 | A | |
| IfcFan | see §4 | A | |
| IfcUnitaryEquipment | AIRHANDLER, AIRCONDITIONINGUNIT, DEHUMIDIFIER, SPLITSYSTEM, ROOFTOPUNIT | C (not found) | memory |
| Other HVAC | IfcDuctSilencer, IfcFilter, IfcCoil, IfcAirToAirHeatRecovery, IfcCooledBeam, IfcFlowMeter | C | memory |
| IfcDistributionSystem | PredefinedType IfcDistributionSystemEnum incl. AIRCONDITIONING, EXHAUST, VENTILATION (also VENT = plumbing vent); SAFETY added 4.3 ADD2 | A (AIRCONDITIONING, EXHAUST) / C (VENTILATION) | https://reference.aspose.com/cad/java/com.aspose.cad.fileformats.ifc.ifc4.types/IfcDistributionSystemEnum ; bsi-infraroom IFC docs |
| Pset_DistributionSystemTypeVentilation (ex Pset_DuctDesignCriteria) | DuctSizingMethod (PEnum_DuctSizingMethod), PressureClass, LeakageClass, FrictionLoss … | A | IFC 4.1 & 4.3 pset pages (two listings) |
| Ports | IfcDistributionPort, FlowDirection SOURCE (outlet), SINK (inlet), SOURCEANDSINK, NOTDEFINED; IFC4 ports nested via IfcRelNests; connections IfcRelConnectsPorts with RelatingPort = SOURCE, RelatedPort = SINK; axis points away from product for SOURCE; Pset_DistributionPortTypeDuct (connection type, size, pressure, velocity…) | A | https://nibs.org/files/docs/IFC4x2_Bridge/schema/ifcsharedbldgserviceelements/lexical/ifcdistributionport.htm ; IFC 4.3 Port_Nesting / Port_Connectivity concept pages ; https://forums.buildingsmart.org/t/sink-and-source/3245 |
| Pset_DuctSegmentTypeCommon | CrossSectionShape (PEnum_DuctSegmentShape, uniform along segment), WorkingPressure (authority e.g. SMACNA), PressureRange, TemperatureRange, LongitudinalSeam, NominalDiameterOrWidth, Reinforcement, ReinforcementSpacing; geometry wins on conflict | A | IFC 4.3 + bsi-infraroom pset pages |
| Pset_DuctFittingTypeCommon, Pset_DuctSilencerTypeCommon, Pset_FanTypeCommon, Pset_ElementSize, Pset_*PHistory | exist | A | IFC 4.3 listings |
| "Pset_DuctSizingCommon" | does not exist in IFC 4.3 | B | search |
| gbXML | AirLoop, AirLoopEquipment, HydronicLoop, (7.02) AirSystem; AirLoopEquipment has HydronicLoopId; Revit exports AirSystem → HydronicLoopId | A | https://gbxml.org/schema_doc/7.02/GreenBuildingXML_Ver7.02.html ; https://help.autodesk.com/cloudhelp/2025/ENU/Revit-DocumentPresent/files/GUID-BD6B35F8-3236-47F3-9CCB-82E036BAA72E.htm |
| COBie | Type / Component / System sheets; HVAC assets as Components grouped by System | C | not found |

---

## 7. Checks a designer expects

| Check | Rule (implementable) | Grade |
|---|---|---|
| Velocity | per segment v = Q/A against context table (main/branch/run-out by NR/NC; branch ≈ 0.8·main) and ≥ transport velocity for LEV/kitchen | A/B (tables §1.5) |
| Friction rate | Δp/L vs target (0.65–1.0 Pa/m low pressure) | A |
| Total pressure / index run | Σ friction + Σ C·pv + terminals + components; fan selection at system curve | A |
| Balancing | per branch damper Δp = p_index − p_branch; flag branches needing > damper authority | C |
| Leakage | Q_leak = c·p^0.65·A_surface (EN) or CL·P^0.65·A/100 (SMACNA); compare to % of design flow | A |
| Noise | regenerated: ToolBox `LN = 10 + 50·log v + 10·log A` (v m/s, A m²) — 200 mm, 10 m/s → 45 dB; Woods `Lw = K + 10log S + 55log V − 45 + ΔLturb` (K: radiused bend 48, mitred w/ vanes 56, damper open 44 / 15° 53 / 45° 65); CIBSE simple `Lw = Kt + 10log S + 60log V + C + ΔLturb` (Kt 0 radiused, 10 mitred vanes); NR curve `L = A_f + B_f·NR` per octave (Strutt: 63 Hz A 35.4 B 0.8 ; 500 Hz A 4.2 B 1.0); targets: private office NR/NC 30–35, open plan 35–40, bedrooms 25–30, wards 30–35 | B (each formula one source, exponents 50–60 agree in 3) | https://www.engineeringtoolbox.com/ducts-noise-generation-d_1405.html ; https://strutt.arup.com/help/Mechanical_Services/WoodsRegen.htm ; https://strutt.arup.com/help/Mechanical_Services/CIBSEFittingRegen.htm ; https://strutt.arup.com/help/Curves/NRCurve.htm ; https://www.engineeringtoolbox.com/nc-noise-criterion-d_725.html ; IOA (pressure drop not a proxy for noise) https://www.ioa.org.uk/system/files/publications/TK%20WILLSON%20RK%20HILLS%20VELOCITY%20GENERATED%20NOISE%20IN%20MECHANICAL%20VENTILATION%20SYSTEMS.pdf |
| Fire compartment crossing | duct crossing a fire-separating element (wall/floor with EI rating) needs an EN 15650 damper with EI ≥ element rating in the matching orientation (ve/ho) and supporting construction, OR fire-resisting duct (EN 1366-1) through the compartment; smoke-extract ducts EN 1366-8/9 + EN 12101-8 dampers | A (classification scheme) / C (the rule as a geometric check) |
| Access | EN 12097: access openings ≤ 10 m apart or ≤ two ≥ 45° bends (Eurovent REC 6/7 citing ENV 12097); secondary summary of EN 12097:2006: ≤ 7.5 m / one direction change; flex duct access ≤ 6 m; access at each fire damper (spec practice + manufacturer) | B | https://wordpress.eurovent.eu/wp-content/uploads/publications-files/eurovent-rec-6-7-cleanliness-of-ductwork-in-ventilation-systems-1999-en.pdf ; https://legacy.winnipeg.ca/finance/findata/matmgt/documents/2003/556-2003/556-2003_Section_15835.pdf |
| Clearance | maintenance envelope in front of access doors/dampers/filters (product data) | C |
| Condensation / insulation | surface T vs dew point of surrounding air (see 3.4) | C |
| Pressure cascade | Δp between adjacent rooms ≥ target (2.5 Pa AIIR, 10 Pa GMP, 25 Pa pressurised room) with correct sign | A/B |
| Aspect ratio | ≤ 4:1 warning | A |
| Kitchen | v ≥ 2.54 m/s, grease duct continuous welded, access for cleaning | A/B |

---

## Context matrix

| Context | Airflow basis | Typical velocities / pressures | Special components | Context-specific checks |
|---|---|---|---|---|
| Commercial office | ASHRAE 62.1 VRP (Rp 2.5 L/s, Ra 0.3 L/s·m², 5/100 m²) or EN 16798-1 Cat II (7 L/s·p + 0.35 L/s·m²); cooling load `Q = P/(ρcpΔT)` | mains 5–7.5 m/s, branches 4–6, run-outs ≤ 3–5 (NR 35); 0.8–1 Pa/m; SMACNA ≤ 2 in wg / DW/144 low; ATC 4 (B) | VAV/CAV boxes, diffusers, chilled beams, silencers, ePM1 50–70 % filters, heat recovery | NR/NC 30–40, velocity, Δp, leakage, fire dampers at compartments, SFP |
| Hospital / OR / AIIR | ASHRAE 170 / HTM 03-01 ACH (OR 20 ACH/4 OA (US), 22 ACH (UK)); AIIR ≥ 12 ACH | moderate velocities, NR 30–35 wards; cascade +ve OR, −2.5 Pa AIIR | HEPA terminal filters, UCV canopies, pressure-independent VAV/CAV, bubble-tight dampers | pressure cascade sign/magnitude, ACH, filtration grade, noise |
| Cleanroom / pharma / lab | ISO class → ACH rule of thumb (ISO 5 UDAF 0.36–0.54 m/s; ISO 7 30–90; ISO 8 10–48); GMP ≥ 10 Pa between grades; fume-hood face velocity (lab) | high air volumes, low-noise terminal HEPA; mains often medium pressure | HEPA/ULPA (EN 1822/ISO 29463), CAV/venturi valves, airlocks | cascade, ACH, UDAF velocity, filter class, fume-hood exhaust transport |
| Data centre | IT load `cfm = 3.16·W/ΔT°F` (≈158 cfm/kW @ 20 °F); TC 9.9 inlet 18–27 °C | raised-floor/plenum supply, containment; CRAH/CRAC fans | CRAH, containment, perforated tiles, EC fans | bypass/recirculation, inlet temp, redundancy (N+1) |
| Residential MVHR | ADF: 19–43 L/s whole-dwelling by bedrooms; extract kitchen 13, bath 8, WC 6 L/s (continuous) | low velocity 2–3 m/s, NR 25–30 bedrooms; small round/semi-rigid ducts | MVHR unit, plenum boxes, valves, silencers | noise in bedrooms, balancing, SFP, condensation in cold-loft ducts |
| Industrial hall / factory | dilution ACH or heat removal; process exhaust | general 6–12 m/s | roof fans, make-up air units | heat balance, make-up air ≈ exhaust |
| LEV / process exhaust | capture velocity at hood × hood area; constant velocity ≥ transport (fume 10–18 m/s, dust 18–23 m/s) | high Δp (1–5 kPa), SMACNA industrial 1108 | hoods, dust collectors, cyclones, blast gates, explosion vents | min transport velocity every segment, hood static pressure, balance by design (not dampers) |
| Commercial kitchen | VDI 2052 / EN 16282 appliance-based extract; canopy face velocity ≥ 0.25 m/s (light) | grease duct ≥ 2.54 m/s, typically 5–10 m/s; discharge 12–15 m/s | canopies, grease filters/ESP, fire-rated grease duct, make-up air | velocity floor, access/cleaning, fire rating, odour control |
| Car park | UK 6 ACH normal / 10 ACH fire (ADF/ADB, BS 7346-7); US IMC 0.75 cfm/ft² with CO/NO₂ control | impulse/jet fans, main extract fans F300/F400 rated | jet fans, smoke extract fans, CO/NO₂ sensors | ACH, smoke clearance time, fan temperature rating, CO setpoint 25–35 ppm |
| Tunnel | critical / confinement velocity vs design fire (PIARC, NFPA 502) | longitudinal air speed ≈ critical velocity | jet fans, saccardo nozzles, smoke dampers | back-layering, thrust balance (jet fan count) |
| Smoke control in buildings | EN 12101-6/13 pressurisation (50 Pa / 0.75–2 m/s classes, ≤ 100 N door force); SHEVS EN 12101-x | stair pressurisation fans, relief | smoke dampers EN 12101-8, smoke ducts EN 1366-8/12101-7 | door force, open-door velocity, E/EI ratings, power supply |
| Marine / offshore accommodation | ISO 7547 (design conditions, outdoor air ≥ 50 % in 1985 ed.), NORSOK H-001 (offshore, not researched) | compact high-velocity systems, A-60 fire-rated penetrations | fire dampers per SOLAS/FTP code, gastight dampers, blast dampers | fire integrity of penetrations, gastight shut-down, overpressure LQ |
| Process plant HVAC (analyser house, substation, control room) | IEC 61285 analyser-house ventilation calc; IEC 60079-13 pressurised room "p"/ventilated room "v"; NFPA 496 X/Y/Z (≥ 25 Pa, 4–5 volume purge); heat removal from electrical losses | overpressure 25–50 Pa; gas detection at intake; HVAC shutdown on gas | gas-tight / blast dampers (IfcDamper BLASTDAMPER), intake gas detectors, redundant fans | overpressure alarm, purge volumes, intake location vs hazardous zones, toxic-gas shut-down |

---

## Closed-form numeric validation cases (test gates)

All arithmetic re-computed in Python (session) — results to the digits shown.

1. **ASHRAE 62.1 office, IP (published example).** Pz = 9, Az = 850 ft², Rp = 5 cfm/p, Ra = 0.06 cfm/ft² → Vbz = 45 + 51 = **96 cfm**; Ez = 0.8 → Voz = **120 cfm**.
   Grade A — CSE case study (worked) + ASHRAE 62.1 draft table (Rp/Ra/density). https://www.csemag.com/case-study-small-office-hvac-calculations/ ; osr.ashrae.org draft table.
2. **ASHRAE 62.1 office, SI.** Pz = 10, Az = 100 m², Rp = 2.5 L/s, Ra = 0.3 L/(s·m²) → Vbz = **55.0 L/s**; Ez = 0.8 → Voz = **68.75 L/s**. Default-density form: 8.5 L/s per person. Grade A (same sources; arithmetic C).
3. **EN 16798-1 Cat II, very-low-polluting, 1 person in 10 m²:** 7 + 0.35·10 = **10.5 L/s**. Grade A (REHVA ×2).
4. **Duct leakage EN 12237/1507/16798-3, 100 m² at 400 Pa:** 400^0.65 = 49.1291; class B (ATC 4, c = 0.009) → f = **0.4422 L/(s·m²)** → **44.22 L/s = 159.2 m³/h**.
   Class A 1.3265 L/(s·m²) (132.65 L/s); C 0.1474 (14.74 L/s); D 0.0491 (4.91 L/s). Grade A (TightVent + Wikipedia + INIVE).
5. **SMACNA leakage at 4 in wg:** CL 6 → 6·4^0.65 = **14.77 cfm/100 ft²** (published 14.8); CL 4 → **9.85** (published 9.8). Grade A (ASHRAE Journal 2012 table + formula in codingace/AIVC).
6. **Sensible airflow, 10 kW, ΔT = 8 K:** with SI rule ρcp = 1.2 kJ/(m³K): Q = 10 000/(1.2·1000·8) = **1.0417 m³/s = 1041.7 L/s = 3750 m³/h**; with ρ = 1.204, cp = 1006: **1.0320 m³/s**.
   Grade A (ASHRAE pocket-guide SH = 1.2·Q·Δt; ToolBox; HPAC). Gate tolerance should state which ρ·cp the code uses.
7. **Huebscher:** 300×500 → **420.0 mm** (ToolBox example); 250×250 → **273.3 mm** (ASHRAE table 273 — C); 1000×250 → 516.9 mm; 600×400 → 532.8 mm. Grade A (formula in 2 sources + worked example).
8. **Flat oval Heyt–Diaz:** major 600, minor 300 mm → A = 160 685.8 mm², P = 1542.48 mm, **De = 443.6 mm**. Grade A formula (ToolBox + Engineers Edge), exact perimeter C.
9. **Velocity pressure:** ρ = 1.204, V = 10 m/s → **60.20 Pa**; IP V = 4005 fpm → **1.000 in wg**. Grade A.
10. **Darcy + Altshul–Tsal vs Colebrook:** D = 400 mm round, ε = 0.09 mm, V = 5 m/s, ρ = 1.204, μ = 1.81·10⁻⁵ → Re = 133 039; f' = 0.018119 ≥ 0.018 → f_AT = **0.018119**;
    Colebrook f = **0.018279** (−0.88 %); Δp/L: AT **0.6817 Pa/m**, Colebrook **0.6878 Pa/m**. Gate: |f_AT/f_CW − 1| ≤ 1.6 %. Grade A (formulas, 2 sources each; μ C).
11. **Barometric pressure at 1500 m:** p = 101.325·(1 − 2.25577e-5·1500)^5.2559 = **84.556 kPa**; ρ(20 °C) = p/(287.055·293.15) = **1.0048 kg/m³** (sea level 1.2041). Grade A (ASHRAE eq. via EnergyPlus docs, several versions).
12. **Fan affinity at 80 % speed:** Q × **0.80**, Δp × **0.64**, P × **0.512**; operating point on the same system curve Δp = K·Q² (e.g. K = 250 Pa/(m³/s)², Q = 2 m³/s → 1000 Pa; at 80 % → 1.6 m³/s, 640 Pa — consistent). Grade A.
13. **Data-centre airflow:** 5 kW at ΔT 20 °F → 3.16·5000/20 = **790 cfm** (Upsite worked); SI with ρcp = 1.204·1006 and ΔT = 11.11 K → 371.5 L/s = 787 cfm (0.4 % diff = constant rounding). Grade A.
14. **Regenerated noise (ToolBox):** 200 mm duct (A = 0.031416 m²), 10 m/s → LN = 10 + 50 + (−15.03) = **44.97 dB**; 20 m/s → **60.02 dB** (published 45 / 60). Grade B (one source; same exponent family in Woods/CIBSE).
15. **Air changes:** room 6×5×3 m = 90 m³ at 20 ACH → **0.500 m³/s**; US car park 0.75 cfm/ft² → **3.81 L/(s·m²)**; kitchen 500 fpm → **2.54 m/s**. Grade A (unit identities).

## Open items / what to fetch when network allows

- ASHRAE DFDB / CIBSE Guide C / SMACNA fitting tables (licensed data); EN 1505 + EN 1506 full size tables; EN 1507/12237 strength classes; DW/144 thickness &
  support tables; EN 13053 V/H/L/T class limits; EN 16798-3 SFP table; HSG258 transport-velocity table; ACGIH Table 3-2; HTM 03-01 room tables; ISO 7547 rates;
  NORSOK H-001; IEC 60079-13 overpressure values; IfcUnitaryEquipmentTypeEnum and IfcDistributionSystemEnum full lists; COBie HVAC guidance.
- Hosts that must be allowed for primary reads: en.wikipedia.org, www.engineeringtoolbox.com, help.autodesk.com, xp20.ashrae.org,
  ifc43-docs.standards.buildingsmart.org, books.hse.gov.uk.
