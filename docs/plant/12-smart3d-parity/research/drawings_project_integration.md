# Research C — Hexagon Smart 3D (Intergraph SP3D / "Octave Forte 3D"): Drawings & Reports, Interference, Project/Model management, Integration, Releases, Scale

Researched 2026-11-30. Method: WebSearch only (standard; one extended). **WebFetch was blocked for every host tried**
(docs.hexagonppm.com, www.octave.com, aliresources.hexagon.com, designsolutionsmag.co.uk: ENOTFOUND in this session's
network policy), so no page was read in full. Every fact below comes from search-engine snippets/summaries of the cited page.

Evidence grades:
- **A** = two independent pages/snippets agree (no page was read in full, so no A comes from a "full read").
- **B** = one snippet from a primary Hexagon doc page or from a secondary source.
- **C** = inferred / assembled from adjacent facts.

Doc versions: mostly Smart 3D 13 / 13.1 help (docs.hexagonppm.com), some 11/12, few v14. Behaviour can differ in v14.

---------------------------------------------------------------------------------------------------------------------

## Source index

| id | URL | what |
|----|-----|------|
| D1 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Orthographic-Drawings/13/84273 | Create Orthographic Drawings by Query for volumes |
| D2 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/1284031 | Conditional drawing update |
| D3 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/82318 | Components overview (Drawings & Reports) |
| D4 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/11/83081 | Component types (v11) |
| D5 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44267 | Drawing Console command |
| D6 | https://docs.hexagonppm.com/r/oSXidjDeZfJnajWfUmn0Tg/U2LvHXp~Gnkr2TXb5AWseA | View style "Structural Framing Plan" |
| D7 | https://docs.hexagonppm.com/r/QADK5HegA3HWWh6dw3rD2A/KArrna_XBmmqbldRKmBhjg | View style "Piping Plan" |
| D8 | https://docs.hexagonppm.com/reader/QADK5HegA3HWWh6dw3rD2A/obn2Fc8a4Ocr6_QYIYxeVA | View style "SM_Piping_Plan" |
| D9 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Drawings-and-Reports-Reference-Data/13/215775 | View style "Equipment Plan" |
| D10 | https://docs.hexagonppm.com/r/DCrCsZPcwZtX~ErgAfrJwg/MyB2yoNgCNp_MabXgANzwg | Delivered marine-mode drawings-by-rule packages |
| D11 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/83221 , /83217 , /84311 , /82290 , /82272 , /1247438 , /292042 | Batch Update, Batch Update Document(s), Refresh, Batch Local Update, Drawings Batch dialog, Update |
| D12 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/83416 , /83398 , /83422 , /485115 , /280618 , /85570 | Spreadsheet reports, report common tasks, report templates, SPMAT Pipe MTO, Equipment Piping Trim |
| D13 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Isogen-Isometric-Drawings/13.1/84248 ; /13/541068 ; /13/1214257 ; https://docs.hexagonppm.com/reader/zX0nr1JNnem3CPfb3QPXMw/lCu9G7~EMiSTYjAb4L4h4A | Isogen isometric drawings (by query, options, revision clouds, What's New) |
| D14 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Catalog/13/856094 ; /12/69654 ; /12/69626 ; /13/68943 | Label Editor / Define Label / label files |
| D15 | https://docs.hexagonppm.com/r/iQ4B57cpnitxCedld8W7TQ/kccPY7oh3t7tEpL5Sja2mw ; https://docs.hexagonppm.com/r/QADK5HegA3HWWh6dw3rD2A/q3NvJMPPcu6bXdbGxNaLfg | Dimension / label / graphic rules |
| D16 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/85802 , /85780 , /85794 , /85796 ; https://docs.hexagonppm.com/reader/QADK5HegA3HWWh6dw3rD2A/vsP89ZrxcipLnLvRGrbbig | H&S drawings: HngSup Side/End view styles, embedded reports, ReplaceSlopedPipeOnHgr.dll |
| D17 | https://docs.hexagonppm.com/r/6YzZvOBMzSTQ33B~fCJKUg/1gDMBWl8F2cVQCDv~8ZQfQ ; https://docs.hexagonppm.com/r/en-US/SmartSketch-Drawing-Editor-Help/13/335263 | Composed drawings, key plan, section/detail views |
| D18 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/82934 , /83528 , /82928 , /82932 | Revise command / Revision tab |
| D19 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Orthographic-Drawings/13.1/1245006 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Drawings-and-Reports-Reference-Data/13/1214264 | What's new 13/13.1 drawings (Switch Border, log) |
| I1 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/67805 ; /13.1/67807 | Interference checking options (aspects, Required/Optional/Not checked) |
| I2 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44098 , /13.1/44115 , /13/44082 , /13/44084 , /13/67837 , /13/44122 , /13/67817 , /13/44107 | Interference list, Required Action, markers, Local Detect, Database Detect |
| I3 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Property-Descriptions/13.1/855760 | Type of Interference property |
| I4 | https://docs.hexagonppm.com/r/9F0oNVQ84pueguSZyoBYGg/JOShvV_S_RLfNyC0r5xvuQ ; https://docs.hexagonppm.com/r/IAi7k7DfUotqKjobIyIafw/aXC_4yDAsQ1BRKbSMZcSww | Interference Server properties |
| I5 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/85722 | Diagnostic interference checking report |
| P1 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/826777 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13.1/647923 ; https://docs.hexagonppm.com/r/4wbBcbnLcU36wqC779W45Q/Y7wJ0weKT82POx3lDmhUGg ; https://docs.hexagonppm.com/r/0UgMSgwTRw0tbt9~rYuokw/FVdjWjN9lXg1TAhZU~0mgA | Access levels, approval status |
| P2 | https://docs.hexagonppm.com/r/thK3AdSUEREomI~BV0riYw/9LNMn79CukE_TEgVGPbr4Q ; https://docs.hexagonppm.com/r/kZ4a3Tgwc_4LRnqHJF1Mtw/GQu6BPhFbRDUFcHwX7~vDw ; https://docs.hexagonppm.com/r/0UgMSgwTRw0tbt9~rYuokw/75kvqh2253_qooT7Cvz2_w ; GWC Oracle/SQL glossary pages (…/Intergraph-Smart-3D-Global-Workshare-Oracle/13.1/g_91014 etc.) | Global Workshare (GWC) |
| P3 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/954165 | Claim / Release Claim / As-Built projects |
| P4 | https://docs.hexagonppm.com/r/UVlZwwZk3oJK3yfoebm1HA/PXXdTnRAnvwBGzDdD1_DRA ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44539 ; /13/44553 | Model Data Reuse (MDR); Paste and Restore |
| P5 | https://docs.hexagonppm.com/r/y~~HL3a3XVmxZMexVRCf1Q/_CYL76ILJ4vsiJ8yog9adw ; https://docs.hexagonppm.com/r/0UgMSgwTRw0tbt9~rYuokw/UXmXIFc8ptcZUGiFMGrSSg ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Project-Management/13/1254332 | Backup / Restore Wizard / database set |
| P6 | https://docs.hexagonppm.com/r/jOiy0DET2ma7Jbl8eDiV7A/CfP3GFyuc4SyhLdd2g9vpw ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13.1/44342 ; /13/1003913 | Database Integrity workflow; To Do List |
| P7 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13.1/44896 | Undo |
| P8 | https://sp3dworld.wordpress.com/wp-content/uploads/2014/09/smartplant3dinstallationguide409.pdf ; https://kupdf.net/download/smartplant-3d-setup-and-administration-v2009-1_5afd5027e2b6f55f29998257_pdf | Old (2009–2014) install / setup guides — GWC scale |
| N1 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Common/13/44612 ; /13/484343 ; /13/44605 ; /13/45243 | Retrieve, Correlate with Design Basis, Compare Design Basis |
| N2 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/82924 , /83373 , /83377 , /320896 , /1385845 ; https://docs.hexagonppm.com/r/en-US/Integration-Help/209310 | Publishing to SPF / SDx |
| N3 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Electrical-Help/10/280777 ; https://docs.hexagonppm.com/r/en-US/Integration-Help/915788 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Electrical/13/748374 | Smart Electrical / Instrumentation → Smart 3D cables |
| N4 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Materials-Integration-10.1/Version-10.1/818667 ; …/10.2/818669 | Smart Materials integration |
| N5 | https://docs.hexagonppm.com/r/en-US/CAESAR-II-Users-Guide/Version-13/344280 ; https://docs.hexagonppm.com/r/zgXyN6rn4J3nEfD2huBgGw/Xcy_C5~7R2d5~o8OQPrnGQ ; https://docs.hexagonppm.com/r/zgXyN6rn4J3nEfD2huBgGw/I9vFnPO4bM~8q6rkKl_S5g ; https://www.casestudies.com/company/hexagon/case-study/linde-engineering-experiences-higher-accuracy-and-quality-control-with-bi-directional-interface-between-intergraph-smart-3d-and-caesar-ii | CAESAR II |
| N6 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Construction-Help/Version-8/280597 ; https://docs.hexagonppm.com/reader/xtXdY4YJfvGAaVM9B6Tirg/~sGyNZaOQJ2n5YOXhJaHxA | Smart Construction CWA/CWP/IWP |
| N7 | https://docs.hexagonppm.com/r/AqvO1rmCFHZ5xAkMSt0FHA/4T1fb5mbDGmRq5a0WbHb2A ; https://docs.hexagonppm.com/reader/bNEZLzPekM33XlYI5gGhsA/hYSj3jI92zQ~VBeeLpPQ_g | Save as SmartPlant Review / SPRDirect |
| N8 | https://docs.hexagonppm.com/r/en-US/HxGN-SDx-Help/1084276 ; /1217091 ; https://docs.hexagonppm.com/r/en-US/3D-Project-As-Built-Installation-and-Setup-for-HxGN-SDx/1089344 ; https://docs.hexagonppm.com/r/en-US/SmartPlant-Foundation-Help/816940 | Web viewing of Smart 3D models in HxGN SDx |
| N9 | https://docs.hexagonppm.com/r/en-US/CloudWorx-for-Intergraph-Smart-3D-Help/Version-13.1/1303535 ; /Version-13/542314 ; https://bynder.hexagon.com/m/70417c7d29e31b2a/original/Hexagon_PPM_Cloudworx_for_Smart_3D_Product_sheet_2019.pdf | CloudWorx for Smart 3D (point clouds) |
| R1 | https://aliresources.hexagon.com/bim/5-benefits-of-upgrading-to-smart-3d-version-14 ; …/design-visualization/5-benefits-… ; https://www.octave.com/learn/resources/blogs/5-benefits-upgrading-forte-3d-version-14 | v14 benefits (Hexagon + Octave blog) |
| R2 | https://www.geoconnexion.com/news/hexagon-announces-the-release-of-intergraph-smart-3d-version-14-with-new-interface-digital-twin-integration-and-expanded-api-capabilities ; designsolutionsmag.co.uk same title | v14 release press (Sept 2024) |
| R3 | https://aliresources.hexagon.com/bim/smart-3d-version-14-update-4-delivers | v14 Update 4 blog |
| R4 | https://aliresources.hexagon.com/bim/4-benefits-of-leveraging-smart-3d-version-14-update-3 | v14 Update 3 blog |
| R5 | https://compatibilitymatrix.hexagonppm.com/Reports/Version/48/1156 | Compatibility matrix (Update 4 = 14.00.04.0311, Aug 2025; Update 5 Citrix change) |
| R6 | https://www.geoconnexion.com/news/hexagon-unveils-new-releases-of-its-intergraph-smart-3d-cadworx-and-caesar-ii-software-for-better-safer-and-more-sustainable-industrial-facilities | 13.1 press (Oct 2022) |
| R7 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Integration-Project-As-Built-with-HxGN-SDx/13/1214373 ; …/13.1/1244706 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Piping/13.1/1244872 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Structure/13.1/1244931 | v13/13.1 What's New pages |
| R8 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-and-Smart-3D-Admin-Web-API-Installation-and-Configuration/Version-13/1244387 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Admin-Web-API-Programmers-Reference/14/1124157 , /1124764 , /1124182 , /1124207 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Web-API-Programmers-Reference/Version-2018-12.0/1005909 | Smart 3D Web API / Admin Web API |
| R9 | https://docs.hexagonppm.com/r/ad8X98bVencjU9cMk7Qv3Q/0fOx_Kvzpwc0y0CqTJIfgA ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Reports/13/1270968 ; https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Upgrade-Guide/13.1/1259528 ; https://www.scribd.com/document/518564169/03-SP3DNetAPI-LAB-Writing-Commands | .NET API, custom commands, symbols, naming rules |
| R10 | https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3Dx-Help/13.1/659132 ; /13/1238703 ; /13/952867 | Smart 3Dx UI |
| R11 | https://www.globenewswire.com/news-release/2026/03/02/3247434/0/en/Octave-Launches-New-Brand-Built-Around-Unleashing-Intelligence-at-Scale.html ; https://itbrief.com.au/story/octave-rebrands-as-it-prepares-spin-off-from-hexagon ; https://www.verdantix.com/client-portal/blog/octave-launches-with-a-unified-saas-offering-for-industrial-data--design-and-operations | Octave brand launch (2 Mar 2026) |
| R12 | https://www.octave.com/products/schematics-3d-modeling/forte/3d ; https://www.octave.com/learn/resources/brochures/octave-forte-3d | Octave Forte 3D product page |
| R13 | https://hexagon.com/products/intergraph-smart-3d ; https://bynder.hexagon.com/m/57e98e9ce6cf9cc4/original/Hexagon_PPM_Intergraph_Smart_3D_Product_Sheet_US_2018.pdf ; https://appsource.microsoft.com/en-us/product/web-apps/hexagonppm.s3d_smart_cloud ; https://hexagon.com/products/intergraph-smart-cloud | Product page / product sheet / Smart Cloud |
| R14 | https://hexagon.com/company/newsroom/press-releases/2024/hexagon-launches-hxgn-alix | HxGN Alix (AI) |
| R15 | https://bynder.hexagon.com/m/227658f40e3cb730/original/Hexagon_PPM_Litwin_Case_Study_A4_2019.pdf ; https://www.digitalrefining.com/news/1001632/intergraph-smartplant-enterprise-selected-for-ichthys-lng-project | Case studies |

