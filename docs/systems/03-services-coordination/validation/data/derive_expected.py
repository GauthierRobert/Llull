#!/usr/bin/env python3
"""Systems 03 SVC: closed-form expected values (VC-SVC-nn): supports for every service, seismic, penetrations,
spaces / clearances, classification, coordinates, coordination state machines.

Run: python3 -I docs/systems/03-services-coordination/validation/data/derive_expected.py > expected_closed_forms.json
Constants come from rulesets/*.json (source id + grade per value). Nothing here comes from running llull.
"""

import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))


def rules(name):
    with open(os.path.join(HERE, "rulesets", name)) as f:
        return {k: v["value"] for k, v in json.load(f)["values"].items()}


SUP = rules("supports.json")
SPC = rules("spaces_clearances.json")


def r(x, n=4):
    return round(x, n)


def round_up_sig(x, sig=3):
    if x == 0:
        return 0
    e = math.floor(math.log10(abs(x))) - sig + 1
    return math.ceil(x / 10**e - 1e-9) * 10**e


out = {}
# 01 ASCE 7-16 Fp (rooftop welded piping)
sds, ap, rp, ip, zh = 0.821, 2.5, 12, 1.5, 1.0
fp = 0.4 * ap * sds * (1 + 2 * zh) / (rp / ip)
out["VC-SVC-01"] = {"fpFormula": r(fp, 4), "lower": r(0.3 * sds * ip, 4), "upper": r(1.6 * sds * ip, 4), "governing": r(min(max(fp, 0.3 * sds * ip), 1.6 * sds * ip), 4),
                    "vertical": r(0.2 * sds, 4), "rp6": r(0.4 * ap * sds * 3 / (6 / ip), 4), "edition": "ASCE 7-16 (ASCE 7-22 form differs: edition is a parameter)"}
# 02 EC8 Sa identity and resonance
a_s = 0.2 * 1.2


def sa(zH, ratio):
    return max(a_s * (3 * (1 + zH) / (1 + (1 - ratio) ** 2) - 0.5), a_s)


out["VC-SVC-02"] = {"alphaS": a_s, "resonanceMid": r(sa(0.5, 1.0), 4), "faKn": r(sa(0.5, 1.0) * 10 * 1.0 / 2, 4), "top": r(sa(1.0, 1.0), 4),
                    "rigidTop": r(sa(1.0, 0.0), 4), "rigidBase": r(sa(0.0, 0.0), 4), "grade": "B (formula)"}
# 03 strut catalogue back-calculation and point-load rule
S, W, L = SUP["p1000_s_in3"], 1690.0, 24.0
fb = W * L / (8 * S)
out["VC-SVC-03"] = {"fbPsi": r(fb, 1), "fromYield": r(42000 / 1.67, 1), "midPointLoadLb": r(4 * S * fb / L, 1), "uniform36inLb": r(8 * S * fb / 36, 1)}
# 04 symmetric two-pipe trapeze (imperial)
P, a, L, E, I = 300.0, 9.0, 36.0, 29.5e6, SUP["p1000_i_in4"]
M = P * a
delta = P * a * (3 * L**2 - 4 * a**2) / (24 * E * I)
rod = P + 1.89 * 3 / 2
out["VC-SVC-04"] = {"momentLbIn": M, "stressPsi": r(M / S, 1), "utilisation": r(M / S / 25100, 4), "deflectionIn": r(delta, 4), "spanOverDeflection": round(L / delta),
                    "rodTensionLb": r(rod, 2), "rodSize": "3/8", "rodUtilisation": r(rod / SUP["rod_3_8_lb"], 4)}
# 05 unsymmetric trapeze, two services (SI): duct 2.0 kN at 200 mm, tray 1.0 kN at 600 mm, span 900 mm
p1, x1, p2, x2, span = 2.0, 0.2, 1.0, 0.6, 0.9
rr = (p1 * x1 + p2 * x2) / span
rl = p1 + p2 - rr
m1 = rl * x1
m2 = rr * (span - x2)
out["VC-SVC-05"] = {"reactionLeftKn": r(rl, 4), "reactionRightKn": r(rr, 4), "mMaxKnM": r(max(m1, m2), 5),
                    "mq41lUtilisation": r(max(m1, m2) * 1000 / SUP["mq41l_mperm_nm"], 3), "p1000StressMpa": r(max(m1, m2) * 1e6 / 3300, 2),
                    "p1000Utilisation": r(max(m1, m2) * 1e6 / 3300 / 173.1, 3)}
# 06 support count from span tables (B31.1 water)
spans = SUP["b31_1_water_span_ft"]
out["VC-SVC-06"] = {"dn50Water30m": math.ceil(30.0 / (spans["2"] * 0.3048)) + 1, "dn100Water30m": math.ceil(30.0 / (spans["4"] * 0.3048)) + 1,
                    "spanDn50M": r(spans["2"] * 0.3048, 4), "spanDn100M": r(spans["4"] * 0.3048, 4)}
# 07 rod selection
rods = [("3/8", SUP["rod_3_8_lb"]), ("1/2", SUP["rod_1_2_lb"]), ("5/8", SUP["rod_5_8_lb"])]


