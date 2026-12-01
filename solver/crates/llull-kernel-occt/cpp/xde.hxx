// XDE (XCAF) exchange facade of the native kernel (XCH 04 M2..M4): AP242 / AP214 / AP203 writer with product structure, names, colours,
// layers, materials and geometric validation properties (STEPCAFControl_Writer), the matching product-tree reader, and IGES. The host builds a
// product list + placed uses (`XdeDoc`, no OCAF types cross the bridge) and the C++ side writes the document; reads answer JSON text.
#pragma once

#include <cstdio>
#include <cstdlib>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include <TCollection_ExtendedString.hxx>
#include <Quantity_Color.hxx>
#include <TDataStd_Name.hxx>
#include <StepData_StepModel.hxx>
#include <TDF_Label.hxx>
#include <TDocStd_Document.hxx>
#include <XCAFDoc_DimTolTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <TopoDS_Shape.hxx>
#include <XCAFApp_Application.hxx>
#include <gp_Trsf.hxx>

#include "llull-kernel-occt/cpp/facade.hxx"

namespace llull {

// `text` as UTF-8 (OCC strings are UTF-16: a surrogate pair is one code point).
inline std::string utf8_of(const TCollection_ExtendedString &text) {
  std::string out;
  for (Standard_Integer i = 1; i <= text.Length(); ++i) {
    unsigned int code = text.Value(i);
    if (code >= 0xD800 && code < 0xDC00 && i < text.Length()) {
      const unsigned int low = text.Value(i + 1);
      if (low >= 0xDC00 && low < 0xE000) {
        code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
        ++i;
      }
    }
    if (code < 0x80) out += static_cast<char>(code);
    else if (code < 0x800) {
      out += static_cast<char>(0xC0 | (code >> 6));
      out += static_cast<char>(0x80 | (code & 0x3F));
    } else if (code < 0x10000) {
      out += static_cast<char>(0xE0 | (code >> 12));
      out += static_cast<char>(0x80 | ((code >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (code & 0x3F));
    } else {
      out += static_cast<char>(0xF0 | (code >> 18));
      out += static_cast<char>(0x80 | ((code >> 12) & 0x3F));
      out += static_cast<char>(0x80 | ((code >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (code & 0x3F));
    }
  }
  return out;
}

// "#rrggbb" (sRGB) as an OCC colour; false for any other text.
inline bool xde_color_of_hex(const std::string &hex, Quantity_Color &color) {
  if (hex.size() != 7 || hex[0] != '#') return false;
  int channel[3];
  for (int i = 0; i < 3; ++i) {
    const std::string pair = hex.substr(1 + 2 * i, 2);
    char *end = nullptr;
    const long value = std::strtol(pair.c_str(), &end, 16);
    if (end != pair.c_str() + 2) return false;
    channel[i] = static_cast<int>(value);
  }
  color = Quantity_Color(channel[0] / 255.0, channel[1] / 255.0, channel[2] / 255.0, Quantity_TOC_sRGB);
  return true;
}

// An OCC colour as "#rrggbb" (sRGB).
inline std::string xde_hex_of(const Quantity_Color &color) {
  double red = 0, green = 0, blue = 0;
  color.Values(red, green, blue, Quantity_TOC_sRGB);
  char text[8];
  std::snprintf(text, sizeof(text), "#%02x%02x%02x", static_cast<int>(red * 255 + 0.5), static_cast<int>(green * 255 + 0.5),
                static_cast<int>(blue * 255 + 0.5));
  return text;
}

// The TDataStd_Name of `label` as UTF-8, "" when it has none.
inline std::string xde_label_name(const TDF_Label &label) {
  Handle(TDataStd_Name) name;
  if (label.IsNull() || !label.FindAttribute(TDataStd_Name::GetID(), name)) return "";
  return utf8_of(name->Get());
}

// ISO 10303-21 is ASCII: every non-ASCII UTF-8 character of `text` becomes \X2\hhhh\X0\ (BMP) or \X4\hhhhhhhh\X0\ (beyond it), runs grouped.
inline std::string step_ascii(const std::string &text) {
  std::string out;
  size_t at = 0;
  const auto code_at = [&](size_t index, size_t &length) -> unsigned int {
    const unsigned char lead = static_cast<unsigned char>(text[index]);
    length = lead < 0x80 ? 1 : lead >= 0xF0 ? 4 : lead >= 0xE0 ? 3 : lead >= 0xC0 ? 2 : 1;
    if (length == 1 || index + length > text.size()) {
      length = 1;
      return lead;
    }
    unsigned int code = lead & (0xFF >> (length + 1));
    for (size_t k = 1; k < length; ++k) code = (code << 6) | (static_cast<unsigned char>(text[index + k]) & 0x3F);
    return code;
  };
  while (at < text.size()) {
    if (static_cast<unsigned char>(text[at]) < 0x80) {
      out += text[at++];
      continue;
    }
    // a run of non-ASCII characters of the same width class
    size_t length = 0;
    const bool wide = code_at(at, length) > 0xFFFF;
    std::string run;
    char digits[12];
    while (at < text.size() && static_cast<unsigned char>(text[at]) >= 0x80) {
      const unsigned int code = code_at(at, length);
      if ((code > 0xFFFF) != wide) break;
      std::snprintf(digits, sizeof digits, wide ? "%08X" : "%04X", code);
      run += digits;
      at += length;
    }
    out += wide ? "\\X4\\" : "\\X2\\";
    out += run;
    out += "\\X0\\";
  }
  return out;
}

}  // namespace llull

namespace llull {

struct XdeSolid {
  TopoDS_Shape shape;
  std::string name;
  std::string color;
};

// Semantic PMI of one product, attached to faces of its shape (0-based `TopExp::MapShapes` indices over the product's shape).
// One extra attribute of a PMI item (modifiers, material requirement, ...): `key` names it, `text` / `number` carry its value.
struct XdePmiAttr {
  std::string key;
  std::string text;
  double number = 0;
};

struct XdePmiDatum {
  std::string label;
  std::vector<int> faces;
  std::vector<XdePmiAttr> attrs;
};

struct XdePmiTolerance {
  std::string characteristic;
  double value = 0;
  bool diameter_zone = false;
  std::vector<int> faces;
  std::vector<std::string> datums;  // labels in reference order (primary first)
  std::vector<XdePmiAttr> attrs;
};

struct XdePmiDimension {
  std::string type;
  double value = 0;
  bool has_tolerance = false;
  double plus = 0;
  double minus = 0;
  std::vector<int> faces;
  std::vector<int> faces_second;  // locations: the second feature set
  std::vector<XdePmiAttr> attrs;
};

struct XdeProduct {
  std::vector<XdePmiDatum> pmi_datums;
  std::vector<XdePmiTolerance> pmi_tolerances;
  std::vector<XdePmiDimension> pmi_dimensions;
  std::string name;
  std::string description;
  std::string color;
  std::string layer;
  std::string material;
  double density = -1;
  std::vector<XdeSolid> solids;
  std::vector<double> validation;  // volume, area, cx, cy, cz in the document unit; empty = none
};

struct XdeUse {
  int parent;  // product index, -1 = the root assembly
  int product;
  std::string name;
  gp_Trsf placement;
};

// A fresh XCAF document, closed again on every path (the application keeps documents alive until they are closed).
struct XcafDocument {
  Handle(TDocStd_Document) document;
  XcafDocument() { XCAFApp_Application::GetApplication()->NewDocument("MDTV-XCAF", document); }
  ~XcafDocument() { XCAFApp_Application::GetApplication()->Close(document); }
  XcafDocument(const XcafDocument &) = delete;
  XcafDocument &operator=(const XcafDocument &) = delete;
};

class XdeDoc {
 public:
  std::vector<XdeProduct> products;
  std::vector<XdeUse> uses;
};

std::unique_ptr<XdeDoc> new_xde_doc();
int32_t xde_product(XdeDoc &doc, rust::Str name, rust::Str description, rust::Str color, rust::Str layer, rust::Str material,
                    double density);
void xde_product_solid(XdeDoc &doc, int32_t product, const Shape &shape, rust::Str name, rust::Str color);
void xde_product_validation(XdeDoc &doc, int32_t product, rust::Slice<const double> values);
void xde_product_pmi_datum(XdeDoc &doc, int32_t product, rust::Str label, rust::Slice<const int32_t> faces);
// datums: labels separated by '|' in reference order (primary first).
void xde_product_pmi_tolerance(XdeDoc &doc, int32_t product, rust::Str characteristic, double value, bool diameter_zone,
                               rust::Slice<const int32_t> faces, rust::Str datums);
void xde_product_pmi_dimension(XdeDoc &doc, int32_t product, rust::Str type, double value, bool has_tolerance, double plus, double minus,
                               rust::Slice<const int32_t> faces, rust::Slice<const int32_t> faces_second);
// `item` = "datum" | "tolerance" | "dimension"; `index` = position of the item in its product list (the one just added).
void xde_product_pmi_attr(XdeDoc &doc, int32_t product, rust::Str item, int32_t index, rust::Str key, rust::Str text, double number);
void xde_use(XdeDoc &doc, int32_t parent, int32_t product, rust::Str name, rust::Slice<const double> rotation,
             rust::Slice<const double> position);

// PMI (xde_pmi.cxx): attach a product's semantic PMI to the faces of `shape` under `product`; read every PMI of a document, as one JSON object per
// product index ({ datums, tolerances, dimensions }); `unmapped` counts items that name no known product face or an unknown characteristic.
void write_product_pmi(const Handle(XCAFDoc_ShapeTool) & shapes, const TDF_Label &main, const TDF_Label &product, const TopoDS_Shape &shape,
                       const XdeProduct &spec);
std::map<int, std::string> read_pmi(const Handle(XCAFDoc_DimTolTool) & tool, const std::map<std::string, int> &products,
                                    const std::map<int, TopoDS_Shape> &shape_of, const Handle(XSControl_WorkSession) & session, const std::string &content,
                                    int &unmapped);

// AP242 PMI (xde_drf.cxx): merge the identical DATUM_SYSTEMs OCC's writer emits once per tolerance into one per datum reference frame and
// product_definition_shape, every tolerance referring to it; returns how many records left the model.
int merge_datum_systems(const Handle(StepData_StepModel) & model);

// One AP242 / AP214 / AP203 file (`schema` = DESTEP_Parameters::WriteMode_StepSchema 3, 4 or 5) written in `unit` (mm, cm, m, in, ft; the
// numbers are the document's own). `root_name` names the root assembly when any use has parent -1; `root_validation` is its GVP (volume,
// area, cx, cy, cz) or empty. Empty string = the writer could not transfer the document.
rust::String xde_write(XdeDoc &doc, int32_t schema, rust::Str unit, rust::Str file_name, rust::Str timestamp, rust::Str originating_system,
                       rust::Str root_name, rust::Slice<const double> root_validation);

// STEP read into XDE: the product tree as JSON (see xde_read.cxx), solids healed like import_step_json.
rust::String xde_import_json(rust::Str text, double precision, double max_tolerance, bool heal, bool sew, bool sheets);

// IGES (TKDEIGES, compiled only with LLULL_HAS_IGES): `igesAvailable`, read + sew + heal as JSON, write of B-rep solids.
bool iges_available();
rust::String iges_import_json(rust::Str text, double precision, double max_tolerance, bool heal, bool sew, double sewing_tolerance);
rust::String iges_write(XdeDoc &doc, bool brep_mode, rust::Str unit);

}  // namespace llull