---------------------------------------------------------------------------------------------------------------------

## 1. Drawings and Reports task

### 1.1 Architecture: components, Management Console, Drawing Console
- Deliverables are organized as **folders + components** in the Drawings and Reports task "Management Console"; each
  component type generates a family of documents. The same tree is reachable from any 3D task via **Tools > Drawing Console**
  (D5, D17). **A**
- Component types seen in docs: **Volume Drawings** ("uses a template to create drawings"; GA/construction drawings of areas;
  needs border templates), **Orthographic Drawings by Query**, **Composed Drawings** (orthographic drawings created in a 3D
  task such as Common), **Isogen Isometric Drawing by Query**, **3D Model Data** (SmartPlant Review / SAT output, publishable),
  **Snapshot** drawings, **Drawings by Rule** packages, **Reports**, plus spreadsheet reports (D3, D4, D5, D10). **A** (list
  assembled from several snippets; no single complete list read).
- **Drawings by Query** = two-part set-up: the component holds the **"what"** (view style/filter), a **Query Manager** holds
  the **"where"** (a *normal*, not asking, filter); right-click > **Run Query** creates one drawing per returned object under the
  Drawings by Query Manager folder (D1, D13, D16). **A**
- Any Space Management **volume** can drive by-query drawings: create a "what" filter for volume objects with
  **Tools > Select by Filter** in a 3D task, then pick it in the component (D1). **B**
