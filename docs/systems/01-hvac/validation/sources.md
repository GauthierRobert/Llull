# Systems 01 HVC — Sources

Every rule-set value (`data/rulesets/*.json`) and every closed form names one of the ids below. The full extract, the claim and
its grade are in the research note [../../research/hvac.md](../../research/hvac.md). Researched 2026-11-30 with web search only: **no page could be opened in full** from the
authoring sandbox (network policy), so grades are **A** = two independent extracts agree, **B** = one extract, **C** = inferred / from
memory (flagged `verify`). Paywalled standards: only public facts are kept; their tables are import-only (D9). Only grade A values,
closed forms and spec budgets gate a validation case.

| Id | What | URL(s) | Grade |
| -- | ---- | ------ | ----- |
| HVC-S01 | Standard air properties; equivalent-diameter worked example (300 x 500 -> 420 mm) | https://www.engineeringtoolbox.com/equivalent-diameter-d_205.html ; https://www.engineeringtoolbox.com/rectangular-ducts-d_1010.html | A |
| HVC-S02 | Sensible heat rule SH = 1.2 Q dT (SI) | https://www.ashrae.org/File%20Library/Technical%20Resources/Publication%20Errata%20and%20Updates/PocketGuide1997-2001Corrections_SI-Air-Conditioning-Formulas.pdf ; https://hpac.com/heating/article/21140452/the-heat-transfer-equations-constant-c-explained | A |
| HVC-S03 | Barometric pressure vs altitude (ASHRAE Fundamentals ch.1 equation) | https://bigladdersoftware.com/epx/docs/9-6/input-output-reference/standard-energyplus-conditions.html | A |
| HVC-S04 | Altshul-Tsal friction factor, roughness, Darcy | https://www.energyvanguard.com/blog/duct-design-4-calculating-friction-rate/ ; https://en.wikipedia.org/wiki/Darcy_friction_factor_formulae | A |
| HVC-S05 | Equal-friction targets; Revit duct sizing methods (ASHRAE DFDB) | https://help.autodesk.com/cloudhelp/2026/ENU/Revit-MEPEng/files/GUID-6708486B-6D46-49DF-8438-14EAAA6F0818.htm | A |
| HVC-S06 | Rectangular aspect-ratio limit 4:1 (EN 1505 / design guides) | https://knowledge.bsigroup.com/products/ventilation-for-buildings-sheet-metal-air-ducts-and-fittings-with-rectangular-cross-section-dimensions ; https://www.engineeringtoolbox.com/rectangular-ducts-d_1010.html | A |
| HVC-S07 | EN 12237 / EN 1507 / EN 16798-3 leakage classes, f = c p^0.65 | https://standards.iteh.ai/catalog/standards/cen/48ac499a-5c94-4606-b0b9-cd1019ee7c51/en-12237-2003 ; https://tightvent.eu/faqs/category/ductwork-airtighness | A |
| HVC-S08 | SMACNA pressure classes and leakage class CL | https://shop.iccsafe.org/smacna-standard-ansi-smacna-006-hvac-duct-construction-standards-metal-and-flexible-3rd-edition-2005.html | A |
| HVC-S09 | ASHRAE 62.1 ventilation rate procedure (office Rp, Ra, worked example) | https://osr.ashrae.org/Online-Comment-Database/ShowDoc2/Table/DocumentAttachments/FileName/4655-62.1w_1stPPR%20DraftFINAL.pdf/download/false ; https://www.csemag.com/case-study-small-office-hvac-calculations/ | A |
| HVC-S10 | EN 16798-1 categories and rates | https://www.rehva.eu/rehva-journal/chapter/european-standardisation-on-indoor-air-quality ; https://rehva.eu/fileadmin/user_upload/Olesen_HB_2015.pdf | A |
| HVC-S11 | ASHRAE 170 operating rooms and AIIR | https://www.ashrae.org/file%20library/technical%20resources/standards%20and%20guidelines/standards%20addenda/170_2025_y_20260923.pdf | A |
| HVC-S12 | HTM 03-01 (UK healthcare ventilation) | research/hvac.md §5.2 (two extracts) | A |
| HVC-S13 | EU GMP Annex 1 cascades and UDAF velocities; ISO cleanroom classes | https://www.terrauniversal.com/media/asset-library/i/s/iso_cleanroom_standards_and_federal_standard_209e-r1.pdf ; https://mecart-cleanrooms.com/?p=2824 | A |
| HVC-S14 | Data-centre airflow rule cfm = 3.16 W / dT; ASHRAE TC 9.9 | https://www.datacenterfrontier.com/special-reports/article/11431300/understanding-data-center-temperature-guidelines | A |
| HVC-S15 | Car-park ventilation (Approved Document F / B, BS 7346-7, IMC) | https://knowledge.bsigroup.com/products/components-for-smoke-and-heat-control-systems-code-of-practice-on-functional-recommendations-and-calculation-methods-for-smoke-and-heat-control-systems-for-covered-car-parks | A |
| HVC-S16 | Kitchen grease duct minimum 500 fpm (NFPA 96) | https://www.captiveaire.com/Resources/Articles/CommercialKitchenExhaustDucts_ES_2015_Horton.pdf | A |
| HVC-S17 | LEV transport velocities (OSHA citing ACGIH) | https://www.osha.gov/otm/section-3-health-hazards/chapter-3 | B |
| HVC-S18 | Purged / pressurised enclosures (NFPA 496) | https://www.saginawcontrol.com/instman/Purged-Pressurized%20Enclosures.pdf | B |
| HVC-S19 | Fitting loss coefficients (ASHRAE DFDB CD3-1 elbow, mitred elbows) | https://pdfcoffee.com/duct-fitting-loss-coefficients-pdf-free.html | A |
| HVC-S20 | EN 1506 round duct sizes | https://standards.iteh.ai/catalog/standards/cen/31607322-3223-483b-ba07-2e80bca4c831/en-1506-2007 | B |
