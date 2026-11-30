# Piping into Hexagon Smart 3D via PCF (and related import routes)

Research date: 2026-11-30. Method note: docs.hexagonppm.com, bynder.hexagon.com, sites.google.com, help.autodesk.com,
support.ptc.com, docs.cadmatic.com and communities.bentley.com could NOT be fetched from this session (DNS blocked by the
sandbox network policy). Facts from those hosts come from search-engine result snippets/summaries of the cited page, not from
reading the page in full; treat them as "documented, snippet-level" and re-verify against the page before relying on exact wording.
Open-source code on raw.githubusercontent.com WAS read directly. "Inferred" = my reasoning, not a source statement.

## 1. Does Smart 3D import PCF natively? Product/licence/version, and alternatives

### Takeaway

I found NO public evidence that Smart 3D (any version through v14 Update 4) has a native command that imports an ISOGEN PCF
(Piping Component File) as intelligent pipe runs. Every public source shows Smart 3D as a PCF _producer_ (to Isogen/Smart
Isometrics, CAESAR II, Plant 3D). The documented intelligent piping import into Smart 3D is the licensed **PDMS-to-Smart 3D
importer** (Excel mapping workbooks, catalog-mapped), and the generic third-party route is **Smart Interop Publisher**, which
translates models for _display_ (reference 3D), not as editable pipe runs. A PCF-to-Smart-3D path therefore requires a custom
or third-party converter (e.g. via the Smart 3D .NET API) — that conclusion is inferred.

### Cited Findings