- **Navigator rules** decide which elements fall inside each drawing view; with no navigator rule the view collects
  everything in the 3D object range (D16). **B**

### 1.2 View styles and rules (rule-based labels / dimensions / graphics)
- View styles are defined with **Tools > Define View Style** in Drawings and Reports (D1, D15). A view style is a list of
  **tests and actions**: one test must be a **filter**; actions are **rules** — **graphic rule**, **label rule**,
  **dimension rule** per filter row (D6, D7, D15). **A**
- **Graphic rules** = representation of model graphics (e.g. graphic modules like `ReplaceSlopedPipeOnHgr.dll`,
  `EnumerateHgrSupGraphicChildren.dll`; some apply only to Drawings-by-Query output) (D15, D16). **B**
- **Dimension rules** = placement + appearance of automatic dimensions; view style decides whether dimensions are placed;
  units come from a separate **dimension template XML**; rule files under
  `SharedContent\Drawings\Catalog\Rules\DimensionRules`, label rules in a parallel `LabelRules` folder (D15). **B**
- **Label rules** = automatic label placement; each label rule places one or more labels, each using a **label template**.
  Formerly edited as XML; newer releases provide a **Label Rule Manager** GUI (D14, D15). **B**
- Labels themselves are defined in the **Catalog task: Tools > Define Label** → *New COM Label* or *New SQL Label*; the
  **Label Editor** lets you edit the SQL, **Execute Query** and **Show Results**; COM/VB-query labels are read-only;
  **Unit of Measure** formatting rule dialog. Files in `SharedContent\Labels\<type>`: `.rfm` (format), `.rfp` (format
  params), `.rqe` (report query), `.rtp` (label template) (D14). **B**
