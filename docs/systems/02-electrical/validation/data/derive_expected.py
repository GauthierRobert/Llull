#!/usr/bin/env python3
"""Systems 02 ELC: closed-form expected values (VC-ELC-nn).

Run: python3 -I docs/systems/02-electrical/validation/data/derive_expected.py > expected_closed_forms.json
Constants are read from rulesets/*.json (each value carries its source id and grade); nothing here comes from running llull.
"""

import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
G = 9.80665


def rules(name):
    with open(os.path.join(HERE, "rulesets", name)) as f:
        return json.load(f)


SIZING = rules("cable_sizing_iec.json")["values"]
FILL = rules("fill_rules.json")["values"]
PULL = rules("pulling.json")["values"]


def r(x, n=4):
    return round(x, n)


def v(name, table):
    return table[name]["value"]


def vdrop_iec(b, length_m, s_mm2, ib_a, cos_phi, rho, lam_ohm_per_m):
    sin_phi = math.sqrt(1 - cos_phi**2)
    return b * (rho * length_m / s_mm2 * cos_phi + lam_ohm_per_m * length_m * sin_phi) * ib_a


out = {}
rho_cu = v("rho1_copper_ohm_mm2_per_m", SIZING)
lam = v("lambda_ohm_per_m", SIZING)
u1 = vdrop_iec(1, 50, 16, 40, 0.85, rho_cu, lam)
out["VC-ELC-01"] = {"phaseNeutralDropV": r(u1), "percentOf230": r(100 * u1 / 230), "lineLineDropV": r(math.sqrt(3) * u1), "limitOtherPercent": 5, "pass": True}
u2 = vdrop_iec(2, 30, 2.5, 16, 1.0, rho_cu, lam)
out["VC-ELC-02"] = {"dropV": r(u2, 3), "percentOf230": r(100 * u2 / 230), "lightingLimitPercent": 3, "passLighting": 100 * u2 / 230 <= 3, "passOther": 100 * u2 / 230 <= 5,
                    "code": "ELC_VOLTAGE_DROP"}
k_cu_pvc = v("k_copper_pvc", SIZING)
k_cu_xlpe = v("k_copper_xlpe", SIZING)
s_min = 6000 * math.sqrt(0.1) / k_cu_pvc
std = [1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150, 185, 240, 300]
out["VC-ELC-03"] = {"minimumMm2": r(s_min, 3), "selectedMm2": next(s for s in std if s >= s_min),
                    "xlpeCase": {"minimumMm2": r(13600 * math.sqrt(2.6) / k_cu_xlpe, 2), "selectedMm2": next(s for s in std if s >= 13600 * math.sqrt(2.6) / k_cu_xlpe)}}
out["VC-ELC-04"] = {"zsMaxOhm": r(0.95 * 230 / (5 * 32)), "zsMaxWithoutCminOhm": r(230 / 160), "disconnectionS": 0.4}
emt34 = v("nec_emt_3_4_area_in2", FILL)
thhn12 = v("nec_thhn_12awg_area_in2", FILL)
out["VC-ELC-05"] = {"allowedIn2": r(0.40 * emt34), "conductors": math.floor(0.40 * emt34 / thhn12), "seventeenthFails": 17 * thhn12 > 0.40 * emt34, "code": "ELC_CONDUIT_FILL"}

w = 2.0 * G
f = v("friction_lubricated_pvc", PULL)
bend = math.exp(f * math.pi / 2)
t = 0.0
trace = []
for kind, val in [("straight", 30), ("bend", 90), ("straight", 40), ("bend", 90), ("straight", 20)]:
    t = t + w * f * val if kind == "straight" else t * math.exp(f * math.radians(val))
    trace.append(r(t, 2))
out["VC-ELC-06"] = {"bendMultiplier": r(bend, 6), "tensionTraceN": trace, "pullingTensionN": r(t, 2), "sidewallPressureBend2NPerM": r(trace[3] / 0.6, 1),
                    "sidewallLimitNPerM": v("sidewall_limit_n_per_m", PULL), "pass": trace[3] / 0.6 <= v("sidewall_limit_n_per_m", PULL)}
# reverse direction: 20 m, bend, 40 m, bend, 30 m
t = 0.0
for kind, val in [("straight", 20), ("bend", 90), ("straight", 40), ("bend", 90), ("straight", 30)]:
    t = t + w * f * val if kind == "straight" else t * math.exp(f * math.radians(val))
