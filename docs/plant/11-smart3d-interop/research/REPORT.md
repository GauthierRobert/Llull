# Route llull plant models into Smart 3D

No single file that llull writes today becomes native, editable Smart 3D objects when you drop it in. Smart 3D is now sold as **Octave Forte 3D**, and its current line is **v14** (Update 9, Nov 2026). Across the evidence, Smart 3D has one documented native file import for each discipline, and each of them is narrow. **Structural steel** comes in through **File > Import > Structure** from a **CIS/2 LPM6 STEP file**, with section and material names mapped by an XML file. **Equipment** comes in through **File > Import > Equipment** from a PDS/PDMS-style equipment XML whose schema is not public. Equipment geometry can also come in through **"Place Imported Shape from File"** from an **ACIS SAT** (or DGN) file. **Piping** is the gap. No source shows Smart 3D importing a PCF: Smart 3D _writes_ PCF for Isogen and CAESAR II, and the only intelligent piping import it documents is the licensed PDMS importer. Everything else llull already writes reaches Smart 3D only as a **read-only Reference 3D (R3D) model**: IFC goes through Smart Interop Publisher (SIP), and DWG/DXF/DGN go in as reference files. SIP documents **IFC2x3 TC1, plus IFC4 on newer releases**. **IFC4X3, STEP AP214/AP242 B-rep and IGES are not documented SIP inputs.** For an exporter spec, three facts follow. llull should add a **CIS/2 LPM6 design-model writer** for steel and an **"S3D compatibility" IFC2x3/IFC4 profile** for reference models. It should treat PCF as a hand-off to a customer-side Smart 3D .NET API loader or to a partner converter, not as a direct import. And it should ship every catalog-dependent export with a **project-owned mapping table** (spec, short code, section, grade, codelist values), because every Hexagon importer documented here skips, defaults or "GType-ifies" whatever it cannot map.

## How far to trust each claim

This report rests on **search-engine snippets, not full pages**. During this research, the hosts that hold the primary documents could not be reached from the research session, so none of their pages were read in full. Those hosts include docs.hexagonppm.com, bynder.hexagon.com, smartsupport1.intergraph.com, scribd.com, pdfcoffee.com, help.aveva.com and support.tekla.com. Many of the most specific facts also come from **2009–2018 manuals mirrored on Scribd or pdfcoffee**. Menu names, file names and option labels are therefore version-dependent. Check them against the customer's own v14 documentation before you freeze an implementation.

The only sources read directly were open-source code on GitHub, such as PCF parsers and writers.

Each claim below carries one of three evidence levels:

| Label                     | Meaning                                                          |
| ------------------------- | ---------------------------------------------------------------- |
| **[Documented]**          | A cited Hexagon or third-party source says it, at snippet level. |
| **[Documented-analogue]** | A non-Hexagon importer behaves this way. Used as a model only.   |
| **[Inferred]**            | Engineering reasoning with no source behind it.                  |

Several statements rest only on **absence of evidence**: "Smart 3D does not import PCF", "does not import SDNF", "does not import DEXPI", "SIP does not read IFC4X3". These are the most likely to be overturned once docs.hexagonppm.com can be searched. Searching docs.hexagonppm.com for "Import PCF", "SDNF", "DEXPI" and "IFC4X3" is the cheapest way to settle them.

## Twelve routes, of which only three create native objects

