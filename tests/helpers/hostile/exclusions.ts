/**
 * Readers and importers that are deliberately NOT in the hostile-input table (`hostileReaders.ts`), each with the reason.
 * Keys: a registered command name, or `<package dir>/src/<path>:<function>` for an exported `read*` / `parse*` function.
 * The completeness check in `hostileInput.test.ts` fails for a reader that is in neither the table nor this list.
 */

export const EXCLUDED_COMMANDS: Readonly<Record<string, string>> = {
  import_mesh:
    'takes structured arrays of numbers (already validated by the zod schema), not a file; the file readers are the import_mesh_file entry',
  load_plant_class_library: 'loads a bundled library by name; it reads no user-supplied text',
};

export const EXCLUDED_FUNCTIONS: Readonly<Record<string, string>> = {
  'domain-aec/src/systems/naming/grammar.ts:parseTag':
    'reads one tag of at most 256 characters; reference patterns are a restricted syntax (no capture groups, back references, lookarounds, anchors or lazy quantifiers: patternProblem) matched by a linear-time NFA simulation (pattern.ts, cost at most states x length, no backtracking), the tag is capped at 256 characters and the parse never throws (an error with the position); the syntax and the step bound on pathological patterns are tested in tests/unit/systems/naming/grammar.test.ts',
  'core/src/geometry/twinValues.ts:readAt':
    'reads a value from series arrays that decodeSeries / the parsers already validated (finite, ascending), not external input; tested in tests/unit/twin',
  'core/src/lib/solarPosition.ts:parseIsoWithOffset':
    'one anchored regex over a short string (no backtracking, null on anything else); tested in tests/unit/siteContext.test.ts and on load in the siteContext refusals',
  'core/src/model/instanceArray.ts:parseInstanceMemberId':
    'splits one id string with a digits-only suffix (linear, no allocation, null on anything else); tested in tests/unit/instanceArray.test.ts',
  'core/src/commands/brep/faceBlendEdges.ts:readEdgeResult': 'reads the in-process CommandResult of a kernel call, not external input',
  'core/src/commands/brep/profileNotes.ts:readProfileNotes': 'reads kernel notes of a recipe, not external input',
  'core/src/commands/brep/checkChamferLegs.ts:readChamferLegs':
    'reads the face queries of a rebuilt solid (in-process kernel answers), not external input',
  'core/src/commands/brep/blendJoints.ts:parsePickRefusal':
    'parses the refusal text of the in-process kernel (blendReport), not external input',
  'core/src/commands/features/threads.ts:parseThread': 'takes the already zod-validated command params, not text',
  'domain-aero/src/cfd/queryInput.ts:parseFlowQuery':
    'zod-validates the already JSON-parsed params object of a cfd query transport (CLI / REST body), not text; tested in tests/unit/aero/cfd/query.test.ts',
  'core/src/commands/solids/loftAdvanced.ts:parseEnd': 'takes the already zod-validated command params, not text',
  'core/src/commands/solids/sweepLaws.ts:parseLaws': 'takes the already zod-validated command params, not text',
  'core/src/commands/solids/sweepOrientation.ts:parseOrientation': 'takes the already zod-validated command params, not text',
  'core/src/lib/law/parse.ts:parseLaw': 'takes a structured LawInput (zod-validated params), not text',
  'domain-aec/src/building/elements/wallLayers.ts:parseWallLayers': 'takes the already zod-validated command params, not text',
  'domain-aec/src/building/elements/slabLayers.ts:parseSlabLayers': 'takes the already zod-validated command params, not text',
  'domain-aec/src/plant/equipment/codecheck/tema.ts:parseTema':
    'command parameter, not a file or stored field: the zod-validated temaType (max 16 characters) is matched letter by letter against fixed tables',
  'domain-aec/src/plant/equipment/commands/tankParams.ts:parseSlope':
    'command parameter, not a file or stored field: the zod-validated slopeRatio (max 32 characters) is read with one anchored regular expression',
  'domain-aec/src/plant/equipment/commands/nozzleParams.ts:parseLocation': 'takes the already zod-validated command params, not text',
  'domain-aec/src/plant/pid/dexpi/proteusContext.ts:readAttributes':
    'reads the GenericAttributes of an element of an already parsed XML tree; its entry point readDexpi is in the table',
  'domain-aec/src/plant/pid/dexpi20/from20Diagram.ts:readDiagram':
    'reads the diagram of an already parsed XML tree; its entry point readDexpi (proteusFrom20) is in the table',
  'domain-aero/src/sheetmetal/convert/faces.ts:readSolid': 'reads a face graph produced by the kernel, not external input',
  'domain-aero/src/sheetmetal/profile.ts:readProfile': 'reads an entity of the document, not external input',
  'domain-cae/src/fatigue/feField.ts:readFatigueField': 'reads artifacts through the in-process FeArtifactPort (already parsed results)',
  'domain-cae/src/thermomech/mappedField.ts:readMappedField':
    'reads artifacts through the in-process FeArtifactPort (already parsed results)',
  'core/src/commands/exchange/gltfCodec.ts:decodeCompressed':
    'calls the injected mesh codec port on bufferViews the glTF reader (gltfReaders.ts) already bounded; no parsing of its own',
  'core/src/lib/dxfRecord.ts:decodeDxfText':
    'one anchored regex replace over a text the DXF reader (dxf readers in the table) already read; linear, total',
  'core/src/lib/dxfRecord.ts:decodeTextControls': 'one regex replace over a TEXT value the DXF reader already read; linear, total',
  'core/src/lib/seriesCodec.ts:decodeSeries':
    'covered through the twin readers (twinReaders.ts, query_data / bind_data_source) and bounded by maxSamples',
  'domain-aec/src/plant/stress/commands/paging.ts:decodeCursor':
    'decodes a cursor string this command issued (hash-checked, null-on-mismatch); not a file',
  'domain-aero/src/fasteners/partNumber.ts:decodeWithGrammar':
    'splits a short part-number string by a fixed grammar; tested in tests/unit/aero/fasteners/grammar.test.ts',
  'domain-cae/src/topology/artifact.ts:decodeField':
    'decodes the base64 field of an artifact the solver wrote, sized against nx * ny * nz first; null on anything else',
  'domain-cae/src/topology/meshArtifact.ts:decodeMeshField':
    'decodes the base64 field of a mesh artifact the solver wrote (shape-guarded in the artifact store), byte length checked against grid.elements first; null on anything else',
  'domain-dynamics/src/flight/sitl/px4/mavlink.ts:decodePayload':
    'fixed-size MAVLink field extraction from a bounded payload; tested in tests/unit/flight/px4Mavlink.test.ts',
};
