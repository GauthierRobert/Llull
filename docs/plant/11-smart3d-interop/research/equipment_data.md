# Getting equipment, attributes/tags and P&ID data into Hexagon Smart 3D (now Octave Forte 3D)

Research method note (read first): this session could run web searches but could NOT fetch pages. dexpi.org, icheme.org
and roxtec.com all failed DNS resolution because they are outside the session's allowed network domains. Every finding below
therefore rests on search-result snippets of the cited page, not on a full read of it. Most primary Smart 3D manuals are
licence-gated on Hexagon's support portal (smartsupport / docs.hexagonppm.com) and surfaced only as older mirrors
(Scribd, pdfcoffee, kupdf, 2009–2018). Treat any exact column names and menu labels as version-dependent and re-check them
against the target site's own Smart 3D v14 Reference Data Guide before you freeze an implementation spec.
"Documented" = stated in a cited source. "Inferred" = my reasoning, listed under Inferences.

## Q0 — Product naming and versions (context for every other question)

### Takeaway

As of 2026, Intergraph Smart 3D is sold as **Octave Forte 3D**, and HxGN SDx2 as **Octave InConcert**. Octave was spun off from
Hexagon. The current line is Smart 3D/Forte 3D **v14**: base release Sep 2024, Update 4 Aug 2025, Update 9 Nov 2026.

### Cited Findings

