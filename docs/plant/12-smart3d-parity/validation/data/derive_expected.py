#!/usr/bin/env python3
"""Plant 12 S3P: closed-form expected values of the validation cases (VC-S3P-nn).

Run: python3 -I docs/plant/12-smart3d-parity/validation/data/derive_expected.py > expected_closed_forms.json
Pure arithmetic from the formulas cited per block (sources.md ids in brackets). No llull, no Smart 3D.
The output is committed next to this script as expected_closed_forms.json; a contract test reads it.
"""

import json
import math

G = 9.80665  # m/s2, standard gravity (closed form)
RHO_AIR = 1.204  # kg/m3, dry air 20 degC 101.325 kPa [H4]
NU_AIR = 1.516e-5  # m2/s, kinematic viscosity of air 20 degC [H4]
EPS_GALV = 0.09e-3  # m, absolute roughness galvanized steel duct, ASHRAE "medium smooth" [H4]
RHO_WATER = 998.2  # kg/m3 at 20 degC [H4]
RHO_STEEL = 7850.0  # kg/m3 (llull steel catalogue, STEEL_DENSITY_KG_PER_MM2_M = 0.00785)
RHO_CONCRETE = 2400.0  # kg/m3, project default (named input in TECHNICAL_SPEC 5.9)


def r(x, n=4):
    return round(x, n)


# --- HVAC (VC-S3P-01..05) ---------------------------------------------------
def huebscher(a, b):
    """Equivalent round diameter of a rectangular duct (equal friction, equal flow) [H1, H2]."""
    return 1.30 * (a * b) ** 0.625 / (a + b) ** 0.25


def flat_oval(major, minor):
    """Equivalent round diameter of a flat-oval duct, Heyt and Diaz [H1, H3]."""
    area = math.pi * minor**2 / 4 + minor * (major - minor)
    perimeter = math.pi * minor + 2 * (major - minor)
    return area, perimeter, 1.55 * area**0.625 / perimeter**0.25


def altshul_tsal(eps, dh, re):
    """Friction factor, Altshul-Tsal as in ASHRAE Fundamentals duct design chapter [H1, H5]."""
    f1 = 0.11 * (eps / dh + 68.0 / re) ** 0.25
    return f1 if f1 >= 0.018 else 0.85 * f1 + 0.0028


def colebrook(eps, dh, re):
    """Colebrook-White, iterated to 1e-12 (reference for the Altshul-Tsal row)."""
    f = 0.02
    for _ in range(200):
        nxt = (-2.0 * math.log10(eps / (3.7 * dh) + 2.51 / (re * math.sqrt(f)))) ** -2
        if abs(nxt - f) < 1e-12:
            return nxt
        f = nxt
    return f


def duct_row(q, dh, area):
    v = q / area
    pv = 0.5 * RHO_AIR * v**2
    re = v * dh / NU_AIR
    f_at = altshul_tsal(EPS_GALV, dh, re)
    f_cb = colebrook(EPS_GALV, dh, re)
    return {
        "velocityMs": r(v),
        "velocityPressurePa": r(pv),
        "reynolds": r(re, 0),
        "frictionAltshulTsal": r(f_at, 6),
        "frictionColebrook": r(f_cb, 6),
        "pressureGradientPaPerM": r(f_at / dh * pv),
        "pressureGradientColebrookPaPerM": r(f_cb / dh * pv),
    }


def equal_friction_diameter(q, target_pa_per_m):
    """Round diameter whose Altshul-Tsal gradient equals the target (bisection, gradient falls with D)."""
    lo, hi = 0.05, 3.0
    for _ in range(200):
        mid = 0.5 * (lo + hi)
        grad = duct_row(q, mid, math.pi * mid**2 / 4)["pressureGradientPaPerM"]
        if grad > target_pa_per_m:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


SPEC_ROUND_SIZES_MM = [100, 125, 150, 200, 250, 300, 350, 400, 450, 500, 560, 630, 710, 800, 900, 1000]

