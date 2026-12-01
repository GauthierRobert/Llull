# Research F — cross-cutting, domain-neutral MEP + model-management modules (llull)

Date: 2026-11-30. Researcher: subagent (web search only).

## Method and limits (read first)

- **WebFetch was blocked for every host tried** (structuremag.org, strongtie, conklinmetal, lawfilesext.leg.wa.gov,
  ifc43-docs.standards.buildingsmart.org, engineeringtoolbox.com, en.wikipedia.org all failed DNS in this sandbox). Every fact
  below therefore comes from **search-result snippets** (the search tool's summary of the page), not a full page read.
- The turn's **web-search budget (shared, 200 calls) ran out** before items 3 (dust zones detail, marine compartments,
  Smart 3D space management), 6 (copy/monitor, view templates, revision clouds, BCF 3.0) and 7 (vendor capability detail) were
  fully covered. Those items are marked C where they rest on prior knowledge. A follow-up turn can close them.
- Grades: **A** = two independent sources agree, or a primary/normative source (or a vendor primary doc for vendor behaviour)
  was seen in the snippet and the number re-derives; **B** = one source; **C** = inferred / from prior knowledge, not
  verified in this session. Numbers that I re-derived arithmetically from an A-graded input are marked "derived".
- Paywalled standards (SMACNA, MSS SP-58 tables, DW/144, IEC 61537, EN 1998-1, NFPA 13/90A, ASCE 7 tables) could not be read.
  Where only a manufacturer reproduction was available, the grade says so. **Before a test gates on a C/B number, the
  owner should confirm it from a licensed copy.**

---

## 1. Supports and hangers (pipes, ducts, cable trays, multi-service trapezes)

### 1.1 Strut channel (Unistrut / Hilti MQ / Sikla / MüPro) — design method

| Fact | Value | Grade | Source |
|---|---|---|---|
| Unistrut P1000 (1-5/8" × 1-5/8", 12 ga) section: I(1-1) = 0.185 in⁴ (7.7 cm⁴), I(2-2) = 0.236 in⁴; S(1-1) = 0.202 in³ (3.3 cm³), S(2-2) = 0.290 in³ (4.8 cm³) | as stated | A (two Unistrut pages) | https://unistrut-uk-live.ae-admin.com/product-details/p1000 ; https://cdn.shopify.com/s/files/1/0538/3356/4350/files/P1000.pdf ; https://unistrutohio.com/beam-and-column-load-tables-for-unistrut-p1000-and-p1001 |
| Steel: 33 ksi cold-formed to 42 ksi; beam safety factors 1.67 to yield / 2.0 to ultimate | allowable ≈ 42/1.67 = 25.1 ksi (173 MPa) | A (Unistrut + re-derivation below) | https://unistrutohio.com/beam-and-column-load-tables-for-unistrut-p1000-and-p1001 |
| P1000 beam table: 24 in span → 1,690 lb total uniform load, deflection 0.06 in (L/180, L/240, L/360 columns all 1,690 → strength governs) | 1,690 lb | A (Everett public-records copy of Unistrut table; re-derives: W = 8·S·Fb/L ⇒ Fb = 1690·24/(8·0.202) = 25,099 psi = 42/1.67) | https://lfportal.everettwa.gov/WebLink/0/doc/1898435/Page273.aspx |
| Table rules: loads are TOTAL uniform load W (not w per ft); simple span, laterally braced; deduct channel self-weight (P1000 PG ≈ 1.89 lb/ft); midspan point load = 50 % of tabulated W, deflection × 0.8 | rules | A (two pages) | https://unistrutohio.com/... ; https://cdn.shopify.com/s/files/1/0538/3356/4350/files/P1000.pdf |
| 36 in → ≈1,130 lb; 48 in → ≈850 lb | derived 8·0.202·25,100/L | C (not seen in snippet; derived) | — |
| Hilti MQ design basis: smaller of Wy1 = Iy/e1, Wy2 = Iy/e2 governs bending; channel length max 6 m; selection diagrams on L/200 deflection with permissible stress from technical data | rules | B | https://hilti.com.br/media-canonical/ASSET_DOC_LOC_3558654_APC_RAW ; https://hilti.fi/media-canonical/ASSET_DOC_LOC_4455113_APC_RAW |
| Hilti MQ-41-L: Wy1 = 2.09 cm³, Wy2 = 2.25 cm³, iy = 1.50 cm, permissible moment 394 N·m (⇒ implied permissible stress 394e3/2090 = 188.5 MPa) | as stated | B (one Hilti IT sheet; L-variant, not plain MQ-41) | https://WWW.HILTI.IT/content/dam/documents/pdf/e4/engineering/manuals/Manuale%20Sistemi%20installazione%20medio%20leggere.pdf |
| Hilti PROFIS Installation, Sikla, MüPro specifics | not reached | — | — |

**Generic design method for a trapeze (C, textbook mechanics, consistent with the table rules above):**
1. Loads per service: pipe (full of fluid + insulation) / duct / tray load per metre × hanger spacing → point loads P_i at
   positions a_i on the strut (or a UDL for trays).
2. Strut = simply supported beam between rods (span L): reactions R_L, R_R by statics; M_max at a load point;
   σ = M_max / S_min ≤ F_b (Unistrut 25.1 ksi; Hilti permissible moment); deflection ≤ L/200 (Hilti) or L/240..L/360 (Unistrut
   columns); for two symmetric loads δ = P·a·(3L² − 4a²)/(24·E·I).
3. Rod: tension = reaction + share of strut weight ≤ rod allowable (table 1.3); add seismic/vertical factors when required.
4. Anchor: rod tension (and shear from bracing) → anchor check (out of scope of this research; vendor ETA/ESR).
5. Fitting/nut slip capacity of channel nuts: vendor-specific (C).

### 1.2 Duct hangers — SMACNA / DW/144

| Fact | Grade | Source |
|---|---|---|
| SMACNA hanger tables keyed on **half-perimeter** of rectangular duct and hanger spacing; spacings 4, 5, 8, 10 ft; Table 4-1 (2005 ed. numbering, "Table 5-1" in older editions) covers 4/5 ft, a companion chart covers 8/10 ft | B | https://mepacademy.com/?p=5869 |
| 1" × 22 ga strap max load 260 lb | B | https://mepacademy.com/?p=5869 |
| At 5 ft spacing: 1" × 22 ga strap OK for total perimeter ≤ 144 in; 1" × 20 ga ≤ 192 in; most duct < 32 in wide hung with 1" strap; larger duct → threaded rod + strut trapeze | B (Conklin supplier page) | https://www.conklinmetal.com/Resources/Blog/Hanging-Rectangular-Duct-with-1-wide-Hanger-Strap |
| MEP-Academy example: duct 60" × 16" at 5 ft → 1" × 20 ga strap or 3/8" rod | B | https://mepacademy.com/?p=5869 |
| Generic max horizontal spacing (EngineeringToolbox): ≈8 ft small, ≈6 ft mid, ≈4 ft large ducts; vertical risers: rectangular 10 ft, round 12 ft | B | https://www.engineeringtoolbox.com/ductwork-spacing-d_927.html |
| DW/144 (B&ES, 2nd ed. 2013) has hanger tables by duct half-perimeter/longer side, drop rods M8/M10; a project spec quoting a DW/144-style table: half-perimeter ≤ 760 mm → 35×35×0.9 profile + M8 rod | B (project spec, not DW/144 itself) | https://www.copeland.gov.uk/sites/default/files/planning-applications/ducting_specification_document_dw144_amended.pdf ; https://www.scribd.com/document/654159669/pipe-duct-specs |
| DW/144 maximum horizontal spacing 3 m for rectangular duct | C (EngineeringToolbox "10 ft (3 m)" is generic, not DW/144) | https://www.engineeringtoolbox.com/ductwork-spacing-d_927.html |

**Design implication:** llull must ship duct-hanger tables as **data with an edition tag** (SMACNA 2005/2020, DW/144:2013), never
hard-coded; the numeric rows need a licensed copy.

### 1.3 Pipe supports — MSS SP-58 (absorbs SP-69), ASME B31.1, BS 3974, EN 13480-3

