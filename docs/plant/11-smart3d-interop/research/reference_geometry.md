# Bringing third-party 3D geometry into Hexagon Smart 3D (S3D): SIP, Reference 3D, neutral formats

Research date: 2026-11-30. Method: web search only. Every full-page fetch was blocked by this session's network sandbox: docs.hexagonppm.com, hexagon.com, bynder.hexagon.com, smartsupport1.intergraph.com, scribd.com, pdfcoffee.com, pdf4pro.com and support.tekla.com all returned ENOTFOUND. The findings below therefore rest on search-engine snippets of those pages, not on the full pages. Treat every version number as "as reported in a snippet". It should be re-checked against the current Hexagon docs (docs.hexagonppm.com, Smart Interop Publisher **Version 17** docs exist) once that host is allowed.

Naming: SmartPlant Interop Publisher (SPIOP) became Intergraph Smart Interop Publisher (INTP / SIP). SmartPlant 3D (SP3D) became Intergraph Smart 3D (S3D). SmartPlant Review (SPR) became Smart Review.

## 1. Smart Interop Publisher: inputs, versions, outputs, attachment

### Takeaway

SIP is Hexagon's translator for third-party 3D into a "Smart Model": a .vue graphics file plus an .xml (or .drv/.mdb2) data file, optionally packed as .zvf. Smart 3D consumes that output as a Reference 3D (R3D) model. The documented inputs include IFC (older guides: **IFC 2x3_TC1 only**; newer Hexagon pages: IFC2x3 and IFC4), DGN (V7 natively, V8 and later via an installed MicroStation), DWG (≤ AutoCAD 2014 in the 2015-era docs), binary RVM, SAT, XMpLant, i-model, CADWorx .drv, Tekla/StruCAD/STEP (CIS/2) sources, plus native MCAD formats through an add-on. I found no documented support for IFC4X3, STEP AP214/AP242 B-rep, or JT as direct inputs.

### Cited Findings