hvac = {}
hvac["VC-S3P-01"] = {
    "rect600x300": {"equivalentDiameterMm": r(huebscher(600, 300), 3), "hydraulicDiameterMm": r(2 * 600 * 300 / 900, 3)},
    "rect1000x250": {"equivalentDiameterMm": r(huebscher(1000, 250), 3)},
    "flatOval600x250": dict(zip(("areaMm2", "perimeterMm", "equivalentDiameterMm"), (r(v, 3) for v in flat_oval(600, 250)))),
}
hvac["VC-S3P-02"] = {
    "round400_q1": duct_row(1.0, 0.4, math.pi * 0.4**2 / 4),
    "rect600x300_q09": duct_row(0.9, 0.4, 0.6 * 0.3),
}
d_exact = equal_friction_diameter(1.0, 1.0)
hvac["VC-S3P-03"] = {
    "flowM3s": 1.0,
    "targetPaPerM": 1.0,
    "exactDiameterMm": r(d_exact * 1000, 2),
    "specSizesMm": SPEC_ROUND_SIZES_MM,
    "selectedDiameterMm": next(s for s in SPEC_ROUND_SIZES_MM if s >= d_exact * 1000),
}
sel = hvac["VC-S3P-03"]["selectedDiameterMm"] / 1000
hvac["VC-S3P-03"]["selectedGradientPaPerM"] = duct_row(1.0, sel, math.pi * sel**2 / 4)["pressureGradientPaPerM"]
pv_round = hvac["VC-S3P-02"]["round400_q1"]["velocityPressurePa"]
hvac["VC-S3P-04"] = {
    "elbowLossCoefficient": 0.22,
    "elbowPressureLossPa": r(0.22 * pv_round),
    "straightLengthM": 12.0,
    "straightLossPa": r(12.0 * hvac["VC-S3P-02"]["round400_q1"]["pressureGradientPaPerM"]),
    "runTotalPa": r(12.0 * hvac["VC-S3P-02"]["round400_q1"]["pressureGradientPaPerM"] + 2 * 0.22 * pv_round),
    "note": "run = 12 m of round 400 + two elbows with C = 0.22 from the spec row (input, not a standard value)",
}
hvac["VC-S3P-05"] = {
    "rect600x300L3000SheetM2": r(2 * (0.6 + 0.3) * 3.0),
    "round400L3000SheetM2": r(math.pi * 0.4 * 3.0),
}

# --- Electrical raceway (VC-S3P-06..09) ---------------------------------------
EMT_1IN_ID_MM = 1.049 * 25.4  # NEC Chapter 9 Table 4, 1 in EMT internal diameter [E1, E2]


def conduit_fill(ods, inner):
    return sum(d**2 for d in ods) / inner**2


def nec_limit(n):
    return 0.53 if n == 1 else 0.31 if n == 2 else 0.40  # NEC Chapter 9 Table 1 [E1, E2]


raceway = {}
cases = {"three8mm": [8.0] * 3, "two12mm": [12.0] * 2, "one18mm": [18.0]}
raceway["VC-S3P-06"] = {
    "conduitInnerDiameterMm": r(EMT_1IN_ID_MM, 3),
    **{
        k: {"fill": r(conduit_fill(v, EMT_1IN_ID_MM)), "limit": nec_limit(len(v)), "pass": conduit_fill(v, EMT_1IN_ID_MM) <= nec_limit(len(v))}
        for k, v in cases.items()
    },
}
tray_area = 300.0 * 100.0
fill20 = 20 * math.pi / 4 * 20.0**2 / tray_area
fill60 = 60 * math.pi / 4 * 20.0**2 / tray_area
raceway["VC-S3P-07"] = {
    "trayWidthMm": 300,
    "loadingDepthMm": 100,
    "projectFillLimit": 0.40,
    "twentyCables20mm": {"fill": r(fill20), "pass": fill20 <= 0.40},
    "sixtyCables20mm": {"fill": r(fill60), "pass": fill60 <= 0.40, "code": "RWY_TRAY_FILL"},
}
raceway["VC-S3P-08"] = {
    "cableOdMm": 30.0,
    "bendFactor": 12,
    "minimumBendRadiusMm": 360.0,
    "trayBendRadiusMm": 300.0,
    "code": "RWY_BEND_RADIUS",
    "conduitBendsDeg": {"fourNinety": 360, "fourNinetyPlus45": 405, "limitDeg": 360, "code": "RWY_CONDUIT_BENDS"},
}
# cable path: equipment port (0,0,500) -> drop to tray (0,0,4000) up; tray 0,0,4000 -> 20000,0,4000 -> 20000,15000,4000; drop to (20000,15000,1000)
segments = [(0, 0, 500, 0, 0, 4000), (0, 0, 4000, 20000, 0, 4000), (20000, 0, 4000, 20000, 15000, 4000), (20000, 15000, 4000, 20000, 15000, 1000)]
length = sum(math.dist(s[:3], s[3:]) for s in segments)
raceway["VC-S3P-09"] = {
    "routedLengthMm": length,
    "terminationAllowanceMmEachEnd": 1500,
    "scheduleLengthM": r((length + 2 * 1500) / 1000, 3),
}

# --- Hangers and supports (VC-S3P-10..13) -------------------------------------
od, wall = 114.3, 6.02  # DN100 STD, ASME B36.10M (llull catalogue grade A row, pack 01)
inner = od - 2 * wall
steel_kg_m = math.pi * (od - wall) * wall * RHO_STEEL * 1e-6
water_kg_m = math.pi / 4 * (inner / 1000) ** 2 * RHO_WATER
span = 4.0
hs = {}
hs["VC-S3P-10"] = {
    "pipeSteelKgPerM": r(steel_kg_m),
    "waterKgPerM": r(water_kg_m),
    "spanM": span,
    "supportLoadN": r((steel_kg_m + water_kg_m) * span * G, 2),
}
steel_bottom, attach_h, cl, clamp_h = 5000.0, 50.0, 4200.0, 40.0
hs["VC-S3P-11"] = {"rodLengthMm": r(steel_bottom - attach_h - (cl + od / 2 + clamp_h), 3), "formula": "steelBottom - attachHeight - (CL + OD/2 + clampHeight)"}
hs["VC-S3P-12"] = {"trunnionForceN": 2000.0, "leverMm": 500.0, "bendingMomentNm": 1000.0}
hs["VC-S3P-13"] = {"rodCapacityN": 3300.0, "loadN": hs["VC-S3P-10"]["supportLoadN"], "utilisation": r(hs["VC-S3P-10"]["supportLoadN"] / 3300.0)}

