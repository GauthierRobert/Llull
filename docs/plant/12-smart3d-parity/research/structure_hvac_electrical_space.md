# Research B — Hexagon Smart 3D (S3D / SP3D / "Octave Forte 3D") design authoring: Structure, HVAC, Electrical, Space, Grids, Common, Civil, Materials Handling

Date: 2026-11-30. Researcher: subagent (web research only).

## Method and access caveats

- WebFetch could not resolve docs.hexagonppm.com or scribd.com in this session (DNS blocked by the session's network allow-list),
  so every fact below comes from **search-engine snippets** of Hexagon help pages (docs.hexagonppm.com, v13 / v13.1 / 2016-11.0 /
  2019-12.1) plus training outlines. Snippets of Hexagon help pages are near-verbatim quotes of primary docs, but not read in full.
- Evidence grades: **A** = primary Hexagon doc text seen (snippet quoting the help page) AND corroborated by a second independent
  source or by two separate Hexagon pages; **B** = one snippet / one secondary source; **C** = inferred / my synthesis.
- Hexagon docs URLs are cited as given by the search engine (page ids). Versions: "13" = Smart 3D 2022-era v13, "13.1" = newer;
  v14 / "Octave Forte 3D" branding not visible in the help snippets found (help still titled "Intergraph Smart 3D").
- Results from Bentley OpenPlant/OpenBuildings, AVEVA E3D, Revit, Tekla, CADWorx were deliberately excluded as not Smart 3D
  (CADWorx Structure is a separate Hexagon product; noted only where useful).

## Source register (ids used below)

| id | URL | what |
|---|---|---|
| S0a | https://www.octave.com/legal/product-naming | Octave product-naming page (updated 2026-03-02): "Intergraph Smart 3D is now Octave Forte 3D" |
| S0b | https://www.octave.com/products/schematics-3d-modeling/forte/3d | Forte 3D product page "Formerly Intergraph Smart 3D" |
| S0c | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Space-Management-Reference-Data/14/57858 | v14 help titled "Space Management Reference Data - Intergraph Smart 3D - Reference Data - Octave" (confirms v14 docs exist under Octave branding) |
| ST1 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/Version-2016-11.0/790633 | Structure guide 2016: frame connections / assembly connections overview |
| ST2 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13.1/54229 | "Frame Connections" help page 13.1 |
| ST3 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/54760 , /54798 , /54795 , /54802 | assembly connection topics, Place Assembly Connection ribbon (By Rule / Type) |
| ST4 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Catalog/11/69280 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Catalog/13/53806 | Catalog: assembly connection types (fitted, miter, splice, base plate, general surface, corner gusset, gusset plate) |
| ST5 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/182044 | "The Structure task has these commands:" list |
| ST6 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/54818 , /54828 , /54833 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13/954254 | Place Linear Member System ribbon: cardinal points, angle, mirror, tentative mode, section via More |
| ST7 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/54632 , /54623 | Place Columns at Grid Intersections, Place Bracing, Place Framing Members |
| ST8 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Release-Notes/12/90321 ; 2016 (11.0) release notes | Member Autoconnect (rules + tolerances) |
| ST9 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/54698 , /54737 , /54758 | Place Split (By Object, Split First/Second/Both/None, By Rule via Continuity Type/Priority) |
| ST10 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13.1/954239 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13/g_875997 | Designed (built-up) members, cans/cones/tapered/haunch |
| ST11 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13.1/954253 , /1088901 , /1088902 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Civil/13/54308 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/54366 | Place Slab (Type, Composition, boundaries, offsets, StructSlabGeneral.xls / StructSlabLayer.xls) |
| ST12 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Civil/13/54427 , /1184024 , /54466 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Civil/13.1/190803 | Place Wall (sketch plane, 2D/3D path, 15 positions, mirror, split turn) |
| ST13 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Civil/13/54430 , /54456 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/1228879 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13.1/979984 | Place Opening (slab/wall/member; cutting limit User Defined / Through All / Through Next) |
| ST14 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/54519 , /54555 , /54286 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13.1/1218687 , /1202308 ; https://docs.hexagonppm.com/r/wrlpMxB4~V05dCnD~cd0uw/UOzTqe3RbpbWT7RMnqlbxQ ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Catalog/12/69230 ; https://docs.hexagonppm.com/r/UQif~tS3nqofdNbNqRvH6w/tOB6W2f5I3D9zTXnzZD5iA | Ladder / handrail / stair ribbons and properties |
| ST15 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/54926 , /54856 , /326511 , /54947 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13/953844 | Place Equipment Foundation, Place Footing |
| ST16 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Catalog/13/225485 , /225484 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/220437 | Place Fireproofing + encasement rules |
| ST17 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structural-Analysis/13/247487 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/812769 ; https://docs.hexagonppm.com/r/0akwd0pNEHKFnr1vQoSifA/JCSrriXoHXzDG0uovwQHAw ; https://docs.hexagonppm.com/r/0akwd0pNEHKFnr1vQoSifA/zQT5LUsBL8q1nC9bGO~c5g | Structural Analysis task: analysis model, loads, load cases/combos, boundary conditions, CIS/2 export |
| ST18 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Catalog/12/53828 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/54762 | Trim Member + PlanarCutbackFeature (copes) |
| ST19 | https://support.tekla.com/help/tekla-structures/2023/tssmart3d_help ; https://teklastructures.support.tekla.com/2019i/en/int_cis2 | Tekla Smart3D interoperability (CIS/2) — detailing hand-off |
| ST20 | https://pdfcoffee.com/sp3d-structure-users-guide-pdf-free.html (snippet only) | SP3D Structure User's Guide: "member placement productivity commands", "Export Structure ... CIS/2" |
| ST21 | https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf (snippet) | 2016 ReadMe: Trim Member, Place Linear Member, Place Assembly Connection also in Hangers & Supports task |
| HM1 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Property-Descriptions/13/875873 | Hole Management: hole traces for pipes/ducts/cableway through plates/slabs/walls/members |
| HV1 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-HVAC/13/287041 | "You use the following features to create a duct run" |
| HV2 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-HVAC/13.1/51187 , /51059 , /51153 | Duct run definition, Duct Properties Cross Section tab, insert features |
| HV3 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-HVAC/13/186955 , /1238643 , /1086922 , /50980 | Insert Split, Insert Transition, Insert Inline Component, Division component |
| HV4 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-HVAC/13/51046 , /51229 ; .../Version-2018-12.0/51044 | Flow Calculator (Tools > Flow Calculator), equal-friction basis |
| HV5 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-HVAC/13/504740 , /51110 | Duct run properties: insulation from spec, LiningMaterial, sections |
| HV6 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Systems-and-Specifications/13.1/51561 | New HVAC System command |
| HV7 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Property-Descriptions/13/858387 | Turn radius multiplier / throat radius |
| HV8 | https://www.multisoftsystems.com/img/course_content_PDF/335-sp3d-training.pdf ; https://docplayer.net/227058899-Smartplant-3d-sp3d-high-technologies-solutions.html | Training outlines: Route Duct from equipment HVAC port / point / existing run; Create Duct Run dialog (System, Name, Spec, Required flow rate, insulation, Max design velocity); split, component, division, transition, surface-mount features |
| HV9 | https://www.scribd.com/document/44575520/HVAC-Tutorial (snippet) | 2007 SP3D HVAC tutorial: Insert Surface Mount Component / Insert In-line Component; fire damper example; 3-branch ports |
| HV10 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Property-Descriptions/13/578356 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Property-Descriptions/13/863322 | Equipment nozzles incl. HVAC nozzle, HvacPort, electrical (conduit / cable tray) nozzles |
| EL1 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Electrical/13/1238672 | Electrical Command Reference (Route Cableway, Route Conduit, Insert Component, Insert Cable Marker ...) |
| EL2 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Electrical/13/181759 , /47860 , /47571 , /47459 , /47606 , /1233736 ; .../Version-2019-12.1/948582 , /1086558 | cableway vs tray, signal type, barriers, inheritance from header run, AutoRoute, Max Fill |
| EL3 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Electrical-Reference-Data/13/186939 | Cable Fill Calculations |
| EL4 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Electrical/13.1/48024 ; /13/48025 , /48027 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Integration/Version-2016-11.0/322604 | SmartPlant > Retrieve cable schedule, View Cable Schedule, correlation status |
| EL5 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13.1/1296750 | Route cable (Smart 3Dx): Auto Route shortest path originating→terminating device |
| EL6 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Electrical/Version-2018-12.0/g_889240 | glossary: S3D cable tray component (turns, reducers, wyes ...) |
| EL7 | https://www.scribd.com/document/384565680/SP3D-Electrical-User-s-Guide (snippet) ; https://www.scribd.com/document/533522491/SP3D-Electrical-Tutorial (snippet) | duct bank branch / turn angle; Insert cable marker |
| EL8 | https://tnb.ca.abb.com/en/cable-tray-design-tools/intergraph-smartplant-3d/ | ABB/T&B vendor cable-tray catalog content for Smart 3D |
| SM1 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Space-Management/13/1189488 | "Space Management has these commands:" |
| SM2 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Space-Management/13/57401 , /57359 , /1189499 , /1189503 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13/1219156 , /1219151 , /1219154 | Place Volume by Two Points / Four Points / Selection / Along Path; Space folder; Type list |
| SM3 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Space-Management-Reference-Data/14/57867 | Hazardous Atmospheres worksheet (SpaceMgmt.xls) |
| SM4 | https://docs.hexagonppm.com/r/UKUdZ0Q7HAKGdVfnZ_vEQA/CnRSte51ZV8cgs4Uz5tuqg | InterferenceZones.xls: interference zones (ACIS geometry; evacuation path example) |
| SM5 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Orthographic-Drawings/13/83336 | drawing volumes used by orthographic drawings |
| CM-WSE | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44504 | Workspace Explorer tabs (System, Assembly, Space, WBS, Analysis) |
| CM-IFC | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/67805 ; 13.1/67807 ; 13/67817 | Interference checking: aspects, Required/Optional/Not checked, hard/soft, clearance, Local Detect |
| SM-search | https://docs.hexagonppm.com/r/0CnFX1hmvDwDKv0d8mr9CA/lOXT3oNWo~cAzTqrEY9qXA | Space folder property; pipe connection zones may act as obstruction zones (Obstruction property) |

---

## 0. Product identity / version

- Intergraph Smart 3D was renamed **Octave Forte 3D** (Octave = Hexagon's spun-off asset-lifecycle business); naming page updated
  2026-03-02; product page says "Formerly Intergraph Smart 3D". [S0a, S0b] **A** (two Octave pages agree).
- v14 help already exists on docs.hexagonppm.com with "Octave" in the title (Space Management Reference Data v14). [S0c] **B**.
- All task/command names below come from v13/13.1/2016/2018/2019 help; nothing found suggests v14 renamed authoring commands. **C**.
- Architecture context (from all docs): Smart 3D is organised by **tasks** (Structure, Civil, HVAC, Electrical, Piping, Equipment,
  Hangers & Supports, Space Management, Grids, Structural Analysis, Hole Management, Material Handling, Molded Forms, Drawings...),
  each with a vertical toolbar of placement commands + a horizontal **ribbon** for the active command; everything is a
  database object with relationships, owned by a **system** (System tab hierarchy) and a **permission group**; catalog parts and
  rules come from Excel reference-data workbooks bulk-loaded into the Catalog. **A** (consistent across every snippet).

---

## 1. Structure task

### 1.1 Object model: member systems vs member parts; frame vs assembly connections
- **Member system** = the logical/topological object (the line the user places); **member part** = the physical part generated
  for it. Splitting a member system yields several member parts. "Logical member: an object representing the design topology."
  [ST9 g_91024 glossary] **B** (definition snippet) / **C** for the full 2-level framing.
- **Frame connections (FC)** "describe the positioning relationship between member systems. This positioning relationship
  defines the member orientation and offset of the supported member in relation to the supporting member. Two frame connections
  are placed when you place the member system, one at each end." FC types named: **Align, Axis-Along, Gap, Unsupported**
  (plus Seated, Flush, Axis referenced by assembly connection prerequisites). [ST1, ST2, ST4] **A**.
- **Assembly connections (AC)** "are similar to frame connections, but define the necessary trimming between member parts and the
  generation of parts such as base plates, gusset plates, and clip angles." They also control **cutbacks, copes, notches, bolt
  holes**. ACs are not displayed graphically; locate them by setting the Locate Filter to *Member Assembly Connections*. [ST1, ST3] **A**.
- AC types (Catalog `StructAssemblyConnections.xls`) and their FC prerequisites [ST4] **A/B**:
  - **Fitted** — beam-to-beam or beam-to-column; requires a 2-member FC (Axis, Seated or Flush).
  - **Miter** — members meeting at an angle in the same plane.
  - **Splice** — "connects two members that are collinear and end connected", requires a 2-member FC such as Axis.
  - **Base plate** — plate at end of an unsupported member; requires an *Unsupported* FC on one member.
  - **General surface** — member end to non-member surface (slab, deck, hull plate): member cut to surface + base plate added.
  - **Corner gusset** — vertical brace to a beam/column intersection via gusset plate; requires a 3-member FC.
  - **Gusset plate** — ends intersecting at an angle.
  - Clip angles are generated *parts* of ACs, not an AC type in the snippets. **B**.
- **Place Assembly Connection**: places an AC or a **free end cut** at the selected FC; ribbon **By Rule** (software picks the AC
  type from rules) or clear By Rule and pick **Type** manually. [ST3 /54798] **A**.
- **Member Autoconnect** (added v2016 / 11.0): "creates frame connections between existing members in the model automatically
  using a predefined set of rules and tolerances"; available inside Place Linear Member System, Place Bracing, Place Framing
  Members and Place Columns at Grid Intersections. [ST8] **A** (release notes + command topic).
- **Trim Member**: for when "assembly connections are not sufficient to resolve the interference conflicts due to the position,
  orientation, and complexity of the intersecting members"; a trim and an AC can coexist at the same member end; **copes** come
  from the `PlanarCutbackFeature` sheet of `StructAssemblyConnections.xls`; **surface trims** also placed with Trim Member.
  [ST18] **A**. Trim Member, Place Linear Member and Place Assembly Connection are also exposed in the Hangers & Supports task
  (2016 ReadMe). [ST21] **B**.

### 1.2 Member placement commands
- Structure command list page exists ("The Structure task has these commands:"). [ST5] **A** (existence); full list not retrieved.
- **Place Linear Member System** — select section from catalog (ribbon *More...*), **cardinal point** 1–9 (+10 centroid, 11–14
  derived from local y/z through CoG, 15 shear centre; 10–15 not available for designed members/cans), **section angle**
  (rotation about member axis, deg/rad), **mirror** (about local z), offsets, FC properties editable in *tentative mode* before
  commit. [ST6] **A**.
- **Place Columns at Grid Intersections** — "places columns between two selected elevations at selected grid intersections";
  requires 2 elevation planes + 1 grid plane. [ST7] **A**.
- **Place Bracing** — cross or chevron bracing in vertical, horizontal or any non-orthographic plane. [ST7] **A**.
- **Place Framing Members** — "places secondary framing members in a bay". [ST7] **A**.
- **Curved members** — command list has an entry that "places a curved column, beam, or brace member" (name varies by version,
  i.e. Place Curved Member System). [ST5/ST7 snippet] **B**.
- **Place Split** — only member systems are split; splitter may be a member system, grid plane, elevation plane, deck, bulkhead
  or plate system; ribbon *Place = By Object*, *Split Status = Split First / Split Second / Split Both / Split None* (None =
  suppress interference without splitting); **By Rule** uses *Continuity Type* + *Continuity Priority Number* to decide which
  member is split; un-split = delete the split connection (child of the member system). [ST9] **A**.
- **Designed (built-up) members** — "composed of individual plates in the same fashion as a standard rolled member", plates
  editable separately; supports **prismatic, tapered, non-prismatic**: tapered, **can, cone, haunch** members; jacket legs made
  of parts with different can sections move as one member system. [ST10] **A** (two 3Dx pages).
- "Member placement productivity commands" (SP3D User's Guide). [ST20] **B**.

### 1.3 Slabs, walls, openings
- **Place Slab** — ribbon: parent system, **Type** (e.g. slab on grade, composite deck; custom types in `StructSlabGeneral.xls`),
  **Composition** (layer make-up, filtered by type; `StructSlabGeneral.xls` + `StructSlabLayer.xls`), **Thickness**, support
  plane, boundaries. Boundaries = existing objects (grid lines, members, equipment edges) or sketched (2D/3D) or mixed. Per
  boundary **offset**: 0 = on boundary, negative = inside, positive = outside; sketched edges cannot take offsets. [ST11] **A**.
- **Place Wall** (Civil task; also Structure in 3Dx) — sketching plane sets wall bottom elevation (elevation plane, grid plane or
  user plane); path drawn in 3D or 2D (2D-sketched walls must later be edited in the 2D environment and multiple 2D paths move
  as one unit); **15 positions** (cardinal-like placement of wall section on the path); **mirror** about path; **Split** turn
  type splits a path into adjoining walls. [ST12] **A**.
- **Place Opening** (Structure & Civil) — cuts a hole in a **slab, wall or member**; workflow: select host -> Draw sketch (2D
  environment, 3D preview) -> cutting limit -> Finish. **Cutting limits: User Defined (depth), Through All, Through Next**
  (Through Next only for members with parallel webs/flanges or walls that turn back on themselves). For walls choose the face
  the opening is measured from. Boundary offsets 0/neg/pos as for slabs. Same command toggles Place/Remove Opening (vertical
  toolbar "Place or Remove Opening" when SIO slab/wall exists). [ST13] **A**.
- **Pipe/duct/cable penetrations**: no "auto opening" in Structure found. Penetrations are handled by the separate
  **Hole Management** task: user selects the structure (plate, slab, wall, member part), then the penetrating outfitting
  (pipe, HVAC duct, cableway, hanger with a *Hole Aspect*) -> **hole trace** (name + parent system, editable via Hole Trace
  Properties); traces project only across adjacent root plate systems. [HM1] **B** (one property-description page). Sleeves/
  collars: not found. **C**: auto-opening equivalent = Hole Management hole trace -> hole.

### 1.4 Footings and equipment foundations
- **Place Footing** — two types: **single** (1:1 with column) and **combined** (several columns); footing related to the member
  end; grout on top of footing; base plate rests on grout and is welded to column. [ST15] **A/B**.
- **Place Equipment Foundation** — before or after equipment exists; equipment symbol carries **foundation port(s)** with >= 2
  holes; port sets position, **bolt-hole pattern drives foundation design**; *By Equipment* (pick equipment / its foundation
  port) or *By Point*; **By Rule** uses the default foundation defined on the equipment part; **Type** list + *More...* for all
  catalog foundations; foundation assembly reads port info to orient and size itself. [ST15] **A**.

### 1.5 Stairs, ladders, handrails
- **Place Ladder** ribbon: rung inside **width**, **slope/angle** (between bottom support and side frame), **max vertical rung
  spacing**, distance from reference edge, top offset; *Ladder Properties* dialog for material/grade etc. [ST14 /54519] **A**.
- **Place Stair**: **Top Edge** (plane or edge = top elevation), **Bottom Plane** (must be lower), **Pitch** = max allowable
  vertical distance between treads -> actual pitch computed from height and stair angle, shown as *Actual Step Pitch*;
  **With Top Landing** True/False + landing dims; catalog default support-to-support distance recomputed by
  `ISPSStairSymbolServices` at placement (stairs are parametric symbols). [ST14] **A** (structure help + catalog help).
- **Place Handrail**: path along member/edges; begin point / walking surface decides side and toe-plate/rail height; properties:
  **Segment Maximum Spacing** (posts), separate max spacing on slopes, **height** path->top rail, **toe plate** True/False +
  height, **number of mid rails**, *To Top of Mid Rail Distance*, *Mid Rail Spacing*, rail and toe-plate **sections**, horizontal
  path offset; default name rule "<handrail type>-<location>-<index>". [ST14] **A**.
- Delivered types: stairs/ladders/handrails are catalog **symbols** with type lists (e.g. handrail types); specific delivered
  type names not retrieved. **C**.

### 1.6 Fireproofing
- **Place Fireproofing** on members (not slabs/walls/plates/marine profiles/surfaces); **By Rule** picks encasement from catalog
  *Structure > Objects > Insulation > Fireproofing* encasement rules keyed by **cross-section type** and/or **member type**
  (asterisk row = all; delivered rules **Member Concrete** and **Member Fibrous**); rule also fixes setbacks (*Reference 1 /
  Distance 1*); **Condition = Add / Retain** for members already fireproofed; fireproofing must be in the member's permission
  group. [ST16] **A**.

### 1.7 Structural analysis model and export
- **Structural Analysis task**: pre-analysis objects — **analysis model** ("a collection of member parts, boundary conditions,
  and load combinations to export"; shown in Workspace Explorer *Analysis* tab as "a non-graphical and logical grouping of member
  systems that can be sent to a third-party analysis and design solver package"), **load case** and **load combination**
  editors, **concentrated load**, **distributed load** (full or partial member length), **Set Boundary Conditions** (member end
  to ground supports). Members must exist first (Structure task). [ST17, CM-WSE] **A**.
- Export: **CIS/2 (CIMsteel Integration Standards 2)** analytical model; only loads in a load case that belongs to a load
  combination are written; re-export with the **same CIS file name** to keep node/element ids for round-trip updates; a
  **section-name mapping file** maps S3D section names to solver names. Consumers: STAAD.Pro (CIS/2 import; update scope =
  geometry, member properties, boundary conditions), SAP2000 (CIS/2 listed), GTSTRUDL (historic, not found). [ST17] **A** for CIS/2,
  **B** for consumers.
- Physical model **Export Structure -> CIS/2**; **File > Import > Structure > CIS/2** (ACs imported only if present and option
  set); steel members exportable only via CIS/2; FrameWorks Plus import drops tapered members/solids, end releases reset;
  designed members exported as standard members. [ST17 /812769, ST20] **A**.
- **Detailing hand-off**: Tekla's *Smart3D Interoperability* extension (CIS/2 both ways). [ST19] **A** (Tekla docs + S3D CIS/2 docs).

### 1.8 Other structure-related
- **Copy by Family** (Edit menu; mainly Structure/Molded Forms) — see §6. 
- Grid/frame placement — see §5 (Place Columns at Grid Intersections, Place Framing Members use grid planes/bays).

---

## 2. HVAC task

- **Duct run** = "a path that shares a specification and values of maximum recommended velocity and pressure loss". [HV2] **A**.
- **Route Duct** starts from an **equipment HVAC port/nozzle**, a point in space, or an existing duct run; *Create Duct Run*
  dialog: **System, Name, Spec, Required flow rate, Insulation, Max design velocity**. [HV8 training outline] **B**; consistent
  with HV2 **A** overall.
- **Cross sections**: Duct Properties > *Cross Section* tab -> select shape; changing it does not auto-recalc existing duct
  dimensions. Spec must list >= 1 valid section name "otherwise only rectangular shapes can be routed". Round/rectangular are
  explicit; flat-oval: a Hexagon page describes "rectangle versus flat oval turn radius based on the width ratio (depth / width)".
  [HV2, HV5] **B** for flat oval (snippet), **A** for round/rectangular.
- **Turns**: bend radius is a **multiplier** of the duct dimension in the plane of the turn (width or depth for rectangular);
  changing it updates **throat radius**. [HV7] **B**.
- **Features/commands** (vertical toolbar): **Insert Split** (cuts straight into segments + split feature; Split component = one
  part (weld) or pair (flanges); auto-deleted if co-located with end feature), **Insert Transition** (shape/size change, only on
  an existing end feature or HVAC port), **Insert Inline Component** (pick straight/end/branch/turn/nozzle/component port —
  dampers e.g. fire damper), **Insert Surface Mount Component** (grilles/diffusers style), **Division** component (2- or 3-port
  part reducing the main trunk; only at an End feature; branches with takeoffs/elbows/transitions). [HV3, HV8, HV9] **A**.
- **Specs** (reference data): HVAC spec defines service, pressure class, materials (`AllCommon.xls` Material sheet),
  **LiningMaterial (Type/Grade)**, insulation materials + thickness lists (thickness field disabled when "Not Insulated"),
  valid sections. **New HVAC System** command creates the parent system. [HV5, HV6] **A**.
- **Sizing**: **Tools > Flow Calculator** — inputs flow rate, max velocity, pressure loss; modes: flow+velocity -> diameter +
  loss/length; flow+loss/length -> diameter + velocity; flow+diameter -> velocity + loss/length; equal-friction basis, straight
  uniform features only (no fittings/direction changes), per part not per run. [HV4] **A** (two pages).
- **Equipment ports**: equipment carry **HVAC nozzles/HvacPort** (flow direction, cross-section, size); also PipePort; nozzles
  rotate 90 deg with arrow keys at placement. [HV10] **B**.

---

## 3. Electrical task

- Commands (Command Reference): **Route Cableway** ("creates a new cableway, duct bank, or cable tray; extends an existing run;
  or routes to an end feature"), **Route Conduit** (new / extend conduit run), **Insert Component** ("automatically places the
  fittings needed to connect a cableway"), **Insert Cable Marker** (markers along cableway/conduit to designate cable path),
  cable routing (Route Cable / Edit Cable Path), plus edit ribbons (e.g. *Edit Cableway Turn Feature Ribbon*). [EL1, EL2, EL7] **A**.
- **Cableway vs cable tray vs duct bank**: cableway is a **logical** space reservation with no physical parts (still used for
  interference); cable tray and duct bank have physical parts; duct bank = casing enclosing conduit runs (enclosing run becomes a
  cableway). Duct bank branch / change turn angle topics. [EL2, EL7] **A**.
- Cable tray **components** = turns, reducers, wyes, etc.; T&B/ABB provide vendor tray catalogs for Smart 3D. [EL6, EL8] **B**.
- **Run properties**: Specification, **Fill Efficiency**, **Signal Type** (select list editable in Catalog; used in fill calc),
  **Voltage Grade**; branches inherit these from the header run. **Barriers** split a tray lengthwise into partitions, each
  treated as a separate tray for routing cables of a supported signal type (= segregation mechanism). [EL2] **A**.
- **Conduit**: New Conduit Run dialog via Route Conduit > Run > <New Conduit Run>; spec filters NPD list; valid nominal conduit
  diameters per material class in `Conduit.xls`; components inherit NCD from run; "place components while routing conduit".
  [EL-C: https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Electrical/13/47923 , https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Electrical-Reference-Data/13/47247 , https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Catalog/13/47271] **A**.
- **Cable routing & fill**: cables are routed through cableway/tray/conduit after these exist; **AutoRoute** on Edit Cable Path
  ribbon (shortest path originating -> terminating device); **Max Fill** checkbox shows max fill; **MaxFill** highlights the
  fullest section; fill % = cable area / tray (or conduit) area; max allowable fill depends on voltage rating, allowable area,
  conductor count, tray type; >100% reported when overfull; *Tools > Utility > Update Cable Fill*. Zero-spec cableway
  (search snippet "Cws-0") used to bridge tray gaps. [EL2, EL3, EL5] **A** (fill), **B** (zero spec).
- **Smart Electrical integration**: *SmartPlant > Retrieve* cable schedule (model registered with SmartPlant Foundation);
  *View Cable Schedule*; per-cable **Correlation Status** (Uncorrelated / correlated with discrepancies ...); processing updates the
  S3D cable only if design-basis data matches; set approval to non-working (In Review) to keep deviations; design changes belong
  in Smart Electrical / Smart Instrumentation. [EL4] **A**.
- Equipment electrical nozzles for conduit and cable tray (standard nozzle data). [HV10] **B**.

---

## 4. Space Management

- Commands [SM1, SM2] **A**: **Place Volume by Two Points** (opposite corners, via PinPoint/SmartSketch), **by Four Points**
  (3 points plane + 4th for height), **by Selection** (rectangular box around selected objects; or linear objects such as grid
  lines + *Volume Height*), **Along Path** (cross-section swept along a path), **Create Space Folder** (folders required before
  placing volumes; *Space Folder* property = hierarchy position). Drawing-volume variants: **Place Drawing Volume by View / by
  Selection / by Two Points / by Four Points** (need a drawing view on a template first; volume component + view set max size,
  orientation, name; clipped to view). Snapshot View creates its own volume from the (clipped) view. [SM5] **A**.
- **Volume classes**: "Area, Zone, Interference Volume, or Drawing Volume"; *Display Aspect* only for Interference Volume; type
  chosen from Type list (recent types + *More...* -> catalog); types in `SpaceMgmt.xls`, customisable per model. Zones can refer to
  one or more space systems/areas; an area can belong (wholly/partly) to several zones. [SM2, SM3] **A**.
- **Hazardous areas**: *Hazardous Atmospheres* worksheet (`SpaceMgmt.xls`) defines zones with hazardous conditions with
  classification description and NEMA enclosure type. [SM3] **A** (v14 doc).
- **Interference zones** (`InterferenceZones.xls`): like interference volumes but can build ACIS geometry; example = an
  **evacuation path that must remain clear** (= escape/keep-out volume). Pipe connection zones can act as obstruction zones via an
  *Obstruction* property. [SM4, SM-search] **B**.
- **Maintenance / operation / insulation envelopes** are NOT space objects but **aspects** on every part (Simple physical,
  Detailed physical, Insulation, **Operation**, **Maintenance**, Reference Geometry, Centerline); interference check modes set each
  aspect Required / Optional / Not checked; hard vs soft (e.g. pipe intrudes optional maintenance aspect) clashes; configurable
  clearances between physical aspects of object types; **Local Detect** = interactive check while creating/editing; server-side
  database detect. [CM-IFC] **A**.
- Keep-out zones as such: only via interference volumes/zones. **C**.

### 2b / 3b. Routing ribbons (added after first pass — upgrades flat-oval to grade A)
- **Route Duct ribbon** (HVAC v13 pages https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-HVAC/13/51100 , /51207 , /51010 , /51025 ;
  13.1 /50993): shape-dependent fields — **Round: Diameter, Length, Offset**; **Flat Oval: Width, Depth, Orientation, Length,
  Offset** (rectangular: Width/Depth). Width/Depth drop-down lists come from reference data and are filtered so only widths valid
  for the current depth show; if depth blank, width from the **default width ratio**. **Orientation** 0 deg = width horizontal,
  90 deg = width vertical. Working **Plane**: *Plan Plane* (XY at active end depth), XZ, YZ, *Plane by Turn/Branch*; **offset
  reference** = centerline or largest surface; **Angle Lock** / **Length Lock**. **A** (several HVAC pages + HV2 + HV8).
- **Route Cableway ribbon**: *Plane* sets working plane; options vary by **feature shape: rectangular, flat oval, round**; bend
  angle displayed live when Angle Lock unlocked; Length Lock; Offset. **Bend radii per spec** from `CableWay.xls` *CableWay Bend
  Radius* sheet (spec must exist on *Cableway Spec* sheet; bulk load). [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Electrical-Reference-Data/13/182292 ,
  /47233 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Catalog/12/47235] **A**.

---

## 5. Grids / coordinate systems (Grids task)

- Commands [GR: https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Grids/13/1077401 , /21543 , /21648 , /21654 , /21666 ,
  /21722 , /21711 , /21584 , /72202 , /1077429 , /290853 ; 13.1/21726] **A**:
  - **Place Coordinate System** (and **by Three Points** picked in a graphic view) — creates a design coordinate system with its
    planes/cylinders. Design CS are always defined relative to the **global** CS; Hexagon recommends creating one for the plant
    monument rather than using global coordinates. Grid Type **Grids** (East/North/Elevation axes) or **Ship** (X/Y/Z), fixed at
    creation.
  - **Grid Wizard** — step-by-step create/modify of design CS, **elevation planes, grid planes, radial cylinders, radial planes**.
    Rectangular CS -> elevation, X and Y planes; Cylindrical CS -> elevation planes + radial cylinders + radial planes; "Both" =
    all five plane types. Only one reference plane/cylinder per position per CS.
  - **Place Elevation Planes** (always parallel to CS XY plane), **Place Grid Planes** (choose CS axis; generally parallel to XZ or
    YZ), **Place Radial Grids** (Axis = C for cylinders; start cylinder location from Z-axis + offset + copy count; radial planes
    measured from N/Y axis at 0 deg, spanning the full cylinder).
  - **Grid lines** = intersection of a grid plane with an elevation plane (placed at all or chosen intersections); **grid arcs** =
    cylinder x elevation plane, one arc per quadrant, user picks which elevation planes show arcs.
  - **Import/Export grids** to XML / XLS (Excel round-trip editing; legacy <=2014 XLS needs line/plane fix-up).
- **Multiple coordinate systems / PinPoint** [CM-PP: https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13.1/44710 ,
  /13/44713 , /44694 , /998925 , /999131] **A**: coordinates stored relative to the native **Global** CS (default, not
  modifiable); the CS picked on the PinPoint ribbon is the **active coordinate system** used by every command that references
  a CS; PinPoint shows coordinates relative to a resettable **target** (Set Target to Origin), supports a temporary CS, default
  rectangular E/N/EL mode (also spherical/cylindrical modes: **C**), right-handed only.
- "Place by grid": grid-driven placement is via commands that consume grid objects — Place Columns at Grid Intersections,
  Place Framing Members (bays), slab boundaries from grid lines, Place Volume by Selection of grid lines, Split by grid plane,
  SmartSketch snapping to grid intersections. No standalone "Place by grid" command found. **C**.

---

## 6. Common task / cross-cutting UI

- **Define Workspace** (Ctrl+W: model + filter), **Refresh Workspace** (F5: re-runs filter, fetches new/changed data);
  **Active Permission Group** on Common toolbar; Write access needed to change an object's permission group.
  [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13.1/44844 ; /13/44354 , /44067] **A**.
- **Workspace Explorer** tabs: **System** (create systems by right-click), **Assembly** (objects grouped by assemblies),
  **Space** (volumes), **WBS** (project/contract/area; *Assign to WBS* assigns select set, cascades to system/assembly members),
  **Analysis** (structural analysis models); selecting highlights in graphic view; nozzles shown, features not.
  [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44504 , /44728] **A**.
- **Copy / Paste with relationships**: Copy puts objects + relationships on the clipboard; relationships shared among copied
  objects are copied; optional relationships to unselected objects kept and listed in *Advanced Paste Options*; Paste dialog:
  **Required Relationships** (choose parent / re-target, e.g. new system) and **Optional Relationships** (edit or Remove All).
  [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44536 , /44534 ; 3Dx 13.1/1085659] **A**.
- **Mirror Copy** (Edit > Mirror Copy): mirror plane XY / XZ / YZ or **Plane By Vector** (default; plane halfway along and
  perpendicular to drawn vector). Per part class **Mirror Behavior Option** in reference data (mirror / rotate / copy /
  **replace by another part** listed in part data — this is the "spec/part mapping" for handed parts); symbols may implement
  **ICustomMirror**; errors on flow-direction conflicts; not allowed on Hangers & Supports. [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44918 ,
  /44910 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reference-Data/13/397953] **A**.
- **Copy by Family** (Edit > Copy by Family -> *Select Copy Family* dialog): families **Copy Similar** (groups of structure with
  similar grid planes; one group copied to the others, replicas **auto-update** when source changes), **Copy Symmetry** (ship CS
  only), **Copy Across Models**; runs in background via **SmartPlant Batch Services**; *Synchronize*, *Refresh Family*; Copy
  Shortcuts text file with *Select Child* True/False; FAQ: run multiple times, verify with audit tool, Copy/Paste to create
  find-to maps. [https://docs.hexagonppm.com/r/g0fW_Wq5yNgFEQXM3L6KFA/zSEm7jsan3aAvzhjORStcQ ; https://docs.hexagonppm.com/r/NIZFN2G5SXDL4rSB4D6blw/i1~LaWVpqKgx1IqSY5km~w ;
  https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Molded-Forms/13/998764 ; https://docs.hexagonppm.com/r/zlOOcWrbYOwirP3BJYQKUA/aJV4zWz8VJ1ms4vlH8mt7g] **A**.
- **Filters & select sets**: simple, asking and compound filters; **Tools > Select by Filter**; select set required before
  Modify. [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44161 , 13.1/44163 ; 3Dx 13.1/1132828] **A**.
- **Surface Style Rules** (Format > Surface Style Rules): rule = **name + filter + surface style**; ordered list, first matching
  rule wins (Move Up/Down); filters may be created inline. Plus *Configure Default Colors*. [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44053 ,
  /44055 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/82884 , /82886] **A**.
- **SmartSketch** point location (automatic whenever a command asks for a point): end, mid, divisor points, point along, centre,
  intersection of two linears or along intersection of two planes; only objects on the **SmartSketch list** are snappable;
  relationship indicators (end point, midpoint, intersection, horizontal, vertical, point on element, perpendicular, parallel,
  tangent, center; two shown at once). **PinPoint** ribbon (Tools > PinPoint) for typed/relative coordinates. [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/826802 ,
  /44421 , /998925 ; 13.1/627930 , /45147] **A**.
- **Measure**: distance between two key points, distance along element, **minimum distance** (ignores SmartSketch list), angle.
  [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13/690046] **A/B** (3Dx page, matches Common help).
- **Clipping**: *Clip by Volume* (PinPoint/QuickPick points; *Fit View* default on) and *Clip by Plane* (near/far planes);
  **Clip by Object** (volume of selected objects). [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44995 ,
  /44993 , /44990] **A**.
- **Undo**: enabled via workspace option (when off, deletes etc. cannot be reversed). [Common 13.1/44844] **A**.
- **Properties**: Edit > Properties dialog per object (Occurrence tab etc.) — **A** (seen across many property pages).
- **Interference Checking**: server **Database Detect** + client **Local Detect** (only new/edited objects in session);
  aspects and Required/Optional/Not checked; hard/soft; clearance by object-type pair; single record per object pair at highest
  severity. [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/67805 , 13.1/67807 , 13/67817] **A**.
- **Snapshot View** -> volume on Space tab -> placed in SmartSketch Drawing Editor composed drawing. [Common 13/44265] **A**.

---

## 7. Other tasks

- **Civil task**: **Place Trench** (top path on ribbon; grids first; parent system + trench **type with cross-section**;
  **start/end invert elevations** below sketch path; curved paths since v13); trenches for cable/pipe conduit or drainage;
  drainage ditches distinct (open, sloped walls); Civil also does slabs, walls, openings, shapes, equipment; buried pipe /
  manholes: none found (probably Piping with buried spec + equipment). [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Civil/13/445673 ,
  /445674 , /446089 , /445117 , /920894 , /433121 ; 13.1/445971 , /445800 ; https://canadianconsultingengineer.com/products/now-available-civil-engineering-environment-for-intergraph-smart-3d] **A** (trench), **C** (buried/manhole).
- **Material Handling task**: design/placement of **conveyor systems** and **transfer chutes**: place chute shape; build chute
  from vertex control points; fastener openings on chute flanges; mutual bounding of stiffeners/edge reinforcements; change
  plate thickness direction; custom Sketch 2D command places chute shape symbols on a belt profile and exports to 3D;
  **trajectory** command for material-flow paths. [https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Material-Handling/Version-2016-11.0/1193500 ,
  /1193685 , /298972 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/1206474] **A**.
- **Marine / Molded Forms** (hull, decks, bulkheads, plate systems, stiffeners, Copy by Family symmetry on ship CS, structural
  detailing/manufacturing): OUT OF SCOPE for llull gap analysis; mention only. [Molded Forms help pages above] **A** (existence).
- **Hangers & Supports** reuse Structure commands (Trim Member, Place Linear Member, Place Assembly Connection). [ST21] **B**.

---

## 8. Open gaps (not found / low confidence)
- Exact delivered type names for stairs, ladders, handrails, equipment foundations, footings (catalog symbols).
- "Auto opening" for pipe penetrations inside Structure: only Hole Management hole traces found.
- GTSTRUDL-specific export (historically via CIS/2 — not confirmed in 2024+ docs).
- HVAC: duct sizing beyond Flow Calculator (no auto-size-whole-network found); damper catalog contents.
- Electrical segregation rule matrix (beyond Signal Type + barriers) — not found.
- Keep-out / escape volumes as a named type — only interference zones (evacuation path example) + Interference Volume class.
- Spec mapping on paste/mirror: only Mirror Behavior Option (part replacement); no "spec map" dialog found.
- v14-specific new authoring features: none found in snippets.
