/** Refusal codes of import_usd with a one-line fix each (`CommandError.remediation`). */

export const USD_REMEDIATION: Readonly<Record<string, string>> = {
  CMD_INVALID_PARAMS: 'pass the file as dataBase64 (usda or usdz bytes) or as text (usda), not both',
  USD_MALFORMED:
    'check the file is a text .usda layer (starts with "#usda 1.0") or a .usdz package with a usda root layer, and is not truncated',
  USD_BINARY_UNSUPPORTED: 'convert the binary crate to text first: usdcat in.usdc -o out.usda (usd-core / OpenUSD), then import the .usda',
  USD_EXTERNAL_REFERENCE:
    'flatten the stage so it is one file: usdcat in.usd --flatten -o out.usda (references to other files are never read)',
  USD_LIMIT: 'split the file or export fewer / simpler objects (see the limits in the command description)',
  USD_NO_GEOMETRY: 'the stage holds no visible Mesh (or point instancer over meshes): nothing to import',
};