# --- Structure: fireproofing (VC-S3P-17..18) ----------------------------------
ipe300 = {"h": 300.0, "b": 150.0, "tw": 7.1, "mass": 42.2}
ipe300["area"] = ipe300["mass"] / 0.00785
ipe300["perimeter"] = 2 * ipe300["h"] + 4 * ipe300["b"] - 2 * ipe300["tw"]
t = 50.0
box_area = (ipe300["b"] + 2 * t) * (ipe300["h"] + 2 * t) - ipe300["area"]
fire = {}
fire["VC-S3P-17"] = {
    "profile": "IPE300 (llull catalogue row)",
    "steelAreaMm2": r(ipe300["area"], 3),
    "encasementThicknessMm": t,
    "boxEncasementAreaMm2": r(box_area, 3),
    "memberLengthM": 6.0,
    "boxVolumeM3": r(box_area * 1e-6 * 6.0, 5),
    "boxMassKg": r(box_area * 1e-6 * 6.0 * RHO_CONCRETE, 2),
}
fire["VC-S3P-18"] = {
    "perimeterMm": r(ipe300["perimeter"], 3),
    "contourAreaM2For6m": r(ipe300["perimeter"] / 1000 * 6.0, 4),
    "sprayThicknessMm": 25.0,
    "contourVolumeM3": r(ipe300["perimeter"] / 1000 * 6.0 * 0.025, 5),
    "columnHeightMm": 12000.0,
    "zoneTopMm": 9000.0,
    "fireproofedLengthMm": 9000.0,
}

# --- Mirror and coordinate systems (VC-S3P-21..23) ----------------------------
def mirror_x(p, x0):
    return [2 * x0 - p[0], p[1], p[2]]


geo = {}
geo["VC-S3P-21"] = {
    "planeX": 10000.0,
    "equipmentCentre": mirror_x([3000.0, 2000.0, 0.0], 10000.0),
    "N1": {"position": mirror_x([3000.0, 2600.0, 1500.0], 10000.0), "direction": [0.0, 1.0, 0.0]},
    "N2": {"position": mirror_x([3500.0, 2000.0, 1000.0], 10000.0), "direction": [-1.0, 0.0, 0.0]},
    "eccentricFlatDirection": [-1.0, 0.0, 0.0],
    "tagRule": "P-101 -> P-102 (suffix map 101 -> 102)",
}
th = math.radians(30.0)
d = (101000.0 - 100000.0, 50000.0 - 50000.0, 3000.0)
local = [d[0] * math.cos(th) + d[1] * math.sin(th), -d[0] * math.sin(th) + d[1] * math.cos(th), d[2]]
geo["VC-S3P-22"] = {"origin": [100000.0, 50000.0, 0.0], "rotationDegCcw": 30.0, "global": [101000.0, 50000.0, 3000.0], "local": [r(v, 4) for v in local]}
n, alpha, rad = 3, 90.0, 300.0
half = math.radians(alpha / (2 * n))
geo["VC-S3P-23"] = {
    "mitreJoints": n,
    "turnDeg": alpha,
    "radiusMm": rad,
    "jointDeflectionDeg": alpha / n,
    "halfCutAngleDeg": alpha / (2 * n),
    "interiorSegmentMm": r(2 * rad * math.tan(half), 3),
    "endSegmentMm": r(rad * math.tan(half), 3),
    "developedLengthMm": r(2 * rad * math.tan(half) * (n - 1) + 2 * rad * math.tan(half), 3),
    "arcLengthMm": r(math.pi * rad / 2, 3),
}

# --- Equipment foundation (VC-S3P-15) -----------------------------------------
base_l, base_w, edge, height = 1200.0, 600.0, 150.0, 600.0
block = [base_l + 2 * edge, base_w + 2 * edge, height]
vol = block[0] * block[1] * block[2] * 1e-9
eqf = {
    "VC-S3P-15": {
        "blockMm": block,
        "volumeM3": r(vol, 4),
        "massKg": r(vol * RHO_CONCRETE, 2),
        "machineKg": 650.0,
        "massRatio": r(vol * RHO_CONCRETE / 650.0, 4),
        "minimumRatio": 3.0,
        "code": "EQF_MASS_RATIO",
        "anchorBolts": [[s * (base_l / 2 - 75), t2 * (base_w / 2 - 75)] for s in (-1, 1) for t2 in (-1, 1)],
    }
}

print(json.dumps({"hvac": hvac, "raceway": raceway, "supports": hs, "fireproofing": fire, "geometry": geo, "foundation": eqf}, indent=2))
