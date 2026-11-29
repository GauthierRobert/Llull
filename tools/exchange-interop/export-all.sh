#!/usr/bin/env bash
# Export a llull document to every exchange format the CLI writes, one file per format, into <out-dir>.
#   tools/exchange-interop/export-all.sh <doc.llull.json> <out-dir>
# Then: python3 tools/exchange-interop/check.py <out-dir>
# Exact formats (STEP AP242/AP214, IGES, pipe STEP) need the native llull-kernel; export_step needs LLULL_PYTHON with CadQuery.
# A format the document has nothing for (no 2D -> DXF, no pipes -> PCF / pipe STEP, no P&ID -> DEXPI) is reported and skipped.
set -u
doc=${1:?usage: export-all.sh <doc.llull.json> <out-dir>}
out=${2:?usage: export-all.sh <doc.llull.json> <out-dir>}
llull="node $(cd "$(dirname "$0")/../.." && pwd)/server/bin/llull.cjs"
mkdir -p "$out"
# Whole-model exact writes of a plant take minutes: they run under the exchange deadline (default 20 min); allow 40 here.
export LLULL_OCC_EXCHANGE_TIMEOUT_MS=${LLULL_OCC_EXCHANGE_TIMEOUT_MS:-2400000}
export LLULL_PYTHON_TIMEOUT_MS=${LLULL_PYTHON_TIMEOUT_MS:-2400000}
failed=0
run() {
  local file=$1
  shift
  if $llull "$@" --save "$out/$file" --doc "$doc" >"$out/.$file.log" 2>&1; then
    echo "ok    $file"
  else
    echo "FAIL  $file: $(grep -m1 -E 'Error|rejected|failed|—' "$out/.$file.log" | cut -c1-200)"
    failed=$((failed + 1))
  fi
}
run model.stl export_stl perEntity=true
run model.obj export_obj
run model.glb export_gltf
run model.3mf export_3mf
run model.ifc export_ifc
run model_ifc4x3.ifc export_ifc schema=IFC4X3_ADD2
run model_ap242.stp export_step_ap242
run model_ap214.stp export_step_ap242 schema=ap214
run model.igs export_iges
run model_cadquery.step export_step name=model_cadquery
run model.dxf export_dxf
run pipes.stp export_pipe_step
run model.pcf export_pcf
run dexpi_1_3.xml export_dexpi version=1.3
run dexpi_2_0.xml export_dexpi version=2.0
echo "$failed export(s) failed (logs: $out/.<file>.log)"