- **Product version:** docs.hexagonppm.com hosts "Intergraph Smart Interop Publisher – Installation and Setup – **Version 17**", including a page titled "Supported model source formats and requirements" — [Hexagon docs (title from search index)](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Interop-Publisher-Installation-and-Setup/Version-17/589059). The page body could not be fetched. Version 17 Help is also indexed — [Hexagon docs](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Interop-Publisher-Help/Version-17/646688). I found no evidence of a "Version 18" or of 2025–2026 release notes.
- **IFC schemas (conflicting):**
  - The 2015 R1 install guide says "SmartPlant Interop Publisher only supports IFC 2x3_TC1 schema" — [SPIOP 2015 R1 Install Guide](https://smartsupport1.intergraph.com/documentation/SmartPlant%20Interop%20Publisher/Version%202015%20R1/InteropPublisherInstallGuide.pdf).
  - A newer Hexagon docs page (search snippet) says SIP "supports IFC 2x3_TC1 and IFC4 schema versions". Another snippet says it "supports the translation of 2x3 and 2x4 IFC schema versions" ("2x4" is the pre-release name of IFC4) — [Hexagon docs search result](https://docs.hexagonppm.com/r/zgXyN6rn4J3nEfD2huBgGw/KA9A8KFSNfP8PQoeLbmkcA); [SIP Release Notes](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Interop-Publisher-Release-Notes/683635).
  - The same guidance says to check the schema by reading the `FILE_SCHEMA` entry in the IFC header — [Scribd SPIOP user guide (via search)](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).
- **IFC as an export target:** SIP also writes IFC: it "performs an export to the IFC 2x3 schema format" and needs an IFC license — [Hexagon docs search result](https://docs.hexagonppm.com/r/zgXyN6rn4J3nEfD2huBgGw/KA9A8KFSNfP8PQoeLbmkcA).
- **IFC translation updates:** the user guide's release history mentions updates for IFC half-space objects (IfcHalfSpaceSolid / boolean clipping) — [Scribd SPIOP user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).
- **DGN:**
  - "MicroStation is required for any non-V7 format DGN files". A release note says some V7 DGN files can now be translated "without having MicroStation installed on the same system" — [SIP Release Notes](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Interop-Publisher-Release-Notes/683635).
  - Some DGN variants are "not supported when translating and exporting to the Industry Foundation Class (IFC) target" — [Hexagon docs](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Interop-Publisher-Help/Version-17/474298).
- **DWG:** "SmartPlant Interop Publisher supports AutoCAD 2014 or earlier .dwg files" (2015-era document) — [pdf4pro copy of "3D model formats and files supported by SmartPlant Interop"](https://pdf4pro.com/cdn/3d-model-formats-and-files-supported-by-smartplant-interop-3c4a06.pdf).
- **RVM (AVEVA PDMS/E3D):** only binary .rvm is supported ("rvm (Binary only)"; ".rvm files only exported in binary mode are supported") — [SPIOP 2015 R1 Install Guide](https://smartsupport1.intergraph.com/documentation/SmartPlant%20Interop%20Publisher/Version%202015%20R1/InteropPublisherInstallGuide.pdf); [Scribd user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).
- **STEP (CIS/2 structural):** an older SmartPlant Interop document lists `.stp, .step, .ifc` as source formats for Tekla, StruCAD and IFC — [Scribd "interop tekla"](https://www.scribd.com/document/450544141/interop-tekla-pdf). This STEP is structural-steel exchange, i.e. CIS/2 (inferred from the Tekla/StruCAD context), not generic AP203/214/242 B-rep.
- **CADWorx:** "CADWorx 2015 SP1 allows you to export .drv files that can be translated to Smart Models for Smart 3D" — [pdf4pro doc](https://pdf4pro.com/cdn/3d-model-formats-and-files-supported-by-smartplant-interop-3c4a06.pdf).
- **SAT, IFC, XMpLant, i-model:** the Hexagon product page names "SAT, IFC, XMpLant, i-model or Smart 3D sources" — [Hexagon product page](https://hexagon.com/products/intergraph-smart-interop-publisher).
- **Other sources:** a third-party comparison lists PDMS, XMpLant, MicroStation, AutoCAD and CAESAR II — [Slashdot comparison](https://slashdot.org/software/comparison/Intergraph-Smart-Interop-Publisher-vs-Intergraph-Smart-Review/).
- **MCAD:**
  - Hexagon's 2019 white paper: "INTP reads MCAD formats (NX, SolidEdge, SolidWorks, Pro/E, CATIA, and Inventor)". Its conversion table shows JT reaching Hexagon via a third-party (Theorem) JT Open→SAT converter — [Hexagon PPM Interoperability White Paper 2019](https://bynder.hexagon.com/m/916aba50999790c/original/Hexagon_PPM_Interoperability_Summary_White_Paper_US_2019.pdf).
  - The product page announces a "New INTP MCAD add-on module [that] optimizes performance in Smart 3D, Smart Construction and Smart Review; reads native mechanical CAD formats and provides automated simplification and defeaturing options" — [Hexagon product page](https://hexagon.com/products/intergraph-smart-interop-publisher).
- **Targets:** SIP output serves Smart Review, Smart 3D, SmartPlant Foundation, HxGN SDx and Smart Construction — [Hexagon product page](https://hexagon.com/products/intergraph-smart-interop-publisher).
- **Outputs:**
  - .vue is the review graphics, and an option "packages the review files in a compressed .zvf project" — [Spatial glossary "Smart3D File Format"](https://www.spatial.com/glossary/smart3d-file-format).
  - "Reference 3D data is expected as a set of graphic (.zvf) and data (.xml or .drv) files". A ZVF can be made from a VUE with the `ConvertToZVF` utility — [Smart 3D Setup & Admin Labs 2016 (pdfcoffee)](https://pdfcoffee.com/smart-3d-setup-and-administration-practice-labs-2016pdf-pdf-free.html).
  - Smart 3D's own Save As SmartPlant Review export produces .vue + .xml, or .vue + .mdb2 via SPRDirect — [Scribd user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).
- **Attachment to Smart 3D:**
  - The .zvf is attached with the Reference 3D Model command in **Project Management**: "right click Reference 3D Models node and select New Reference 3D Model". In the New Reference 3D Model dialog: "Model Type – Select SmartPlant Interop Publisher" — [Labs 2016](https://pdfcoffee.com/smart-3d-setup-and-administration-practice-labs-2016pdf-pdf-free.html); [Scribd user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).
  - Project Management "will attach and assign all zvf and xml files existing in provided file path to same R3D model" — [Labs 2016](https://pdfcoffee.com/smart-3d-setup-and-administration-practice-labs-2016pdf-pdf-free.html).
  - Smart 3D release note: "converted IFC files through SPIOP are now able to load and update Reference 3D data" — [Smart3D 2016 ReadMe](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf).
- **Licensing:** translating third-party data files needs "a SmartPlant Review Publisher license or an Intergraph Smart Interop Publisher translation (SRP) license" — [Hexagon docs](https://docs.hexagonppm.com/r/1Km3xubwx4viALORiTRJ5Q/8_2jhg7sI0bUGjR2Di3rfA).
- **Attribute mapping:**
  - Mapping is controlled by **custom mapping files**. One release added "a Units column G to the custom mapping files to allow you to define the units of measure display in the translated Smart Models".
  - Another release "extended the delivered Smart 3D mapping to support custom classes, interfaces, and properties".
  - Source: [Scribd user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).
- **Transform/position:** SIP has Transform and Move operations. Transform moves a Smart Model "relative to the global coordinate system". Move is an offset from the model's reference origin — [Scribd user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).

### Inferences

- For a native exporter with no SAT/DGN/DWG writer, **IFC is the main documented SIP input it already produces**. To be safe, target **IFC2X3 (TC1)** as the compatibility baseline and treat IFC4 (ADD2_TC1) as supported only on current SIP (V17).
- **IFC4X3_ADD2 has no documented SIP support.** I did not find a source; this is an inference from the absence of evidence. An IfcPipeSegment / IfcPipeFitting exported only as IFC4X3 risks rejection or loss of entities. Recommend an "S3D compatibility" export profile that writes IFC2X3 (pipes as IfcFlowSegment / IfcFlowFitting with IfcPipeSegmentType / IfcPipeFittingType) or IFC4.
- STEP AP214/AP242 B-rep is not a documented SIP input. The CIS/2 STEP route is for structural steel only. Use STEP only for the "Place Imported Shape" path after converting to SAT, or via the MCAD add-on (unverified whether it accepts STEP).
- Dropping a .vue/.zvf file directly into R3D needs Hexagon's proprietary writer. Exporting those formats directly is not feasible (inference).

### Gaps

- I could not read the SIP V17 supported-formats table. Exact IFC4 sub-version (ADD1/ADD2_TC1), DGN V8i/CONNECT version, DWG upper version for V17, SAT/ACIS version, JT, Revit (.rvt), Navisworks (.nwd), glTF/OBJ/STL support all remain unconfirmed.
- I found no documentation of which IFC entities or MVD (CV2.0 / Reference View / Design Transfer View) SIP expects.
- I found no documented per-file size or triangle limits.

## 2. Reference 3D (R3D) and classic reference files in Smart 3D

### Takeaway

Smart 3D has two routes. **Classic reference files** (Insert Reference File) take MicroStation V7 DGN and AutoCAD DXF/DWG 2D+3D directly from a network share. **Reference 3D models** take published Smart 3D models, SIP-translated third-party models (.zvf+.xml) and V8 DGN, and you can position, rotate and scale them against the active model. R3D objects are read-only references that can take part in interference checking, but tessellated R3D data is slow to check.

### Cited Findings

- **Classic reference files (Smart 3D Common, v13 docs):**
  - Supported: "Non-PDS (Plant Design System) MicroStation V7-format files (.dgn), AutoCAD 2D and 3D files (.dxf and .dwg)".
  - Location: "the file must reside on a directory shared on the network. The default share location is the Symbol share" — [Smart 3D Common Help v13 "Insert reference files"](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/1003919).
- **DWG version limits are per release:** e.g. "V2011 supports 2D and 3D files of AutoCAD version 2009 or earlier" — [Smart 3D Common Help](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44508).
- **Units:**
  - "All distances in Smart 3D are stored in terms of meters."
  - For DGN: "if the MU:SU:PU are not defined within the MicroStation file, an error appears".
  - DWG units come from a setting in `Translator.ini`.
  - Source: [Smart 3D Common Help](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44508).
- **R3D purpose:** R3D "facilitates the attachment of external 3D data to the Smart 3D model as a reference. The software supports attaching external data published from another Smart 3D model or from a third-party model such as PDMS", with no replicated databases. The attached model can be positioned, rotated and scaled relative to the active model — [Hexagon docs (R3D)](https://docs.hexagonppm.com/r/1Km3xubwx4viALORiTRJ5Q/8_2jhg7sI0bUGjR2Di3rfA).
- **Interference:** "Reference 3D models that contain tessellated data take a significant amount of time for interference checking to process. For faster performance, do not include these models in interference detection" — [Hexagon docs (R3D)](https://docs.hexagonppm.com/r/1Km3xubwx4viALORiTRJ5Q/8_2jhg7sI0bUGjR2Di3rfA).
- **V8 DGN in R3D (Smart 3D 2016 ReadMe):**
  - "TR256367 MicroStation v8 DGN files are now showing up correctly when referenced as Reference 3D models."
  - Known issue "TR177850 When a V8 dgn file is attached using Reference 3D, the original line styles (dash-dot, dotted, etc.) used in the V8 dgn are not preserved."
  - Also "TR166351" (Grid View editing problems for R3D models in Project Management).
  - Source: [Smart3D 2016 ReadMe](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf).
- **Data pairing:** "Reference 3D data is expected as a set of graphic (.zvf) and data (.xml or .drv) files" — [Labs 2016](https://pdfcoffee.com/smart-3d-setup-and-administration-practice-labs-2016pdf-pdf-free.html).

### Inferences

- An exporter **cannot write R3D-ready files directly**. The supported chain is: exporter → IFC (or DGN/DWG, which this tool doesn't write) → SIP → .zvf + .xml → Project Management → New Reference 3D Model. The exporter's job is to produce IFC that SIP translates cleanly, in metres or with explicit units, near the origin, with stable GUIDs so "update Reference 3D data" works on re-publish.
- Stable `GlobalId` across re-exports is likely required for R3D updates to replace objects rather than duplicate them. This is inferred from the "load and update Reference 3D data" release note; the mechanism is not documented in what I could read.
- Tessellated geometry (IfcTriangulatedFaceSet / IfcFacetedBrep) is accepted but slows clash checks. Prefer swept solids (IfcExtrudedAreaSolid, IfcSweptDiskSolid for pipes) where possible.

### Gaps

- I could not find which R3D object types exist (e.g. generic R3D object vs. typed), how SIP classes map to them, or which become selectable and clash-checkable per type.
- I found no documentation on levels/layers mapping, R3D working-unit requirements beyond "stored in metres", or global origin requirements.

## 3. IFC import specifics (MVD, Psets, georeferencing, large coordinates)

### Takeaway

I found no Hexagon document naming an expected MVD. Older SIP supports IFC2x3_TC1 only, so in practice **IFC2x3 Coordination View 2.0** is the safe target (inference). Positioning is controlled in SIP by Transform/Move relative to the global coordinate system. No source describes SIP's handling of IfcMapConversion.

### Cited Findings

- IFC2x3_TC1-only (2015 R1); IFC2x3_TC1 + IFC4 (newer docs) — see §1 sources.
- Smart 3D to Tekla: Tekla's 2025 compatibility table lists Smart 3D import as "CIS/2 LPM6 design files, Microstation (.dgn), and IFC2X3 (with SmartPlant 3D)". It also says IFC2X3 extrusion geometry can be converted to native Tekla members — [Tekla data exchange formats 2025](https://support.tekla.com/doc/tekla-structures/2025/int_compatible_software). This is evidence that the Hexagon ecosystem's IFC exchange is **IFC2X3**-centric.
- Tekla's Smart3D interop uses CIS/2 and offers origin options: keep model coordinates, set the origin manually relative to the global origin, or auto-detect — [Tekla Smart3D Interoperability 2024](https://support.tekla.com/help/tekla-structures/2024/tssmart3d_help).
- IFC origin offsets can be stored in `IfcGeometricRepresentationContext.WorldCoordinateSystem` and in IfcMapConversion (IFC4+) — [buildingSMART IFC4.1 spec](https://standards.buildingsmart.org/IFC/RELEASE/IFC4_1/FINAL/HTML/schema/ifcrepresentationresource/lexical/ifcgeometricrepresentationcontext.htm). Tools such as IfcPatch ResetAbsoluteCoordinates exist to strip large offsets, with rounding risk — [buildingSMART forum](https://forums.buildingsmart.org/t/tools-to-move-ifc-geometry-from-global-coordinates-to-local/2534).
- SIP Transform moves a model "relative to the global coordinate system"; Move is offset from the model reference origin — [Scribd user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).

### Inferences

- **Georeferencing:** IfcMapConversion does not exist in IFC2X3, and I found no source saying SIP reads it. Do not rely on it. Write geometry in Smart 3D's plant global coordinates (metres, E/N/El matching the S3D Global Coordinate System) and record the offset in a sidecar report. Alternatively, export near the origin and let the S3D admin apply a Transform in SIP or a position offset at R3D attachment.
- **Large coordinates:** IFC uses doubles, but mesh pipelines (.vue tessellation) commonly lose precision at large magnitudes (generic graphics knowledge, unverified for SIP). Warn when any coordinate exceeds about 1e5 m.
- **Property sets:** SIP maps properties via custom mapping files. Psets on IfcPipeSegment etc. are likely carried as generic attributes into the .xml (inferred). Standard `Pset_*Common` plus a project-specific Pset with plain IfcLabel/IfcReal values is the safe choice.
- **MVD:** CV2.0 for IFC2X3 and Reference View for IFC4 are the plausible fits (inferred; not documented).

### Gaps

- No documented MVD, entity whitelist, Pset→attribute mapping table, or IfcSite/IfcMapConversion behaviour for SIP.

## 4. STEP / SAT as Smart 3D native shapes (equipment)

### Takeaway

Smart 3D's Equipment task has **Place Imported Shape from File**. It brings in geometry from **SAT or DGN** files as a shape inside designed equipment, and the shape's local coordinate system is the SAT file's own origin. No source shows STEP being accepted directly, and I found no documented ACIS version.

### Cited Findings

- "Place Imported Shape from File" "creates a shape that contains the geometry from SAT or DGN format files". The shape can be added to designed equipment, and its local coordinate system is that of the SAT file — [SmartPlant 3D Equipment Tutorial (pdfcoffee)](https://pdfcoffee.com/smartpant3d-equipment-tutorial-pdf-free.html).
- A training outline lists "Place Imported Shape from File" as "Equipment From SAT file" — [Multisoft SP3D training PDF](https://www.multisoftsystems.com/img/course_content_PDF/335-sp3d-training.pdf).
- A practitioner reported that ".SAT files work fine, but the file size is a huge problem". They suggested simplifying in Solid Edge first (about 2010-era, anecdotal) — [Siemens community thread](https://community.sw.siemens.com/s/question/0D54O000061xhxySAA/solid-edge-to-smartplant-3d).
- A secondary blog says vendor geometry can be imported "in neutral formats (STEP, IGES, SAT)". It is not official — [projectmaterials blog](https://blog.projectmaterials.com/epc-projects/software/smart-3d-sp3d/).
- **Analogous ACIS limits in other products:** AutoCAD ACISIN reads up to ACIS 7.0; Revit rejects SAT later than 7.0 — [Autodesk ACISIN](https://help.autodesk.com/cloudhelp/2020/ENU/AutoCAD-Core/files/GUID-22CE4285-C2BC-437D-BBCC-5E66250C74D7.htm); [Revit About Importing ACIS](https://knowledge.autodesk.com/support/revit-products/learn-explore/caas/CloudHelp/cloudhelp/2018/ENU/Revit-Model/files/GUID-094576E1-6474-429D-ABC5-C186859D7D2C-htm.html). These say nothing about Smart 3D's limit.

### Inferences

- To support the native-shape path, the tool needs a **SAT writer**, or the user needs an external STEP→SAT conversion. Without a SAT writer, the STEP AP214/242 export is only an intermediate format.
- Because the shape's local CS is the SAT origin, export each equipment shape **at its own local origin** (its nozzle/datum point), not in plant coordinates.
- SAT units: ACIS is unitless, so the S3D import presumably assumes a unit. Exporting in millimetres vs. metres risks ×1000 errors. This must be verified in S3D docs.
- Keep shape bodies small and defeatured, because file size and performance are the known pain points.

### Gaps

- The supported ACIS/SAT version, the units assumption, and whether STEP is directly importable in current Smart 3D (2016+ / V14 / 2025) are not confirmed.

## 5. Units, coordinate systems, tolerance, limits, naming

### Takeaway

Smart 3D stores distances in **metres**. Reference file units come from DGN MU:SU:PU or `Translator.ini` for DWG. SIP custom mapping files define units for property display. I found no published triangle, facet or file-size limits.

### Cited Findings

- Units in metres; DGN must define MU:SU:PU; DWG units via `Translator.ini` — [Smart 3D Common Help](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44508).
- SIP mapping files carry a units column for property display — [Scribd user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).
- Reference files must be on a network share (default Symbol share), and files on other shares may be unreachable from workshare sites — [Smart 3D Common v13](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/1003919).
- Smart 3D has a "Transform by coordinate system" mode to copy, move and rotate between coordinate systems — [Smart3D 2016 ReadMe](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf).

### Inferences

- **Validation rule candidates:**
  - Length unit declared explicitly (IfcSIUnit LENGTHUNIT, metre or millimetre with prefix).
  - No unitless geometry.
  - Model extents within a plausible plant range.
  - Every element has a Name and GlobalId.
  - No zero-volume or degenerate faces.
- Plant/Area/Unit (the S3D system hierarchy) is assigned by the S3D admin at R3D attach time, not by the source file (inferred). The exporter could still emit IfcSite/IfcBuilding/IfcBuildingStorey or an IfcGroup hierarchy named to match.

### Gaps

- I found no sources for tolerance, maximum triangles per object, maximum file size, or naming character restrictions.

## 6. Known failure modes and checks

### Takeaway

Documented failures include:

- unsupported schema (IFC4X3, or IFC4 on older SIP);
- non-V7 DGN without MicroStation;
- binary-only RVM;
- old DWG version ceilings;
- undefined DGN working units (error);
- lost DGN line styles in R3D;
- positional offsets from global versus model origin;
- very large SAT files;
- slow interference on tessellated R3D data.

### Cited Findings

- Only IFC 2x3_TC1 (older SIP) — [2015 R1 Install Guide](https://smartsupport1.intergraph.com/documentation/SmartPlant%20Interop%20Publisher/Version%202015%20R1/InteropPublisherInstallGuide.pdf).
- MicroStation is required for non-V7 DGN — [SIP Release Notes](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Interop-Publisher-Release-Notes/683635).
- RVM must be binary — [2015 R1 Install Guide](https://smartsupport1.intergraph.com/documentation/SmartPlant%20Interop%20Publisher/Version%202015%20R1/InteropPublisherInstallGuide.pdf).
- DWG ≤ 2014 (SPIOP 2015) and ≤ 2009 (S3D V2011 reference files) — [pdf4pro doc](https://pdf4pro.com/cdn/3d-model-formats-and-files-supported-by-smartplant-interop-3c4a06.pdf); [S3D Common Help](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44508).
- Missing MU:SU:PU → error — [S3D Common Help](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44508).
- V8 DGN line styles lost in R3D (TR177850); earlier V8 DGN display bug fixed (TR256367) — [Smart3D 2016 ReadMe](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf).
- Tessellated R3D data makes clash checks slow — [Hexagon docs R3D](https://docs.hexagonppm.com/r/1Km3xubwx4viALORiTRJ5Q/8_2jhg7sI0bUGjR2Di3rfA).
- SAT file size problems — [Siemens community](https://community.sw.siemens.com/s/question/0D54O000061xhxySAA/solid-edge-to-smartplant-3d).
- Origin mix-ups between global and model reference origin in SIP Transform/Move — [Scribd user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide).

### Inferences (proposed pre-export validation rules for the "S3D reference model" profile)

1. **Schema:** write IFC2X3 (default) or IFC4. Block IFC4X3 for this profile. Check `FILE_SCHEMA` matches.
2. **Units:** an explicit length unit is required, and the whole model must be consistent.
3. **Placement:** report the bounding-box min/max. Warn when |coordinate| > 1e5 m or the model is far from the expected plant origin. Emit an offset report.
4. **Identity:** each product has a unique, stable 22-char GlobalId (same id across re-exports) and a non-empty Name.
5. **Geometry:** prefer swept/extruded solids. Tessellated bodies must be closed, with no degenerate triangles, and carry a facet-count warning threshold (threshold to be set empirically).
6. **Entity coverage:** pipe segments and fittings must have both representation and type (IfcPipeSegmentType/IfcPipeFittingType in IFC4; IfcFlowSegment/IfcFlowFitting + type in IFC2X3). Avoid IFC4X3-only entities.
7. **Properties:** use simple-value Psets (IfcPropertySingleValue with IfcLabel/IfcReal/IfcInteger/IfcBoolean) so SIP mapping files can pick them up. Avoid complex/table properties (inferred).
8. **Colour:** assign IfcStyledItem/IfcSurfaceStyle per representation item. Colour/material loss is a common generic IFC failure mode; no SIP-specific source was found.
9. **Native shape path (SAT):** not available without a SAT writer. Flag it as unsupported, or document the STEP→SAT external conversion with the local origin at the equipment datum.

### Gaps

- I found no published list of SIP log or warning messages or built-in validation checks.
- No colour/material-specific SIP issues were sourced.
- Re-run this research with docs.hexagonppm.com allowed to confirm V17 tables, R3D object types, IFC entity support and limits.