- Delivered view styles named in docs: **Structural Framing Plan** ("plan views that focus on Structural Framing objects";
  filters for columns, beams, braces, grid lines, stairs, equipment), **Piping Plan** (piping parts, equipment, columns,
  nozzles), **SM_Piping_Plan** (piping + background model), **Equipment Plan** (equipment, grid lines, trenches, stairs,
  nozzles), **HngSup - Side / HngSup - End (+Style2)** for supports (D6–D9, D16). **A**
- Marine-mode delivered drawings-by-rule packages exist (e.g. "Pipe Supports (Generic)": end, side, isometric and detail
  views of one pipe support on a single sheet) (D10). **B**
- Further dimension/label rule customization is in the **Programmer's Guide → "Extending the Capabilities of the
  Software"** (custom .NET rules) (D15). **B**

### 1.3 Composed drawings, key plans, sections/details
- Composed drawing: new sheet from a Composed Drawings component; the chosen **layout template** is "stretched" to the
  **border template** drawing area and opened in the **SmartSketch Drawing Editor** (D17). **B**
- **Place Key Plan** (SmartSketch Drawing Editor) places a key plan on a volume drawing template; key plans depend on
  **Space Management volumes** (D4, D17). **A**
- One cutting-plane / detail-envelope command creates **section views** and **detail views**; details come from a main or
  another detail view, sections from main/detail/section views; detail views can rotate in 2D but keep main-view
  orientation (D17). **B**