The product context is stable. **"Intergraph Smart 3D" is now "Octave Forte 3D"**, and HxGN SDx2 is now Octave InConcert ([Octave product naming](https://www.octave.com/legal/product-naming)). v14 shipped in **September 2024**, Update 4 in **August 2025**, and Update 9 is listed for **November 2026** ([compatibility matrix](https://compatibilitymatrix.hexagonppm.com/Reports/Version/48/1156); [later report](https://compatibilitymatrix.hexagonppm.com/Reports/Version/48/1472)). v14 adds "expanded API capabilities" that are not specified further ([GeoConnexion](https://www.geoconnexion.com/news/hexagon-announces-the-release-of-intergraph-smart-3d-version-14-with-new-interface-digital-twin-integration-and-expanded-api-capabilities)). The exporter's UI should name both "Smart 3D" and "Forte 3D" **[Inferred]**.

The route map below joins the four research threads. **"Native" means editable Smart 3D objects; "reference" means read-only R3D or reference-file graphics.**

| Discipline | Route into Smart 3D                                          | Input format / version                                                                            | Result                                                                  | Evidence                           | llull status                          |
| ---------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------- | ------------------------------------- |
| Steel      | File > Import > Structure                                    | CIS/2 LPM6 (STEP Part 21, `STRUCTURAL_FRAME_SCHEMA`), design model; analytical partial            | **Native** members                                                      | Documented                         | Not written today                     |
| Steel      | Same dialog, Bocad source                                    | Bocad                                                                                             | Native, no update on re-import                                          | Documented                         | n/a                                   |
| Steel      | SDNF 2.0/3.0                                                 | —                                                                                                 | No Smart 3D importer found (AVEVA/Tekla/Bentley route)                  | Inferred from absence              | Not written                           |
| Equipment  | File > Import > Equipment                                    | PDS/PDMS Model Data Exporter equipment XML, one XML per model                                     | **Native** equipment + nozzles; GType fallback                          | Documented; schema unpublished     | Not feasible without schema           |
| Equipment  | Place Imported Shape from File                               | ACIS **SAT** or DGN                                                                               | **Native** shape inside designed equipment                              | Documented; ACIS version unknown   | No SAT writer (OCCT has none)         |
| Catalog    | Bulkload Reference Data                                      | Excel workbooks (Head/Start/End sheets, codelist workbooks)                                       | Catalog parts/codelists (not model objects)                             | Documented                         | xlsx writer exists; layout unverified |
| Piping     | PDMS → Smart 3D importer                                     | PDMS data + Excel mapping workbooks, licensed                                                     | **Native** pipe runs                                                    | Documented                         | Not applicable                        |
| Piping     | PCF import                                                   | ISOGEN PCF                                                                                        | **None found**; Smart 3D is a PCF producer                              | Inferred from absence              | PCF writer exists                     |
| Any        | .NET API custom command / standalone exe                     | Whatever the loader reads                                                                         | **Native** (equipment, pipe routes "with all connection relationships") | Documented                         | Customer-side code                    |
| Any        | SIP → .zvf + .xml → New Reference 3D Model                   | IFC2x3 TC1 (old SIP); IFC2x3 + IFC4 (newer); DGN, DWG ≤2014, binary RVM, SAT, XMpLant, CIS/2 STEP | **Reference**                                                           | Documented                         | IFC4 written; IFC2x3 not              |
| Any        | Insert Reference File                                        | DGN V7, DXF/DWG 2D+3D (per-release version ceiling)                                               | **Reference**                                                           | Documented                         | DXF written                           |
| P&ID       | SPF/SDx publish → S3D retrieve → Correlate with Design Basis | SmartPlant schema via integration server                                                          | Design-basis links, To Do List tasks                                    | Documented; DEXPI import not found | DEXPI written; no direct path         |

Each row is sourced in the discipline sections below. The table carries one strategic point. **Native import into Smart 3D is either catalog-mapped through Hexagon tooling, or it is customer-side API code.** Smart 3D's .NET API runs as interactive custom commands or non-interactive executables, and Fluor reports creating "equipment and pipe routes programmatically, with all the connection relationships" ([SP3D .NET API overview](https://slideplayer.com/slide/14567851/)). Running that code needs a Smart 3D licence on the customer's workstation. llull cannot do that from the user's machine **[Inferred]**. For piping and equipment, llull's deliverable is therefore a **deterministic, self-describing package** that such a loader or a Hexagon integrator consumes. It is not a file that Smart 3D opens.

## Piping: PCF is the right payload but has no documented door

Every public source casts Smart 3D as a **PCF producer**. Smart 3D "exports the piping geometry, components, and attributes in PCF format" for Isogen ([projectmaterials](https://blog.projectmaterials.com/epc-projects/software/smart-3d-sp3d/)), and its CAESAR II interface is PCF-based. Hexagon's own PCF _import_ tooling sits in **CAESAR II**: Import PCF, Advanced PCF Import and PCF Mapping ([Hexagon ALI webinar](https://aliresources.hexagon.com/engineering-analysis/efficient-piping-data-transfer-using-the-pcf-interface)). Autodesk states plainly that "there is not a native format that can be used to intelligently import AutoCAD Plant 3D to SP3D". It offers PCF only as a neutral intermediate that needs "a high degree of rework" when spec classes differ ([Autodesk support](https://www.autodesk.com/support/technical/article/caas/sfdcarticles/sfdcarticles/AutoCAD-Plant-3D-conversion-to-Integraph-Smartplant-3D.html)). SIP's listed sources do not include PCF either ([INTP v17 source formats](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Interop-Publisher-Installation-and-Setup/Version-17/589059)).

The one documented intelligent piping import is the **PDMS-to-Smart 3D importer**, which needs its own licence key. Excel workbooks map PDMS Branch attributes to pipe-run properties, and a mandatory PipeRunSpecMap step runs first. Anything not in the mapping file is skipped. The `PDMSImportTranslator.ini` default skips parts that are missing from the catalog, and option 1 places them as **generic piping components** instead ([Smart 3D PDMS Data Exchange](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-PDMS-Design-and-Data-Exchange/Version-2016-11.0/850378)).

This is the behavioural template for any PCF converter that a customer or partner builds. Smart 3D re-selects every part from its own spec by **spec name + nominal size + short code** **[Inferred]**. The PCF must therefore carry a spec name that maps, a bore that is a legal nominal size in that spec, and enough type and end information to pick a short code.

**Do not confuse the two meanings of "PCF".** In Smart 3D reference-data documentation, "PCF" also means the **PipingCommodityFilter** sheet, the spec's short-code-to-commodity-code filter. Snippets such as "Short code of PCF should be mapped to Project or Product Group Shortcode" refer to that sheet ([Hexagon SRD help](https://docs.hexagonppm.com/r/Iym8r5pfeFixGbAHDC~e4A/nt64W0UUNO9UjvD0ZY_qig)), not to Piping Component Files. They do tell you that every mapped commodity code must have geometry associated with it in Smart 3D.

On export, Smart 3D derives SKEYs from a delivered **SKEY.tbl** lookup. An option, `Allow Unmapped Symbols`, tolerates parts with no SKEY ([Smart 3D isometrics docs](https://docs.hexagonppm.com/r/LJ41zQW9KhQqJ~tB69OYbw/Bs01BmhJatZZIiHzkbV_zg)). A llull PCF that uses standard Isogen SKEYs is therefore readable by any converter that inverts that table **[Inferred]**.

### PCF format requirements

The format itself is well pinned down by open-source readers and writers, even though Hexagon's _PCF Reference Guide_ and _SKEY Definitions Reference_ ([Hexagon](https://docs.hexagonppm.com/r/en-US/Isogen-Symbol-Key-SKEY-Definitions-Reference/Version-2016-14.0-UPDATED/464229)) could not be read.

**File layout.** PCF is line-oriented text:

1. Unindented header keywords: `ISOGEN-FILES`, `UNITS-BORE`, `UNITS-CO-ORDS`, `UNITS-WEIGHT`, `UNITS-BOLT-DIA`, `UNITS-BOLT-LENGTH`, `UNITS-WEIGHT-LENGTH`.
2. A `PIPELINE-REFERENCE` with indented attributes such as `PIPING-SPEC`.
3. Component blocks: `PIPE`, `ELBOW`, `TEE`, `FLANGE`, `VALVE`, `REDUCER-CONCENTRIC`, `OLET`, `CAP` and others. Each has 4-space-indented sub-records: `END-POINT x y z bore`, `CENTRE-POINT`, `BRANCH1-POINT`, `ANGLE`, `SKEY`, `ITEM-CODE`, `UCI`.
4. An optional `MATERIALS` section, keyed by `MATERIAL-IDENTIFIER`.

Sources: [pcfparse.py](https://github.com/deccanai-org/cad-extraction/blob/main/src/zen2/s3d/src/pcfparse.py); [Revit-PCF-Importer](https://github.com/shtirlitsDva/Revit-PCF-Importer/blob/master/Revit-PCF-Importer/PCF_Dictionary.cs); [Revit-PCF-Exporter](https://github.com/shtirlitsDva/Revit-PCF-Exporter/blob/master/revit-pcf-exporter-shared/Writer/Composers.cs).

**Units.** `UNITS-BORE` and `UNITS-CO-ORDS` are independent, and each is `INCH` or `MM` ([CAEPIPE](https://www.sstusa.com/docs/users_manual/basic_header_information.htm)). Bend radius on import is read in `UNITS-CO-ORDS` ([Bentley wiki](https://communities.bentley.com/products/pipe_stress_analysis/w/pipe_stress_analysis__wiki/48531/22-what-units-are-used-for-bend-radius-when-importing-a-pcf-file-into-autopipe)).

**SKEYs.** Most SKEYs are four characters: a two-character type code plus a two-character end code. The end codes are `BW`, `SW`, `SC`, `FL`, `CP` and `PL` ([AVEVA ISODRAFT](https://docs.aveva.com/bundle/e3d-design/page/989058.html)).

**Material keys.** `ITEM-CODE` is the strongest catalog key that spec-driven importers use. Write it for every component or for none: as one writer puts it, "a half-written ITEM-CODE would be worse" ([Revit-PCF-Exporter](https://github.com/shtirlitsDva/Revit-PCF-Exporter/blob/master/revit-pcf-exporter-shared/Writer/Composers.cs)).

**Supports.** PCF has no first-class support/connection extension, and PCF importers do not recreate supports ([Autodesk forum](https://forums.autodesk.com/t5/autocad-plant-3d-forum/supports-in-pcf-import/td-p/8900711)).

**Custom PCFs.** Customised PCFs "often no longer fully comply with the Hexagon PCF standard" ([Smap3D 2026](https://www.smap3d.com/hubfs/03_smap3d/01_website/07_service/05_infos-downloads/02_info-material/2026/smap3d_202512_en_WhatsNews_Plant-Design-2026-Solid-Edge.pdf)). Keep the "S3D" profile of llull's existing writer (`packages/domain-aec/src/plant/fabrication/pcf/pcfWrite.ts`) to standard keywords only. Put the Smart 3D short code and commodity code in `COMPONENT-ATTRIBUTEn` and `ITEM-CODE`, not in invented keywords **[Inferred]**.

### Documented-analogue failure modes

Other PCF importers show the failure modes such a converter will hit:

- **Missing spec:** the importer substitutes a placeholder spec ([Autodesk](https://help.autodesk.com/cloudhelp/2016/ENU/Plant3D-Subscription/files/GUID-33E6B379-570D-4F0F-BB97-4293910D1FC7.htm)).
- **Unrecognised parts:** they become bare centrelines (same source).
- **Unit mismatch:** "only PCF files with identical units can be read into a project with identical units" ([Autodesk forum](https://forums.autodesk.com/t5/autocad-plant-3d-forum/has-anyone-exported-sp3d-to-plant-3d/td-p/11337634)).
- **Mixed lines:** segments of other lines inside one PCF cause trouble ([Autodesk forum](https://forums.autodesk.com/t5/autocad-plant-3d-forum/pcf-file-contains-segments-of-other-lines/td-p/10336066)).
- **Point placement varies:** tools place points differently, so parsers rely on SKEY plus component type ([Autodesk forum](https://forums.autodesk.com/t5/autocad-plant-3d-forum/parsing-pcf-idf-files-to-plant-3d-api-entities/td-p/7178847)).

## Equipment: native geometry needs SAT, native intelligence needs Hexagon's XML

Smart 3D documents three equipment routes. **File > Import > Equipment** reads the **one-XML-per-model** output of the PDS Model Data Exporter or the PDMS conversion ([Hexagon interoperability white paper 2019](https://bynder.hexagon.com/m/916aba50999790c/original/Hexagon_PPM_Interoperability_Summary_White_Paper_US_2019.pdf); [Smart3D 2016 ReadMe](https://www.scribd.com/document/488069972/Smart3D-2016-ReadMe-pdf)). Interactive placement uses catalog parametric equipment, primitives, or **Place Imported Shape from File**. The .NET API is the third route.

The 2016 ReadMe records four behaviours of Equipment Import ([Smart3D 2016 ReadMe](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf)):

- Items that fail to become a Smart 3D shape, nozzle or equipment component are created as **GType shapes**.
- PDS and PDMS equipment XML have **opposite nozzle orientation**.
- NPD export follows an **NPD Equivalence rule that must be the same on both sides**.
- A design file should not contain more than one equipment item.

The XML schema is **not published**. A third party cannot target it without obtaining the schema from a licensed install or from Hexagon **[Inferred]**.

**Place Imported Shape from File** "creates a shape that contains the geometry from SAT or DGN format files". The shape's **local coordinate system is the SAT file's own origin** ([SP3D Equipment Tutorial](https://pdfcoffee.com/smartpant3d-equipment-tutorial-pdf-free.html)). One practitioner reports that ".SAT files work fine, but the file size is a huge problem" ([Siemens community](https://community.sw.siemens.com/s/question/0D54O000061xhxySAA/solid-edge-to-smartplant-3d)). No source confirms that STEP can be used directly, or which ACIS version is accepted. The STEP/IGES "neutral formats" claim comes only from a secondary blog ([projectmaterials](https://blog.projectmaterials.com/epc-projects/software/smart-3d-sp3d/)). For other products, ACIS readers cap at **ACIS 7.0** ([Autodesk ACISIN](https://help.autodesk.com/cloudhelp/2020/ENU/AutoCAD-Core/files/GUID-22CE4285-C2BC-437D-BBCC-5E66250C74D7.htm)). That makes SAT 7.0 the conservative target, but it is an **[Inferred]** choice.

This is a real build decision. OCCT has no ACIS writer. A native-shape path therefore needs a licensed converter, or it must be documented as an external STEP→SAT step. Either way, export **one defeatured body per equipment Tag, at the equipment's own datum**. Do not export in plant coordinates **[Inferred]**.

### Nozzles

Smart 3D's nozzle model is codelist-driven. A nozzle carries:

- Port Index
- Nominal Size (NPD)
- End Preparation (e.g. RFFE)
- End Practice
- Schedule
- End Standard
- Pressure Rating (e.g. CL150)
- Flow Direction ("Flow leaves this port", and so on)

A nozzle that starts a pipe run passes its flow direction on to the run ([SP3D Piping Tutorial](https://www.scribd.com/document/289962333/SP3D-Piping-Tutorial); [SP3D Symbols RDG](https://pdfcoffee.com/sp-3-d-symbols-reference-data-guide-pdf-free.html)).

**No public Excel "import equipment" template exists for Smart 3D.** The one Excel nozzle importer found is a third-party add-in that breaks if columns are reordered ([SP3D Object Search manual](https://manualzz.com/doc/7048048/sp3d-object-search-user-manual)). llull's xlsx plant-data export should therefore be framed as an **input to the customer's loader**. It should have fixed, documented columns: a hierarchy sheet, an equipment sheet and a nozzle sheet. Every coded field should hold a value from the target site's codelist export **[Inferred]**.

### Catalog bulkload

The catalog side is documented in enough detail to emit an optional **"catalog pack"**. The Bulkload utility reads Excel workbooks into the Catalog database ([SP3D Installation Guide](https://sp3dworld.wordpress.com/wp-content/uploads/2014/09/smartplant3dinstallationguide409.pdf)):

- Data rows go between the **Start** and **End** keywords of a part-class sheet ([Drawings and Reports RDG](https://www.scribd.com/document/649649211/DrawingsandReportsReferenceDataGuide)).
- Modified rows are flagged with **"M"** in the first cell, in Add/Modify/Delete mode ([TSMP3002 labs](https://pdfcoffee.com/tsmp3002-smartplant-3d-piping-reference-data-labs-v7-2-4-pdf-free.html)).
- **Delete and Replace** wipes every existing entry of each worksheet.
- Running Bulkload twice without exiting produces errors ([Smart3D 2016 ReadMe](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf)).
- Codelist workbooks load first, through a separate field ([Smart3D 2018 ReadMe](https://pdfcoffee.com/smart3d-2018-readme-pdf-free.html)).

Roxtec's published S3D content library is the closest public model of a third-party catalog deliverable. It uses Append mode, and the warning "Data already exist in the CodeList Table" is treated as benign ([Roxtec bulkload procedure](https://www.roxtec.com/globalassets/03.-files/design/intergraph-smart-3d/hexagon-roxtec-bulkoad-procedure-rev5_2022-02-11.pdf)).

The "A"/"D" row markers and the comment marker are **not confirmed** by any source. Do not hard-code them.

### P&ID data and DEXPI

P&ID data follows the integration framework, not a file. Smart P&ID publishes. Smart 3D retrieves, which creates To Do List tasks. Objects are then linked with **SmartPlant > Correlate with Design Basis** ([SP3D Piping Tutorial](https://www.scribd.com/document/289962333/SP3D-Piping-Tutorial)). The tools "must use the same naming convention for piping components and equipment for proper correlation" ([TEF-SP3D](https://www.scribd.com/document/241011437/TEF-SP3D)).

**No source shows Smart 3D, SDx2 or InConcert importing DEXPI.** Hexagon's DEXPI support is export-side, from Smart P&ID ([DEXPI software register](https://dexpi.org/software/)). A DEXPI 2.0 "SPID2DEXPI" postprocessor was presented in February 2026 ([IChemE](https://www.icheme.org/knowledge-networks/communities/special-interest-groups/process-management-and-control/events/27-02-2026-using-pids-with-ai-for-process-insights/)). SDx can export **CFIHOS 1.4** CSV ([Springer 2025](https://link.springer.com/article/10.1007/s41019-025-00281-2)).

llull's DEXPI 1.3/2.0 export therefore reaches Smart 3D only through an SDx data take-on or a partner converter. Its main value for Smart 3D is **Tag identity**: the same Tag strings in DEXPI, xlsx and 3D files, so that correlation succeeds **[Inferred]**.

## Steel: write CIS/2 LPM6 design models, not SDNF

Hexagon documentation (snippet) says that structural objects are imported into and exported from Smart 3D using **CIS/2** ([Smart 3D Structure v13](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13/812769)). The lab manuals describe **File > Import > Structure** reading a CIS/2 file. They describe import of **design** models, and partial import and export of the **analytical** model ([Grid-Structure Labs](https://pdfcoffee.com/smartplant3d-grid-structure-labs-pdf-free.html)). Tekla's compatibility tables for 2024–2026 list Smart 3D as exchanging **CIS/2 LPM6 analytical and design** files, DGN, and **IFC2X3** through Tekla's Smart 3D Interoperability extension. IFC4 and IFC4.3 do not appear in those tables ([Tekla 2025](https://support.tekla.com/doc/tekla-structures/2025/int_compatible_software)).

**SDNF import into Smart 3D is not documented anywhere found.** Practitioners send "SDNF for PDMS/AVEVA and STP (CIS/2) for SmartPlant 3D" ([TecnoMETAL](https://tecnometalen.wordpress.com/2014/12/11/export-to-smartplant-3d-or-pdms-aveva/)). SDNF 3.0 is therefore a secondary target, useful for AVEVA E3D (which reads v2 and v3 and writes v3), Tekla, Bentley and SDS2 ([AVEVA E3D](https://help.aveva.com/AVEVA_Everything3D/2.1/SDUVPDMS/OSUG3.11.03.html)).

### CIS/2 LPM6 file content

CIS/2 files are **ISO 10303-21 text files**, using the LPM6 EXPRESS schema ([NIST](https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=100936)). In a design model, **`design_part` replaces `located_part`, and there is no `located_assembly`** ([NIST CIS/2–IFC mapping](https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=861673)).

The detailed entity chain below is **[Inferred]** and must be checked against the LPM6 specification before coding:

- the header line `FILE_SCHEMA(('STRUCTURAL_FRAME_SCHEMA'))`;
- `design_part` with a section profile and a material grade;
- `assembly_design_structural_member_linear` with cardinal point and orientation;
- placement through `coord_system_cartesian_3d`;
- a length-unit context;
- persistent `global_unique_id` values.

RISA ships "SmartPlant 3D sample mapping files" for its CIS/2 translator ([RISA CIS/2 reference](https://go.risa.com/hubfs/General%20Reference/General_Reference_CIS2.pdf)). These are a practical test fixture.

### Section and material mapping on import

Mapping is where steel imports fail, and Smart 3D documents this behaviour:

- **Mapping file.** Section names, and optionally material names, are resolved through an XML map. The default is `AISC_Master_Physical_Map.XML` under `...\SmartPlantStructure\Symbols\StructureImportExportMaps`, and users can add more with **File > New Mapping File** ([Grid-Structure Labs](https://pdfcoffee.com/smartplant3d-grid-structure-labs-pdf-free.html); [SP3D Structure Users Guide](https://pdfcoffee.com/sp3d-structure-users-guide-pdf-free.html)).
- **"Use no defaults".** Objects whose sections are unknown are **not imported and are written to the log**.
- **"Use defaults if needed".** Unknown sections are silently replaced by the defaults set in the Defaults dialog.
- **Pre-check.** A diagnostic option lists unknown sections, materials and types before import.
- **Log header.** The log records the parent system, the coordinate system and the defaults policy chosen in the dialog.
- **Unmapped attributes.** An attribute with no matching Smart 3D property must be defined before import ([SP3D Common Users Guide](https://pdfcoffee.com/sp3d-common-users-guide-pdf-free.html)).
- **Re-import.** Structure imported earlier is **not updated** by a later Bocad import ([Hexagon docs](https://docs.hexagonppm.com/r/9RlJ5cBfrTt83KYqkDODEg/EaP73Sji4rovui7ZHlvHuQ)). Repeated exports will therefore duplicate members unless the customer uses a GUID-aware round-trip tool such as Tekla's extension, which compares GUIDs ([Tekla Smart3D help](https://support.tekla.com/help/tekla-structures/2024/tssmart3d_help)). Emit **stable GUIDs** anyway.

Smart 3D places members by **cardinal point**, and the member centreline is not always the centroid ([Orthographic Drawings Guide](https://www.scribd.com/document/251556344/Orthographic-Drawings-Guide-smart-plant-3d)). The full Smart 3D numbering, believed to run 1–15, is **unverified**. Restrict exports to points **1–9 (bounding-box grid) and 10 (centroid)** and convert any other insertion offset into a cardinal point plus an eccentricity **[Inferred]**.

### SDNF, if built

The SDNF syntax is documented at snippet level:

- **Packet 00 comes first and appears once.** Its later records include revision and issue code ([AVEVA SDNF](https://help.aveva.com/AVEVA_Everything3D/3.1/SDUVPDMS/OSUG3.11.05.html)).
- **Lines** are free-format and space-delimited, at most **132 characters**, with `#` comments ([AVEVA](https://help.aveva.com/AVEVA_Everything3D/1.1/SDUVPDMS/OSUG3.32.05.html)).
- **Packet 10 records** are:
  - Record 1: member id and cardinal point.
  - Record 2: section, grade, rotation (0/90/180/270), mirror X, mirror Y.
  - Record 3: orientation vector, start and end coordinates, cutbacks.
  - Further records: offsets and six releases per end.

  Sources: [CATIA SDNF](http://catiadoc.free.fr/online/sr1ug_C2/sr1ugat0801.htm); [kupdf SDNF format](https://kupdf.net/download/sdnf-file-format-pdf_58be8b68e12e896648add375_pdf).

- **Units** are named: "feet", "meters", "inches" or "millimeters".
- **Tapered members and B-spline curves do not translate** ([Bentley](https://docs.bentley.com/LiveContent/web/AECOsim%20Building%20Designer%20Help-v5/en/GUID-7CBF08A4-810D-C3FF-3A9B-52EF25D3A96D.html)).

No open-source SDNF writer exists to crib from.

## Reference geometry: IFC2x3 through Interop Publisher, in metres

SIP translates third-party 3D into a "Smart Model": a .vue graphics file plus .xml data, optionally packed as .zvf ([Spatial glossary](https://www.spatial.com/glossary/smart3d-file-format)). Smart 3D attaches it in **Project Management > Reference 3D Models > New Reference 3D Model**, with Model Type "SmartPlant Interop Publisher" ([Setup and Admin Labs 2016](https://pdfcoffee.com/smart-3d-setup-and-administration-practice-labs-2016pdf-pdf-free.html)). Translation needs an SRP or Review Publisher licence ([Hexagon docs](https://docs.hexagonppm.com/r/1Km3xubwx4viALORiTRJ5Q/8_2jhg7sI0bUGjR2Di3rfA)).

### Supported input formats

The IFC evidence conflicts across versions:

- The **2015 R1** guide says "only supports IFC 2x3_TC1" ([SPIOP 2015 R1](https://smartsupport1.intergraph.com/documentation/SmartPlant%20Interop%20Publisher/Version%202015%20R1/InteropPublisherInstallGuide.pdf)).
- Newer Hexagon snippets cite **IFC 2x3_TC1 and IFC4** ([Hexagon docs](https://docs.hexagonppm.com/r/zgXyN6rn4J3nEfD2huBgGw/KA9A8KFSNfP8PQoeLbmkcA); [SIP release notes](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Interop-Publisher-Release-Notes/683635)).
- The current documentation set is **SIP Version 17**.

Other documented inputs:

- **DWG**: AutoCAD 2014 or earlier (2015-era) ([pdf4pro](https://pdf4pro.com/cdn/3d-model-formats-and-files-supported-by-smartplant-interop-3c4a06.pdf)).
- **DGN**: V7 natively; later versions need MicroStation installed.
- **RVM**: binary only.
- **SAT, XMpLant, i-model** ([Hexagon product page](https://hexagon.com/products/intergraph-smart-interop-publisher)).
- **STEP**: only as CIS/2 for Tekla or StruCAD steel ([Scribd interop tekla](https://www.scribd.com/document/450544141/interop-tekla-pdf)).
- **Native MCAD formats**: through a new add-on, which is not clearly documented as accepting STEP.

**IFC4X3, STEP AP214/AP242 B-rep, IGES, glTF and STL have no documented SIP support.**

### Classic reference files

The classic **Insert Reference File** route takes **DGN V7 and DXF/DWG 2D and 3D** from a network share, by default the Symbol share ([Smart 3D Common v13](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/1003919)). The DWG version ceiling changes by release; V2011, for example, accepted AutoCAD 2009 or earlier ([Smart 3D Common](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44508)). llull's 2D DXF should therefore offer an old-version flavour **[Inferred]**.

### Positioning and performance

- Smart 3D "re-imports" converted IFC as updated Reference 3D data ([Smart3D 2016 ReadMe](https://www.scribd.com/document/418390745/Smart3D-2016-ReadMe-pdf)). That makes **stable GlobalIds** essential for update instead of duplication **[Inferred mechanism]**.
- Tessellated R3D data makes interference checks slow ([Hexagon R3D docs](https://docs.hexagonppm.com/r/1Km3xubwx4viALORiTRJ5Q/8_2jhg7sI0bUGjR2Di3rfA)). Prefer `IfcExtrudedAreaSolid` and `IfcSweptDiskSolid` over triangle meshes.
- SIP positions models with Transform (relative to the global coordinate system) and Move (an offset from the model's reference origin) ([SPIOP user guide](https://www.scribd.com/document/355300394/Inter-Op-Publisher-User-Guide)).
- No source says SIP reads `IfcMapConversion`, which does not exist in IFC2x3 in any case.

## Units and coordinates: metres internally, explicit everywhere else

The one hard product fact is that **"all distances in Smart 3D are stored in terms of meters"**. For reference files, DGN must define its working units (MU:SU:PU) or an error appears, and DWG units come from `Translator.ini` ([Smart 3D Common](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44508)).

Each route declares units its own way:

- **PCF**: units in the header (`UNITS-BORE` and `UNITS-CO-ORDS` separately).
- **SDNF**: a named unit.
- **CIS/2**: a `length_unit` context.
- **IFC**: `IfcSIUnit` LENGTHUNIT.
- **SAT**: no units at all. Whatever Smart 3D assumes is undocumented, so a mm/m mix-up gives a **×1000 error risk** **[Inferred]**.

Nominal size is a separate axis. The equipment ReadMe insists that the **NPD Equivalence rule match on both sides**, and Smart 3D selects piping parts by nominal size. So the exporter must declare per file whether sizes are NPS or DN. It must emit only sizes that exist in the target spec, and never silently convert between NPS and DN **[Inferred from documented NPD note]**.

The coordinate frame is the least documented area. Smart 3D's plant coordinates are conventionally **Z-up East/North/Elevation** **[Inferred; not verified]**. The structure import dialog takes a user-chosen **coordinate system and parent system**, which are logged. SIP and R3D attachment can transform, rotate and scale. A SAT shape lives in its own local frame.

The exporter therefore needs two things **[Inferred]**:

- **One global-offset-plus-rotation option** that maps llull's model origin to plant E/N/El, applied consistently to PCF, CIS/2, IFC and xlsx outputs.
- **A sidecar manifest** that records the length unit, NPD system, axis convention, offset, schema versions and export id.

## Pre-export validation rules an implementation can adopt

The rules below make the documented failure modes impossible, or at least visible, before a file leaves llull. The **"Basis"** column says whether each rule guards a _documented_ Smart 3D (or analogue) failure, or is _inferred_ good practice.

| #   | Scope              | Rule (error unless noted)                                                                                                                                                                                                                                        | Basis                                                                                                                                                                                                                                                     |
| --- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | All                | Manifest declares length unit, NPD system (NPS/DN), axis convention (Z-up E/N/El), global offset + rotation, schema/format versions, export id                                                                                                                   | Inferred; units-in-metres and NPD-equivalence documented                                                                                                                                                                                                  |
| 2   | All                | Every exported object has a unique, **stable** id across exports (IFC GlobalId, CIS/2 GUID, PCF UCI, Tag); removed objects listed in an explicit delete list                                                                                                     | Re-import duplicates documented (Bocad); update via GUID documented for Tekla; delete list inferred from v14 "tombstone" mention                                                                                                                          |
| 3   | All                | Coordinates finite; warn when \|coord\| > 1e5 m or extent implausible for the declared unit (e.g. < 10 units in mm)                                                                                                                                              | Inferred                                                                                                                                                                                                                                                  |
| 4   | Naming             | Tags unique per plant, trimmed, no `\ / : * ? " < > \|`; Area/Unit names ≤ 30 chars (project-standard default, configurable); same Tag string in DEXPI, xlsx and 3D                                                                                              | Same-naming-for-correlation documented ([TEF-SP3D](https://www.scribd.com/document/241011437/TEF-SP3D)); 30-char limit is a project standard ([TT-ST-002](https://pdfcoffee.com/tt-st-002-rev-0-smartplant-data-deliverbale-standardpdf-3-pdf-free.html)) |
| 5   | Hierarchy          | Every object has a full Plant/Area/Unit path present in the hierarchy sheet; permission group optional, blank by default                                                                                                                                         | PBS Plant-Area-Unit documented as project standard; permission-group behaviour documented ([Admin labs](https://pdfcoffee.com/smart-3d-setup-and-administration-practice-labs-2016pdf-pdf-free.html))                                                     |
| 6   | PCF                | Header has ISOGEN-FILES, UNITS-BORE, UNITS-CO-ORDS, UNITS-BOLT-DIA, UNITS-BOLT-LENGTH, UNITS-WEIGHT with legal values; one PIPELINE-REFERENCE per file; no foreign-line segments                                                                                 | Documented-analogue (Autodesk mixed-line failure)                                                                                                                                                                                                         |
| 7   | PCF                | PIPING-SPEC present and in the project spec map (llull spec → S3D spec); every component maps (kind + SKEY → S3D short code; commodity code as ITEM-CODE, all-or-none)                                                                                           | Documented PDMS-importer skip/generic behaviour; spec-map rule inferred                                                                                                                                                                                   |
| 8   | PCF                | Per-type geometry: END-POINT counts (2 for pipe/flange/valve/reducer/elbow; tee 2 + BRANCH1; olet CENTRE + BRANCH1; cap 1); CENTRE-POINT where required; ANGLE consistent                                                                                        | Format documented by parsers; counts inferred                                                                                                                                                                                                             |
| 9   | PCF                | Bores are legal nominal sizes in the spec; reducer ends differ, others equal; branch ≤ run; end-type suffix of SKEY consistent with mating end; endpoints coincide within tolerance (e.g. 1 mm) or are open ends; no zero-length or duplicate components         | Inferred                                                                                                                                                                                                                                                  |
| 10  | PCF                | Supports exported as SUPPORT + CO-ORDS with a warning "not recreated by PCF importers"                                                                                                                                                                           | Documented-analogue                                                                                                                                                                                                                                       |
| 11  | Equipment          | Each equipment references an existing catalog class/part or is flagged "designed/imported shape"; catalog pack (if enabled) emits Append-mode workbooks only for missing classes, codelists before parts, never Delete-and-Replace, rows only between Start/End  | Bulkload behaviour documented                                                                                                                                                                                                                             |
| 12  | Nozzles            | Unique name per equipment; unit direction vector; position on/near shape surface; outward-normal convention declared; End Preparation, Rating, End Practice, Schedule, Flow Direction, NPD in the target codelist map                                            | GType fallback and PDS/PDMS orientation flip documented; checks inferred                                                                                                                                                                                  |
| 13  | Equipment geometry | One closed, defeatured body per Tag, file named by sanitised Tag, at the equipment datum; size warning threshold                                                                                                                                                 | One-item-per-file and SAT size problems documented; rest inferred                                                                                                                                                                                         |
| 14  | Steel              | Every section and grade resolves to a catalog-canonical name in the chosen standard (alias table mirrors S3D mapping XML); list unresolved names                                                                                                                 | "Use no defaults" skip/log documented                                                                                                                                                                                                                     |
| 15  | Steel              | Members straight and prismatic (no tapered/curved/spline), length > 1 mm, orientation vector non-zero and not parallel to axis (explicit reference for verticals), right-handed frame (mirrors flagged), cardinal point ∈ {1..10}, cutbacks < half length        | Taper/spline loss documented (Bentley); rest inferred                                                                                                                                                                                                     |
| 16  | SDNF               | Packet 00 first and once; lines ≤ 132 chars; no embedded quotes or `#` in strings; rotation ∈ {0, 90, 180, 270}, otherwise use orientation vector; member count matches header                                                                                   | Syntax documented (AVEVA, kupdf); checks inferred                                                                                                                                                                                                         |
| 17  | IFC (S3D profile)  | `FILE_SCHEMA` = IFC2X3 (default) or IFC4; **block IFC4X3** for this profile; explicit LENGTHUNIT; every product has a Name; pipes have representation + type (IfcFlowSegment/IfcFlowFitting + types in IFC2x3); prefer swept solids; Psets as single values only | IFC2x3/IFC4 support documented; IFC4X3 block inferred from absence                                                                                                                                                                                        |
| 18  | DXF/DWG reference  | Write an old DWG/DXF version (configurable) with explicit units                                                                                                                                                                                                  | Version ceilings documented                                                                                                                                                                                                                               |
| 19  | DEXPI ↔ 3D         | Every 3D equipment/nozzle Tag exists in DEXPI and vice versa; nozzle count and NPD match (warning)                                                                                                                                                               | Correlation-by-name documented                                                                                                                                                                                                                            |

## What the exporter spec still needs from a Smart 3D seat

Six facts gate implementation details, and none could be obtained from public snippets:

1. The **v14 Import Structure dialog**: whether update-in-place now exists, and the cardinal-point table.
2. The **`AISC_Master_Physical_Map.XML` schema** and the catalog section-name formats.
3. **Whether v14 has any PCF, SDNF, DEXPI or IFC4X3 import.**
4. The **SIP V17 supported-formats table**: IFC4 sub-version, DWG ceiling, ACIS version.
5. The **ACIS version and unit assumption** for Place Imported Shape.
6. The **equipment-import XML schema**.

A customer with a Smart 3D licence can answer all six in a day, and the spec should list them as acceptance-test prerequisites. **Without them, the documented-safe deliverable set is**:

- CIS/2 LPM6 design for steel;
- IFC2x3 or IFC4 for reference models;
- standard-keyword PCF with spec and short-code mapping for a customer loader;
- a manifest plus xlsx (hierarchy, equipment, nozzles) keyed by stable Tags;
- DEXPI for P&ID correlation.

## Conclusion

The interop problem with Smart 3D is not geometry fidelity. It is **catalog resolution**. Every documented import path converges on the same pattern: map by name, and on a miss either skip and log, substitute a default, or degrade to a generic object. That holds for the steel mapping XML, the PDMS piping importer, GType equipment and SRD commodity filters alike. A llull exporter that writes perfect geometry but free-text spec, section, grade and codelist values will "succeed" into a model full of defaults. For that reason the most valuable single component of the exporter is a **project-owned mapping and validation layer** that is filled from the target site's catalog export, not any particular file writer. It also means llull's strongest move is to treat Smart 3D as **a target that a customer-side loader populates**: llull guarantees that every name resolves before export.

Two build decisions follow. A **CIS/2 LPM6 writer** is the only new file format that unlocks a documented native import with no customer code, so it should come first. **SAT export** and the **equipment XML** are worth pursuing only once a customer seat confirms the ACIS version and supplies the schema. IFC4X3 and STEP AP242 remain correct for other consumers, but for Smart 3D they should sit behind a profile that downgrades to IFC2x3 or IFC4 and says why.