- Smart 3D "exports the piping geometry, components, and attributes in PCF format" for isometric generation through Isogen; it does not generate isos internally — [projectmaterials blog](https://blog.projectmaterials.com/epc-projects/software/smart-3d-sp3d/)
- Smart 3D → CAESAR II interface is PCF-based (PCFs exported from Smart 3D, imported into CAESAR II) — [Engineering Trainer course](https://www.engineeringtrainer.com/course/smart-3d-caesar-ii-interface-optimizing-your-caesar-ii-model-building-through-pcfs); Hexagon's PCF _import_ tooling (Import PCF, Advanced PCF Import "APCF", PCF Mapping) lives in CAESAR II — [Hexagon ALI webinar](https://aliresources.hexagon.com/engineering-analysis/efficient-piping-data-transfer-using-the-pcf-interface)
- Autodesk: "There is not a native format that can be used to intelligently import AutoCAD Plant 3D to SP3D"; PCF is suggested only as an intermediate neutral format requiring "a high degree of rework" if spec classes do not match — [Autodesk support article](https://www.autodesk.com/support/technical/article/caas/sfdcarticles/sfdcarticles/AutoCAD-Plant-3D-conversion-to-Integraph-Smartplant-3D.html); [Autodesk forum](https://forums.autodesk.com/t5/autocad-plant-3d-forum/autodesk-plant-3d-conversion-to-integraph-smartplant-3d/td-p/7285492)
- The reverse route (SP3D PCF → Plant 3D via PLANTPCFTOPIPE) works once the SP3D spec is rebuilt in the Plant 3D Spec Editor; supports are not transferred from PCF; only PCF files with identical units can be read into a project with identical units — [Autodesk forum "Has anyone exported SP3D to Plant 3D?"](https://forums.autodesk.com/t5/autocad-plant-3d-forum/has-anyone-exported-sp3d-to-plant-3d/td-p/11337634)
- Smart Interop Publisher (INTP / SPIOP) "provides a solution to handle various 3D model and data formats (graphics and object properties) for display and use in Intergraph Smart Review, Intergraph Smart 3D, SmartPlant Foundation" — [Hexagon product page](https://hexagon.com/products/intergraph-smart-interop-publisher); older guide: "translate 3D model data from Intergraph and third-party sources for display in Intergraph Smart 3D" — [SPIOP Install Guide 2015 R1](https://smartsupport1.intergraph.com/documentation/SmartPlant%20Interop%20Publisher/Version%202015%20R1/InteropPublisherInstallGuide.pdf)
- INTP source formats (snippet-level): PDMS ≤12.1 / E3D 2.1 `.rvm` (binary only) + `.att`/`.datal`; AutoCAD `.dwg`/`.dxf` (proxy-object rules); MicroStation `.dgn` (not V7); CADWorx `.vue` — PCF is not listed in any snippet — [INTP supported source formats v17](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-Interop-Publisher-Installation-and-Setup/Version-17/589059)
- PDMS → Smart 3D import (snippet-level): Excel mapping workbooks map PDMS BRANCH attributes to Smart 3D pipe run properties; a PipeRunSpecMap step is required before importing piping; the Piping import command builds pipe runs, the route network and branching, then places components; anything not in the mapping file is skipped; PDMS Branch → Smart 3D pipe run, PDMS Pipe → pipeline system; `PDMSImportTranslator.ini` default skips a part missing from the catalog/unmapped, option=1 imports it as a generic piping component; requires a "PDMS to Smart 3D Importer" licence key — [Smart 3D PDMS Design and Data Exchange 2016](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-PDMS-Design-and-Data-Exchange/Version-2016-11.0/850378); [PDMS design data import list](https://docs.hexagonppm.com/reader/dU_7rpzh6B3djGhX3irpxQ/_ZKA5vzvmJf0~R0tmjicdA)
- Smart 3D v14 is the current major line (new 64-bit UI, expanded API); v14 Update 4 piping changes (tee→elbow replacement) are unrelated to PCF — [Geoconnexion v14 release](https://www.geoconnexion.com/news/hexagon-announces-the-release-of-intergraph-smart-3d-version-14-with-new-interface-digital-twin-integration-and-expanded-api-capabilities); [v14 Update 4](https://aliresources.hexagon.com/design-visualization/smart-3d-version-14-update-4-delivers)
- Smap3D notes that customised PCF files "often no longer fully comply with the Hexagon PCF standard" — [Smap3D 2026 what's new](https://www.smap3d.com/hubfs/03_smap3d/01_website/07_service/05_infos-downloads/02_info-material/2026/smap3d_202512_en_WhatsNews_Plant-Design-2026-Solid-Edge.pdf)
- Other products that DO import PCF (useful as behaviour references): Plant 3D PCF to Pipe — [Autodesk](https://help.autodesk.com/cloudhelp/2026/ENU/Plant3D-UserGuide/files/GUID-2FE44F87-E696-4C21-B722-F1075166DA7B.htm); CADMATIC Import PCF — [CADMATIC](https://docs.cadmatic.com/plant/Content/Plant%20Modeller/Model/import_pcf.htm); AutoPIPE PCF → `.ntl` — [Bentley AutoPIPE 2026](<https://docs.bentley.com/LiveContent/web/AutoPIPE-v2026/Help/en/Topics/Ribbon/file/Importing_a_Smart_Plant_(PCF)_File.html>); PASS/START — [passuite](https://passuite.com/kbase/doc/start/WebHelp_en/pcf.htm)

### Inferences

- The realistic intelligent routes into Smart 3D are (a) emulate the PDMS importer's inputs (not practical: needs PDMS/E3D data model), (b) a custom Smart 3D API / partner converter that reads PCF and calls routing + spec-driven component placement, or (c) Interop Publisher reference graphics (non-editable) from DWG/DGN/RVM. Any intelligent route will be **spec-driven**: Smart 3D re-selects parts from its own piping specs by spec name + NPS + short code, so the PCF must carry a spec name that exists (or maps) and enough type/end information to pick a short code.
- Because PDMS import skips/genericises unmapped parts, a PCF converter in the same family would likely behave similarly — so pre-export validation should guarantee every component has a mappable (spec, type/SKEY, bore) triplet.

### Gaps

- Could not confirm or rule out a Hexagon-delivered PCF importer in v13/v14 (Hexagon docs unreachable; no snippet mentions one). Verify by searching docs.hexagonppm.com for "Import PCF" / "Piping Component File" in the Smart 3D Piping v14 guide.
- No named third-party PCF→Smart 3D converter found publicly.
- Licence for any PCF import other than PDMS importer: unknown.

## 2. Exact PCF format requirements (ISOGEN/Alias PCF)

### Takeaway

PCF is line-oriented text: unindented header and component keywords; indented (4-space) sub-records. Header carries
ISOGEN-FILES and UNITS-\* lines, then PIPELINE-REFERENCE with pipeline attributes (PIPING-SPEC etc.), then component blocks,
then an optional MATERIALS section keyed by MATERIAL-IDENTIFIER / ITEM-CODE. SKEYs are mostly 4 characters: 2-char type + 2-char
end condition (BW, SW, SC, FL, CP, PL). The authoritative documents are Hexagon's "PCF Format Guide/Reference" and the
"Isogen Symbol Key (SKEY) Definitions Reference", neither fetchable here.

### Cited Findings

- Header keywords recognised by open-source parsers: `ISOGEN-FILES, UNITS-BORE, UNITS-CO-ORDS, UNITS-WEIGHT, UNITS-BOLT-DIA, UNITS-BOLT-LENGTH, UNITS-WEIGHT-LENGTH, PIPELINE-REFERENCE, PROJECT-IDENTIFIER, AREA, DATE-DMY, REVISION, PIPING-SPEC, MESSAGE-SQUARE, MESSAGE-CIRCLE, MESSAGE-TRIANGLE, MESSAGE-ROUND, COORDINATE-SYSTEM, ISO-TITLE, START-CO-ORDS, SPLIT-POINT` — [deccanai-org/cad-extraction pcfparse.py (s3d module)](https://github.com/deccanai-org/cad-extraction/blob/main/src/zen2/s3d/src/pcfparse.py)
- Same parser's component sub-records: `END-POINT x y z bore`, `CENTRE-POINT x y z`, `BRANCH1-POINT`/`BRANCHn-POINT x y z bore`, `CO-ORDS x y z [bore]` (supports/point items), `SKEY`, `ITEM-CODE`, `UCI`; a `MATERIALS` line ends the component section — [pcfparse.py](https://github.com/deccanai-org/cad-extraction/blob/main/src/zen2/s3d/src/pcfparse.py)
- Revit PCF importer keyword dictionary: header `ISOGEN-FILES UNITS-BORE UNITS-CO-ORDS UNITS-WEIGHT UNITS-BOLT-DIA UNITS-BOLT-LENGTH UNITS-WEIGHT-LENGTH PIPELINE-REFERENCE`; components `PIPE ELBOW TEE CAP FLANGE FLANGE-BLIND REDUCER-CONCENTRIC OLET VALVE`; sub-records `END-POINT CENTRE-POINT BRANCH1-POINT ANGLE MATERIAL-IDENTIFIER DESCRIPTION UCI UNIQUE-COMPONENT-IDENTIFIER SKEY` — [Revit-PCF-Importer PCF_Dictionary.cs](https://github.com/shtirlitsDva/Revit-PCF-Importer/blob/master/Revit-PCF-Importer/PCF_Dictionary.cs)
- Revit PCF exporter preamble order: `ISOGEN-FILES ISOGEN.FLS`, `UNITS-BORE`, `UNITS-CO-ORDS`, `UNITS-WEIGHT`, `UNITS-BOLT-DIA MM`, `UNITS-BOLT-LENGTH MM`, `UNITS-WEIGHT-LENGTH`; MATERIALS section = `MATERIALS` then per group `MATERIAL-IDENTIFIER <n>` + `    DESCRIPTION <text>`; for Plant 3D PCF import it writes per-component `    ITEM-CODE <key>-<code>` + `    ITEM-DESCRIPTION <text>` ("a half-written ITEM-CODE would be worse") — [Revit-PCF-Exporter Composers.cs](https://github.com/shtirlitsDva/Revit-PCF-Exporter/blob/master/revit-pcf-exporter-shared/Writer/Composers.cs)
- Real AutoPLANT-produced PCF header (inch project): `ISOGEN-FILES isogen.fls / UNITS-BORE INCH / UNITS-CO-ORDS INCH / UNITS-BOLT-DIA INCH / UNITS-BOLT-LENGTH INCH / UNITS-WEIGHT LBS / PIPELINE-REFERENCE … / PIPING-SPEC C1 / AREA … / ATTRIBUTE20..ATTRIBUTE99 …`, then `WELD / SKEY WW / UNIQUE-COMPONENT-IDENTIFIER …` — [bobydo/file_analyze sample PCF](https://github.com/bobydo/file_analyze/blob/main/orig/31047/Estimate/ISO-PY3-20470161.PCF)
- END-POINT identifies end points, CENTRE-POINT the centre point; BRANCH1-POINT/BRANCH2-POINT/CENTRE-POINT are component-specific and not applicable to pipe; examples use mm coordinates with inch bore; SKEY record e.g. `SKEY VGBW` — [PTC Creo PCF identifiers](https://support.ptc.com/help/creo/creo_pma/usascii/piping/piping/Creating_Pipe_Component_Information__Spec-Driven.html)
- Elbow block = 2 END-POINT + CENTRE-POINT + ANGLE + SKEY (ELBW); tee adds BRANCH1-POINT (TEBW); UNITS-CO-ORDS also governs BEND-RADIUS units on import — [Bentley AutoPIPE wiki](https://communities.bentley.com/products/pipe_stress_analysis/w/pipe_stress_analysis__wiki/48531/22-what-units-are-used-for-bend-radius-when-importing-a-pcf-file-into-autopipe)
- UNITS-BORE and UNITS-CO-ORDS are independent header options, each INCH or MM — [CAEPIPE manual header](https://www.sstusa.com/docs/users_manual/basic_header_information.htm)
- COMPONENT-ATTRIBUTE1..n carry supplementary data; CAESAR II reads COMPONENT-ATTRIBUTE3 as material (default if unrecognised); CAEPIPE transfers material via ITEM-CODE — [CAEPIPE component identifiers](https://www.sstusa.com/docs/users_manual/component_identifiers.htm); [CAESAR II PCF Material Mapping](https://docs.hexagonppm.com/r/en-US/CAESAR-II-Users-Guide/Version-12/403491)
- SKEY structure: mostly 4 chars, first 2 = component type, last 2 = end condition (e.g. VGFL = globe valve, flanged); end codes BW butt-weld, SW socket-weld, SC screwed, FL flanged, CP compression, PL plain; also BS/SB ball-and-socket, GF gland; some keys shorter (PL) or alphanumeric (01HG); UNIV carries no end info — [AVEVA ISODRAFT Symbol Keys](https://docs.aveva.com/bundle/e3d-design/page/989058.html); [AVEVA ISODRAFT UG 2.1](https://help.aveva.com/AVEVA_Everything3D/2.1/ISOUG/ISOUG4.04.4.html); authoritative list: [Hexagon Isogen SKEY Definitions Reference 2016](https://docs.hexagonppm.com/r/en-US/Isogen-Symbol-Key-SKEY-Definitions-Reference/Version-2016-14.0-UPDATED/464229)
- Weld SKEYs: WW shop weld (seen in sample above); the llull writer already uses WW/WS/WF for shop/site/field-fit — [sample PCF](https://github.com/bobydo/file_analyze/blob/main/orig/31047/Estimate/ISO-PY3-20470161.PCF); local `packages/domain-aec/src/plant/fabrication/pcf/pcfWrite.ts`
- Plant 3D PCF import maps the PCF spec name to a project spec; unmapped → placeholder spec; unrecognised parts → centrelines; log file must be reviewed even on success — [Autodesk Plant 3D 2016](https://help.autodesk.com/cloudhelp/2016/ENU/Plant3D-Subscription/files/GUID-33E6B379-570D-4F0F-BB97-4293910D1FC7.htm); [PCF to Pipe Settings](https://help.autodesk.com/cloudhelp/2016/ENU/Plant3D-Subscription/files/GUID-D82942A4-F194-4689-91AD-9ECE99001D12.htm)
- Parsers must rely on SKEY + component type because tools place points differently — [Autodesk forum, parsing PCF](https://forums.autodesk.com/t5/autocad-plant-3d-forum/parsing-pcf-idf-files-to-plant-3d-api-entities/td-p/7178847)
- PCF has no first-class support/connection extension "since 2024"; supports are not recreated by PCF import (Plant 3D) — [Autodesk forum supports in PCF import](https://forums.autodesk.com/t5/autocad-plant-3d-forum/supports-in-pcf-import/td-p/8900711)

### Inferences

- Header block an exporter should always emit (all tools above): ISOGEN-FILES, UNITS-BORE, UNITS-CO-ORDS, UNITS-BOLT-DIA, UNITS-BOLT-LENGTH, UNITS-WEIGHT (+ UNITS-WEIGHT-LENGTH when pipe weights are per length); then one PIPELINE-REFERENCE per file with PIPING-SPEC as an indented attribute.
- For spec-driven importers, ITEM-CODE per component (and a MATERIALS section) is the strongest catalog key; emit it consistently or not at all.
- Coordinate convention in PCF is east/north/up world coordinates (X=E, Y=N, Z=up) — inferred from universal practice; not confirmed in a fetched source.

### Gaps

- Full official keyword list (e.g. FABRICATION-ITEM/ERECTION-ITEM semantics, CONNECTION-REFERENCE, CONTINUATION, SUPPORT-DIRECTION, BEND-RADIUS, WEIGHT units, PCF version numbering) — the Hexagon "PCF Reference Guide" (copy on [Scribd](https://www.scribd.com/document/371120830/Pc-f-Reference-Guide)) and SKEY reference were not readable here.
- No authoritative coordinate decimal-precision requirement found.

## 3. How Smart 3D maps PCF/third-party components to its catalog; missing spec/part behaviour

### Takeaway

Smart 3D is catalog/spec-driven: parts are chosen from piping specifications by short code + NPS + spec. On export Smart 3D
writes SKEYs from its part-class symbol mapping (SKEY.tbl lookup; unmapped symbols allowed by an option). IMPORTANT naming
trap: in Smart 3D / Smart Reference Data reference-data docs, **"PCF" also means the PipingCommodityFilter sheet** (the spec's
short-code → commodity-code filter), not the Piping Component File — many search hits about "PCF short code mapping" are about
reference data, not geometry import.

### Cited Findings

- SRD→Smart 3D (snippet-level): "Short code of PCF should be mapped to Project or Product Group Shortcode"; "The mapped Smart Reference Data CommodityCode of CC from PCF must have Geometrics associated with it"; Smart 3D short codes in the PipingCommodityFilter must not conflict at part level; "ICC will not be found in PCF for 'ReinforcingWeld' short code"; a Validate button in the Smart 3D Import dialog shows prerequisites — [Hexagon SRD help](https://docs.hexagonppm.com/r/Iym8r5pfeFixGbAHDC~e4A/nt64W0UUNO9UjvD0ZY_qig); [SRD help](https://docs.hexagonppm.com/r/Iym8r5pfeFixGbAHDC~e4A/HzwtnwLQduz9bC3nON9Rnw); [Smart 3D Piping Reference Data – Commodity Codes v13](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-Piping-Reference-Data/13/182659)
- Smart 3D Smart Isometrics: SKEY.tbl is a delivered lookup table used to determine isometric configuration from Isogen SKEYs, overwritten on upgrade, "do not edit"; components lacking SKEY mapping are allowed during extraction if option `Smart 3D.Drawing Creation.Symbol Map.Allow Unmapped Symbols` = True; PCF field reference lists part class name, SKEY and a PCFComponentID field — [Hexagon Smart 3D isometrics docs (snippet)](https://docs.hexagonppm.com/r/LJ41zQW9KhQqJ~tB69OYbw/Bs01BmhJatZZIiHzkbV_zg); "Symbol Keys in S3D" — [Scribd](https://www.scribd.com/document/446679027/Symbol-Keys-in-S3D-pdf)
- SP3D isometric labs: SKEY values edited in a mapping table (e.g. pipe-support row to hanger key); labels evaluated per part are written into the PCF — [SP3D Isometric Practice Labs (Scribd)](https://www.scribd.com/doc/97586949/SP3D-Isometric-Practice-Labs)
- Analogue (PDMS importer): unmapped/missing-catalog parts are skipped by default or placed as generic piping components (ini option) — [Smart 3D PDMS Data Exchange](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-PDMS-Design-and-Data-Exchange/Version-2016-11.0/850378)
- Analogue (Plant 3D): missing spec → placeholder spec + log; unrecognised → centreline — [Autodesk](https://help.autodesk.com/cloudhelp/2016/ENU/Plant3D-Subscription/files/GUID-33E6B379-570D-4F0F-BB97-4293910D1FC7.htm); "spec unavailable" status — [Autodesk 2026](https://help.autodesk.com/cloudhelp/2026/ENU/Plant3D-UserGuide/files/GUID-2FE44F87-E696-4C21-B722-F1075166DA7B.htm)

### Inferences

- Exporter needs a **mapping table owned by the user/project**: llull spec name → Smart 3D spec name; llull component kind (+ SKEY) → Smart 3D short code (Pipe, 90 Deg Direction Change, Equal Tee, Gate Valve…, project-specific); NPS per spec. Without it a converter cannot pick parts. Suggest emitting the Smart 3D short code as a COMPONENT-ATTRIBUTE and the commodity code as ITEM-CODE.
- Bore must be a nominal size present in the target spec (Smart 3D chooses parts by NPS, not OD).

### Gaps

- Exact Smart 3D short-code vocabulary and SKEY↔part-class default table not obtained (Hexagon docs blocked).
- No Smart 3D-specific import error-log format found.

## 4. Units and coordinates

### Takeaway

PCF declares units in the header; bore and coordinates are independent (common: MM coords + INCH bore, or all-MM / all-INCH).
Mixed unit expectations are a documented import problem; Smart 3D global coordinates must match the target plant's
coordinate system (offset handling is the converter's job).

### Cited Findings

- UNITS-BORE / UNITS-CO-ORDS each INCH or MM — [CAEPIPE](https://www.sstusa.com/docs/users_manual/basic_header_information.htm); PTC examples: mm coords, inch bore — [PTC](https://support.ptc.com/help/creo/creo_pma/usascii/piping/piping/Creating_Pipe_Component_Information__Spec-Driven.html)
- Plant 3D: only PCF files with identical units can be read into a project with identical units — [Autodesk forum](https://forums.autodesk.com/t5/autocad-plant-3d-forum/has-anyone-exported-sp3d-to-plant-3d/td-p/11337634)
- Bend radius on import interpreted in UNITS-CO-ORDS — [Bentley wiki](https://communities.bentley.com/products/pipe_stress_analysis/w/pipe_stress_analysis__wiki/48531/22-what-units-are-used-for-bend-radius-when-importing-a-pcf-file-into-autopipe)

### Inferences

- Make units an export option with a validation that NPS values are legal for the chosen UNITS-BORE (INCH: 0.5, 0.75, 1, 1.5…; MM: DN 15, 20, 25, 40…). Write coords with ≥4 decimals in MM (ISOGEN examples commonly use 4) — precision value is inferred.
- Provide a global offset (E/N/EL) + rotation option so llull's local origin maps to plant coordinates.

### Gaps

- No source for Smart 3D's own coordinate-system expectations for an imported PCF.

## 5. Known failure modes / validation to perform before export

### Takeaway

Across PCF consumers the documented failures are: spec not found, component not in spec/catalog, unrecognised SKEY,
unit mismatch, missing supports, segments of other lines in one PCF, and non-standard customised PCFs. Validation rules below
are derived from those.

### Cited Findings

- Spec missing → placeholder/replacement spec; must map — [Autodesk forum missing spec](https://forums.autodesk.com/t5/autocad-plant-3d-forum/missing-spec-when-importing-pcf-file/td-p/6690825)
- PCF containing segments of other lines causes problems — [Autodesk forum](https://forums.autodesk.com/t5/autocad-plant-3d-forum/pcf-file-contains-segments-of-other-lines/td-p/10336066)
- Some components do not come through; Inventor PCFs often lack comprehensive information — [Autodesk Inventor→Plant 3D thread](https://forums.autodesk.com/t5/inventor-forum/inventor-to-plant-3d-through-pcf-isogen-files-post-1-skey/td-p/10404924)
- Unmapped parts skipped (PDMS→S3D default) — [Hexagon](https://docs.hexagonppm.com/r/en-US/Intergraph-Smart-3D-PDMS-Design-and-Data-Exchange/Version-2016-11.0/850378)
- CADMATIC import reports parsing errors on conversion — [CADMATIC Import PCF](https://docs.cadmatic.com/plant/Content/Plant%20Modeller/Model/import_pcf.htm)
- Customised PCFs drift from the Hexagon standard — [Smap3D 2026](https://www.smap3d.com/hubfs/03_smap3d/01_website/07_service/05_infos-downloads/02_info-material/2026/smap3d_202512_en_WhatsNews_Plant-Design-2026-Solid-Edge.pdf)

### Inferences (proposed pre-export validation rules — not from a Smart 3D source)

1. Header complete: ISOGEN-FILES, UNITS-BORE, UNITS-CO-ORDS, UNITS-BOLT-DIA, UNITS-BOLT-LENGTH, UNITS-WEIGHT present, values in {MM, INCH} / {KGS, LBS}.
2. Exactly one PIPELINE-REFERENCE per file; every component belongs to it (no foreign-line segments).
3. PIPING-SPEC present and in the project's Smart 3D spec map (error otherwise).
4. Every component: known keyword, non-empty SKEY in an allow-list, END-POINT count per type (PIPE/FLANGE/VALVE/REDUCER/ELBOW 2, TEE 2+BRANCH1, OLET CENTRE+BRANCH1, CAP 1), CENTRE-POINT for ELBOW/BEND/TEE/OLET, ANGLE consistent with endpoints.
5. Bore legal NPS for the spec; reducers have differing end bores, others equal; tee branch bore ≤ run bore.
6. Connectivity: each END-POINT coincides (tolerance, e.g. 1 mm / 0.04 in) with exactly one other component end or is an open end; no zero-length pipes; no duplicate components (same type + same points); SKEY end-type suffix consistent with mating end (FL↔FL via gasket, BW↔BW).
7. Coordinates finite, within plant bounds, after global offset.
8. ITEM-CODE present for all or none; MATERIALS section consistent with MATERIAL-IDENTIFIERs.
9. Supports emitted as SUPPORT with CO-ORDS and warned as "may not import".

### Gaps

- Smart 3D-specific connectivity tolerance and log messages: not found.