- **Update View** in the editor refreshes drawing, report, key plan and section/detail views; **unmanaged** drawing views
  do not move/resize on update (D17). **B**
- Reports can be **embedded** in drawing views on volume/snapshot drawings (e.g. support drawings list supported routes and
  supporting structure) (D4, D16). **B**
- v13: **Switch Border** command (folder or component level; volume and by-query drawings); 13.1: **Switch Border for
  Packages** dialog for batch-scheduled packages; drawing messages previously only in `Drawings.log` (D19). **B**

### 1.4 Update when the model changes
- **Refresh** (folder/component) marks which documents are **out-of-date** (optional before update) (D11). **B**
- **Update Now** (right-click) updates locally, or — if a **Batch Server** is configured — opens the **Drawings Batch**
  dialog; **Batch > Update Document(s)** shows a **Schedule Wizard** (now or at a date/time) and runs on the **Drawing
  Batch Server** (Batch Manager + Batch Server processes must be running); **Batch Local Update**; the Drawings Batch
  dialog's Update action can force-update regardless of status/model/view-style/graphic-rule changes (D11). **A**
- **Conditional drawing update** exists (update only when needed) (D2). **B** (title only)
- Failure behaviour: update stops, document goes to **error status**, previous drawing state is **preserved**; errors are
  logged only when using Update Now in Drawing Console / D&R task, not the view-level Update (D1/search snippet). **B**
- v14: drawings generated on a **batch queue** while the user keeps working; **64-bit** drawing-update processes (R1, R3). **B**

### 1.5 Isometrics (ISOGEN)
- **Isogen Isometric Drawing by Query** component + Query Manager → Run Query creates the isometric piping assembly
  drawings (D13). **A**
- Style options edited via right-click > **Edit Options** on component/package; options saved to a **drawing style
  file**; option groups depend on style type (**pipeline, HVAC, cable tray**); drawing template = company backing sheet
  with MTO, weld report, project data (D13). **B**
- Revision clouds: activated when **pipeline revision == component revision**; **Enclosure Style** cloud or polygon
  (polygon optionally filled); release note: **multiple revision clouds** per iso (D13). **B**
- Spool control options, e.g. `Smart 3D.Content.General.Honor Spool At Branch` (D13). **B** — no dedicated "Spool
  Drawings" component found (gap; Isogen itself produces spool sheets — **C**).
