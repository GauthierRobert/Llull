#!/usr/bin/env python3
"""Systems 01 HVC: closed-form expected values (VC-HVC-nn), every context.

Run: python3 -I docs/systems/01-hvac/validation/data/derive_expected.py > expected_closed_forms.json
Constants come from rulesets/*.json (each value carries its source id and grade). Nothing here comes from running llull.
"""

import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))


def rules(name):
    with open(os.path.join(HERE, "rulesets", name)) as f:
        return {k: v["value"] for k, v in json.load(f)["values"].items()}


AIR = rules("air_properties.json")
LEAK = rules("leakage_classes.json")
VENT = rules("ventilation_rates.json")
FIT = rules("fitting_losses.json")
RHO = AIR["rho_standard_kg_m3"]
NU = AIR["nu_air_m2_s"]
EPS = AIR["roughness_galvanised_mm"] / 1000


def r(x, n=4):
    return round(x, n)


def huebscher(a, b):
    return 1.30 * (a * b) ** 0.625 / (a + b) ** 0.25


def flat_oval(major, minor):
    area = math.pi * minor**2 / 4 + minor * (major - minor)
    perim = math.pi * minor + 2 * (major - minor)
    return area, perim, 1.55 * area**0.625 / perim**0.25


def f_at(eps, d, re):
    f1 = 0.11 * (eps / d + 68 / re) ** 0.25
    return f1 if f1 >= 0.018 else 0.85 * f1 + 0.0028


def f_cb(eps, d, re):
    f = 0.02
    for _ in range(200):
        f = (-2 * math.log10(eps / (3.7 * d) + 2.51 / (re * math.sqrt(f)))) ** -2
    return f


def gradient(q, dh, area, rho=RHO, nu=NU, eps=EPS):
    v = q / area
    pv = 0.5 * rho * v * v
    re = v * dh / nu
    return v, pv, re, f_at(eps, dh, re) / dh * pv


out = {}
# 01 equivalent diameters (all contexts)
out["VC-HVC-01"] = {
    "rect300x500": r(huebscher(300, 500), 2), "rect600x300": r(huebscher(600, 300), 3), "rect250x250": r(huebscher(250, 250), 2),
    "rect1000x250": r(huebscher(1000, 250), 3), "flatOval600x300": r(flat_oval(600, 300)[2], 2), "flatOval600x250": r(flat_oval(600, 250)[2], 3),
    "aspectRatio1000x200": 5.0, "aspectWarning": 5.0 > AIR["aspect_ratio_max"], "code": "HVC_ASPECT_RATIO",
}
# 02 friction: Altshul-Tsal within 1.6 % of Colebrook
d = 0.4
area = math.pi * d * d / 4
q = 5.0 * area
v, pv, re, g = gradient(q, d, area)
out["VC-HVC-02"] = {"reynolds": r(re, 0), "fAltshulTsal": r(f_at(EPS, d, re), 6), "fColebrook": r(f_cb(EPS, d, re), 6),
                    "relativeDiff": r(f_at(EPS, d, re) / f_cb(EPS, d, re) - 1, 5), "limit": 0.016, "gradientPaPerM": r(g, 4),
                    "velocityPressurePa": r(pv, 4), "vp10ms": r(0.5 * RHO * 100, 2)}
# 03 equal friction sizing to spec sizes (office main and residential branch)
SIZES = [63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250]


def size_equal_friction(q, target):
    lo, hi = 0.03, 3.0
    for _ in range(200):
        mid = (lo + hi) / 2
        if gradient(q, mid, math.pi * mid * mid / 4)[3] > target:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


cases = {}
for name, q, target in [("office_main_1m3s", 1.0, 0.8), ("residential_branch_15ls", 0.015, 0.8), ("hospital_riser_3m3s", 3.0, 1.0)]:
    exact = size_equal_friction(q, target) * 1000
    sel = next(s for s in SIZES if s >= exact)
    cases[name] = {"flowM3s": q, "targetPaPerM": target, "exactMm": r(exact, 2), "selectedMm": sel,
                   "selectedGradientPaPerM": r(gradient(q, sel / 1000, math.pi * (sel / 1000) ** 2 / 4)[3], 4),
                   "selectedVelocityMs": r(q / (math.pi * (sel / 1000) ** 2 / 4), 3)}
out["VC-HVC-03"] = {"sizesMm": SIZES, "cases": cases, "sizeSet": "EN 1506 preferred round sizes (HVC-S20, grade B list)"}
# 04 critical path: 12 m of 400 + two die-stamped elbows (C 0.11) at 1 m3/s
v4, pv4, _, g4 = gradient(1.0, 0.4, math.pi * 0.16 / 4)
c = FIT["elbow90_round_r_over_d_1_5"]
_b_v, _b_pv, _, _b_g = gradient(0.4, 0.25, math.pi * 0.0625 / 4)
_branch = 6 * _b_g + c * _b_pv
out["VC-HVC-04"] = {"velocityMs": r(v4), "velocityPressurePa": r(pv4), "gradientPaPerM": r(g4), "straightPa": r(12 * g4), "elbowC": c,
                    "elbowsPa": r(2 * c * pv4), "totalPa": r(12 * g4 + 2 * c * pv4), "mitredNoVanesTotalPa": r(12 * g4 + 2 * FIT["elbow90_mitred_no_vanes"] * pv4),
                    "branch": {"flowM3s": 0.4, "diameterMm": 250, "lengthM": 6, "elbows": 1, "pathPa": r(_branch), "balancingDamperPa": r(12 * g4 + 2 * c * pv4 - _branch)}}