- Octave's product-naming page: "Intergraph Smart 3D" is now "Octave Forte 3D", and "HxGN SDx2" is now "Octave InConcert". — [Octave product naming](https://www.octave.com/legal/product-naming); [Octave Forte 3D](https://www.octave.com/products/schematics-3d-modeling/forte/3d)
- Octave rebranded ahead of a spin-off from Hexagon (March 2026 report; no timing given at that point). — [IT Brief](https://itbrief.co.uk/story/octave-rebrands-as-it-prepares-spin-off-from-hexagon)
- ENR says Octave split from Hexagon AB and listed on NASDAQ. The exact dates were not confirmed in the snippet. — [ENR](https://www.enr.com/articles/63280-octave-unveils-its-connected-aec-operations-strategy)
- Hexagon compatibility matrix release dates: 14.0 base September 2024; 14.00.04.0311 (Update 4) August 2025; a later report lists 14 Update 9 in November 2026. — [Compatibility matrix 1156](https://compatibilitymatrix.hexagonppm.com/Reports/Version/48/1156); [1472](https://compatibilitymatrix.hexagonppm.com/Reports/Version/48/1472)
- v14 announcement: new UI, integration with HxGN SDx2 / the "Digital Backbone", and "expanded API capabilities" (new APIs for user and administrator workflows). The Integration Service shares more object types with SDx2 (notes, control points, clashes). — [GeoConnexion](https://www.geoconnexion.com/news/hexagon-announces-the-release-of-intergraph-smart-3d-version-14-with-new-interface-digital-twin-integration-and-expanded-api-capabilities); [Hexagon: 5 benefits of v14](https://aliresources.hexagon.com/design-visualization/5-benefits-of-upgrading-to-smart-3d-version-14); [Octave: Forte 3D v14](https://www.octave.com/learn/resources/blogs/5-benefits-upgrading-forte-3d-version-14)
- Smart 3D data bound for SDx2 is first converted into "Smart Models", then into "Smart Interop Objects (SIOs)". — [Hexagon v14 benefits](https://aliresources.hexagon.com/design-visualization/5-benefits-of-upgrading-to-smart-3d-version-14)
- v14 also mentions "tombstone" XML files for deleted objects (search summary of v14 material). — [GeoConnexion](https://www.geoconnexion.com/news/hexagon-announces-the-release-of-intergraph-smart-3d-version-14-with-new-interface-digital-twin-integration-and-expanded-api-capabilities)

### Inferences

- The exporter's UI text and docs should say "Smart 3D (Octave Forte 3D)" so that both names are recognised. Target v14
  (Update 4+), and keep older guidance (2016–2018) as "legacy, verify".
- The tombstone-XML mention suggests v14 integration is delta-based (create/update/delete). If the exporter emits change
  sets, it should carry explicit deletes, not only full snapshots. Inferred; not verified.

### Gaps

- No official v14 documentation (docs.hexagonppm.com) could be read. The meaning of "new APIs" (e.g. a REST/Web API) is unconfirmed.

## Q1 — Equipment: how Smart 3D creates equipment from external data

### Takeaway

Smart 3D has three documented routes for equipment:

1. **File > Import > Equipment**, which reads an _equipment XML_. This is the format the PDS Model Data Exporter and PDMS conversion produce. Items that cannot map fall back to "GType" generic shapes.
2. **Interactive/catalog placement**: catalog parametric equipment, primitive shapes, or "Place Imported Shape from File" from an ACIS **SAT** file, with nozzles placed with graphics, without graphics, or from P&ID data.
3. The **.NET API**, which can create equipment and connected routes programmatically.

There is **no publicly documented Excel "equipment import" column layout** for Smart 3D. Spreadsheet loading is the catalog **bulkload** (see Q2), not model placement.

### Cited Findings

- PDS ≥ 8.0's **PDS Model Data Exporter** generates discipline-specific XML files that are imported directly into Smart 3D. Smart 3D v2009.1+ uses ZVF/XML for PDS data. The translators cover Piping, HVAC, Electrical, Equipment and Structure. — [Hexagon PPM Interoperability White Paper 2019](https://bynder.hexagon.com/m/916aba50999790c/original/Hexagon_PPM_Interoperability_Summary_White_Paper_US_2019.pdf)
- For the Equipment discipline, the PDS Model Data Exporter writes **one XML file per model**, which is brought in through **File > Import > Equipment**. — search summary of [Smart3D 2016 ReadMe (Scribd)](https://www.scribd.com/document/488069972/Smart3D-2016-ReadMe-pdf)
- Release-note behaviours of Equipment Import (Smart 3D 2016 ReadMe):
  - "Equipment Import now creates equipment items as **GType shapes** when an equipment item fails to import as a Smart 3D equivalent Shape, Nozzle or Equipment Component."
  - "Equipment data XML files exported from PDMS and PDS have **opposite nozzle orientation**."
  - "NPD data will be exported as per model settings using the **NPD Equivalence rule which must be same on both S3D and PDS**."
  - Design files should not contain more than one equipment item as imported equipment.
  - PDMS import can set properties on Ring Type Joint nozzles.
    — [Smart3D 2016 ReadMe (Scribd 418390745)](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf); [Smart3D 2016 ReadMe (Scribd 488069972)](https://www.scribd.com/document/488069972/Smart3D-2016-ReadMe-pdf)
- PDMS equipment is converted into Smart 3D equipment through Hexagon's model translator. The SmartPlant Interop Publisher has a worksheet "to get additional nozzle properties from your PDMS catalog so that they are available in the translated Smart Model". — [Interop White Paper](https://bynder.hexagon.com/m/916aba50999790c/original/Hexagon_PPM_Interoperability_Summary_White_Paper_US_2019.pdf); [SmartPlant Interop Publisher Install Guide 2015 R1](https://smartsupport1.intergraph.com/documentation/SmartPlant%20Interop%20Publisher/Version%202015%20R1/InteropPublisherInstallGuide.pdf)
- For Smart 3D 2014 R1 and earlier, Interop Publisher translation is driven by the **P3DComponent.xml** schema file and **RelationshipMapping.txt**. — [Interop Publisher Install Guide](https://smartsupport1.intergraph.com/documentation/SmartPlant%20Interop%20Publisher/Version%202015%20R1/InteropPublisherInstallGuide.pdf)
- Interop Publisher produces a _reference_ "Smart Model" (a visual/attribute model for clash and reference), not native editable equipment. A separate listing covers the 3D formats it supports. — [pdf4pro: 3D model formats supported by SmartPlant Interop](https://pdf4pro.com/cdn/3d-model-formats-and-files-supported-by-smartplant-interop-3c4a06.pdf)
- Training syllabus for equipment placement:
  - "Place Imported Shape from File — Equipment From SAT file"
  - Catalog equipment and primitive shapes
  - Nozzle placement "with Graphics", "with no Graphics" and "Nozzles from PID"
    — [Multisoft SP3D training outline](https://www.multisoftsystems.com/img/course_content_PDF/335-sp3d-training.pdf)
- Workflow overview:
  - Early layout uses simple shapes (cylinders, cones, boxes).
  - Mature design uses parametric equipment (nozzles, saddles, dimensions).
  - Vendor geometry comes in as STEP / IGES / SAT for fit-up checks.
  - Nozzle counts, sizes and orientations can be shared between P&ID equipment definitions and 3D models.

  This is a secondary source. — [projectmaterials blog: Smart 3D](https://blog.projectmaterials.com/epc-projects/software/smart-3d-sp3d/)

- Nozzle properties in Smart 3D dialogs and catalogs:
  - Port Index
  - Nominal Size (NPD)
  - End Preparation (e.g. RFFE)
  - End Practice (e.g. US Practice)
  - Schedule Practice / schedule thickness
  - End Standard
  - Pressure Rating (e.g. CL150, CL300)
  - Flow Direction ("Flow leaves this port", "Flow enters", "Flow may enter or leave")

  An equipment nozzle that starts a pipe run passes its Flow Direction to the run. In the symbol, nozzle data such as NPD and End Preparation are defined as inputs.
  — [SP3D Piping Tutorial (Scribd)](https://www.scribd.com/document/289962333/SP3D-Piping-Tutorial); [SmartPlant3D Equipment Tutorial (pdfcoffee)](https://pdfcoffee.com/smartpant3d-equipment-tutorial-pdf-free.html); [SP3D Symbols Reference Data Guide (pdfcoffee)](https://pdfcoffee.com/sp-3-d-symbols-reference-data-guide-pdf-free.html)

- A third-party "SP3D Object Search" add-in imports and updates _nozzle information from an Excel sheet_:
  - Rows without a matching nozzle are flagged.
  - Users are told not to add, delete or reorder columns.

  This is a third-party add-in, not core Smart 3D. — [SP3D Object Search User's Manual (manualzz)](https://manualzz.com/doc/7048048/sp3d-object-search-user-manual)

- Contrast: AVEVA E3D has an Excel/CSV equipment import utility, and Autodesk Plant 3D has a marketplace Excel equipment generator. Neither applies to Smart 3D. — [AVEVA E3D 2.1 Equipment Utilities ch.5](https://idoc.pub/documents/aveva-e3d-21-equipment-utilities-chapter-5-x4e6zqzv93n3); [Autodesk Marketplace](https://marketplace.autodesk.com/apps/274e47f5-440b-4b6d-909d-d7de045e7f09)

### Inferences

- **The equipment-XML route is the only file-based route to native Smart 3D equipment with nozzles.** Its schema is the
  PDS/PDMS Model Data Exporter XML, which Hexagon has not published. A third-party exporter cannot target it without the
  schema from a licensed install (or Hexagon). Treat it as "possible, schema to be obtained", not as the primary target.
- **Realistic primary targets for llull:**
  1. **Reference geometry**: SAT (ACIS) per equipment item for "Place Imported Shape from File", plus STEP AP242 / IFC4.
     llull already writes STEP/IFC; SAT would be new. SAT export from the OCCT sidecar is not native to OCCT (ACIS is
     proprietary), so a SAT path needs a licensed converter. Flag this as a decision.
  2. **An attribute + nozzle sheet** (xlsx/csv) keyed on Tag, used by the Smart 3D admin's own tool (API custom command,
     Interop or a site macro) to place catalog/designed equipment and nozzles.
  3. **DEXPI / P&ID data** via the P&ID → 3D correlation route (Q3), where supported.
- **Nozzle record the exporter must carry**, in Smart 3D terms:
  - Name / port index
  - Position (x, y, z) in equipment-local or global coordinates
  - Direction vector, plus a secondary (radial) vector for orientation
  - NPD + NPD unit
  - End preparation code
  - End practice
  - End standard
  - Pressure rating (class)
  - Schedule
  - Flow direction
  - Piping specification (optional)
  - Length / projection

  Values must be **codelist values present in the target catalog** (End Preparation, Rating, Flow Direction are codelisted).

- **Validation rule (inferred from the "opposite orientation" note)**: state the nozzle direction convention explicitly,
  meaning the outward normal from the vessel wall at the connection face. Include one test equipment item with known
  orientation, so the importer can calibrate the sign.
- **Validation rule (inferred from the NPD equivalence note)**:
  - Declare the NPD system (in / mm) per nozzle.
  - Only emit sizes that exist in the target's NPD equivalence table.
  - Never emit a converted DN↔NPS value without stating which one is authoritative.
- One imported design file should hold one equipment item (ReadMe note). Hence: **one SAT/geometry file per equipment
  Tag**, named after the Tag.

### Gaps

- Exact XML schema of Smart 3D's Equipment Import (element names, nozzle fields, versions): not found publicly.
- Whether Smart 3D v14 accepts STEP directly for "Place Imported Shape" (sources mention SAT for S3D and STEP/IGES/SAT
  generically): unconfirmed.
- No official Excel "Import Equipment" template for Smart 3D was found. If the site has one, it is likely a customisation.

## Q2 — Catalog bulkload workbooks

### Takeaway

Reference/catalog data enters Smart 3D through the **Bulkload Reference Data** utility, which reads Excel workbooks
(.xls/.xlsx) into the Catalog database.

How the workbooks work:

- Each part-class sheet has a **Head/Start/End** structure, with data rows between the **Start** and **End** keywords.
- Changed rows are flagged with an **"M"** in the first cell.
- Load modes are **Append**, **Add/Modify/Delete** and **Delete and Replace**.
- **Codelist workbooks** load through a separate "Excel Codelist Files" field, and must be loaded before the parts workbooks that use them.

When to generate catalog data: an exporter should generate bulkload data only when the equipment or part class does not exist in the target catalog. Normally it should _reference_ existing catalog part numbers and codelist values.

### Cited Findings

- The Bulkload Utility "adds, modifies, and deletes reference data in the Catalog database". The Equipment and Furnishings Reference Data Guide covers equipment reference data. — [SmartPlant 3D Installation Guide](https://sp3dworld.wordpress.com/wp-content/uploads/2014/09/smartplant3dinstallationguide409.pdf)
- Reference data holds codelist values, rule progIDs, symbol file locations, and default values for rule and symbol parameters. A part-class sheet has a Head/Start/End section that holds the part class name. Omit the **SymbolIcon** heading from the Definition or Head/Start/End sections if no preview graphic is wanted. — [SP3D Symbols Reference Data Guide (pdfcoffee)](https://pdfcoffee.com/sp-3-d-symbols-reference-data-guide-pdf-free.html); [SP3DProgGuide08 2014 (Scribd)](https://www.scribd.com/doc/298696550/SP3DProgGuide08-2014)
- New rows go between the **Start** and **End** keywords: "Select a row after the Start keyword but before the End keyword, and click Insert > Rows." — [Drawings and Reports Reference Data Guide (Scribd)](https://www.scribd.com/document/649649211/DrawingsandReportsReferenceDataGuide)
- Modify workflow: "Type an **M** in the first cell of the row and re-bulkload the workbook" in **Add/Modify/Delete** mode. All rows marked as modified need an "M". — [TSMP3002 Piping Reference Data Labs (pdfcoffee)](https://pdfcoffee.com/tsmp3002-smartplant-3d-piping-reference-data-labs-v7-2-4-pdf-free.html); [SP3D Symbols RDG (pdfcoffee)](https://pdfcoffee.com/sp-3-d-symbols-reference-data-guide-pdf-free.html)
- **Delete and Replace** mode: "all existing catalog entries for each worksheet are deleted and replaced with the contents of the worksheet being bulkloaded." Data in workbooks shared across files must then be re-bulkloaded in **Append** mode. Bulkload run twice without exiting gives errors; exit Bulkload after every run. — [Smart3D 2016 ReadMe (Scribd)](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf)
- Codelists:
  - Codelist workbooks go in a separate **"Excel Codelist Files"** field (e.g. AllCodelist.xls), loaded in Append mode. — [TSMP3002 labs (pdfcoffee)](https://pdfcoffee.com/tsmp3002-smartplant-3d-piping-reference-data-labs-v7-2-4-pdf-free.html)
  - For migrated catalogs, HS_S3DParts_Codelist.xls and the new HS_System_Codelist.xls entries must be loaded before HS_S3DParts.xls. — [Smart3D 2018 ReadMe (pdfcoffee)](https://pdfcoffee.com/smart3d-2018-readme-pdf-free.html)
- **Third-party catalog delivery precedent (Roxtec, 2022–2023):**
  - Roxtec ships an S3D content library: bulkload workbooks plus codelist workbooks, with a Hexagon PPM-copyrighted bulkload procedure.
  - Codelists are loaded with "Append to existing catalog".
  - The warning "Data already exist in the CodeList Table" can be ignored.

  This is the closest public model of what a third-party catalog deliverable looks like. — [Roxtec bulkload procedure rev5 2022-02-11](https://www.roxtec.com/globalassets/03.-files/design/intergraph-smart-3d/hexagon-roxtec-bulkoad-procedure-rev5_2022-02-11.pdf); [Roxtec getting-started guideline 2023](https://www.roxtec.com/globalassets/03.-files/design/intergraph-smart-3d/guideline-for-getting-started-in-intergraph-smart-3d.pdf)

- Service vendors list "Excel bulk load sheets" for Smart 3D as a standard deliverable, and tools (CAXperts SpecXpert) extract bulkload files from an existing Smart 3D catalog. — [TecSurge piping spec writing](https://tecsurge.com/work-examples/89-piping-specification-writing); [CAXperts SpecXpert use case 1](https://www.caxperts.com/downloads/misc/SpecXpert/Use%20case%201_SpecXpert%20%5Ben%5D.pdf)

### Inferences

- The **A / D** row markers (add / delete) are the natural counterparts of "M" in Add/Modify/Delete mode. However, I found
  **no source** that confirms them, or the comment marker "!", in this session. Verify them in the v14 Reference Data Guide
  ("Bulk Load Database with Data"). Do not hard-code them as documented.
- Exporter policy:
  1. **Default: reference only.** Equipment rows carry an existing catalog part/class name and existing codelist values;
     export fails validation if a value is missing.
  2. **Optional "catalog pack" mode**: generate a codelist workbook + part-class workbook for new equipment classes, with
     Head/Start/End sheets and Append-mode instructions, plus a SAT symbol per class. This mirrors Roxtec.
  3. **Never** generate Delete-and-Replace workbooks: they wipe the whole worksheet's catalog entries.
- Pre-export checks for catalog mode:
  - Unique part numbers per class.
  - Every codelist value referenced is either in the target codelist export or in the emitted codelist workbook.
  - No rows outside Start/End.
  - The class name in the header is consistent with the sheet name.

### Gaps

- Exact v14 sheet layout for equipment part classes (column names, the "Definition" vs "Head/Start/End" rows) and the
  status of .xlsx vs .xls: not confirmed from a primary source.
- Meaning of "A" and "D" markers and of comment rows: not found.

## Q3 — Model data exchange standards and P&ID correlation (XMpLant/ISO 15926, CFIHOS, SPF/SDx, DEXPI)

### Takeaway

The Hexagon-native P&ID→3D path runs through the integration framework (SmartPlant Foundation, then SDx/SDx2, now Octave
InConcert):

1. Smart P&ID **publishes**.
2. Smart 3D **retrieves**.
3. Retrieved equipment and nozzles create **To Do List** tasks.
4. 3D objects are linked via **"Correlate with Design Basis"**.

Correlation relies on identical naming/tags across tools.

DEXPI support in Hexagon is **export-side from Smart P&ID** (an older postprocessor; a DEXPI 2.0 "SPID2DEXPI"
postprocessor was announced around Feb 2026). I found **no evidence that Smart 3D imports DEXPI**.

Other standards:

- XMpLant (Noumenon, renamed Proteus, ISO 15926-based) historically listed SmartPlant 3D as an import interface only.
- SDx can export CFIHOS 1.4 CSV.

### Cited Findings

- **Correlation in S3D**: select equipment in the S3D model, then SmartPlant > **Correlate with Design Basis**, then "Select P&ID item to be correlated". View > P&ID opens the P&ID to pull data and correlate. — [SP3D Piping Tutorial (Scribd)](https://www.scribd.com/document/289962333/SP3D-Piping-Tutorial); [S3D Piping Tutorial 2018 (Scribd)](https://www.scribd.com/document/934811274/S3D-Piping-Tutorial-2018)
- **To Do List**: retrieval of equipment components and nozzles generates create tasks in the To Do List. Changes to common properties, once retrieved, create update tasks. Documented for SmartPlant P&ID retrieving from 3D; the same To-Do mechanism is used in S3D. — [SPPID Users Guide (pdfcoffee)](https://pdfcoffee.com/sppid-users-guide-5-pdf-free.html); [SmartPlant PID (pdfcoffee)](https://pdfcoffee.com/smartplant-pid-pdf-free.html)
- SmartPlant P&ID and SmartPlant 3D "must use the same naming convention for piping components and equipment for proper correlation" with The Engineering Framework (TEF). — [TEF-SP3D (Scribd)](https://www.scribd.com/document/241011437/TEF-SP3D); [SmartPlant3D Equipment Tutorial](https://pdfcoffee.com/smartpant3d-equipment-tutorial-pdf-free.html)
- The SmartPlant Enterprise data-flow diagrams (SPF 2009 R4) describe publish/retrieve between the tools. — [SPE Data Flow Diagrams](https://smartsupport1.intergraph.com/documentation/SmartPlant%20Foundation/Version%202009_R4_SP3/SPEDataFlowDiagrams.pdf)
- **SDx / CFIHOS**: HxGN SDx (Projects/Operations modules) can transform its native data model to CFIHOS-compliant elements (CFIHOS **v1.4**). The transformations are irreversible once executed. "Exchange Data" exports data and documents to **CSV in CFIHOS format**. (2025 academic paper.) — [Springer 2025: Web Service Oriented Integration Solution for Capital Facilities Information Handover](https://link.springer.com/article/10.1007/s41019-025-00281-2)
- Third-party feed into SDx2: Pathnovo (Hexagon partner) claims it delivers in SDx2's **data take-on schema**, which SPF ingests for downstream Smart P&ID, SPI, Smart 3D, Smart Materials and Smart Completions. This is a vendor claim. — [Pathnovo Hexagon partner page](https://pathnovo.com/integrations/hexagon-partner)
- **DEXPI and Hexagon**:
  - DEXPI's software register says Smart P&ID has an ISO 15926 export utility and a DEXPI postprocessor covering SPPID ≤ v11 with default configuration; Excel is needed to edit its configuration. Older SPPID is listed as export-only. — [DEXPI software register](https://dexpi.org/software/) (snippet only; fetch blocked)
  - An IChemE event (27 Feb 2026) describes a forthcoming **Hexagon SPID2DEXPI** postprocessor that produces **DEXPI 2.0 XML** from Smart P&ID, with easier mapping configuration. Release status is unconfirmed. — [IChemE event](https://www.icheme.org/knowledge-networks/communities/special-interest-groups/process-management-and-control/events/27-02-2026-using-pids-with-ai-for-process-insights/)
  - A Hexagon employee recommends DEXPI export only for moving Smart P&ID drawings into another vendor's P&ID tool, and notes a significant configuration effort. — [LinkedIn: B. Boilin (Hexagon ALI)](https://www.linkedin.com/in/bertrand-boilin-52880654/)
  - DEXPI 2.0 published Oct 2025. The commentary says plant-model content is unchanged from 1.4, so existing integrations are not invalidated. This is a secondary source. — [Pathnovo DEXPI explainer](https://pathnovo.com/standards/dexpi)
- Intergraph released a **SmartPlant P&ID ISO 15926 Export Utility** (2012). — [GfxSpeak 2012](https://gfxspeak.com/2012/04/04/intergraph-releases-smartplant-pid-iso-15926-export-utility/)
- **XMpLant**:
  - A Noumenon toolset based on ISO 15926 / ISO 10303 that converts proprietary data to a neutral model and out again.
  - The 2009 interface matrix lists SmartPlant 3D as an **import** interface (XMpLant reads S3D data). An S3D _write_ path is not evident.
  - XMpLant was later renamed **Proteus** (the basis of DEXPI's Proteus XML).

  — [XMpLant and ISO15926 Oct 2009 (SlideShare)](https://slideshare.net/giomix/1257103560-x-mp-lantand-iso15926-oct2009-8574744); [silo.tips: Proteus and XMpLant technology](https://silo.tips/download/iso-and-interoperability-proteus-and-xmplant-technology); [COMOS 10.2 release notes](https://cache.industry.siemens.com/dl/files/790/109737790/att_884148/v1/COMOS_10.2_Release_Notes_EN_en-US.pdf); [Oil IT Journal 2013](https://oilit.com/HTML_Articles/2013_11_17.php)

- Autodesk AU deck on P&ID exchange through DEXPI and ISO 15926 (an industry-level overview). — [Autodesk AU PT22058](https://static.au-uw2-prd.autodesk.com/presentation_22058_PT22058_20Data_20Exchange_20in_20the_20Process_20Plant_20Industry.pdf)

### Inferences

- **A third party cannot directly "retrieve into Smart 3D" by dropping a file.** Retrieval consumes published data from the
  integration server (SPF/SDx/InConcert) in the SmartPlant schema. Getting llull's P&ID into that flow needs one of:
  1. SDx data take-on (the customer's SDx admin loads CSV/xlsx in the SDx schema, or CFIHOS-mapped data);
  2. A DEXPI import on the Hexagon P&ID side. **Not evidenced.**
  3. A partner converter (Pathnovo-style), which then publishes.

  So llull's most useful deliverables are:
  - **(a) DEXPI 1.3/2.0 + a CFIHOS-aligned tag/property register (CSV/xlsx)**, so SDx or a partner can map it;
  - **(b) tag and naming consistency** with the 3D export, so Correlate with Design Basis can match by Tag.

- The To Do List is where import problems surface in S3D: missing codelist values, missing catalog parts, objects that
  cannot be placed, property updates on locked objects. Pre-export validation should aim to make the To Do List empty.
  Inferred from the To Do mechanism; no S3D-specific list of task causes was found.
- DEXPI 1.3 is likely enough: 2.0's plant-model content reportedly matches 1.4, and Hexagon's 2.0 tooling is export-side.
  Emit DEXPI 1.3 by default and 2.0 as an option.

### Gaps

- No official Hexagon source confirming DEXPI **import** in Smart P&ID, Smart 3D, SDx2 or InConcert as of 2026.
- No public spec of the SDx2 "data take-on" schema or the SmartPlant schema (EFSchema/SPF schema) column requirements.
- Whether Smart 3D v14 can retrieve P&ID data from SDx2/InConcert in the same way it did from SPF: implied by "integration
  with SDx2", but the retrieve/correlation steps were not confirmed.
- "Model Data Exchange (MDE)" as a named Hexagon product was not found. The closest documented items are the PDS Model
  Data Exporter, the Smart 3D PDS/PDMS translators and Interop Publisher.

## Q4 — Smart 3D APIs for automated import, and hierarchy requirements

### Takeaway

Smart 3D exposes a **.NET API** (wrapping legacy COM). It runs either as **interactive custom commands** inside Smart 3D
(registered by assembly + class name) or as **non-interactive standalone executables**. Fluor reports that it can create
equipment and pipe routes "with all the connection relationships". v14 adds unspecified "new APIs".

Hierarchy:

- Systems in a **Plant → Area → Unit** system hierarchy (the PBS).
- **Permission groups**, which may be organised in permission-group folders, but folders and groups cannot sit at the same level.
- Objects take the **active permission group**.
- Names must match across tools for correlation.

### Cited Findings

- 2018 Hexagon training: the .NET API supports "interactive automation" inside Smart 3D and "non-interactive automation"
  in custom executables. A transaction can contain many database actions, and a command must abort rather than leave
  uncommitted changes. Fluor quote: "we can create equipment and pipe routes programmatically, with all the connection
  relationships." — [Upgrading to S3D Technology: Automation API (SlidePlayer)](https://slideplayer.com/slide/14567851/); [01 SP3DNetAPI Overview (pdfcoffee)](https://pdfcoffee.com/01-sp3dnetapi-overview-of-s3d-net-api-2-pdf-free.html); [04 SP3DNetAPI Client Services (Scribd)](https://www.scribd.com/document/518564237/04-SP3DNetAPI-Client-Services)
- Custom commands are registered by assembly name + class name, and Smart 3D must restart before a replaced DLL loads. — [GitHub Smartplant3D/S3D_Auto_Paint_Tool](https://github.com/Smartplant3D/S3D_Auto_Paint_Tool)
- The .NET API wraps a COM architecture, so exceptions are often opaque. There is no native API to bend a Stair; the workaround is a custom SmartPart symbol placed by a C# command. — [WeblineGlobal: circular stairs](https://www.weblineglobal.com/blog/circular-stair-smart-3d-csharp-dotnet-api/); [TechNetExperts](https://www.technetexperts.com/s3d-circular-stair-csharp-api/)
- Smart3D Automation Toolkit document (third-party mirror). — [kupdf Smart3D-AutomationToolkit](https://kupdf.net/download/smart3d-automationtoolkit_5b0b231fe2b6f5da38d64c90_pdf)
- PBS standard (client data deliverable standard):
  - "For all SmartPlant Applications PBS shall be Plant-Area-Unit type."
  - Area and Unit are created as Area system and Unit system.
  - Names must match across SmartPlant tools.
  - Area name and description ≤ **30 characters**.

  This is a project standard, not a product limit. — [TT-ST-002 SmartPlant Data Deliverable Standard (pdfcoffee)](https://pdfcoffee.com/tt-st-002-rev-0-smartplant-data-deliverbale-standardpdf-3-pdf-free.html)

- Permission hierarchy:
  - Plant/catalog at the top, then optional **Permission Group Folders**, with **permission groups** as the leaf.
  - Folders "cannot have permission groups and permission group folders at the same level".
  - "Objects that you create directly are assigned to the active permission group."
  - A system's permission group is set on its Configuration tab.

  — [SP3D Setup and Administration Practice Labs v2009.1 (pdfcoffee)](https://pdfcoffee.com/smartplant-3d-setup-and-administration-practice-labs-v20091-pdf-free.html); [Smart 3D Setup and Administration Practice Labs 2016 (pdfcoffee)](https://pdfcoffee.com/smart-3d-setup-and-administration-practice-labs-2016pdf-pdf-free.html)

### Inferences

- **An automated native import into Smart 3D means running code on the customer's Smart 3D workstation**: a .NET custom
  command or a standalone exe with a Smart 3D licence. llull cannot do this offline from its own machine.
- llull's job is therefore to emit a **self-describing package** that such a loader, or a Hexagon integrator, can consume
  deterministically:
  - a manifest (units, CRS, schema version);
  - a hierarchy sheet;
  - an equipment sheet;
  - a nozzle sheet;
  - geometry files per Tag;
  - DEXPI.
- Optionally, a reference C# loader sample could ship as documentation. Inferred; it would require the customer's API licence.
- Hierarchy sheet: llull's "Hierarchy" column must map to Plant/Area/Unit (system hierarchy). Each equipment row needs a
  target parent system path. Permission group is a target-site setting, so emit it as an optional column defaulting to blank.
- Names: enforce ≤30 chars for Area/Unit names (project standard). Tag uniqueness must hold within the plant, because
  correlation is by name.

### Gaps

- Official v14 API reference: whether a REST/Web API or Smart API for model writes exists, and its licensing. Not found;
  the v14 "new APIs" are unspecified.
- Product-level name-length limits and reserved characters for S3D object names: not found (only a project standard).
- The default S3D naming rules (name rule progIDs, e.g. parent-system-based) were not detailed in reachable sources.

## Q5 — Units, coordinates, naming; failure modes and validation checks

### Takeaway

Little is publicly documented as a product-level rule. The documented import failure modes are:

- unmapped items fall back to GType shapes;
- nozzle orientation sign differs between PDS and PDMS sources;
- NPD equivalence rules mismatched between source and target;
- multiple equipment items in one imported design file;
- Bulkload re-run without restart;
- Delete-and-Replace wiping worksheets;
- codelist workbooks not loaded before parts;
- name mismatches that break correlation.

Everything else in a validation rule set has to be inferred.

### Cited Findings

- GType fallback on failed equipment import; opposite nozzle orientation PDS vs PDMS; NPD Equivalence rule must match; one equipment item per imported design file. — [Smart3D 2016 ReadMe](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf)
- Exit Bulkload after every run, because running twice without exiting gives errors. Delete and Replace wipes worksheet entries. — [Smart3D 2016 ReadMe](https://www.scribd.com/document/488069972/Smart3D-2016-ReadMe-pdf)
- Codelists must be loaded before parts. — [Smart3D 2018 ReadMe](https://pdfcoffee.com/smart3d-2018-readme-pdf-free.html)
- "Data already exist in the CodeList Table" is a benign warning in Append mode. — [Roxtec bulkload procedure](https://www.roxtec.com/globalassets/03.-files/design/intergraph-smart-3d/hexagon-roxtec-bulkoad-procedure-rev5_2022-02-11.pdf)
- Same naming convention is required across P&ID and 3D for correlation. — [TEF-SP3D](https://www.scribd.com/document/241011437/TEF-SP3D)
- The third-party nozzle Excel importer flags unmatched rows and breaks if columns are reordered. — [SP3D Object Search manual](https://manualzz.com/doc/7048048/sp3d-object-search-user-manual)

### Inferences (proposed pre-export validation rules; all inferred unless tied to a finding above)

1. **Tag uniqueness**: Tag unique per plant across equipment. Nozzle names unique per equipment (N1, N2… or
   llull's nozzle id). Correlation by name ⇒ duplicates are blocking errors.
2. **Tag/name format**:
   - No leading/trailing spaces.
   - A configurable max length; Area/Unit ≤30 by default (per TT-ST-002).
   - Configurable forbidden characters. A default blocklist of `\ / : * ? " < > |` is a conservative inference (file-name
     safety for per-Tag geometry files).
3. **Hierarchy**:
   - Every equipment row has a full Plant/Area/Unit path that exists in the hierarchy sheet.
   - No orphan units.
   - No equipment directly under Plant, unless configured.
4. **Codelist conformance**: End Preparation, Pressure Rating, End Practice, Schedule, Flow Direction, NPD unit and
   equipment class must be in a user-supplied target codelist map (exported from the site's catalog). Unknown value =
   error (would otherwise surface as To Do List records or failed placement).
5. **Catalog reference**: each equipment row references an existing catalog part/class, or is marked
   "designed equipment / imported shape". Catalog-pack mode emits bulkload for the missing classes only (Append),
   never Delete-and-Replace.
6. **Nozzle geometry**:
   - Unit direction vector (|v|=1±1e-6).
   - Position on or near the equipment shape surface (within tolerance).
   - Orientation convention declared in the manifest (outward normal).
   - NPD in the declared NPD system, present in the equivalence table.
7. **Units / CRS**:
   - The manifest declares the length unit (mm or m), the angle unit, and the NPD system.
   - It declares the global origin/plant coordinate system offset, and the axis convention: Smart 3D uses a Z-up plant
     coordinate system with E/N/El. This is inferred, standard plant convention, not verified here.
   - Coordinates are emitted in plant coordinates, not llull's model origin, unless an offset is given.
8. **Geometry**: one file per Tag (ReadMe one-item-per-design-file); closed solids; file name = sanitized Tag. SAT if a
   converter is available, else STEP AP242 + IFC4 for reference.
9. **P&ID consistency**:
   - Every 3D equipment/nozzle Tag also exists in the DEXPI export, and vice versa, with the same Tag string.
   - Nozzle count and NPD match between DEXPI and 3D.
   - Mismatches are warnings, since they would fail Correlate with Design Basis.
10. **Determinism**: stable ObjectId per object across exports, so updates can be applied in "M"/update mode
    rather than as recreate. Explicit delete list for removed objects (mirrors the v14 tombstone files; inferred).

### Gaps

- No public list of S3D To Do List record types / import error codes.
- The official S3D global coordinate system / unit settings for import (Plant coordinate system, "Global" vs local
  CS, units-of-measure configuration) were not confirmed from a primary source in this session.
- Exact codelist table names (e.g. for End Preparation, Pressure Rating) were not found. They should be taken from the
  target site's catalog codelist export.