- 13.1: **four new as-built iso styles** (demolition, pipeline, WBS…) (R7/D13 What's New). **B**
- Revisions: **Revise** command on drawings/reports/3D Model Data; on an SPF-registered model it reserves a revision
  number in the document Revision properties; revising and publishing are separate (D18). **B**

### 1.6 H&S drawings
- Delivered: "Hangers and Supports End View", "Side View", "for Supported Route", "for Supporting Structure" drawing
  reports; view styles **HngSup - Side / End** (filter "Hangers and Supports Supporting Objects" + graphic rule) (D16). **A**

### 1.7 Reports
- Default output **Excel** (some delivered templates still `.xls`); **catalog report templates** vs **personal report
  templates**; **Design Layout** (Formatting tab) opens the layout in Excel; max **65,536 rows** (D12). **B**
- Delivered examples: **SPMAT Pipe MTO (SPMaterialMTO)** (feed to Smart Materials), **Equipment Piping Trim** (equipment,
  nozzle, nozzle NPD, pipe run), catalog engineering-check reports (Piping Commodity Material Control Data, Instrument
  Class Data, valve part data, Linear Valves), H&S reports, **Diagnostic Interference Checking with System Names** (D12,
  I5). **B**. Exact titles "Line List / Valve List / Nozzle Schedule" not confirmed (gap; line list usually lives in
  Smart P&ID/SPF — **C**).
- **Update a report** command; reports also embeddable in drawings (D11, D4). **B**

---------------------------------------------------------------------------------------------------------------------

## 2. Interference checking

- Two modes: **Database Detect** (server-based "Interference Checking service", runs on the model database) and **Local
  Detect** (interactive, current session on the client, checks objects as you create/edit them, not existing objects)
  (I1, I2). **A**
- Database Detect set-up: Project Management tree shows **Interference Server** under the model node → Properties →
  **Database Detect** tab → **Start** / **Stop**; on start it checks all not-yet-checked existing objects and then every
  new/modified object continuously; **Status** tab shows progress for existing vs new/changed parts (I2, I4). **A**
- Changing Database Detect options prompts to **re-check the whole model while preserving existing approved
  interferences** (I2). **B**
- Options also include external-reference checking and **point-cloud** options (with CloudWorx; server clashes between
  point clouds and Smart 3D objects) (I4, N9). **B**
- **Aspects**: objects have multiple geometries — physical, **insulation, maintenance, operational** spaces etc.; per
  aspect you set **Required / Optional / Not checked**; Required-vs-Required = hard; Optional-vs-Optional = soft
  (e.g. maintenance envelopes overlapping, "soft/soft"); a **clearance rule** (distance) attaches to the Required type
  (I1, I3). **A**
- Result **types/severity**: **Severe, Clearance, Optional**; only one interference record per object pair, at the
  highest severity (I1, I3). **A**
- Markers: Local Detect uses a **cube** marker; colors red=severe, green=clearance, yellow=optional; change via
  **Format > Surface Style Rules** (I2). **B**
- Review: **Interference List** dialog; **Interference Properties** dialog with **Other Aspects** list; **Required Action**
  values from the Catalog select list **"Interference Required Action" / "IFC Required Action"** — delivered values
  **Undefined, Edit, None** (None = reviewed, can be safely ignored ≈ approved); **Required Action cannot be edited for
  local interferences**; Interference Checking Settings **Display** tab filters by type + required action to hide accepted
  clashes (I2). **A**
- Command: **Tools > Check Interference** (ribbon) (I2). **B**
- v14 Update 3: interference list shows update notes/remarks for defective parts after IFC service restart; Smart 3Dx
  search across interference records (R4). **B**
- v14: Integration Service shares **clashes**, notes and control points with HxGN SDx2 (R1). **B**

---------------------------------------------------------------------------------------------------------------------

## 3. Project and model management

### 3.1 Databases and Project Management task
- **Seven linked databases**: site, site schema, catalog, catalog schema, model, reports, reports schema (site + site
  schema first; site schema holds metadata for backup/maintenance; reports DB = queries/views over the others) (P5). **B**
- **Backup** command: one folder with the selected model + its site and catalog DBs (reports DBs excluded → regenerate
  after restore elsewhere). **Restore Wizard** (Tools > Restore): restore site/site schema first (Database Wizard); options
  to replace a production model DB keeping catalog, or restore as a separate copy (clears SDx registration) (P5). **B**
- **Paste and Restore**: partial restore of plant objects from a backup keeping identity, name, location, relationships;
  needs write access to both versions; not for Approved objects; not for marine/material-handling objects (P4). **B**
- v13: **Data Recovery from SDx** command after restoring a model to an older backup (R7). **B**

### 3.2 Permissions and status
- **Permission groups** (in Project Management); Windows users/groups get an access level per group; access also at model
  and catalog root (P1). **A**
- Access levels: **Read, Write, Full Control** (Smart 3Dx 13.1 help); older help four levels (**Read, Write, Modify,
  Full**). Write = create/change/delete; Full Control = everything (P1). **A** (version-dependent naming)
- Changing an object's permission group needs Write on both groups; software blocks leaving a group with no Write/Full user
  (P1). **B**
- **Approval status** property: **Working** (initial; only state where edit/delete allowed) → **In Review** (read-only) →
  **Rejected** / **Approved** (cannot be deleted or updated). Write users move Working↔In Review and Rejected→Working;
  only Full/approval permission sets or clears **Approved** (P1, P2). **A**

### 3.3 Claims, as-built, data reuse
- **As-Built projects** in operations mode: **Claim** gives the active project exclusive rights to objects; **Release
  Claim** returns them to the as-built model. Claim **cannot be undone** and clears Undo history (P3, P7). **A**
- **Model Data Reuse (MDR)**: bulk copy of large 3D data sets "in a robust, scalable, and intelligent way", no per-object
  interaction; across models only with same DBMS and same software version (catalogs may differ) (P4). **B**
- v13: copy Smart Interop Object (SIO) equipment / member parts into native Smart 3D objects (**Copy SIO Member to Smart 3D**)
  (R7). **B**

### 3.4 Global Workshare (GWC)
- Host + satellites; real-time replication of the entire model DB to every satellite (Oracle and SQL Server editions),
  plus a **Duplication Synchronization Service**; **Duplicate Model for Workshare** only at Host; **Consolidate Model**
  merges satellites back; satellites can be added without consolidating; "disconnected workshares" supported (P2). **A**
- Permission groups are managed at the Host; ownership of a group can be transferred between locations; only one location
  has read/write on an object at a time (P2). **A**
- Host-only operations: bulkload, Database Integrity (results replicate) (P8). **B** (old guide)
- Scale: tested with **11 GWC sites** on SQL Server 64-bit; Oracle "a few more"; hub-and-spoke push (P8, ~2014). **B**

### 3.5 Integrity, To Do List, Undo
- **To Do List** (View > To Do List, **Ctrl+T**) lists objects with inconsistent data / out-of-date relationships; entries
  vanish when fixed (P6). **B**
- **Database > Integrity** → report → **Database > Clean Database** (actions "To Be Removed" / "To Be Repaired") (P6). **A**
- **Undo**: reverses model-database transactions (not view changes); private undo list per session, deleted at session
  close; number of remembered transactions capped in **Tools > Options > General**; "Make Undo available" can disable it
  (P7). **B**
- Versioning: no object-level version history found; versioning is via **document revisions** (Revise), backups and
  SPF/SDx publish history (C).

---------------------------------------------------------------------------------------------------------------------

## 4. Integration

- **SPF / HxGN SDx**: register model (**SmartPlant Registration Wizard**) in Project Management; then SmartPlant menu
  **Publish**, **Retrieve**, **Find Documents to Publish**, **Update and Publish**; publish **3D Model Data first**, then
  ortho / iso drawings (navigation between viewables and model data); **Publish Type** default **Changes Only** vs **All**;
  very large models split by filters into a **Composite Model** in SPF (N2). **A**
- **P&ID correlation**: Retrieve P&ID / electrical / dimensional datasheets / PBS documents; **Correlate with Design
  Basis** creates a relation between a 3D object and its P&ID object; **Compare Design Basis** dialog highlights mismatched
  properties (coloured background), **Topology** tab for connectivity differences, **Update** pulls design-basis values into
  the model (N1). **A**
- **Smart Electrical / Instrumentation**: SI cables imported into Smart Electrical, then published to Smart 3D with side 1
  / side 2 relations (needed for cable routing); reference cables must match the Smart 3D catalog; routing-status and
  segregation select lists aligned; Smart 3D **Retrieve** cable schedules; changes made upstream then cables reprocessed
  (N3). **B**
- **Smart Materials**: SPMAT Pipe MTO report / Open MTO Interface ASCII keyword file; catalog export builds Company Ident
  Codes as part numbers; ident matching by part number (bolts/gaskets by spec + commodity code + size) (N4, D12). **B**
- **CAESAR II**: Smart 3D → PCF → CAESAR II "Smart 3D PCF" interface (mapping files: materials, supports, component-to-SIF,
  units); return path via Smart Interop Publisher (.vue/.zvf as reference 3D), vendor case claims "bi-directional" (N5). **B**
- **Structural analysis** (CIS/2, STAAD, GTSTRUDL): not found in this pass (gap).
- **Smart Review**: 3D Model Data component → **Save as SmartPlant Review** (.vue + .xml) or **SPRDirect** (VUE + MDB2
  labels); no evidence of markups flowing back into Smart 3D (N7). **B**
- **Web viewing**: HxGN SDx Graphic View Control (VDS server) views Smart 3D .zvf (WebGL `.binz` rendition), measure, fly
  mode, snapshots/markup; limit guidance <1 GB, >1.5 GB will not load (N8). **B**
- **Smart Construction**: data published to SPF/SDx viewed in Smart Construction, where CWA → CWP → IWP are created and
  components/drawings dragged into IWPs; OnSite mobile app (N6). **B**
- **Point clouds (CloudWorx for Smart 3D)**: point-cloud snapping (Ctrl+Shift+click) in any 3D-point command, point cloud
  vs model interference (threshold; also server/Database Detect), Clash Manager re-verify, model catalog piping from
  clouds (N9). **A**

---------------------------------------------------------------------------------------------------------------------

## 5. Releases, extensibility, AI

- **13.1** (Oct 2022): new UI (**Smart 3Dx**), brownfield modelling, data-integrity tools for legacy data, piping
  (**Reconnect** command), structure, space management, electrical improvements; OCX export for class societies (R6, R7). **A**
- **Smart 3Dx**: different UI with command map; **Command Search Ctrl+Q**; customizable ribbon (import/export UI XML);
  supports only .NET commands written to the Smart 3Dx API (R10). **B**
- **v14** (Sept 2024): dual UI (classic + new 64-bit UI), **Plant API + Admin API** web APIs, Integration Service sharing
  notes/control points/clashes with **HxGN SDx2**, **VB6 retired**, custom commands in the new UI, editable Smart Interop
  Objects, PDS/PDMS data synced with SDx2, deployment as SaaS / public cloud / on-premises, upgrade from 2018+ only
  (R1, R2). **A**
- **v14 Update 3** (May 2025): frequent-update strategy; interference list improvements; equipment data export (R4). **B**
- **v14 Update 4** (Aug 2025, build 14.00.04.0311): deliverables focus (create/format/import/export; transmit volume,
  composed, ortho, iso drawings and reports to SDx2); unconstrained slabs move/rotate/convert to member systems; cable
  markers on raceways; multi-select (R3, R5). **A**
- **v14 Update 5** (Nov 2025): Citrix certification change only seen (R5). **B**
- **Web API**: OData REST, `https://Host/s3d/v1/Sites('…')/Plants('…')/…` read API (classes per Business Object
  Classification, `WebAPIClassMapping.xls`); **Admin Web API** `s3dadmin/v1` (CreatePlant POST, PATCH plant); one Smart 3D
  Service instance per model (R8). **A**
- **.NET API**: "Programming Resources" toolset; command types **menu handler, modal, graphic, step** (subclass base
  command classes; VB.NET Class Library overriding `OnStart`); **.NET 3D API symbols**; custom **naming rules**; custom
  label/dimension rules (R9, D15). **B**. Python scripting: not found (gap).
- **AI**: none in Smart 3D found; Hexagon's generative assistant **HxGN Alix** (Nov 2024) targets EcoSys/EAM (R14). **B**
- **Octave**: brand launched **2 Mar 2026** for the planned Hexagon spin-off (ALI + SIG divisions + Bricsys, ETQ,
  Projectmates) (R11, A). Octave product page: "Octave Forte 3D (formerly Intergraph Smart 3D)", sibling **Forte 3DWorx**
  (formerly CADWorx; DWG file-based); Forte 3D positioned for JVs, global deployment, permission security (R12). **B**

## 6. Scale

- "Over **16,000 users**" across industries (Hexagon page snippet) (R13). **B**
- GWC tested with **11 sites** (P8). **B**
- Vendor claims: **25–35 %** initial productivity gain; "75 % time reduction when modelling" (R13). **B**
- Concurrent-user and object-count figures: **not found** (gap).
