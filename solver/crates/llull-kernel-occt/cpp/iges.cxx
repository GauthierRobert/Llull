// IGES (XCH 04 M4, TR-XCH-12/13): IGESCAFControl_Reader + sewing + healing (the `importShapes` report shape, each solid with the name and
// colour the file gives it), IGESCAFControl_Writer for B-rep or faces mode through an XCAF document, so every solid keeps its name (entity
// label + name property 406) and colour (colour number or 314). The translator lives in TKDEIGES, which is linked only when the OCCT prefix
// holds it (LLULL_HAS_IGES, see build.rs);
// without it `iges_available()` is false and the reader answers `unavailable`. IGES calls are not thread-safe in OCCT: the sidecar is
// single-threaded, so they are serialised by construction.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "llull-kernel-occt/cpp/import_support.hxx"
#include "llull-kernel-occt/cpp/xde.hxx"

#ifdef LLULL_HAS_IGES
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <Bnd_Box.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <IGESCAFControl_Reader.hxx>
#include <IGESCAFControl_Writer.hxx>
#include <IGESControl_Controller.hxx>
#include <Interface_Static.hxx>
#include <TDF_LabelSequence.hxx>
#include <TopExp_Explorer.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_ColorType.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#endif

namespace llull {

using namespace import;

#ifdef LLULL_HAS_IGES

namespace {

double metres_per_unit(const std::string &unit) {
  if (unit == "mm") return 0.001;
  if (unit == "cm") return 0.01;
  if (unit == "m") return 1.0;
  if (unit == "in") return 0.0254;
  if (unit == "ft") return 0.3048;
  throw std::invalid_argument("unknown length unit '" + unit + "'");
}

// A file in the temp directory holding `text`, removed with the object.
class TemporaryFile {
 public:
  explicit TemporaryFile(const std::string &text) {
    static std::atomic<unsigned> counter{0};
    std::error_code error;
    const std::string name = "llull-iges-" + std::to_string(++counter) + "-" + std::to_string(reinterpret_cast<std::uintptr_t>(this)) + ".igs";
    path_ = (std::filesystem::temp_directory_path(error) / name).string();
    std::ofstream out(path_, std::ios::binary);
    out.write(text.data(), static_cast<std::streamsize>(text.size()));
    ok_ = out.good();
  }
  ~TemporaryFile() {
    std::error_code error;
    std::filesystem::remove(path_, error);
  }
  TemporaryFile(const TemporaryFile &) = delete;
  TemporaryFile &operator=(const TemporaryFile &) = delete;
  bool ok() const { return ok_; }
  const std::string &path() const { return path_; }

 private:
  std::string path_;
  bool ok_ = false;
};

const char *iges_unit(const std::string &unit) {
  if (unit == "mm") return "MM";
  if (unit == "cm") return "CM";
  if (unit == "m") return "M";
  if (unit == "in") return "INCH";
  return "FT";
}

// Interface_Static values set for one call and restored after it: the statics are process-wide.
class StaticScope {
 public:
  StaticScope(const char *unit, int brep_mode)
      : unit_(Interface_Static::CVal("write.iges.unit") == nullptr ? "" : Interface_Static::CVal("write.iges.unit")),
        mode_(Interface_Static::IVal("write.iges.brep.mode")) {
    Interface_Static::SetCVal("write.iges.unit", unit);
    Interface_Static::SetIVal("write.iges.brep.mode", brep_mode);
  }
  ~StaticScope() {
    if (!unit_.empty()) Interface_Static::SetCVal("write.iges.unit", unit_.c_str());
    Interface_Static::SetIVal("write.iges.brep.mode", mode_);
  }
  StaticScope(const StaticScope &) = delete;
  StaticScope &operator=(const StaticScope &) = delete;