out["VC-ELC-06"]["reverseTensionN"] = r(t, 2)
ratio = 1.0 / (3.0 - 1.0)
w_cr = 1 + 4 / 3 * ratio**2
out["VC-ELC-07"] = {"cradledW": r(w_cr, 5), "triangularW": r(1 / math.sqrt(1 - ratio**2), 6), "jamRatio": 3.0, "jamWarning": 2.8 <= 3.0 <= 3.2,
                    "cradledBendMultiplier90": r(math.exp(w_cr * f * math.pi / 2), 5), "code": "ELC_JAM_RATIO"}
out["VC-ELC-08"] = {"kcmil500CopperMaxLb": r(v("max_tension_copper_lb_per_cmil", PULL) * 500000, 1), "mm2_240CopperMaxN": 240 * v("max_tension_copper_n_per_mm2", PULL)}
col1 = 7 / 6 * 12
out["VC-ELC-09"] = {"column1In2": r(col1, 4), "sumLargeDiametersIn": 5.25, "remainingSmallIn2": r(col1 - 1.2 * 5.25, 4)}
ca = SIZING["ca_xlpe_40c"]["value"]
cg = SIZING["cg_bunched_3_circuits"]["value"]
out["VC-ELC-10"] = {"itA": 100, "ca": ca, "cg": cg, "izA": r(100 * ca * cg, 2), "ibA": 60, "inA": 63, "pass": 60 <= 63 <= 100 * ca * cg}
area = 300 * 100
cat6a = math.pi / 4 * 7.5**2
out["VC-ELC-11"] = {"cableAreaMm2": r(cat6a, 3), "maxAt50": math.floor(0.5 * area / cat6a), "designAt25": math.floor(0.25 * area / cat6a)}
out["VC-ELC-12"] = {"conduit20mmCables": math.floor(460 / 43), "trunking50x50Cables": math.floor(1037 / 12.6), "note": "cable factors 43 and 12.6 are inputs (grade B); conduit / trunking factors 460 / 1037 grade A"}
out["VC-ELC-13"] = {"bendsDeg": [90, 90, 45, 45, 90], "sumDeg": 360, "pass": True, "withOffsetDeg": 370, "passWithOffset": False, "code": "ELC_CONDUIT_BENDS"}
out["VC-ELC-14"] = {"dropV": r(2 * 12.9 * 20 * 100 / 6530, 3), "percentOf120": r(100 * 2 * 12.9 * 20 * 100 / 6530 / 120, 3), "grade": "B (K constant)"}
out["VC-ELC-15"] = {"separationMm": 50 * 0.6, "formula": "A = S x P (EN 50174-2), S and P inputs", "intrinsicallySafeMm": 50}
# bend radius NEC 300.34 (unshielded 8 x OD, shielded 12 x OD)
out["VC-ELC-16"] = {"unshieldedOd30MinRadiusMm": 8 * 30, "shieldedOd30MinRadiusMm": 12 * 30, "trayBendRadiusMm": 300, "shieldedFails": 300 < 360, "code": "ELC_BEND_RADIUS"}
# NEMA VE 1 load class 12A: 50 lb/ft at 12 ft span -> N/m
out["VC-ELC-17"] = {"loadClass": "12A", "spanM": r(12 * 0.3048, 4), "workingLoadNPerM": r(50 * 4.4482216152605 / 0.3048, 2),
                    "trayLoadNPerM": r(40 * 0.9 * G, 2), "pass": 40 * 0.9 * G <= 50 * 4.4482216152605 / 0.3048,
                    "note": "40 cables of 0.9 kg/m on one 12A tray at 3.6576 m span"}
segs = [((0, 0, 500), (0, 0, 4000)), ((0, 0, 4000), (20000, 0, 4000)), ((20000, 0, 4000), (20000, 15000, 4000)), ((20000, 15000, 4000), (20000, 15000, 1000))]
routed = sum(math.dist(a, b) for a, b in segs)
out["VC-ELC-19"] = {"routedLengthMm": routed, "allowanceMmEachEnd": 1500, "scheduleLengthM": r((routed + 3000) / 1000, 3), "edgesUsed": 2, "drops": 2}
print(json.dumps(out, indent=2))