def pick(load, nps):
    for name, cap in rods:
        if name == "3/8" and nps > 4:
            continue
        if load <= cap:
            return name
    return None


out["VC-SVC-07"] = {"650lb_nps3": pick(650, 3), "1000lb_nps3": pick(1000, 3), "1400lb_nps3": pick(1400, 3), "650lb_nps6": pick(650, 6)}
# 08 NEC 110.26 working space
out["VC-SVC-08"] = {"480Y277_condition2_depthMm": SPC["nec110_26_151_600"][1], "208Y120_depthMm": SPC["nec110_26_0_150"][1], "480Y277_condition3_depthMm": SPC["nec110_26_151_600"][2],
                    "widthFor1200Board": max(762, 1200), "heightFor2286Gear": max(2000, 2286)}
# 09 ISO 14644-1
out["VC-SVC-09"] = {k: round_up_sig(10**n * (0.1 / d) ** 2.08) for k, n, d in [("iso5_0_5", 5, 0.5), ("iso7_0_5", 7, 0.5), ("iso6_1_0", 6, 1.0), ("iso8_5_0", 8, 5.0)]}
out["VC-SVC-09"]["iso5_0_1"] = round_up_sig(10**5)
# 10 IfcMapConversion
th = math.radians(30)


def to_map(x, y, z):
    return [r(500000 + x * math.cos(th) - y * math.sin(th), 3), r(5700000 + x * math.sin(th) + y * math.cos(th), 3), r(100 + z, 3)]


out["VC-SVC-10"] = {"local_10_0_0": to_map(10, 0, 0), "local_0_10_3": to_map(0, 10, 3), "formulaGrade": "C (attributes A)"}
# 11 egress widths (IBC factors)
out["VC-SVC-11"] = {"occupants": 500, "stairIn": 500 * 0.3, "otherIn": 500 * 0.2, "stairMm": r(500 * 0.3 * 25.4, 1), "otherMm": r(500 * 0.2 * 25.4, 1)}
# 12 NFPA 13 bracing on a 200 ft main
out["VC-SVC-12"] = {"lateral": math.ceil((200 - 2 * 6) / 40) + 1, "longitudinal": math.ceil((200 - 2 * 40) / 80) + 1, "grade": "B"}
# 13 interference status machine over three runs
out["VC-SVC-13"] = {"run1": {"a": "new", "b": "new"}, "userActions": {"a": "approved", "b": "active"}, "run2Found": ["a", "c"],
                    "run2": {"a": "approved", "b": "resolved", "c": "new"}, "userResolves": "c", "run3Found": ["c"], "run3": {"c": "new"}, "openAfterRun2": 1, "closedAfterRun2": 2}
# 14 station / offset
az = math.radians(60)
cx, cy = 1000 + 350 * math.sin(az), 2000 + 350 * math.cos(az)
px, py = cx + 3.5 * math.cos(az), cy - 3.5 * math.sin(az)
out["VC-SVC-14"] = {"centreline": [r(cx, 3), r(cy, 3)], "point": [r(px, 3), r(py, 3)], "station": 2350.0, "offset": 3.5, "beforeStart": None}
# 15 sleeve and firestop annulus (generic: pipe, duct, tray)
out["VC-SVC-15"] = {"pipeDn100Bare": 114.3 + 2 * 25, "pipeDn100Insulated50": 114.3 + 2 * 50 + 2 * 25, "duct600x300Opening": [600 + 2 * 50, 300 + 2 * 50],
                    "tray300x100Opening": [300 + 2 * 50, 100 + 2 * 50], "note": "annulus 25 mm round services, 50 mm per side rectangular: project rule-set values (firestop system data)"}
# 16 fire damper rating (IBC 717.3.2.1)
out["VC-SVC-16"] = {"barrier2h": 1.5, "barrier3h": 3, "parse": {"EI 120 (ve ho i<->o) S": {"criteria": ["E", "I"], "minutes": 120, "orientations": ["ve", "ho"], "direction": "both", "smoke": True}}}
def mirror_x(p, x0):
    return [2 * x0 - p[0], p[1], p[2]]


out["VC-SVC-20"] = {"planeX": 10000.0, "equipmentCentre": mirror_x([3000.0, 2000.0, 0.0], 10000.0), "N1": {"position": mirror_x([3000.0, 2600.0, 1500.0], 10000.0), "direction": [0.0, 1.0, 0.0]},
                    "N2": {"position": mirror_x([3500.0, 2000.0, 1000.0], 10000.0), "direction": [-1.0, 0.0, 0.0]}, "eccentricFlatDirection": [-1.0, 0.0, 0.0]}
out["VC-SVC-17"] = {"tags": {"=A1-K1+G1": [["function", "A1"], ["product", "K1"], ["location", "G1"]], "-QA1": {"aspect": "product", "class": "Q", "number": 1},
                    "#X1": "SVC_TAG_INVALID", "1LAB10AP001": {"plant": "1", "function": "LAB", "functionNumber": "10", "equipment": "AP", "equipmentNumber": "001"}},
                    "iwpPartition": "sum over IWPs = takeoff of the document; every installable object in exactly one IWP"}
print(json.dumps(out, indent=2))