 private:
  std::string unit_;
  int mode_;
};

// The name and colour the read document gives `solid`: its own label (or the label of the free shape holding it, for a lone solid), else
// a colour shared by every one of its faces.
struct Attributes {
  std::string name;
  std::string color;
};

std::string colour_of(const Handle(XCAFDoc_ColorTool) & colors, const TDF_Label &label, const TopoDS_Shape &shape) {
  Quantity_Color color;
  if (!label.IsNull() && (colors->GetColor(label, XCAFDoc_ColorSurf, color) || colors->GetColor(label, XCAFDoc_ColorGen, color)))
    return xde_hex_of(color);
  if (!shape.IsNull() && (colors->GetColor(shape, XCAFDoc_ColorSurf, color) || colors->GetColor(shape, XCAFDoc_ColorGen, color)))
    return xde_hex_of(color);
  return "";
}

// The colour every face of `shape` shares, "" when any face has none or they differ.
std::string shared_face_colour(const Handle(XCAFDoc_ColorTool) & colors, const TopoDS_Shape &shape) {
  std::string shared;
  for (TopExp_Explorer faces(shape, TopAbs_FACE); faces.More(); faces.Next()) {
    const std::string face = colour_of(colors, TDF_Label(), faces.Current());
    if (face.empty() || (!shared.empty() && face != shared)) return "";
    shared = face;
  }
  return shared;
}

Attributes attributes_of(const Handle(TDocStd_Document) & document, const TopoDS_Shape &solid) {
  const Handle(XCAFDoc_ShapeTool) shapes = XCAFDoc_DocumentTool::ShapeTool(document->Main());
  const Handle(XCAFDoc_ColorTool) colors = XCAFDoc_DocumentTool::ColorTool(document->Main());
  TDF_Label label;
  if (!shapes->Search(solid, label, Standard_True, Standard_True, Standard_True)) {
    // a free shape whose only solid is this one carries its attributes
    TDF_LabelSequence free_shapes;
    shapes->GetFreeShapes(free_shapes);
    for (Standard_Integer i = 1; i <= free_shapes.Length() && label.IsNull(); ++i) {
      const auto solids = distinct(XCAFDoc_ShapeTool::GetShape(free_shapes.Value(i)), TopAbs_SOLID);
      if (solids.Extent() == 1 && solids(1).IsPartner(solid)) label = free_shapes.Value(i);
    }
  }
  Attributes found{xde_label_name(label), colour_of(colors, label, solid)};
  if (found.color.empty()) found.color = shared_face_colour(colors, solid);
  return found;
}

// A solid sewn from loose faces (faces mode) has no entity of its own: it takes the attributes of the one solid-free top-level group (402)
// whose bounding box is its own within `tolerance`; none or several such groups = no attributes.
Attributes sewn_attributes_of(const Handle(TDocStd_Document) & document, const TopoDS_Shape &solid, double tolerance) {
  const Handle(XCAFDoc_ShapeTool) shapes = XCAFDoc_DocumentTool::ShapeTool(document->Main());
  const Handle(XCAFDoc_ColorTool) colors = XCAFDoc_DocumentTool::ColorTool(document->Main());
  Bnd_Box own;
  BRepBndLib::Add(solid, own);
  if (own.IsVoid()) return {};
  double x0, y0, z0, x1, y1, z1;
  own.Get(x0, y0, z0, x1, y1, z1);
  TDF_LabelSequence free_shapes;
  shapes->GetFreeShapes(free_shapes);
  TDF_Label match;
  for (Standard_Integer i = 1; i <= free_shapes.Length(); ++i) {
    const TopoDS_Shape group = XCAFDoc_ShapeTool::GetShape(free_shapes.Value(i));
    if (count_of(group, TopAbs_SOLID) > 0 || count_of(group, TopAbs_FACE) == 0) continue;
    Bnd_Box box;
    BRepBndLib::Add(group, box);
    double a0, b0, c0, a1, b1, c1;
    box.Get(a0, b0, c0, a1, b1, c1);
    const double gap =
        std::max({std::abs(a0 - x0), std::abs(b0 - y0), std::abs(c0 - z0), std::abs(a1 - x1), std::abs(b1 - y1), std::abs(c1 - z1)});
    if (gap > tolerance) continue;
    if (!match.IsNull()) return {};
    match = free_shapes.Value(i);
  }
  if (match.IsNull()) return {};
  Attributes found{xde_label_name(match), colour_of(colors, match, TopoDS_Shape())};
  if (found.color.empty()) found.color = shared_face_colour(colors, XCAFDoc_ShapeTool::GetShape(match));
  return found;
}

}  // namespace

bool iges_available() { return true; }

rust::String iges_import_json(rust::Str text, double precision, double max_tolerance, bool heal, bool sew, double file_resolution) {
  const std::string content(text.data(), text.size());
  const Options options{precision, max_tolerance, heal, sew};
  // the IGES reader has no stream entry point: the text goes through a private temporary file
  const TemporaryFile file(content);
  IGESControl_Controller::Init();
  IGESCAFControl_Reader reader;
  reader.SetNameMode(Standard_True);
  reader.SetColorMode(Standard_True);
  reader.SetLayerMode(Standard_False);
  if (!file.ok() || reader.ReadFile(file.path().c_str()) != IFSelect_RetDone)
    return error_json("unreadable", "the file is not a readable IGES file");
  const int roots = reader.NbRootsForTransfer();
  XcafDocument holder;
  const bool transferred = roots > 0 && reader.Transfer(holder.document);
  const TopoDS_Shape shape = transferred && reader.NbShapes() > 0 ? reader.OneShape() : TopoDS_Shape();
  if (shape.IsNull()) return error_json("unreadable", std::to_string(roots) + " root entities, none transferred to a shape");
  const auto solids = distinct(shape, TopAbs_SOLID);
  const auto loose_shells = outside(shape, TopAbs_SHELL, TopAbs_SOLID);
  const auto loose_faces = outside(shape, TopAbs_FACE, TopAbs_SHELL);
  int open_shells = 0;
  for (const TopoDS_Shape &shell : loose_shells)
    if (!BRep_Tool::IsClosed(TopoDS::Shell(shell))) ++open_shells;
  const int shells = count_of(shape, TopAbs_SHELL);
  const int faces = count_of(shape, TopAbs_FACE);
  Bnd_Box box;
  BRepBndLib::Add(shape, box);
  const double diagonal = box.IsVoid() ? 0.0 : std::sqrt(box.SquareExtent());
  // TR-XCH-12: sewing at max(the file's own resolution, 1e-6 * diagonal), never below the document tolerance.
  // the file's own resolution is untrusted: never sew coarser than the caller's import ceiling
  const double resolution = std::isfinite(file_resolution) ? std::min(std::max(file_resolution, 0.0), max_tolerance) : 0.0;
  const double sewing = std::max({resolution, 1e-6 * diagonal, precision});
  std::vector<std::string> skipped;
  std::vector<Candidate> candidates;
  std::vector<Attributes> attributes;
  for (int i = 1; i <= solids.Extent(); ++i) {
    candidates.push_back({solids(i), is_valid(solids(i)), false});
    attributes.push_back(attributes_of(holder.document, solids(i)));
  }
  std::vector<TopoDS_Shape> loose(loose_shells.begin(), loose_shells.end());
  loose.insert(loose.end(), loose_faces.begin(), loose_faces.end());
  if (!loose.empty() && sew) {
    for (Candidate &candidate : sew_loose(loose, sewing / 10, skipped)) {
      candidates.push_back(candidate);
      // Bnd_Box pads by each edge's tolerance: compare within the sewing tolerance plus a margin for that padding
      attributes.push_back(sewn_attributes_of(holder.document, candidate.shape, 10 * sewing + 1e-6 * diagonal));
    }
  } else if (!loose.empty()) {
    skipped.push_back(std::to_string(loose_shells.size()) + " loose shells and " + std::to_string(loose_faces.size()) +
                      " loose faces (sew is off)");
  }
  if (candidates.empty()) {
    std::string detail = std::to_string(solids.Extent()) + " solids, " + std::to_string(shells) + " shells (" + std::to_string(open_shells) +
                         " open), " + std::to_string(faces) + " faces; ";
    for (size_t i = 0; i < skipped.size(); ++i) detail += (i > 0 ? "; " : "") + skipped[i];
    return error_json("no_solid", detail);
  }
  JsonWriter out;
  out.begin_object().key("solids").begin_array();
  for (size_t i = 0; i < candidates.size(); ++i) {
    const Attributes &named = attributes[i];
    JsonWriter report;
    write_report(report, candidates[i], options);
    std::string text = report.text();
    text.pop_back();  // the closing brace: name and colour are appended when the file gives them
    JsonWriter extra;
    extra.begin_object();
    if (!named.name.empty()) extra.key("name").string(named.name);
    if (!named.color.empty()) extra.key("color").string(named.color);
    extra.end_object();
    const std::string tail = extra.text();
    out.raw(tail.size() > 2 ? text + "," + tail.substr(1) : text + "}");
  }
  out.end_array().key("census").begin_object().key("roots").integer(roots).key("solids").integer(solids.Extent());
  out.key("shells").integer(shells).key("openShells").integer(open_shells).key("faces").integer(faces).end_object();
  out.key("sewingToleranceMm").number(sewing).key("diagonalMm").number(diagonal);
  out.key("skipped").begin_array();
  for (const std::string &item : skipped) out.string(item);
  out.end_array().end_object();
  return rust::String(out.text());
}

rust::String iges_write(XdeDoc &doc, bool brep_mode, rust::Str unit) {
  const std::string unit_name(unit.data(), unit.size());
  const double to_mm = metres_per_unit(unit_name) * 1000.0;
  IGESControl_Controller::Init();
  // OCCT's model unit is the millimetre: a document in another unit is scaled into mm so the file carries the document's own numbers.
  XcafDocument holder;
  XCAFDoc_DocumentTool::SetLengthUnit(holder.document, 0.001);
  const Handle(XCAFDoc_ShapeTool) shapes = XCAFDoc_DocumentTool::ShapeTool(holder.document->Main());
  const Handle(XCAFDoc_ColorTool) colors = XCAFDoc_DocumentTool::ColorTool(holder.document->Main());
  int written = 0;
  for (const XdeProduct &product : doc.products)
    for (const XdeSolid &solid : product.solids) {
      gp_Trsf scale;
      scale.SetScaleFactor(to_mm);
      const TopoDS_Shape shape = to_mm == 1.0 ? solid.shape : BRepBuilderAPI_Transform(solid.shape, scale, Standard_True).Shape();
      if (shape.IsNull()) continue;
      // one free shape per solid: IGES has no product tree, each solid is a top-level entity with its own name and colour
      const TDF_Label label = shapes->AddShape(shape, Standard_False, Standard_False);
      const std::string &name = solid.name.empty() ? product.name : solid.name;
      if (!name.empty()) TDataStd_Name::Set(label, TCollection_ExtendedString(name.c_str(), Standard_True));
      Quantity_Color color;
      if (xde_color_of_hex(solid.color.empty() ? product.color : solid.color, color)) colors->SetColor(label, color, XCAFDoc_ColorSurf);
      ++written;
    }
  if (written == 0) return rust::String();
  // the default constructor reads the file unit and the B-rep / faces mode from the statics (the unit constructor forces faces mode, the
  // session constructor leaves the global section empty)
  const StaticScope statics(iges_unit(unit_name), brep_mode ? 1 : 0);
  IGESCAFControl_Writer writer;
  writer.SetNameMode(Standard_True);
  writer.SetColorMode(Standard_True);
  writer.SetLayerMode(Standard_False);
  if (!writer.Transfer(holder.document)) return rust::String();
  writer.ComputeModel();
  std::ostringstream text;
  if (!writer.Write(text)) return rust::String();
  return rust::String(text.str());
}

#else

bool iges_available() { return false; }

rust::String iges_import_json(rust::Str, double, double, bool, bool, double) {
  return error_json("unavailable", "this llull-kernel was built without the OCCT IGES translator (TKDEIGES)");
}

rust::String iges_write(XdeDoc &, bool, rust::Str) { return rust::String(); }

#endif

}  // namespace llull