| Fact | Grade | Source |
|---|---|---|
| MSS SP-58-2009 incorporated SP-69-2003, SP-77, SP-89, SP-90; SP-58-2025 foreword: SP-58 shall be referenced in place of SP-69. SP-58 contains Table 3 (rod sizes) and Table 4 (max horizontal hanger spacing) | A (ANSI listing + SP-58-2025 foreword + SP-58 preview TOC) | https://webstore.ansi.org/standards/mss/ansimsssp692003 ; https://blog.ansi.org/ansi/mss-pipe-hangers-and-supports/ ; https://webstore.ansi.org/preview-pages/MSS/preview_MSS+SP-58-2009.pdf |
| **Hanger rod max safe load at 650 °F (MSS SP-58 Table 2):** 3/8" = 730 lb; 1/2" = 1,350 lb; 5/8" = 2,160 lb | A (Sioux Chief bulletin + Anvil sheet + Hilti table agree) | https://siouxchief.com/docs/default-source/technical-documents/other/support/tech-bulletin---clevis-hanger---mss-sp-58-08-17 ; https://www.gtsanders.com/userfiles/ad/documents/Anvil_0500330527_Specification_Sheet.pdf ; https://hilti.com/media-canonical/ASSET_DOC_LOC_19091394_APC_RAW |
| Implied stress on thread root area ≈ 10.7 ksi (730/0.0678, 1350/0.126, 2160/0.202) | C (derived; root areas from memory) | — |
| Min rod 3/8"; 3/8" rod limited to NPS ≤ 4" | B | Sioux Chief (above) |
| **ASME B31.1 Table 121.5 suggested spans (water / steam-gas-air):** NPS 1: 7 ft (2.1 m) / 9 ft (2.7 m); NPS 2: 10 ft (3.0 m) water; NPS 4: 14 ft (4.3 m) / 17 ft (5.2 m); NPS 6: 17 ft (5.2 m) water | A for the listed values (hardhatengineer + whatispiping agree) | https://hardhatengineer.com/pipe-support-span-chart ; https://www.whatispiping.com/pipe-support-span |
| B31.1 basis: std-wall and heavier steel ≤ 750 °F (400 °C), bending stress limit 2,300 psi (fixed beam), not valid with concentrated mid-span loads (valves, flanges); where stress calcs are done, they govern | A (hardhatengineer + B31.1 excerpt) | https://hardhatengineer.com/pipe-support-span-chart ; https://www.scribd.com/document/600171446/Pages-from-ASME-B31-1-2018 |
| Remaining B31.1 values: NPS 2 steam 13 ft; NPS 6 steam 21 ft; NPS 8 19/24 ft; NPS 12 23/30 ft | C (memory) | — |
| Building-services table (EngineeringToolbox, SP-69 style): 1/2" steel → 7 ft water, 8 ft steam, 3/8" rod; 1/2" copper → 5 ft, 3/8" rod; spacings exclude concentrated loads (support either side) | B | https://engineeringtoolbox.com/piping-support-d_362.html |
| BS 3974, EN 13480-3 Annex / DIN tables | not reached — C | — |

### 1.4 Cable tray — IEC 61537

| Fact | Grade | Source |
|---|---|---|
| EN 61537:2007 = IEC 61537:2006 (DIN EN 61537:2007-09) | A | https://standards.iteh.ai/catalog/standards/clc/381982a7-04df-4037-9bd0-7e156a063ee4/en-61537-2007 ; https://www.obo-bettermann.com/en-xi/know-how/guide/kts-guide/load-values |
| SWL test: load to SWL, check deformation criterion, then raise to **1.7 × SWL** without collapse; manufacturer chooses test type; types I–V (I–III = SWL tests; type II = UDL on trays fixed to supports, deflection measured between supports) | B (OBO + Malaysian adoption) | https://www.obo-bettermann.com/en-xi/know-how/guide/kts-guide/load-values ; https://www.obo.global/company/bet-test-centre/mechanical-testing/ |
| Deflection criterion at SWL: **L/100** of span (6 m span → 60 mm) | B (patent text; one low-quality source says L/20 at bracket end — conflicting) | https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/11444441 |
| Manufacturers often publish tighter (e.g. Metsec SPAN/200, end-span worst case) | B | https://www.metsec.com/products/cable-management/cable-tray-systems/load-tables/ |
| SWL is published per span (kN/m at span L); a 2023 edition of IEC 61537 exists | C | — |

**Design implication:** cable-tray "SWL at span" is a manufacturer-data lookup (kN/m vs span) plus a span check — the module must
store vendor curves, not compute them.

### 1.5 Seismic bracing of non-structural components

**ASCE 7-16 §13.3.1** (A for formula + bounds + example):
- Fp = 0.4·ap·SDS·Wp·(1 + 2z/h) / (Rp/Ip)  (Eq. 13.3-1)
- Fp ≤ 1.6·SDS·Ip·Wp (13.3-2); Fp ≥ 0.3·SDS·Ip·Wp (13.3-3); vertical ±0.2·SDS·Wp; ASD factor 0.7 (§13.1.8 per CAEPIPE).
- Sources: https://www.sstusa.com/docs/tech_manual/static_seismic_load___asce_sei_7_16.htm (worked example, re-derived below);
  https://docs.hexagonppm.com/r/en-US/CAESAR-II-Users-Guide/Version-12/336110 (same form, cites ASCE 7-10);
  https://www.structuremag.org/article/seismic-design-of-nonbuilding-structures-and-nonstructural-components/ (bounds);
  https://hcai.ca.gov/document/scu-webinar-handout-cbc-2025-changes-to-the-hcai-preapprovals (bounds unchanged in 7-22).
- Table 13.6-1: piping per ASME B31 with welded/brazed joints ap = 2.5, Rp = 12 (A: CAEPIPE + ASCE Standards Exchange);
  Ip = 1.5 for life-safety / hazardous contents (A-ish: CAEPIPE example uses 1.5; definition C). Supports/structure reactions
  should use Rp ≤ 6 (B: Bentley AutoPIPE wiki, citing ASCE 7-10 §13.4.1)
  https://communities.bentley.com/products/pipe_stress_analysis/w/pipe_stress_analysis__wiki/18589/02-comments-about-seismic-earthquake-loads-in-autopipe/revision/2 ;
  https://collaborate.asce.org/standards-exchange/question/api-approach-to-seismic-design-chapter-13-vs-chapter-15-using-asce-7
- Ductwork ap 2.5 / Rp 9 (welded) and 6 (non-welded): **C** (not confirmed).

**ASCE 7-22** (B): Fp = 0.4·SDS·Ip·Wp·(Hf/Rμ)·(CAR/Rpo); Hf = 1 + a1(z/h) + a2(z/h)^10 with a1 = 1/Ta ≤ 2.5, a2 = 1 − (0.4/Ta)² ≥ 0
(HCAI handout); bounds unchanged; Table 13.6-1 split into distribution system vs its supports with higher values (ASCE
Standards Exchange). Rμ = (1.1·R/(Ie·Ω0))^0.5 ≥ 1.3 and the default Hf = 1 + 2.5 z/h when Ta unknown: **C**.
Sources: https://hcai.ca.gov/document/scu-webinar-handout-cbc-2025-changes-to-the-hcai-preapprovals ;
https://nibs.org/files/pdfs/20211209_2020NEHRP-training-materials_CH-8_Nonstructural-Components-Reduced.pdf ;
https://seblog.strongtie.com/2026/05/asce-7-22-shakes-things-up-changes-to-seismic-calculations-for-anchorage-of-equipment/
**→ llull must carry the code edition as a parameter (7-16 vs 7-22 formulas are not interchangeable).**

**Eurocode 8 (EN 1998-1:2004 §4.3.5.2(3))** (B — formula structure agreed by three secondary sources, standard not read):
- Fa = Sa·Wa·γa / qa
- Sa = α·S·[ 3(1 + z/H) / (1 + (1 − Ta/T1)²) − 0.5 ] ≥ α·S, α = ag/g on ground type A, S = soil factor, z height of element above
  the application of seismic action, H building height, Ta element period, T1 building fundamental period.
- qa from Table 4.4 (qa = 1 cantilevering parapets/chimneys/masts…; qa = 2 walls, partitions, facades, ceilings, anchorages of
  light fittings…), γa ≥ 1.5 for anchorage of life-safety machinery / tanks with toxic contents: **C** (memory).
- Sources: https://protasoftware.com/?p=33494 ; https://support.protasoftware.com/portal/en/kb/articles/seismic-forces-on-non-structural-members ;
  https://www.politesi.polimi.it/retrieve/a81cb059-7a73-616b-e053-1605fe0a889a/FEA_Panel.pdf ;
  https://www.seced.org.uk/images/newsletters/ID127_Ding_and_Liapopoulou.pdf (notes revision prEN 1998-1-2 changes notation).
- Self-check built into the formula: rigid element (Ta/T1 = 0) at ground (z/H = 0) → Sa = α·S (= ground acceleration). Good unit test.

**NFPA 13 sway bracing** (B — secondary sources agree, NFPA 13 text not read):
- Lateral braces on mains ≤ 40 ft (12.2 m) o.c.; first lateral within 6 ft of pipe end / change of direction (NICET guide).
- Longitudinal braces on feed and cross mains ≤ 80 ft (24.4 m) o.c.; last brace ≤ 40 ft from end (CSE magazine).
- Branch lines ≥ 2.5 in braced laterally.
- Four-way riser braces: top within 24 in of riser top; intermediate spacing 25 ft (older) or 30 ft (NICET, NFPA 13 ch. 18) —
  edition-dependent (B, conflicting).
- Fpw = Cp·Wp (Cp from NFPA 13 table vs SS, or from ASCE 7) (B).
- Sources: https://www.csemag.com/articles/seismic-design-of-fire-suppression-piping-systems/ ;
  https://open-exam-prep.com/study-guides/nicet-water-based/pipe-supports-seismic/seismic-sway-bracing-principles

### 1.6 How tools model supports (item 1 part)

