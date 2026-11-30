# Structural steel into Hexagon Smart 3D: SDNF, CIS/2 (LPM6), IFC routes

> **Research method caveat (read first).** In this session, WebFetch could not resolve any of the primary documentation hosts
> (docs.hexagonppm.com, help.aveva.com, support.tekla.com, catiadoc.free.fr, engineering.purdue.edu all failed with ENOTFOUND, meaning
> the session's network allowlist blocks them). Every "Cited Finding" below therefore comes from **search-result snippets/summaries**, not
> from the full page. Each one is attributed to the URL the search engine returned, but the exact wording was not checked against the page.
> Items marked **[INFERRED]** or **[FROM PRIOR KNOWLEDGE, UNVERIFIED]** carry no fetched source. Do not write them into a spec as
> fact until someone has checked them against the real document. To close the gaps, allow these hosts for the session:
> docs.hexagonppm.com, help.aveva.com, support.tekla.com, tsapps.nist.gov, kupdf.net, pdfcoffee.com.

## 1. Which steel import routes Smart 3D supports, versions, and import options

### Takeaway

The only documented native route for third-party steel into Smart 3D is **File > Import > Structure with a CIS/2 (LPM6) STEP file**. That
route has an XML section/material mapping file, a "use no defaults / use defaults if needed" policy for unknown sections, and an import log.
**SDNF import into Smart 3D was not documented by any source found.** SDNF is the AVEVA PDMS/E3D route. Tekla exchanges steel with
Smart 3D through its "Smart 3D Interoperability" extension (CIS/2 LPM6 design, DGN, IFC2x3). For a llull exporter aimed at Smart 3D,
**CIS/2 LPM6 is the primary target. SDNF 3.0 is secondary**, useful for AVEVA, Tekla, Bentley and SDS2, and possibly for Smart 3D through
a converter.

### Cited Findings

- Hexagon's own documentation (search summary of a docs.hexagonppm.com Smart 3D Structure page) says structural objects are imported into and exported from Smart 3D using **CIMsteel Integration Standards (CIS/2)**. — [docs.hexagonppm.com, Intergraph Smart 3D Structure v13](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/812769)
- A Hexagon page also covers **Bocad import** through **File > Import > Structure**, and notes that structure imported earlier is **not updated** by later imports. In other words, re-import creates objects and does not update them in place, at least on that path. — [docs.hexagonppm.com](https://docs.hexagonppm.com/r/9RlJ5cBfrTt83KYqkDODEg/EaP73Sji4rovui7ZHlvHuQ) (search summary)
- SmartPlant 3D lab manual: **File > Import > Structure** imports a CIS/2 file. Support is described as limited: partial import/export of the **analytical** model and import of **design** models. — [SmartPlant3D Grid-Structure Labs (pdfcoffee copy)](https://pdfcoffee.com/smartplant3d-grid-structure-labs-pdf-free.html)
- Mapping file location in the labs: `AISC_Master_Physical_Map.XML` under `..\ProductDirectory\3D\SmartPlantStructure\Symbols\StructureImportExportMaps`. — [SmartPlant3D Grid-Structure Labs](https://pdfcoffee.com/smartplant3d-grid-structure-labs-pdf-free.html)
- **File > New Mapping File** creates an XML file that maps section names, and optionally material names, between Smart 3D and a third-party application. — [SP3D Structure Users Guide (pdfcoffee copy)](https://pdfcoffee.com/sp3d-structure-users-guide-pdf-free.html)
- Import options in the SP3D Structure Users Guide (2009-era copy):
  - **"Use no defaults"** imports only objects whose sections Smart 3D knows, either built in or in the mapping file. Objects with unknown sections are **not imported and are listed in the log file**.
  - **"Use defaults if needed"** imports everything and assigns the sections set in the **Defaults** dialog to unrecognized ones.
  - The Defaults dialog also sets the type category and type for members whose properties are not recognized.
  - The import **log header records the dialog settings**: parent system, coordinate system, and "Use no default sections".
  - The option is only available when **Action = Import** (the same dialog also has Export).
  - A diagnostic option flags objects with unknown sections, materials or types **before** import, so they can be added to the mapping file.

  — [SP3D Structure Users Guide](https://pdfcoffee.com/sp3d-structure-users-guide-pdf-free.html); [SP3D Common Users Guide](https://pdfcoffee.com/sp3d-common-users-guide-pdf-free.html)

- An attribute with no matching SmartPlant 3D property must be added to SmartPlant 3D before import. — [SP3D Common Users Guide (search summary)](https://pdfcoffee.com/sp3d-common-users-guide-pdf-free.html)
- Tekla's compatibility tables (2024/2025/2026) list Smart 3D (SmartPlant/SmartMarine) as supporting **CIS/2 LPM6 analytical and design** files. The Smart 3D route uses the **Smart 3D Interoperability extension** with CIS/2 LPM6 design (.stp/.p21/.step), MicroStation (.dgn) and **IFC2X3** ("with SmartPlant 3D"). IFC4 and IFC4.3 are not listed for Smart 3D. — [Tekla data exchange formats 2025](https://support.tekla.com/doc/tekla-structures/2025/int_compatible_software); [2024](https://support.tekla.com/doc/tekla-structures/2024/int_compatible_software); [2026](https://support.tekla.com/doc/tekla-structures/2026/int_compatible_software)
- Tekla's Smart3D Interoperability extension compares the **GUIDs** of imported members against existing ones and shows a revision status for each (new/changed/deleted), which supports round-trip. Smart 3D can be preconfigured to recognize non-standard member types. — [Tekla Smart3D Interoperability help 2019](https://teklastructures.support.tekla.com/2019/en/ext_tssmart3d_help); [2024](https://support.tekla.com/help/tekla-structures/2024/tssmart3d_help)
- A TecnoMETAL user post: export **SDNF for PDMS/AVEVA** and **STP (CIS/2) for SmartPlant 3D**. This is a practitioner convention, not an official statement. — [tecnometalen.wordpress.com](https://tecnometalen.wordpress.com/2014/12/11/export-to-smartplant-3d-or-pdms-aveva/)
- Hexagon's 2019 interoperability white paper: Hexagon's model translator converts **PDMS Structural DATAL** files into Smart 3D as intelligent structural objects. It mentions **PDMS SDNF** as a related format that needs an extra PDMS licence. — [Hexagon PPM Interoperability Summary White Paper 2019](https://bynder.hexagon.com/m/916aba50999790c/original/Hexagon_PPM_Interoperability_Summary_White_Paper_US_2019.pdf)
- An FME community post says Hexagon SmartPlant does not fully support IFC export. — [FME Community: VUE reader idea](https://community.safe.com/ideas/new-reader-vue-file-hexagon-smartplant-32111)
- The Smart 3D 2016 install guide covers a **Tribon interface** for importing Tribon M3 structure in marine mode. It is unrelated to steel exchange, but it shows that Smart 3D's structural importers are separate per source. — [Smart 3D Installation Guide (scribd)](https://www.scribd.com/document/829495033/Hexagon-Documentation-installation-guide)
- Other tools that read SDNF (useful for testing an SDNF writer):
  - **AVEVA E3D** reads SDNF **v2 and v3** and writes **only v3**. — [AVEVA E3D Import from SDNF](https://help.aveva.com/AVEVA_Everything3D/2.1/SDUVPDMS/OSUG3.11.03.html)
  - **Bentley OpenBuildings**: File > Import > Structural > SDNF Import, with Linear Packet / Plate Packet tabs. — [Bentley OpenBuildings SDNF Import](https://docs.bentley.com/LiveContent/web/OpenBuildings%20Designer%20Help-v7/en/ImportSDNF.html)
  - **Tekla**: the import dialog chooses **SDNF 2.0 or 3.0** and has Conversion / Parameters / SDNF / Report tabs; Tekla recommends considering offsets and using Universal ID as the position number type. — [Tekla SDNF](https://support.tekla.com/article/sdnf)
  - **SDS2** imports IFC/CIS/2/SDNF as editable members. — [SDS2 Import Model](https://techsupport.sds2.com/sds2_2023/Import/dsgnmain.htm)

### Inferences

- [INFERRED] Smart 3D has **no native SDNF importer**. This is inferred from absence: Hexagon pages found only mention CIS/2 (and Bocad), and practitioners send CIS/2 to SP3D and SDNF to PDMS. It needs confirming on docs.hexagonppm.com (search there for "SDNF").
- [INFERRED] Smart 3D imports into **member systems/members of the Structure task**, under a user-chosen **parent system** and **coordinate system** (both are logged dialog settings). The exporter does not need to model the system hierarchy.
- [INFERRED] "Update vs. create": the plain Import Structure path appears to be **create-only** (the Bocad note says nothing is updated on re-import). Real update/round-trip relies on stable CIS/2 instance GUIDs plus Tekla's Interoperability extension or Smart 3D's own CIS/2 round-trip. So the exporter should emit **stable, persistent GUIDs** per member anyway.
- [INFERRED] IFC to Smart 3D native structure is the weakest route as of 2026. No source documents IFC import that creates _native_ Smart 3D members. IFC imports into Smart 3D are typically reference/graphic (no native members). Treat IFC as non-native for this purpose.

### Gaps

- Current (2024 to 2026, "Smart 3D 2024 / v14+") Import Structure dialog fields, Update/Synchronize behaviour, and whether SDNF or IFC import became native. Hexagon docs could not be fetched.
- Exact XML schema (element names) of `AISC_Master_Physical_Map.XML` and of the files created by New Mapping File.
- Whether Smart 3D CIS/2 import reads LPM6 **manufacturing** models (Located_part / Located_assembly) or only design and analysis.

## 2. SDNF 3.0 file format in detail

### Takeaway

SDNF is free-format ASCII made of numbered **packets**: 00 title, 10 linear members, 20 plates, 22 holes/cutouts (v3.0 only), 30 loads,
plus curved members. Fields are space-delimited, lines are at most 132 characters, `#` starts a comment, and packet IDs sit on their own
line. A linear member spans several records: (1) id / cardinal point / status / class / type; (2) section / grade / rotation / mirror X / mirror Y;
(3) orientation vector, start xyz, end xyz, cutbacks; then offsets and releases. **The official Intergraph spec was not retrievable.** The
record-level detail below comes from search summaries of AVEVA, Tekla, CATIA and kupdf copies and must be verified before coding.

### Cited Findings

- Packets: **00 Title**, **10 Linear members**, **20 Plate elements**, **22 Hole elements**, **30 Member loads**. Tekla does not support 30. There are also curved members. — [Tekla SDNF](https://support.tekla.com/article/sdnf); [Struct4u wiki SDNF](https://wiki.struct4u.com/wiki/SDNF)
- **Packet 00 must come first.** Its early records hold the packet header, engineering firm, client, structure ID, project ID, file creation date and time, then **Record 7 = revision number**. AVEVA: **Record 8 = Issue Code** (source package of the file); Record 11 repeats as many times as Record 10 states. Only one Packet 00 per file. — [CATIA V5 Exporting SDNF](http://catiadoc.free.fr/online/sr1ug_C2/sr1ugat0801.htm); [AVEVA E3D SDNF format](https://help.aveva.com/AVEVA_Everything3D/3.1/SDUVPDMS/OSUG3.11.05.html)
- Syntax: lines other than packet identifications are **free format, space-delimited, at most 132 characters**; a comment line starts with `#` as the first non-blank character. — [AVEVA E3D SDNF format](https://help.aveva.com/AVEVA_Everything3D/1.1/SDUVPDMS/OSUG3.32.05.html)
- The file is ASCII with no stated encoding or charset. — [bridgeart SDNF](https://www.bridgeart.net/software/data-formats/sdnf)
- **Packet 10 layout** (Tekla summary): Record 1 = member ID + cardinal point (+ status, class, type); Record 2 = size + rotation; Record 3 = orientation vectors; later records = offsets and releases. — [Tekla SDNF](https://support.tekla.com/article/sdnf)
- **Record 2** = Section Size, Grade, Rotation, Mirror X axis, Mirror Y axis. **Record 3** = Orientation Vector; Start, End coordinates; Start, End cutbacks, each as three floats. — [CATIA V5 Exporting SDNF](http://catiadoc.free.fr/online/sr1ug_C2/sr1ugat0801.htm)
- Section rotation takes **0, 90, 180 or 270** degrees. Mirror flag **0 = no reflection**. — [SDNF File Format PDF (kupdf copy)](https://kupdf.net/download/sdnf-file-format-pdf_58be8b68e12e896648add375_pdf)
- **Units**: the Packet 10 header record carries the linear unit. Valid names are "feet", "meters", "inches", "millimeters". SDNF states units explicitly for lengths and reactions. — [SDNF File Format PDF (kupdf)](https://kupdf.net/download/sdnf-file-format-pdf_58be8b68e12e896648add375_pdf); [ASCE 2004 SDNF vs CIS/2 comparison](https://engineering.purdue.edu/~frosch/ftp/Talbott/11%20-%20References/files/ASCE%20Structures%20Congress%202004/PDFs/2st04-3376.pdf)
- **Cardinal points are numbered 1 to 10** in SDNF v3.0. The member's start/end positions are the ends of the **real length of steel on the line through the cardinal point**. **Eccentricities** (offsets) locate those ends relative to the node. — [SDNF reference guide (kupdf)](https://kupdf.net/download/sdnf-file-format-pdf_58be8b68e12e896648add375_pdf); [AVEVA SDNF](https://help.aveva.com/AVEVA_Everything3D/1.1/SDUVPDMS/OSUG3.32.05.html)
- **Releases**: per member end, six flags (3 translations + 3 rotations). — [CATIA V5 Exporting SDNF](http://catiadoc.free.fr/online/sr1ug_C2/sr1ugat0801.htm) (search summary)
- Exporters can write member orientation as a **vector** or an **angle**. The angle option has a "reference for columns" setting. — [CATIA V5 Exporting SDNF](http://catiadoc.free.fr/online/sr1ug_C2/sr1ugat0801.htm)
- **Packet 22** (holes, slots, cut layouts) is written only for SDNF **v3.0**. — [SDS2 SDNF](https://techsupport.sds2.com/main/Topics/mlnk_sdn.htm)
- Member type mapping in SCIA: column becomes column; beam and brace import as beam and export as beam or brace. Type values therefore include at least beam, column and brace. — [SCIA SDNF interface](https://help.scia.net/22.0/en/data_transfer/sdnf/sdnf.htm)
- Bentley: tapered members and B-spline curves **do not translate** through SDNF. — [Bentley AECOsim SDNF](https://docs.bentley.com/LiveContent/web/AECOsim%20Building%20Designer%20Help-v5/en/GUID-7CBF08A4-810D-C3FF-3A9B-52EF25D3A96D.html)
- Anecdotal: SDNF 3.0 carries bolts and anchors; plate sections can fail to convert. — [Autodesk Advance Steel forum](https://forums.autodesk.com/t5/advance-steel-forum/import-ifc-from-tekla/td-p/8584394)
- No open-source SDNF reader or writer was found on GitHub. Searches return only unrelated "SDF" projects. — [search result, e.g. Warwick-Plasma/sdfr is unrelated](https://github.com/Warwick-Plasma/sdfr)

### Inferences

- **[FROM PRIOR KNOWLEDGE, UNVERIFIED]** Typical SDNF 3.0 linear-member block. String fields are double-quoted, and quoting must be checked against the AVEVA spec:
  ```
  "Packet 00"
  "<firm>" "<client>" "<structure id>" "<project id>" ... "<date>" "<time>" <revision> "<issue code>" ...
  "Packet 10"
  "<units>" <member count>                       # header: e.g. "millimeters" 42  [field order UNVERIFIED]
  <member_id> "<cardinal_point>" "<status>" "<class>" "<type>" "<piece_mark>" <grade?>   # Record 1
  "<section name>" "<grade>" <rotation_deg> <mirror_x 0|1> <mirror_y 0|1>             # Record 2
  <ox> <oy> <oz>                                  # Record 3a: orientation (web/local-y) vector
  <x1> <y1> <z1> <x2> <y2> <z2>                   # Record 3b: start, end on cardinal-point line
  <cb1> <cb2> ...                                 # cutbacks
  <ex1> <ey1> <ez1> <ex2> <ey2> <ez2>             # Record 4: start/end eccentricities/offsets
  <r1..r6 start> <r1..r6 end>                     # Record 5: releases (0/1)
  ```
  The writer must be built from the real spec: AVEVA E3D "SDNF - Structural Steel Detailing Neutral File Format" (OSUG3.11.05) or the Intergraph "SDNF Structure Reference" PDF.
- [INFERRED] Because rotation is limited to multiples of 90°, an arbitrary roll angle should be written as the **orientation vector** (Record 3). Keep rotation at 0 unless the orientation vector cannot express the needed roll.
- [INFERRED] Validation should check that every line is 132 characters or less, so section names containing spaces must be quoted or substituted.

### Gaps

- An authoritative field-by-field table for every packet (00, 10, 20, 22, 30, 40 grids?) including data types, quoting rules and default values. No official spec was retrievable. Best candidates: AVEVA help OSUG3.11.05 (E3D 3.1), kupdf "SDNF FILE FORMAT.pdf", pdfcoffee "Export SDNF", the Intergraph Frameworks Plus SDNF Reference.
- Whether packet 40 (grids) exists. No source confirmed it.
- Exact orientation-vector convention: which local axis it denotes, and its reference for vertical members.

## 3. CIS/2 LPM6 essentials

### Takeaway

CIS/2 is the AISC-endorsed **LPM/6** EXPRESS schema **STRUCTURAL_FRAME_SCHEMA**, carried in **ISO 10303-21 (STEP Part 21)** text files.
It has three model views:

- an **analysis** model (`element_curve_simple` and similar),
- a **design** model (`design_part` in place of `located_part`, no `located_assembly`),
- a **manufacturing** model (`located_part` / `located_assembly` + `coord_system`).

Smart 3D documents design-model import and partial analytical import, so **the exporter should target the LPM6 design model**.

### Cited Findings

- CIS/2 physical files use **STEP Part 21**. The schema is written in **EXPRESS (Part 11)**. — [NIST Mapping CIS/2 to IFC](https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=100936)
- In a **design model, `Design_part` replaces `Located_part` and no `Located_assembly` is used**. — [NIST Details of the Mapping Between CIS/2 and IFC](https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=861673)
- `Element_curve_simple` models analysis members and maps to `IfcStructuralCurveMember`. Design parts map to IfcBeam/IfcColumn/IfcMember/IfcPlate. — [NIST CIS/2 to IFC mapping](https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=861673); [CIB IC-476](https://www.irbnet.de/daten/iconda/CIB21135.pdf)
- `Located_part` is the top-level entity of a manufacturing model and ties a Part to a `Coord_system`. — [NIST CIS/2 to IFC mapping](https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=861673)
- Importing **both** design and analysis models links them into one physical member through the assembly map. Importing only one skips that link. — [RISA CIS/2 Translator General Reference](https://go.risa.com/hubfs/General%20Reference/General_Reference_CIS2.pdf)
- RISA's CIS/2 section and material mapping files are XML, and RISA ships **SmartPlant 3D sample mapping files** as templates. — [RISA CIS/2 Translator](https://go.risa.com/hubfs/General%20Reference/General_Reference_CIS2.pdf)
- SDS2 CIS/2 import offers "Run model update" and "Assign member revision", with input model type Analysis / Design / Manufacturing. This is SDS2, not Smart 3D. — [SDS2 Import Model](https://techsupport.sds2.com/sds2_2023/Import/dsgnmain.htm)
- Smart 3D CIS/2 support (Tekla table): LPM6 analytical and design. — [Tekla formats 2024](https://support.tekla.com/doc/tekla-structures/2024/int_compatible_software)
- Bentley's CIS/2 import uses a Mapping Sections dialog. Unmatched sections show **in red**, and maps save as a `.cisi` file. — [Bentley To import from CIS/2](https://docs.bentley.com/LiveContent/web/OpenBuildings%20Designer%20Help-v8/en/GUID-CBBC027B-AD1E-AA6B-871E-E79D21FB3BB2.html)

### Inferences

- **[FROM PRIOR KNOWLEDGE, UNVERIFIED]** Header: `FILE_SCHEMA(('STRUCTURAL_FRAME_SCHEMA'));`, with a FILE_DESCRIPTION naming the LPM6 view (e.g. "CIS/2 LPM6 design model"). The minimal design-model entity chain per member is roughly:
  - `design_part` (or `part_prismatic_simple`), referencing `section_profile_*` (e.g. `section_profile_i_type` or a catalogue-named `section_profile`) and `material` (`material_isotropic` / `material_representation`) with a grade name;
  - `located_part`-equivalent placement through `coord_system_cartesian_3d` / `axis2_placement_3d` / `cartesian_point` / `direction`;
  - `design_assembly` + `assembly_design_structural_member_linear` with `cardinal_point` and orientation, grouped into a `structure` + `project` + `unit` context (`length_unit`, `si_unit`/`conversion_based_unit`), plus `managed_application_installation`, `step_file`, `person_and_organization` for provenance;
  - CIS/2 managed data needs `global_unique_id` / `instance_id` for persistence.

  Verify against the CIS/2 LPM6 spec: the Georgia Tech CIS/2 site and the NIST CIS/2 pages (www.nist.gov/el CIS/2, the "CIS/2 Model Viewer" pages). None of these could be fetched here.

- [INFERRED] Smart 3D reads section name, material grade, member type/role, axis start/end, cardinal point and orientation (roll) from the design model, then maps section and material through the XML map. Plates, holes and connections likely do not come through as native objects. This is consistent with the "partial / design import" wording.

### Gaps

- The exact LPM6 conformance classes Smart 3D's importer requires, and the entity subset it actually reads.
- Whether Smart 3D uses CIS/2 GUIDs for update-in-place on re-import.

## 4. Section / material mapping, cardinal point and orientation conventions, unknown sections

### Takeaway

Smart 3D resolves imported section names and material grades against its catalog through an **XML mapping file**. The default is
`AISC_Master_Physical_Map.XML`, and users can create more with File > New Mapping File. Unknown sections are either **skipped and logged**
("Use no defaults") or **replaced by a default section** ("Use defaults if needed"). A pre-check option lists unknowns first. Smart 3D
places members by a **cardinal point**, so the member axis need not be the centroid. The full numbering (1 to 15?) was not retrievable.

### Cited Findings

- Mapping file, New Mapping File, Use no defaults / Use defaults if needed, the Defaults dialog, and the log behaviour are all cited in §1. — [SP3D Structure Users Guide](https://pdfcoffee.com/sp3d-structure-users-guide-pdf-free.html); [SmartPlant3D Labs](https://pdfcoffee.com/smartplant3d-grid-structure-labs-pdf-free.html)
- In Smart 3D Structure, the member centerline comes from the **cardinal point used to place the member**, which is not always the centroid. Member Systems are placed with a Cardinal Point control. — [Smart Plant 3D Orthographic Drawings Guide (scribd)](https://www.scribd.com/document/251556344/Orthographic-Drawings-Guide-smart-plant-3d)
- Cardinal point conventions in other tools:
  - **RISA**: 1 to 10, where 1 = lower-left of the section bounding box and 10 = centroid. — [RISA Detailing Cardinal Points](https://help.risa.com/risahelp/risa3d/Content/Members/Member%20Detailing%20-%20Cardinal%20Points.htm)
  - **IFC**: CardinalPoint codes 1 to 9, 10 and 15 are exact; 11 to 14 and 16 to 19 are approximate in one open-source mapping. — [GitHub issue, Apibim-com/BeamCraft #210](https://github.com/Apibim-com/BeamCraft/issues/210)
  - **SDNF**: 1 to 10. — see §2.

### Inferences

- **[FROM PRIOR KNOWLEDGE, UNVERIFIED]** Smart 3D uses **cardinal points 1 to 15**:
  - 1 to 9: bounding-box grid, 1 = bottom-left, 5 = middle-center, 9 = top-right, counted along the section's local horizontal/vertical;
  - 10: centroid;
  - 11 to 14: shear center and similar points;
  - 15: a user/shear point.

  This matches the IFC `IfcCardinalPointReference` 1 to 19 scheme for 1 to 10. **Map llull cardinal points through 1 to 9 + 10 (centroid) only. Treat any other value as a validation error until verified.**

- [INFERRED] Section names must match the target catalog exactly after mapping, including AISC naming such as `W12x26` vs `W12X26` and `HP`/`HSS` formats, and Euro `HEA200` vs `HE200A`. The exporter should write the **catalog-canonical name** for the declared standard and offer a user-editable alias table that mirrors Smart 3D's mapping XML.
- [INFERRED] Material grades follow the same rule: write the catalog grade string (e.g. `A992`, `S355JR`) and validate it against the chosen catalog.

### Gaps

- Smart 3D's authoritative cardinal point table, roll/orientation zero reference (local y up for horizontal members? global X for verticals?), and mirror handling.
- Catalog name formats shipped in Smart 3D reference data (AISC 14th/15th/16th, EURO, BS, JIS, AS) and the exact mapping XML schema.
- Log file name, location and message wording.

## 5. Known failure modes and pre-export validation

### Takeaway

The documented failure modes are: **unknown section** (skipped and logged, or defaulted), **unknown material or type** (needs a mapping or
default), **attributes with no target property** (must be defined first), **re-import does not update** (duplicates), and **non-prismatic
geometry** (tapered or curved members and B-splines do not translate). The rest (orientation, mirror, units, offsets) are inferred
best-practice checks.

### Cited Findings

- Unknown sections are not imported under "Use no defaults" and are logged. Under "Use defaults if needed", the default section is silently assigned. — [SP3D Structure Users Guide](https://pdfcoffee.com/sp3d-structure-users-guide-pdf-free.html)
- Unknown sections, materials and types can be pre-checked and then added to the mapping file. — [SmartPlant3D Labs](https://pdfcoffee.com/smartplant3d-grid-structure-labs-pdf-free.html)
- Attributes without a matching Smart 3D property must be created before import. — [SP3D Common Users Guide](https://pdfcoffee.com/sp3d-common-users-guide-pdf-free.html)
- Previously imported structure is not updated on a subsequent (Bocad) import. — [docs.hexagonppm.com](https://docs.hexagonppm.com/r/9RlJ5cBfrTt83KYqkDODEg/EaP73Sji4rovui7ZHlvHuQ)
- Tapered members and B-spline curves do not translate through SDNF (Bentley). — [Bentley SDNF](https://docs.bentley.com/LiveContent/web/AECOsim%20Building%20Designer%20Help-v5/en/GUID-7CBF08A4-810D-C3FF-3A9B-52EF25D3A96D.html)
- Plate sections can fail to convert (anecdotal). — [Autodesk forum](https://forums.autodesk.com/t5/advance-steel-forum/import-ifc-from-tekla/td-p/8584394)
- Tekla recommends taking offsets into account on SDNF import. Ignoring offsets shifts members. — [Tekla SDNF](https://support.tekla.com/article/sdnf)
- Bentley shows unmatched sections in red in its mapping dialog. Mismatch is the most common CIS/2 problem. — [Bentley CIS/2 import](https://docs.bentley.com/LiveContent/web/OpenBuildings%20Designer%20Help-v8/en/GUID-CBBC027B-AD1E-AA6B-871E-E79D21FB3BB2.html)

### Inferences (proposed pre-export validation rules, all [INFERRED])

1. **Section resolvable**: every member's section maps to a catalog name in the selected standard. Error otherwise, and list the unresolved names, mirroring Smart 3D's pre-check.
2. **Grade resolvable**: each grade is in the target grade list. Error otherwise.
3. **Prismatic and straight only**: there are no tapered, curved or spline members, and no built-up sections without a catalog name. Error, or require an explicit "export as polyline segments" option.
4. **Non-degenerate axis**: member length is above a tolerance (e.g. 1 mm). Start and end are distinct.
5. **Orientation defined**: the orientation (web-up) vector is non-zero and **not parallel to the member axis** (dot product < 1 − ε). For vertical members, require an explicit reference because the default "global Z up" is degenerate.
6. **Right-handed frame / mirror**: the local frame determinant is +1. Mirrored instances (det −1) must be written as rotation plus explicit mirror flags (SDNF) or rejected (CIS/2). Asymmetric sections (L, C, WT) are most at risk.
7. **Rotation quantization (SDNF)**: rotation is in {0, 90, 180, 270}. Any other roll goes through the orientation vector.
8. **Cardinal point in the supported set**: 1 to 10 (SDNF) or the verified Smart 3D subset. Convert any llull insertion offset to cardinal point + eccentricity.
9. **Units declared once and consistently**: SDNF uses "millimeters"/"meters"/"inches"/"feet" and CIS/2 uses a length_unit. Check coordinate magnitude against the unit (e.g. warn if the model extent is under 10 units in mm, a likely meters/mm mix-up).
10. **End offsets/cutbacks**: an offset magnitude much larger than the section depth is a warning. Cutbacks must not exceed half the member length.
11. **IDs**: unique, stable member IDs and GUIDs that persist across exports, for round-trip and update. In SDNF, IDs are integers or strings without spaces.
12. **SDNF syntax**: lines are 132 characters or less; strings contain no embedded quotes or `#`; Packet 00 comes first and only once; the member count in the packet header equals the actual count.
13. **Coordinate range / origin**: warn when coordinates are far from the origin (e.g. above 1e6 mm), because importers apply a parent coordinate system. Offer an export origin shift.

### Gaps

- No documented list of Smart 3D import error messages or log codes.
- No first-hand reports of orientation or mirroring errors specific to Smart 3D were found. Rules 5 to 7 are generic best practice.