# 05 leakage
p65 = 400**0.65
out["VC-HVC-05"] = {"p065At400": r(p65, 4), "areaM2": 100, "classes": {k: r(LEAK[f"en_c_class_{k}"] * p65 * 100, 2) for k in "ABCD"},
                    "classBM3h": r(LEAK["en_c_class_B"] * p65 * 100 * 3.6, 1), "smacnaCL6At4inwg": r(6 * 4**0.65, 2), "smacnaCL4At4inwg": r(4 * 4**0.65, 2)}
# 06 office outdoor air (ASHRAE 62.1 SI and IP, EN 16798-1 cat II)
out["VC-HVC-06"] = {"ashraeSI": {"people": 10, "areaM2": 100, "vbzLs": r(10 * VENT["ashrae621_office_rp_l_s_person"] + 100 * VENT["ashrae621_office_ra_l_s_m2"], 3),
                                 "ez": 0.8, "vozLs": r((10 * 2.5 + 100 * 0.3) / 0.8, 3)},
                    "ashraeIP": {"people": 9, "areaFt2": 850, "vbzCfm": 9 * 5 + 850 * 0.06, "vozCfm": (9 * 5 + 850 * 0.06) / 0.8},
                    "en16798CatII": {"people": 1, "areaM2": 10, "qLs": r(VENT["en16798_cat_ii_person"] + 10 * VENT["en16798_cat_ii_vlp_m2"], 3)}}
# 07 sensible airflow from load (office / data centre)
out["VC-HVC-07"] = {"loadKw": 10, "dTK": 8, "rule12M3s": r(10000 / (1.2 * 1000 * 8), 4), "exactM3s": r(10000 / (RHO * AIR["cp_air_j_kgk"] * 8), 4),
                    "dataCentreCfm": r(3.16 * 5000 / 20, 1)}
# 08 healthcare: OR 6x5x3 at 20 ach, cascade signs
vol = 6 * 5 * 3
out["VC-HVC-08"] = {"roomM3": vol, "orAchUs": 20, "supplyM3s": r(vol * 20 / 3600, 4), "orAchUk": 22, "supplyUkM3s": r(vol * 22 / 3600, 4),
                    "outdoorM3s": r(vol * 4 / 3600, 4), "aiirAch": 12, "aiirPressurePa": -2.5,
                    "cascade": {"OR": "+", "anteroom": "+", "corridor": "0", "AIIR": "-"}, "code": "HVC_PRESSURE_CASCADE"}
# 09 cleanroom cascade and UDAF
out["VC-HVC-09"] = {"gradeStepPa": 10, "rooms": {"gradeB": 30, "gradeC": 20, "gradeD": 10, "corridor": 0}, "udafAreaM2": 4,
                    "udafFlowM3sAt045": r(4 * 0.45, 3), "udafRangeMs": [0.36, 0.54]}
# 10 LEV / process exhaust: constant transport velocity check
q10 = 0.5
dmax = math.sqrt(4 * q10 / (math.pi * 18))
out["VC-HVC-10"] = {"flowM3s": q10, "transportMinMs": 18, "maxDiameterMm": r(dmax * 1000, 2), "selectedMm": max(s for s in SIZES if s <= dmax * 1000),
                    "velocityAtSelectedMs": r(q10 / (math.pi * (max(s for s in SIZES if s <= dmax * 1000) / 1000) ** 2 / 4), 3),
                    "rule": "LEV sizes DOWN (velocity >= transport) where comfort sizes UP", "code": "HVC_TRANSPORT_VELOCITY"}
# 11 kitchen grease duct floor and car park rates
out["VC-HVC-11"] = {"greaseMinMs": VENT["kitchen_grease_min_velocity_m_s"], "fpm500InMs": r(500 * 0.00508, 4), "carParkUsLsM2": r(0.75 * 0.47194745 / 0.09290304, 3),
                    "carParkUk": {"volumeM3": 2500 * 2.6, "normalM3s": r(2500 * 2.6 * 6 / 3600, 4), "fireM3s": r(2500 * 2.6 * 10 / 3600, 4)}}
# 12 altitude correction (plant at 1500 m)
p = 101.325 * (1 - 2.25577e-5 * 1500) ** 5.2559
rho15 = p * 1000 / (AIR["r_dry_air_j_kgk"] * 293.15)
out["VC-HVC-12"] = {"altitudeM": 1500, "pressureKpa": r(p, 3), "rhoKgM3": r(rho15, 4), "seaLevelRho": r(101325 / (287.055 * 293.15), 4),
                    "massFlowRatio": r(rho15 / (101325 / (287.055 * 293.15)), 4)}
# 13 fan affinity and operating point
out["VC-HVC-13"] = {"speedRatio": 0.8, "flow": 0.8, "pressure": r(0.8**2, 4), "power": r(0.8**3, 4), "systemK": 250, "q": 2.0, "dp": 1000.0, "q80": 1.6, "dp80": r(250 * 1.6**2, 3)}
# 14 sheet area (takeoff)
out["VC-HVC-14"] = {"rect600x300L3": r(2 * (0.6 + 0.3) * 3, 4), "round400L3": r(math.pi * 0.4 * 3, 4), "flatOval600x300L3": r(flat_oval(600, 300)[1] / 1000 * 3, 4)}
# 15 marine / tunnel: jet-fan count by thrust balance (closed form, inputs only)
out["VC-HVC-15"] = {"requiredThrustN": 9000, "fanThrustN": 1200, "installationFactor": 0.8, "fans": math.ceil(9000 / (1200 * 0.8)), "note": "count = ceil(T / (t x k)); T, t, k are project data"}
print(json.dumps(out, indent=2))