| Tool | Behaviour | Grade | Source |
|---|---|---|---|
| Hexagon Smart 3D Hangers & Supports | supports **connected** to the supported object; react automatically to design changes (pipe size change → support resizes); catalog of vendor standard supports; assembly libraries carry graphics + sizing/placement rules + fabrication outputs | A (Hexagon doc + Intergraph SupportModeler page) | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Hangers-and-Supports/13.1/60679 ; https://www.archiexpo.com/prod/intergraph/product-103536-979941.html |
| Bentley OpenPlant Modeler | auto-place supports along a pipe at a defined gap; stops at a bend, non-pipe component or pipe break; separate OpenPlant Support Engineering product | A (Bentley help v10, v11, v12) | https://docs.bentley.com/LiveContent/web/OpenPlant%20Modeler%20Help-v10/en/GUID-58F8A830-D4F6-4C32-B3AD-0874DED201CC.html ; https://www.bentley.com/products/openplant-support-engineering |
| AutoCAD Plant 3D | support orientation and size taken from the pipe line when connected | A (Autodesk help) | https://help.autodesk.com/cloudhelp/2026/ENU/Plant3D-UserGuide/files/GUID-FE098752-D3B2-441A-AF37-5A98DB3AD00D.htm |
| CADWorx Plant Pipe Support Modeler | inserts supports, incl. vertical supports on sloped pipe | B | https://docs.hexagonppm.com/r/en-US/CADWorx-Plant/22/869633 |
| MagiCAD Supports & Hangers (Revit) | ducts, pipes, cable trays; generic or manufacturer components; **multi-layer and multi-column hangers** (multi-service trapezes); manufacturer configurators validate products | B (MagiCAD site + brochure) | https://www.magicad.com/applications/magicad-supports-hangers/ ; https://cdn.asp.events/CLIENT_Step_Exh_33D4129D_5056_B739_54AA529FDA3DB9AC/sites/build2perform-2024/media/libraries/exhibitor-brochures/6217-MagiCAD_for_Revit_MEP_Brochure.pdf |
| Revit (Fabrication parts / hangers), Hilti PROFIS Installation, AVEVA E3D MDS, CADMATIC supports | not reached — C: Revit Fabrication hangers attach to fabrication parts with rod-to-structure; E3D MDS = multi-discipline supports (framework + ancillaries, rule-driven); PROFIS Installation = Hilti modular-support design + calc for MQ/MI | C | — |

**Generic pattern across tools (A by convergence):** support = an object **associated to host service(s) and structure**, chosen
from a **catalog of assemblies**, sized by **rules** from the host (size, load), **auto-placed** along runs at a spacing that
stops at fittings, and **re-evaluated** when the host changes. In llull terms: a derived entity re-computed by a command, never
hand-edited (PRIME DIRECTIVE / L8).

---

## 2. Penetrations and fire-stopping

### 2.1 Ratings
| Fact | Grade | Source |
|---|---|---|
| UL 1479 / ASTM E814: **F rating** = time without flame passage on the unexposed side **and** passing hose stream; **T rating** = time until any unexposed thermocouple rises **325 °F** above its initial temperature (T may be 0 h; non-insulated systems: F > T); **L rating** = air leakage (cfm/ft², at ambient and 400 °F); **W rating** = optional water-resistance (incidental water; FCIA: "not a true rating") | A (STI + CMU guideline + FCIA webinar + cablinginstall) | https://www.stifirestop.com/news/understanding-the-t-rating ; https://www.cmu.edu/ehs/Fire-Safety/documents/firestop-system-guideline.pdf ; https://www.fcia.org/Portals/0/Documents/Resources/Presentations/Educational-Webinar-Series-Presentations/Webinar-3-Standards-and-Ratings-12162020v2.pdf |
| EN 1366-3 = fire-resistance test of **penetration seals** (services through a separating element); excludes chimneys, ventilation/fire-rated/smoke ducts, shafts and combined seals (other parts / EN 15882-5). Current base: EN 1366-3:2021 (+ prA1) | A (EVS catalogue text) | https://evs.ee/en/evs-en-1366-3-2022 |
| EN 13501-2 penetration seals: E / EI classes up to 240 min; classification refers to the supporting construction; **pipe seals carry U/U, C/U, U/C or C/C** (pipe end inside / outside furnace, U = uncapped, C = capped) | A (Commission Decision 2000/367/EC annex, two copies) | https://www.legislation.gov.uk/eudn/2000/367/annex/data.xht ; https://hoering.dibk.no/Hoering/LastNedVedlegg/29968 |
| Annular-space limits (min/max gap, point contact), sleeve rules | C — listed-system specific (each UL/ETA system sets its own min/max annular space); not researched | — |

### 2.2 Fire dampers
| Fact | Grade | Source |
|---|---|---|
| EU: product standard **EN 15650**, tested to **EN 1366-2**, classified to **EN 13501-3**; designation e.g. `EI 120 (ve ho i↔o) S` = integrity+insulation 120 min, vertical + horizontal installation, fire from either side, smoke-leakage S; some products narrower e.g. `EI 120 (ve i→o) S` | A (Trox + Halton product pages) / meanings of tokens B | https://www.trox.de/en/fire-dampers/fk2-eu-6a7ebbadc72c1037 ; https://halton.com/?p=31227 ; https://www.trox.de/en/tunnel-dampers/fkt-eu-ae41dbdf5381113f |
| US IBC 717.5.2: listed fire dampers at duct/air-transfer openings in **fire barriers**; exception (among others) when barrier ≤ 1 h, not Group H, building fully sprinklered (wording edition/locally amended, e.g. Chicago deletes exceptions) | B | https://open-exam-prep.com/study-guides/icc-commercial-mechanical/fire-smoke-dampers/fire-dampers ; https://codelibrary.amlegal.com/codes/chicago/latest/chicago_il/0-0-0-2663800 |
| IBC Table 717.3.2.1 / IMC 607.3.2.1: assembly < 3 h → **1½ h damper**; ≥ 3 h → **3 h damper** | A (ICC CodeNotes + Greenheck slide) | https://www.iccsafe.org/wp-content/uploads/22-21439_CodeNotes_2021_Fire_Damper_Fundamentals_FINAL.pdf ; https://portal.ct.gov/-/media/das/oedm/2020-cd-ho/dampers_mg.pdf |
| NFPA 90A: fire dampers where ducts penetrate barriers rated **≥ 2 h** | C (not verified in this session) | — |

### 2.3 Coordination of openings ("provision for void" / builders' work)
| Fact | Grade | Source |
|---|---|---|
| IFC: **IfcOpeningElement** voids a host via **IfcRelVoidsElement** (1:1, boolean subtraction of opening from element); opening may be filled 0..n via **IfcRelFillsElement**; opening covers opening, recess or chase | A (IFC4.3 docs + IFC4x2 bridge + IFC2x3 LBL) | https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcOpeningElement.htm ; https://nibs.org/files/docs/IFC4x2_Bridge/schema/ifcproductextension/lexical/ifcrelvoidselement.htm ; https://iaiweb.lbl.gov/Resources/IFC_Releases/R2x3_final/ifcproductextension/lexical/ifcopeningelement.htm |
| IfcOpeningElementTypeEnum (IFC4): OPENING, RECESS, USERDEFINED, NOTDEFINED | C | — |
| Provision for void (before the hole exists): **IfcBuildingElementProxy** with PredefinedType **PROVISIONFORVOID** (also PROVISIONFORSPACE = reserved space for equipment/furniture) | A (IFC4.3 docs + Aspose + xbim enum listings) | https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcBuildingElementProxyTypeEnum.htm ; https://docs.xbim.net/XbimDocs/documentation/Xbim.Ifc4/Xbim.Ifc4.Interfaces.IfcBuildingElementProxyTypeEnum.html |
| Property set: IFC4 `Pset_BuildingElementProxyProvisionForVoid`; IFC4.3 `Pset_ProvisionForVoid` with VoidShape (Rectangle / Round / Undefined), Width, Height, Diameter, Depth, System | B (ifcopenshell IFC4 doc vs IFC4.3 doc) | https://ifcopenshell.github.io/docs/rst_files/class_ifc4_1_1_ifc_building_element_proxy.html ; https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/Pset_ProvisionForVoid.htm |
| IFC4.3: IfcBuildingElementProxy deprecated path; provisions move to **IfcVirtualElement** + Pset_ProvisionForVoid | B (buildingSMART forum + IFC4.3 IfcVirtualElement page) | https://forums.buildingsmart.org/t/provision-for-voids-in-ifc4x3-rc1/2998 ; https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcVirtualElement.htm |
| MagiCAD (Revit): "Provision for builders' work openings" — MEP designer creates provisions **manually or automatically**; architect/structural engineer **approve or deny**; exchanged as a small XML file via free "Builders Work Openings" add-in; when approved, tool creates the real openings; **alerts on size/position change or deletion** | B (MagiCAD/Glodon page + case study) | https://asia.glodon.com/MagiCAD/33 ; https://asia.glodon.com/case/iaq-solutions-my-2025 |
| Academic review: conversion of provisions to real openings is **generally manual** across tools; Tekla exports voids as IfcOpeningElement but does not interpret imported provisions; BCF used to carry the request/approval | B (RWTH publication) | https://publications.rwth-aachen.de/record/1021190/files/1021190.pdf |
| Third-party: ConVoid (IFC provision for void → Revit openings, BCF import/export for approvals); AGACAD Cut Opening (IFC ducts/pipes/trays → openings) | B | https://marketplace.autodesk.com/apps/80449477-a114-468e-9377-95b9ce2ee3a2 ; https://agacad.com/?p=943 |
| Hilti Firestop selection for provisions via MagiCAD Connect | B | https://www.magicad.com/applications/magicad-supports-hangers/ (search summary) |

**Generic workflow (A by convergence):** clash/intersection of service × separating element → *provision* object (shape, size =
service OD + clearance/annular gap, host, system, fire rating of host) → status request (BCF topic or tool XML) → approve/deny →
real opening in host (IfcOpeningElement + IfcRelVoidsElement) → firestop/damper selection keyed on host rating + service type →
change monitoring (provision moved/resized/deleted ⇒ re-request).

---

## 3. Spaces, zones and volumes

| Fact | Grade | Source |
|---|---|---|
| **IfcSpatialZoneTypeEnum** (IFC4): CONSTRUCTION, FIRESAFETY, LIGHTING, OCCUPANCY, SECURITY, THERMAL, TRANSPORT, VENTILATION, USERDEFINED, NOTDEFINED; IFC4.3 adds **INTERFERENCE** and **RESERVATION**; FIRESAFETY = fire safety zone or fire compartment | A (STEP Tools EXPRESS + IFC4.3 doc + ifcopenshell) | https://steptools.com/stds/ifc/html/t_ifcspatialzonetypeenum.html ; https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcSpatialZoneTypeEnum.htm ; https://ifcopenshell.github.io/docs/rst_files/struct_ifc4_1_1_ifc_spatial_zone_type_enum.html |
| IfcSpace = bounded volume in spatial structure; IfcZone = group (IfcSystem) of spaces; IfcSpatialZone = non-hierarchical volume that may cross the spatial structure | C (well known, not re-read) | — |
| **Revit spaces**: MEP-only volume objects (rooms are architectural); volume bounded by room-bounding walls/floors/ceilings/roofs + space separation lines; place spaces in plenums, shafts, chases; unshaded areas must be resolved; spaces start in the **Default zone**; conditioned and unconditioned spaces must not share a zone; spaces not visible in elevation/3D | A (Autodesk help 2014–2026) | https://help.autodesk.com/cloudhelp/2026/ENU/Revit-MEPEng/files/GUID-B876A6F6-4091-40CA-ADCD-AA5D0EFC5EE3.htm ; https://help.autodesk.com/cloudhelp/2016/ENU/Revit-Model/files/GUID-E20D3C0C-C97F-4C63-815B-ACFEFB38A829.htm |
| Revit scope boxes (named 3D boxes controlling crop/datum extents), Smart 3D space management (area/drawing/interference volumes in a Space folder) | C (not reached) | — |

### 3.1 NEC 110.26 working space (A)
Table 110.26(A)(1) — depth by **nominal voltage to ground** and condition:

| Volts to ground | Cond. 1 | Cond. 2 | Cond. 3 |
|---|---|---|---|
| 0–150 | 900 mm (3 ft) | 900 mm (3 ft) | 900 mm (3 ft) |
| 151–600 | 900 mm (3 ft) | 1.0 m (3 ft 6 in) | 1.2 m (4 ft) |
| 601–1000 (NEC 2023 scope to 1000 V) | 900 mm (3 ft) | 1.2 m (4 ft) | 1.5 m (5 ft) |

- Width: ≥ 762 mm (30 in) or equipment width, whichever greater (needn't be centred). Height: ≥ 2.0 m (6½ ft) or equipment height.
- Conditions: 1 = exposed live parts one side, no live/grounded parts on the other (or guarded/insulated); 2 = live one side,
  grounded parts other side — **concrete, brick or tile walls count as grounded**; 3 = exposed live parts both sides.
- 480Y/277 V is 277 V to ground → 151–600 V row.
- Grades: 0–150 / 151–600 rows A (WAC + iaei + ecmweb); 601–1000 row B (inspectapedia reproduction only); width/height A;
  condition definitions B (only the "walls are grounded" clause seen); 480Y/277 → 277 V row A (ecmweb).
- Sources: https://iaeimagazine.org/2013/julyaugust-2013/working-space-for-electrical-equipment/ ; https://www.ecmweb.com/code-basics/determining-working-clearances ;
  https://lawfilesext.leg.wa.gov/law/WAC/WAC%20296%20%20TITLE/WAC%20296%20-800%20%20CHAPTER/WAC%20296%20-800%20-28027.htm ;
  https://inspectapedia.com/electric/US-NEC-110.26-Electrical-Panel_Working-Space.pdf ; https://www.ecmweb.com/code-basics/adequate-workspace-keeps-electricians-safe

### 3.2 Hazardous areas
| Fact | Grade | Source |
|---|---|---|
| IEC 60079-10-1 gas: Zone 0 = explosive atmosphere continuously / long periods; Zone 1 = likely in normal operation; Zone 2 = not likely, and if so only briefly. EPL: zone 0/20 → a, 1/21 → b, 2/22 → c. Current ed. 2020, revision draft 2025 | A (engineeringtoolbox + ABB + IEC pages) | https://www.engineeringtoolbox.com/hazardous-areas-classification-d_395.html ; https://new.abb.com/drives/segments/motors-and-drives-in-potentially-explosive-atmospheres/groups-zones-categories-and-devices ; https://webstore.iec.ch/publication/63327 |
| Informal durations: Zone 0 > 1000 h/yr (>10 %), Zone 2 < 10 h/yr | C (secondary, non-normative) | engineeringtoolbox (above) |
| NEC: Art. 500/501 Division system; **Art. 505** = IEC zone system for Class I as an alternative (Zone 0 + Zone 1 ≈ Division 1; Zone 2 ≈ Division 2); **Art. 506** = Zones 20/21/22 for combustible dust and ignitible fibres as alternative to 500/502/503 (correlation approximate) | A (Emerson/Appleton guide + ECM + ecmweb) | https://www.emerson.com/documents/automation/guide-nec-code-review-2014-electrical-products-in-hazardous-locations-appleton-en-us-92840.pdf ; https://www.ecmweb.com/national-electrical-code/article/20898123/article-506-class-ii-and-iii-zone-system ; https://www.ecmag.com/section/codes-standards/tradition-meets-alternative-how-determine-and-classify-hazardous-locations |
| IEC 60079-10-2 dust zones 20/21/22 definitions (cloud continuously / occasionally in normal operation / not likely, short) | C (search budget exhausted) | — |

### 3.3 Cleanrooms — ISO 14644-1:2015 (A)
- Cn = 10^N · (0.1/D)^2.08 particles/m³ (D in µm, N ISO class, multiples of 0.1, ≤ 9); table values rounded to ≤ 3 significant
  figures; class 5 @ 0.5 µm = 3,520; class 5 row: 100,000 (0.1 µm), 23,700 (0.2), 10,200 (0.3), 3,520 (0.5). The published table
  is normative; the formula is a cross-check.
- Sources: https://www.beckman.com/resources/industry-standards/iso-14644-1/terms-and-formulas ; https://cleanroom.net/faqs/what-are-the-iso-classes-of-air-cleanliness-by-particle-concentration/ ; https://engineeringtoolbox.com/clean-rooms-iso-d_933.html

### 3.4 Escape routes
| Fact | Grade | Source |
|---|---|---|
| IBC 1005.3.1 stairways 0.3 in/occupant; 1005.3.2 other egress components 0.2 in/occupant; reductions to 0.2 / 0.15 when fully sprinklered **and** emergency voice/alarm (not H, I-2) | A for 0.3/0.2; B for reductions (sources differ on conditions) | https://iccsafe.org/wp-content/uploads/2021-IBC-Means-of-Egress.pdf ; https://open-exam-prep.com/study-guides/are-pa/ch06-egress-life-safety/egress-capacity-stairs ; https://gocodebook.com/us/california/california-building-code/means-of-egress/general-requirements-and-sizing/egress-sizing-and-required-widths |
| IBC 44 in stair / corridor minimum (1011.2 / 1020.2) | C | — |
| UK Approved Document B vol. 2: ≤60 persons 750 mm; ≤110 850 mm; ≤220 1050 mm; >220 → 5 mm/person; width measured at 1500 mm AFL, handrails ≤100 mm intrusion ignored; Scotland: ≤225 persons 1100 mm, 5.3 mm/person | B (IFSEC shows the 5 mm rule and 200-person example: two 1050 or three 850 exits; tiers C) | https://www.ifsecglobal.com/fire/how-many-fire-exits-are-required-in-a-building/amp/ ; https://www.designingbuildings.co.uk/wiki/Width_of_doors_stairs_and_escape_routes ; https://gov.scot/publications/practical-fire-safety-guidance-existing-non-residential-premises-2/pages/7 |
| Marine: SOLAS II-2 main vertical zones ≤ 40 m; watertight subdivision | C (not researched) | — |

**Design implication:** one `zone` entity with a **kind** (IfcSpatialZoneTypeEnum + extensions: HAZARDOUS_AREA{system, zone},
CLEANROOM{isoClass}, CLEARANCE{rule}, ESCAPE{capacity}, COMPARTMENT{rating}) and a volume (extruded footprint or solid) covers
buildings, plant, tunnels and ships; rule lookups (NEC table, ISO 14644 formula, egress factors) are pure functions → read-only
query commands.

---

## 4. System classification and naming

| Fact | Grade | Source |
|---|---|---|
| **IfcDistributionSystemEnum** (IFC4) begins AIRCONDITIONING, AUDIOVISUAL, CHEMICAL, CHILLEDWATER, COMMUNICATION, COMPRESSEDAIR, CONDENSERWATER, CONTROL, CONVEYING, DATA, DISPOSAL, DOMESTICCOLDWATER, DOMESTICHOTWATER, DRAINAGE, ELECTRICAL … | A for these (NIBS 4x2 EXPRESS + Aspose) | https://www.nibs.org/files/docs/IFC4x2_Bridge/schema/ifcsharedbldgserviceelements/lexical/ifcdistributionsystemenum.htm ; https://reference.aspose.com/cad/java/com.aspose.cad.fileformats.ifc.ifc4.types/IfcDistributionSystemEnum |
| … rest of IFC4 list: EARTHING, ELECTROACOUSTIC, EXHAUST, FIREPROTECTION, FUEL, GAS, HAZARDOUS, HEATING, LIGHTING, LIGHTNINGPROTECTION, MUNICIPALSOLIDWASTE, OIL, OPERATIONAL, POWERGENERATION, RAINWATER, REFRIGERATION, SECURITY, SEWAGE, SIGNAL, STORMWATER, TELEPHONE, TV, VACUUM, VENT, VENTILATION, WASTEWATER, WATERSUPPLY, USERDEFINED, NOTDEFINED | C (memory) | — |
| IFC4.3 additions incl. CATENARY_SYSTEM, FIXEDTRANSMISSIONNETWORK, OPERATIONALTELEPHONYSYSTEM, MOBILENETWORK, MONITORINGSYSTEM (rail/infra) | B | https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcDistributionSystemEnum.htm |
| **IfcBuildingSystemTypeEnum**: FENESTRATION, FOUNDATION, LOADBEARING, OUTERSHELL, SHADING, TRANSPORT, USERDEFINED, NOTDEFINED — deprecated in 4.4 doc; successor **IfcBuiltSystemTypeEnum** (adds REINFORCING, PRESTRESSING, EROSIONPREVENTION, MOORING, RAILWAYLINE…) | A | https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcBuildingSystemTypeEnum.htm ; https://ifcopenshell.github.io/docs/rst_files/struct_ifc4_1_1_ifc_building_system_type_enum.html ; https://bsi-infraroom.github.io/IFC-Documentation-Tunnel/4_4_0_0/general/HTML/schema/ifcsharedbldgelements/lexical/ifcbuildingsystemtypeenum.htm |
| **Uniclass 2015** tables: Co, En, Ac, SL, EF, Ss, Pr, TE, PM (+ Zz, FI, Ro, PC); codes = pairs separated by `_`, deeper = finer (e.g. Pr_60_45_24_72, Ss_50_75_98_96 "wastewater tank flushing system") | A (NBS + GitHub CSV mirror + heritage-standards examples) | https://new.thenbs.com/knowledge/uniclass-tables-explained ; https://github.com/buildig/uniclass-2015 ; https://heritage-standards.org.uk/2015/08/nbs-classification-and-uniclass-table-examples.pdf |
| **OmniClass**: Table 21 Elements (based on UniFormat 2010), Table 23 Products; numbers like `21-01 90 30 10` | A (NIBS NBIMS v3 + CSI) | https://www.nibs.org/files/pdfs/nbimsv3/NBIMS-US_V3_2.4.4.4_Omniclass_Table_21_Elements.pdf ; https://www.nibs.org/files/pdfs/nbimsv3/NBIMS-US_V3_2.4.4.6_Omniclass_Table_23_Products.pdf ; https://www.csiresources.org/standards-omniclass-about |
| **ISO/IEC 81346-1** aspects and prefixes: `=` function, `-` product, `+` location, `%` type (2022 ed. introduces the type aspect and an information model) — **not `#`** | B (Danish Standards guide + webinar; IEC 81346-1:2022 sample TOC) | https://www.ds.dk/media/4bql1uxv/webinar-referencebetegnelser.pdf ; https://cdn.standards.iteh.ai/samples/82229/e275183f4d1e4fd89d9e00bb6dde7941/IEC-81346-1-2022.pdf |
| IEC 81346-2 class letters: B = converting input variable to signal (sensing); K = processing signals/information (relays, controllers, PLC); U = keeping objects in a defined position (supports, bearings — **the support/hanger class**); W = guiding/transporting (cables, pipes, ducts); Q = controlled switching/varying (contactors, valves); 2019 ed. renames (U "holding object", W "guiding object"), adds two-letter subclasses and Table 4 classes for spaces, Table 5 infrastructure | B (myelectrical + tagsight + studocu 2009 excerpt + iTeh 2019 sample) | https://myelectrical.com/notes/entryid/24/iec-reference-designations ; https://tagsight.io/learn/what-is-iec-81346 ; https://www.studocu.com/fr-ca/document/universite-laval/dessin-pour-ingenieurs/iec-81346-2-2009-classification-of-objects-and-codes-for-classes/107711271 ; https://cdn.standards.iteh.ai/samples/75265/18f2fefeec2248278a850dd80a7a1179/IEC-81346-2-2019.pdf |
| Full 2009 letter list: A two+ purposes, B sensing, C storing, E radiant/thermal energy, F protecting, G generating/initiating flow, H producing material, K processing signals, M mechanical energy, P presenting information, Q controlled switching/varying, R restricting/stabilising, S manual action→signal, T converting energy (same kind), U holding, V processing matter, W guiding/transporting, X connecting | C (memory; B for B/K/Q/U/W) | — |
| **ASME A13.1-2020** colours: fire-quenching = safety red / white text; toxic & corrosive = orange / black; flammable & oxidizing = yellow / black; combustible = brown / white; potable, cooling, boiler-feed and other water = green / white; compressed air = blue / white; user-defined purple, white, gray, black. 2023 ed. revised the colour section and Table 4.2-1 | A for red/orange/green (several), B for yellow/brown/blue/user-defined (Craftmark reproduction) | https://cdn.shopify.com/s/files/1/0520/1913/4624/files/ASME_Standard_2021.pdf ; https://blog.projectmaterials.com/quick-answers/pipes/asme-a13-1-pipe-color-code-chart/ ; https://blog.ansi.org/ansi/identification-piping-systems-asme-a13-1-2023/ |
| **BS 1710:2014** basic identification colours (current ed. 2014): water = green 12 D 45; air = light blue 20 E 51 | A for water (WRAS + BSI), B for air | https://wras.co.uk/downloads/public_area/guidance/publications/general/april_2021/pipe_identification_bs_1710_1.4.21.pdf ; https://blog.projectmaterials.com/pipes/asme-a13-1-pipe-color-coding |
| DIN 2403:2014-06 colour allocation in §4.2 (groups by fluid) — values not read | C | https://www.din.de/de/mitwirken/normenausschuesse/nasg/veroeffentlichungen/wdc-beuth:din21:203917720/toc-2229943/download |
| **KKS**: breakdown levels 0 total plant, 1 function (system), 2 equipment unit, 3 component; process-related, point-of-installation and location codes share the scheme; pattern `(G)F0 F1F2F3 FN FN · A1A2 AN AN AN (A3) · B1B2 BN BN`; e.g. `1LAB10AP001` = unit 1 / LAB feedwater piping system / 10 / AP001 pump unit; first function-key letter = main group (L = steam, water, gas cycles) | B (several Scribd KKS guideline uploads agree; VGB-B 105/106 not read) | https://www.scribd.com/document/68450526/kks-code ; https://www.scribd.com/doc/176920763/Application-of-KKS ; https://www.bohrium.com/en/paper-details/classification-standard-in-large-process-plants-for-integration-with-robust-database/812070922432282624-4124 |
| CIBSE standard symbols/system abbreviations document exists (CHW chilled water; LTHW, DHWS used in UK specs; DCWS/MCWS/CWDS meanings C) | B | https://www.cibse.org/media/qsypi22v/standard-symbols-systems.pdf ; https://assets.publishing.service.gov.uk/media/5a795b1240f0b642860d7636/spec36.pdf |

**Design implication — one tagging engine:** a designation = ordered list of `(aspect, segments[])` + optional classification
codes (Uniclass/OmniClass/IFC enum) + display style. ISO 81346 (`=`, `-`, `+`, `%`), KKS (fixed-width positional levels) and
plant line numbers (`<size>-<service>-<seq>-<spec>-<insulation>`) are **grammars** over the same model; colours are a lookup
`(scheme, serviceClass) → (field, text)` with schemes ASME A13.1-2020/2023, BS 1710:2014, DIN 2403, ISO 14726 (marine).

---

## 5. Coordinate systems and grids

| Fact | Grade | Source |
|---|---|---|
| Revit: **project base point** = origin of project coordinates; **survey point** = origin of shared coordinates; one of each per project; initially coincident; clipped/unclipped behaviour on Specify Coordinates; **Acquire Coordinates** from a linked geolocated DWG/RVT; pinning survey point disables Rotate True North / Acquire / Specify; angle project-north→true-north set in Project Location; internal origin is the fixed third point (C) | A (Autodesk help 2018–2025 + AECbytes) | https://help.autodesk.com/cloudhelp/2025/ENU/Revit-Model/files/GUID-E67ED082-2556-475B-84A7-4605329F612F.htm ; https://help.autodesk.com/cloudhelp/2023/ENU/Revit-Model/files/GUID-260A130C-4F8C-4C05-80DF-018BF2A2DA29.htm ; https://aecbytes.com/tipsandtricks/2024/issue108-Shared-Coordinates-Revit.html |
| **IfcMapConversion** (IFC4): SourceCRS, TargetCRS, Eastings, Northings, OrthogonalHeight, XAxisAbscissa, XAxisOrdinate, Scale (default 1.0, used when CRS units ≠ engineering units); translation + rotation of X axis by (abscissa, ordinate) | A (ifc-lite georef + IFC4.3 doc + PLATEAU schema) | https://docs.rs/ifc-lite-core/4.1.0/src/ifc_lite_core/georef.rs.html ; https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcMapConversion.htm ; https://www.mlit.go.jp/plateaudocument01-02/contents/15/uro_IfcMapConversion.html |
| **IfcProjectedCRS**: Name, Description, GeodeticDatum, VerticalDatum, MapProjection, MapZone, MapUnit | A | https://steptools.com/docs/ifcbim/html/t_ifcprojectedcrs.html ; https://ifcopenshell.github.io/docs/rst_files/class_ifc4_1_1_ifc_projected_c_r_s.html |
| Revit IFC export cannot set some fields (MapProjection, MapZone, XAxisAbscissa, VerticalDatum) | B (forum) | https://forums.autodesk.com/t5/revit-architecture-forum/ifcexport-ifcprojectedcrs-ifcmapconversion/td-p/12560178 |
| Map transform E = Eastings + s(x·cosθ − y·sinθ), N = Northings + s(x·sinθ + y·cosθ), H = OrthogonalHeight + z, with cosθ, sinθ = normalised (XAxisAbscissa, XAxisOrdinate); whether Scale applies to z in IFC4 and the IFC4.3 ScaleY/ScaleZ variant | formula C (standard similarity transform; IFC4.3 text not read) | — |
| **Plant (AVEVA E3D)**: ENU (East = X, North = Y, Up = Z) is the default for Plant projects, XYZ selectable; coordinates relative to owner (World → Site → Zone …); positions written `E1000 N2000 U…`, `E0 IN SITE`; grid references Axis / Row / Elevation | A (AVEVA help, multiple pages) | https://docs.aveva.com/bundle/e3d-design/page/983588.html ; https://help.aveva.com/AVEVA_Everything3D/2.1/DCFUG/DCFUG09.10.08.html |
| Plant elevation datum (e.g. EL +100.000 for grade to avoid negatives), matchlines | C | — |
| **Ship**: AVEVA Hull origin on centreline at baseline (Z = 0) × aft perpendicular, X toward bow, Z up; NavalToolbox/WAMIT: X forward, Y port, Z up; CARIS uses different axes (check per tool); frame table (frame number → x, variable spacing) needed; CADMATIC Hull defines the **frame coordinate list** at hull setup | B (AVEVA + NavalToolbox + CARIS + CADMATIC docs, each one) | https://docs.aveva.com/bundle/hull-and-outfitting/page/1152077.html ; https://navaltoolbox.github.io/navaltoolbox-lib/userguide/coordinates.html ; https://docs.teledynecaris.com/docs/8.0/hips%20and%20sips/CARIS%20HIPS%20and%20SIPS%20Help/Vessel_Editor.21.40.html ; https://docs.cadmatic.com/hull/Content/Getting_Started/gs_overviewofhullmodules.htm |
| **Tunnel / linear**: station (chainage) = distance along horizontal alignment; offset = lateral distance; station equations at points where stationing schemes change (contract boundaries, curve changes); tunnel stationing typically starts 0+00 per contract; points before/after alignment → null station/offset; Trimble uses "chainage" synonymously | A (Trimble Access help + tunnel construction guide) | https://help.trimblegeospatial.com/TrimbleAccess/2019.00/en/Station_and_offset.htm ; https://help.fieldsystems.trimble.com/trimble-access/latest/en/tunnels-definition.htm ; https://www.scribd.com/document/515937012/Undergrond-Surveys-Students |
| IfcAlignment + IfcLinearPlacement (IFC4.3) DistanceAlong / OffsetLateral / OffsetVertical | C (search did not return IFC pages) | — |
| Rotated / multiple local building grids | C | — |

**Design implication:** one `frame` (coordinate system) entity with kinds `project`, `shared/survey`, `map(IfcMapConversion)`,
`plant(ENU, owner-relative)`, `ship(frame table)`, `alignment(station/offset)`, `grid(rotated, labelled axes)`; every position
reported in any frame by pure transforms (query command). Sign conventions (offset right positive, Y port positive) must be
explicit parameters.

---

## 6. Model coordination generics

| Fact | Grade | Source |
|---|---|---|
| **Navisworks Clash Detective** test types: Hard; Hard (Conservative) (bounding-overlap even without triangle intersection); Clearance (within distance, also catches hard); Duplicates (same type and position) | A (Autodesk help 2015–2027) | https://help.autodesk.com/cloudhelp/2019/ENU/Navisworks/files/GUID-B13377D4-8AFA-4E95-8435-C6DC4DF26AF4.htm ; https://help.autodesk.com/cloudhelp/2027/ENU/Navisworks-Clash-Detective/files/GUID-A34643FC-E938-4512-9584-69BAB6A0A823.htm |
| Tolerance: hard → penetration depth below tolerance ignored; clearance → required gap; hard clash distances negative | A | https://help.autodesk.com/cloudhelp/2026/ENU/Navisworks/files/GUID-27EA59E6-1A15-4372-9D7D-90508936B512.htm |
| Status: open = New, Active, Reviewed; closed = Approved, Resolved; rerun: not found again → Resolved automatically; Approved persists; manually Resolved but found again → New | A | https://help.autodesk.com/cloudhelp/2026/ENU/Navisworks-Clash-Detective/files/GUID-FCC9E5E1-2717-48D2-8DBE-2055CF2DC61E.htm |
| Grouping: clash groups count as one; Coordination Issues add-in groups by chosen criteria + "Other"; grid-intersection / level / model / status grouping via BIM 42 GroupClashes plugin (struggles >10,000 clashes) | A (Autodesk) / B (plugin) | https://help.autodesk.com/cloudhelp/2023/ENU/Navisworks-Clash-Detective/files/GUID-F0BC94C0-5AAE-4FD1-80F9-5B2376094F5A.htm ; https://www.github.com/bimone/GroupClashes |
| Rules: ignore Items in Same Layer / Same File / Previously Found Pair of Composite Objects | A (help 2014/2016/2020) | https://help.autodesk.com/cloudhelp/2020/ENU/Navisworks/files/GUID-5A4502DF-75DF-4BA2-A649-35A921E3BBCD.htm |
| **ISO 19650 CDE** states WIP, Shared, Published, Archive; UK NA suitability: S0 initial/WIP; S1 coordination; S2 information; S3 review & comment; S4 stage approval; S6 PIM authorisation; S7 AIM authorisation (all preliminary revision P01.01 style); A1…An authorised & accepted (contractual revision); B1…Bn partial sign-off with comments; CR as-constructed record; S5 withdrawn (legacy templates still use it) | A (Autodesk Docs help + UK BIM Framework guidance + BSI intro) | https://help.autodesk.com/cloudhelp/ENU/Docs-Files/files/files-naming-standard/Status_Codes.html ; https://www.ukbimframework.org/wp-content/uploads/2021/02/Guidance-Part-C_Facilitating-the-common-data-environment-workflow-and-technical-solutions_Edition-1.pdf ; https://www.bsigroup.com/globalassets/localfiles/en-hk/pdf/iso_19650_intro_document.pdf |
| **AWP (CII)**: CWA = logical area of plot plan, all disciplines; CWP = single discipline within a CWA, non-overlapping scope (safety, ≥1 EWP, schedule, budget); EWP = engineering/procurement deliverable; IWP = single-discipline subset of a CWP giving one crew a constraint-free scope for one rotation (≈ 1 week; COAA/Bentley: 1–2 weeks); iNEIGHT: 500–1,000 work-hour blocks (B, likely different level) | A (CII definitions + COAA + Bentley ConstructSim) | https://www.construction-institute.org/CII/media/Documents/AWP-Acronyms-Definitions.pdf ; https://coaa.ab.ca/wp-content/uploads/2022/10/COP-WFP-TMP-01-2013-v1-All-Templates-and-Examples.pdf ; https://DOCS.BENTLEY.COM/LiveContent/web/ConstructSim%20Planner%20Help-v5/en/GUID-79E1A0DA-03C3-1DE7-78FE-51A96835A3F1.html |
| **Revit mirror**: mirroring flips the whole family including connectors (breaks handed MEP equipment); no native "cannot mirror" switch for standard families — workarounds: handed types, visibility-switched connectors; Fabrication parts have an author property to block mirroring; add-ins/Dynamo detect mirrored instances | B (Autodesk forum threads, multiple) | https://forums.autodesk.com/t5/revit-mep-forum/revit-family-mirroring/td-p/12663553 ; https://forums.autodesk.com/t5/revit-ideas/option-to-prevent-a-family-from-being-mirrored/idc-p/7711848 |
| Copy/Monitor (levels, grids, columns, walls, floors, openings, MEP fixtures) + Coordination Review; view templates; tag families/label rules; sheet sets; revision clouds tied to revision sequence; BCF 3.0 topic status/type/labels | C (search budget exhausted) | — |

**Design implication:** clash = read-only query over entity pairs (rules: hard / clearance(d) / duplicate; ignore filters) with a
**persistent clash record** keyed by stable pair ids so the status machine (New → Active → Reviewed → Approved | Resolved;
auto-Resolved when not found; New when re-found) survives re-runs — all state changes are commands. Approval/suitability of any
object or sheet = the same status-machine pattern with an ISO 19650 code set.

---

## 7. What "generic" means in the market — capability table

Legend: ● native & documented in this session (A/B), ◐ via add-on / partial, ○ not found / C (from prior knowledge), – not offered.

| Module | Revit MEP | MagiCAD | DDS-CAD | Stabicad / Nova | OpenBuildings / OpenPlant | AVEVA E3D | Smart 3D | CADMATIC | Plant 3D / AutoCAD MEP |
|---|---|---|---|---|---|---|---|---|---|
| Supports/hangers (rule-based, catalog) | ◐ Fabrication hangers (C) | ● S&H, multi-layer/column (B) | ○ | ○ | ● OpenPlant auto-place + Support Engineering (A) | ○ MDS (C) | ● H&S, associative (A) | ○ (C) | ● Plant 3D supports from line (A) |
| Provisions / openings | ◐ add-ins (ConVoid, Cut Opening) (B) | ● builders-work openings, approve/deny, change alerts (B) | ○ | ○ | ○ | ○ | ○ | ○ | – |
| Spaces / zones | ● spaces, zones (A) | ◐ uses Revit spaces (C) | ● building model based calcs (B) | ○ | ○ | ○ | ○ space mgmt (C) | ○ | ○ |
| System classification / tagging | ● systems + IFC export (C) | ● (C) | ● (C) | ● CIBSE-verified calcs (B) | ● (C) | ● (C) | ● (C) | ● (C) | ● P&ID ISO/DIN/JIS/ISA symbols (A) |
| Coordinates (shared / plant ENU / ship frames) | ● PBP/SP/shared (A) | (host) | ○ | (host Revit) | ● (C) | ● ENU, owner-relative; Hull frames (A) | ● (C) | ● Hull frame list (A) | ○ |
| Clash / coordination | ◐ interference check; Navisworks (A) | ◐ BCF via Newforma Konekt (B) | ● Open BIM/IFC (B) | ○ | ● (C) | ● (C) | ● interference (C) | ● (C) | ● clash in AEC collection (B) |
| Drawings (iso / ortho / sheets) | ● (C) | (host) | ● (C) | (host) | ● (C) | ● (C) | ● (C) | ● (C) | ● auto isometrics + orthos (A) |
| Marine hull + outfitting | – | – | – | – | – | ● Hull & Outfitting: piping, HVAC, trays, steel (A) | ○ | ● Hull modules + Plant Modeller integration (A) | – |

Sources for the table (beyond those above): https://www.graphisoft.com/en-sk/plans-and-products/ddscad/ ;
https://centralinnovation.com/?p=25136 ; https://www.sourceforge.net/software/compare/MagiCAD-vs-Stabicad/ ;
https://DOCS.BENTLEY.COM/LiveContent/web/OpenBuildings%20Designer%20Help-v6/en/GUID-5925F9DC-5315-70BE-9BA3-8E414A3DA7F6.html ;
https://www.aveva.com/content/dam/aveva/documents/brochures/Brochure_AVEVAE3DDesignMarine_23-02.pdf.coredownload.inline.pdf ;
https://aveva.com/content/dam/aveva/documents/datasheets/Datasheet_AVEVA_HullandOutfitting.pdf.coredownload.inline.pdf ;
https://www.autodesk.com/products/autocad/included-toolsets/autocad-plant-3d ; https://autodesk.com/mep ;
https://devwpen.newforma.com/app_market/magicad/magicad-newforma-konekt

**Reading of the market (C, synthesis):** "generic" = (a) a **catalog + rules** layer (supports, fittings, firestops, dampers)
parameterised by region/code edition; (b) **associativity** (supports, provisions, tags follow the host); (c) **one spatial
model** (spaces/zones/volumes) used by many analyses; (d) **one coordinate/frame service**; (e) **status workflows** (clash,
provision, document suitability) that are data, not UI. Plant/marine tools (E3D, Smart 3D, CADMATIC) are the most generic
(owner-relative frames, rule-driven catalogs); building tools (Revit, MagiCAD, Stabicad, DDS) add code-specific calculators.

---

## 8. Closed-form numeric validation cases (test-gate candidates)

Each case: inputs → expected outputs, tolerance, grade of the *inputs*, and the sources that make it gate-worthy.
Arithmetic re-run with Python in this session.

### V1 — ASCE 7-16 Fp for welded piping at roof (grade A)
Inputs: SDS = 0.821 g (SMS = 1.232 g), ap = 2.5, Rp = 12, Ip = 1.5, z/h = 1.0.
- Eq. 13.3-1: Fp/Wp = 0.4·2.5·0.821·(1 + 2·1)/(12/1.5) = **0.3079 g**
- Lower bound 0.3·SDS·Ip = **0.3694 g** → governs; upper 1.6·SDS·Ip = **1.9704 g**
- Vertical 0.2·SDS = **0.1642 g**; ASD (×0.7) horizontal = 0.2586 g.
- Variants: z/h = 0 → 0.1026 g (lower bound 0.369 governs); support-reaction case Rp = 6, z/h = 1 → **0.6158 g**; Rp = 6, z/h = 0.5 → 0.4105 g.
- Tolerance 1e-4 g. Sources: CAEPIPE worked example (0.308 / 1.97 / 0.369 / 0.164) https://www.sstusa.com/docs/tech_manual/static_seismic_load___asce_sei_7_16.htm ; CAESAR II formula https://docs.hexagonppm.com/r/en-US/CAESAR-II-Users-Guide/Version-12/336110 ; bounds Structure mag + HCAI.

### V2 — Eurocode 8 Fa for a non-structural element (formula grade B; built-in identity check)
Inputs: α = 0.20, S = 1.20 (αS = 0.24), Wa = 10 kN, γa = 1.0, qa = 2.
- z/H = 0.5, Ta/T1 = 1.0 (resonance): Sa = 0.24·[3·1.5/(1+0) − 0.5] = **0.960** → Fa = 0.96·10·1.0/2 = **4.80 kN**
- z/H = 1.0, Ta/T1 = 1.0: Sa = 0.24·(6 − 0.5) = **1.320**
- z/H = 1.0, Ta/T1 = 0 (rigid): Sa = 0.24·(6/2 − 0.5) = **0.600**
- z/H = 0.5, Ta/T1 = 2.0: Sa = 0.24·(4.5/2 − 0.5) = **0.420**
- Identity: z/H = 0, Ta/T1 = 0 → Sa = **0.240 = α·S** (rigid element at base sees ground acceleration); lower clamp Sa ≥ αS.
- Sources: https://protasoftware.com/?p=33494 ; https://www.politesi.polimi.it/retrieve/a81cb059-7a73-616b-e053-1605fe0a889a/FEA_Panel.pdf ; https://www.seced.org.uk/images/newsletters/ID127_Ding_and_Liapopoulou.pdf

### V3 — NEC 110.26 working space lookup (grade A)
- 480Y/277 V switchboard, exposed live front, concrete wall behind (Condition 2): V_to_ground = 277 → row 151–600 →
  **depth 1.0 m (3 ft 6 in)**; width = max(762 mm, equipment width) → for a 1,200 mm board **1,200 mm**; height = max(2.0 m,
  equipment height) → for 2,286 mm (90 in) gear **2,286 mm**.
- 208Y/120 V panel, any condition → 120 V to ground → **900 mm**.
- 480Y/277 V, live parts both sides (Condition 3) → **1.2 m**; Condition 1 → **900 mm**.
- (B) NEC 2023 601–1000 V row, Condition 3 → 1.5 m.
- Sources: iaeimagazine 2013, ecmweb "Determining Working Clearances", WAC 296-800-28027, inspectapedia PDF (URLs in §3.1).

### V4 — Strut channel allowable stress back-calculated from catalog (grade A)
P1000, S = 0.202 in³, catalog 24 in span total uniform load W = 1,690 lb.
- Fb = W·L/(8·S) = 1690·24/(8·0.202) = **25,099 psi** (= 42 ksi / 1.67 = 25,150 psi within 0.2 %).
- Midspan point-load rule: Pmid = 4·S·Fb/L = **845 lb** = 50 % × 1,690 ✓ (catalog rule).
- Predicted 36 in uniform load = 8·0.202·25,100/36 = **1,127 lb** (catalog ~1,130: C).
- Sources: https://lfportal.everettwa.gov/WebLink/0/doc/1898435/Page273.aspx ; https://unistrutohio.com/beam-and-column-load-tables-for-unistrut-p1000-and-p1001 ; https://unistrut-uk-live.ae-admin.com/product-details/p1000

### V5 — Two-pipe symmetric trapeze: bending, deflection, rod tension (inputs grade A, mechanics textbook)
P1000 strut, rods at L = 36 in, two pipes each P = 300 lb at a = 9 in from each rod; E = 29.5e6 psi, I = 0.185 in⁴,
self-weight 1.89 lb/ft.
- M = P·a = **2,700 lb·in**; σ = M/S = 2700/0.202 = **13,366 psi**; utilisation vs 25,100 psi = **0.533**.
- δ = P·a·(3L² − 4a²)/(24·E·I) = 300·9·(3888 − 324)/(24·29.5e6·0.185) = **0.0735 in** → L/δ = **490** (> L/240 ✓).
- Rod tension each = 300 + 1.89·3/2 = **302.8 lb** ≤ 3/8" rod 730 lb → utilisation 0.415 → **3/8" rod OK**.
- Sources: V4 sources + rod loads (Sioux Chief / Anvil / Hilti, §1.3).

### V6 — Unsymmetric two-service trapeze in SI (strut data grade B / A)
L = 900 mm; P1 = 2.0 kN at 200 mm, P2 = 1.0 kN at 600 mm from left rod.
- R_right = (2.0·200 + 1.0·600)/900 = **1.1111 kN**; R_left = **1.8889 kN**.
- M(200) = 1.8889·0.2 = **0.37778 kN·m** (governs); M(600) = 1.1111·0.3 = 0.33333 kN·m.
- Hilti MQ-41-L (Wy = 2.09 cm³, M_perm = 394 N·m, B): σ = 377.78e3/2090 = **180.75 MPa**; utilisation 377.78/394 = **0.959**.
- Unistrut P1000 (S = 3.3 cm³, Fb = 173.1 MPa, A): σ = **114.48 MPa**; utilisation **0.661**.
- Rod tensions 1.889 kN / 1.111 kN; vs 3/8" rod 730 lb = 3.247 kN → both OK.

### V7 — Pipe support spacing and count (grade A for listed spans)
- 2" (DN50) chilled-water line, 30.0 m straight, B31.1 water span 3.0 m (10 ft) → spans = ceil(30.0/3.0) = **10** → supports
  incl. both ends = **11**.
- 4" (DN100) steam line 30.0 m, span 5.2 m (17 ft) → ceil(30/5.2) = **6** spans → **7** supports; same line in water service
  4.3 m → ceil(6.98) = **7** spans → **8** supports.
- Rule: concentrated loads (valve/flange) mid-span invalidate table → support each side (flag test).
- Sources: https://hardhatengineer.com/pipe-support-span-chart ; https://www.whatispiping.com/pipe-support-span ; https://engineeringtoolbox.com/piping-support-d_362.html

### V8 — Hanger rod selection (grade A)
Rod table @ 650 °F: 3/8" 730 lb, 1/2" 1,350 lb, 5/8" 2,160 lb (minimum 3/8"; 3/8" only for NPS ≤ 4).
- Load 650 lb, NPS 3 → **3/8"**; load 1,000 lb → **1/2"**; load 1,400 lb → **5/8"**; load 650 lb on NPS 6 → **1/2"** (3/8" not
  permitted above NPS 4).
- Sources: Sioux Chief, Anvil, Hilti (§1.3).

### V9 — ISO 14644-1 class limits (grade A)
Cn = 10^N·(0.1/D)^2.08, round **up** to ≤ 3 significant figures.
- N = 5, D = 0.5 µm: 3,516.76 → **3,520** /m³
- N = 7, D = 0.5: 351,675.7 → **352,000**
- N = 6, D = 1.0: 8,317.6 → **8,320**
- N = 8, D = 5.0: 29,251.1 → **29,300**
- N = 5, D = 0.1: **100,000**
- Inverse test: measured 0.5 µm count 2,900/m³ → passes Class 5 (≤ 3,520), not Class 4.9.
- Sources: Beckman, cleanroom.net, engineeringtoolbox (§3.3).

### V10 — IfcMapConversion forward transform (attributes A, formula C)
Eastings 500,000.000; Northings 5,700,000.000; OrthogonalHeight 100.000; XAxisAbscissa 0.8660254; XAxisOrdinate 0.5 (θ = 30°);
Scale 1.0.
- Local (10, 0, 0) → **E 500,008.660, N 5,700,005.000, H 100.000**
- Local (0, 10, 3) → **E 499,995.000, N 5,700,008.660, H 103.000**
- Round-trip inverse must return local within 1e-9 m; non-normalised (abscissa, ordinate) = (1.7320508, 1.0) must give the same.

### V11 — ISO 81346 / KKS designation parsing (grade B)
- `=A1-K1+G1` → [(function, ["A1"]), (product, ["K1"]), (location, ["G1"])].
- `-QA1` → product aspect, class letter **Q** (controlled switching/varying), 2019 subclass "QA", number 1.
- `%XYZ` → type aspect; `#…` → **reject** (not an 81346 prefix).
- `-W1` → class W (guiding/transporting: pipe/duct/cable); `-U3` → class U (holding: support/hanger).
- KKS `1LAB10AP001` → level 0 `1`, level 1 function `LAB` (main group L) + number `10`, level 2 equipment unit `AP001`
  (type AP, number 001); round-trip formatting identical.
- Sources: §4 (DS webinar, myelectrical, tagsight, Scribd KKS guidelines).

### V12 — Egress width (grade A for factors)
Occupant load 500, not sprinklered: stair width = 500·0.3 = **150 in (3,810 mm)**; doors/corridors = 500·0.2 = **100 in (2,540 mm)**.
Sprinklered + voice alarm (B): 500·0.2 = 100 in stair; 500·0.15 = 75 in other.
UK ADB (B): 200 persons → 1,050 mm (or e.g. three 850 mm exits); 300 persons → 300·5 = **1,500 mm**.

### V13 — NFPA 13 brace count on a straight main (grade B)
Feed main 200 ft straight: lateral braces ≤ 40 ft o.c., end lateral within 6 ft of each end → span to cover 200 − 2·6 = 188 ft
→ ceil(188/40) = 5 intervals → **6 lateral braces**. Longitudinal ≤ 80 ft o.c., ends ≤ 40 ft from pipe ends → 200 − 2·40 =
120 ft → ceil(120/80) = 2 intervals → **3 longitudinal braces**.

### V14 — Clash status machine (grade A)
Run 1 finds pairs {a,b}: both New. User sets a → Approved, b → Active. Run 2 finds {a, c}: a stays **Approved**, b → **Resolved**
(not found), c → **New**. User manually Resolves c; run 3 finds c again → **New**. Open count after run 2 = 1 (c), closed = 2.
Source: Autodesk Clash Detective results-tab help (§6).

### V15 — Station/offset (geometry C; convention must be a parameter)
Straight alignment starting at chainage 2+000.000 at (E 1000.000, N 2000.000), azimuth 60° (clockwise from grid north);
offset positive to the right. Point at **2+350.000, offset +3.500** → centreline (1303.109, 2175.000) → point
**(E 1304.859, N 2171.969)**; inverse of that point returns station 2+350.000, offset +3.500 (1e-6 m). Point before 2+000 →
null station (Trimble behaviour, A).

### V16 — Fire damper rating & EN classification parse (A / B)
- IBC Table 717.3.2.1: 2-h fire barrier → **1½ h** damper; 3-h → **3 h**.
- Parse `EI 120 (ve ho i↔o) S` → {criteria: [E, I], minutes: 120, orientations: [vertical, horizontal], direction: both,
  smokeLeakage: true}. Parse `EI 60 U/C` (pipe seal) → {E, I, 60, pipeEnds: {furnace: uncapped, outside: capped}}.

---

## 9. Open items for a follow-up research turn
1. SMACNA rectangular hanger table rows and DW/144 hanger table (licensed copy or vendor reproduction).
2. MSS SP-58 Table 4 rows (copper, plastic, glass) and EN 13480-3 / BS 3974 span tables.
3. IEC 61537 exact deflection criterion (L/100?) and SWL presentation.
4. ASCE 7-16 Table 13.6-1 duct rows; ASCE 7-22 Rμ / CAR / Rpo tables.
5. EN 1998-1 Table 4.4 qa values and γa.
6. IEC 60079-10-2 zone 20/21/22 wording; NFPA 90A damper trigger; annular-space conventions in UL systems.
7. Revit copy/monitor, view templates, revision clouds; BCF 3.0 topic fields; Smart 3D space management; AVEVA MDS;
   CADMATIC outfitting supports; Hilti PROFIS Installation; IfcAlignment/IfcLinearPlacement attributes.
8. ASME A13.1-2023 revised colour table; DIN 2403 allocations; IEC 81346-2:2019 full class list.
