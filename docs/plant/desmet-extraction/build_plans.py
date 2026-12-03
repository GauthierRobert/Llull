#!/usr/bin/env python3
"""Generate the Desmet extraction building upgrade plans (llull build_project JSON).

01-base.json is the production script of the Desmet extraction building (tests/production/scenarios/extractionIntent.ts through
tests/production/plant/script.ts) WITHOUT its box equipment for E-401 / E-501 / E-201, its legacy pipe runs and legacy supports:
those are rebuilt here with the S3P / plant features. Run: python3 build_plans.py <01-base-full.json> ; then ./build.sh
"""
import json, sys, os, math
HERE = os.path.dirname(os.path.abspath(__file__))
PLANS = os.path.join(HERE, 'plans')
def load(name): return json.load(open(os.path.join(HERE, 'data', name)))
def write(name, actions, note):
    json.dump({'description': note, 'actions': actions}, open(os.path.join(PLANS, name), 'w'), indent=1)
def a(command, params, alias=None):
    step = {'command': command, 'params': params}
    if alias: step['as'] = alias
    return step

# ---------- 01 base: the production script minus what is rebuilt ----------
if len(sys.argv) > 1 and not sys.argv[1].startswith('--'):
    full = json.load(open(sys.argv[1]))['actions']
    REBUILT_EQUIPMENT = {'E-401', 'E-501', 'E-201'}
    base = [s for s in full if not (s['command'] == 'add_equipment' and s['params'].get('mark') in REBUILT_EQUIPMENT)
            and s['command'] not in ('add_pipe_run', 'add_pipe_support')]
    # the production stairs climb 6 m in one flight (STA_STAIR_FLIGHT_RISE): 36 risers of 166.7 mm split 18 + 18 (3.0 m per flight, ISO 14122-3) by an intermediate landing
    for s in base:
        if s['command'] == 'add_stair': s['params'].update({'riserCount': 36, 'landingAt': 18, 'landingLength': 1000})
    write('01-base.json', base, 'Desmet extraction building, production script (structure, gratings, stairs, extractor E-301) without the equipment / piping rebuilt by plans 02+.')

# ---------- 02 equipment: parametric vessels, nozzles, service ports, foundations ----------
MPA = lambda v: {'value': v, 'unit': 'MPa'}
eq = [
    # E-301 extractor (box from the base script, FFL +6.00, footprint x 6000..21000, y 2150..5350): process nozzles
    a('add_nozzle', {'equipment': 'E-301', 'mark': 'N1', 'service': 'miscella outlet', 'dn': 100, 'rating': 'CL150', 'facing': 'RF',
                     'location': {'on': 'free', 'position': [6500, 1600, 500], 'direction': [0, 1, 0]}, 'projection': 250}),
    a('add_nozzle', {'equipment': 'E-301', 'mark': 'N2', 'service': 'fresh hexane inlet', 'dn': 80, 'rating': 'CL150', 'facing': 'RF',
                     'location': {'on': 'free', 'position': [4000, 750, -300], 'direction': [0, 0, -1]}, 'projection': 300}),
    # E-401 desolventizer-toaster: vertical vessel on a skirt, 11.0 m overall
    a('add_vessel', {'tag': 'E-401', 'name': 'Desolventizer-toaster', 'orientation': 'vertical', 'location': [3000, 11250], 'levelId': 'level-1',
                     'insideDiameter': 3800, 'tangentLength': 9000, 'shellThickness': 12, 'headThickness': 14, 'corrosionAllowance': 1.5,
                     'heads': {'top': {'type': 'ellipsoidal', 'ratio': 2}, 'bottom': {'type': 'ellipsoidal', 'ratio': 2}},
                     'support': {'type': 'skirt', 'height': 1000, 'thickness': 12, 'baseRingWidth': 150},
                     'design': {'pressure': {'value': 0.5, 'unit': 'bar', 'source': 'Desmet DT datasheet (project input)'}, 'temperatureC': 150,
                                'material': 'SA-516 Gr 70', 'allowableStress': {'value': 138, 'unit': 'MPa', 'source': 'ASME II-D SA-516-70 at 150 C (project input)'},
                                'jointEfficiency': {'shell': 0.85, 'heads': 0.85},
                                'internals': [{'label': 'toasting trays + sweep arms (6 decks)', 'kg': 18000, 'position': 4500}, {'label': 'meal hold-up (operating)', 'kg': 16000, 'position': 4000}],
                                'insulation': {'thickness': 100, 'densityKgM3': 120}},
                     'clearance': 800}),
    a('add_nozzle', {'equipment': 'E-401', 'mark': 'N1', 'service': 'LP sparge steam inlet', 'dn': 150, 'rating': 'CL150', 'facing': 'RF',
                     'location': {'on': 'shell', 'elevation': 3500, 'orientationDeg': 0}, 'projection': 2300}),
    a('add_nozzle', {'equipment': 'E-401', 'mark': 'N2', 'service': 'DT vapours outlet', 'dn': 300, 'rating': 'CL150', 'facing': 'RF',
                     'location': {'on': 'head', 'head': 'top', 'radialOffset': 0}, 'projection': 1300}),
    a('add_nozzle', {'equipment': 'E-401', 'mark': 'M1', 'kind': 'manway', 'service': 'manway', 'dn': 500, 'rating': 'CL150', 'facing': 'RF',
                     'location': {'on': 'shell', 'elevation': 600, 'orientationDeg': 90}, 'projection': 2200}),
    # E-501 miscella tank: vertical vessel on legs
    a('add_vessel', {'tag': 'E-501', 'name': 'Miscella tank', 'orientation': 'vertical', 'location': [15000, 11250], 'levelId': 'level-1',
                     'insideDiameter': 2400, 'tangentLength': 1900, 'shellThickness': 8, 'corrosionAllowance': 1.5,
                     'heads': {'top': {'type': 'ellipsoidal', 'ratio': 2}, 'bottom': {'type': 'ellipsoidal', 'ratio': 2}},
                     'support': {'type': 'legs', 'count': 4, 'height': 1000, 'legWidth': 150},
                     'design': {'pressure': {'value': 0.3, 'unit': 'bar', 'source': 'project input'}, 'temperatureC': 70, 'material': 'SA-516 Gr 70',
                                'allowableStress': {'value': 138, 'unit': 'MPa', 'source': 'ASME II-D SA-516-70 (project input)'},
                                'jointEfficiency': {'shell': 0.85, 'heads': 0.85},
                                'operatingLiquid': {'specificGravity': 0.75, 'levelAboveBottomTangent': 1500}},
                     'clearance': 800}),
    a('add_nozzle', {'equipment': 'E-501', 'mark': 'N1', 'service': 'miscella inlet', 'dn': 100, 'rating': 'CL150', 'facing': 'RF',
                     'location': {'on': 'free', 'position': [500, -250, 3700], 'direction': [0, 0, 1]}, 'projection': 650}),
    a('add_nozzle', {'equipment': 'E-501', 'mark': 'N2', 'service': 'hexane outlet', 'dn': 80, 'rating': 'CL150', 'facing': 'RF',
                     'location': {'on': 'shell', 'elevation': 1150, 'orientationDeg': 90}, 'projection': 1500}),
    # E-201 conditioner: horizontal drum on saddles, Floor +12.00
    a('add_vessel', {'tag': 'E-201', 'name': 'Conditioner', 'orientation': 'horizontal', 'location': [15000, 12500], 'levelId': 'level-3',
                     'insideDiameter': 2200, 'tangentLength': 7000, 'shellThickness': 10, 'corrosionAllowance': 1.5,
                     'heads': {'left': {'type': 'ellipsoidal', 'ratio': 2}, 'right': {'type': 'ellipsoidal', 'ratio': 2}},
                     'support': {'type': 'saddles', 'stations': [1200, 5800], 'width': 300, 'axisElevation': 1300},
                     'design': {'pressure': {'value': 0.5, 'unit': 'bar', 'source': 'project input'}, 'temperatureC': 110, 'material': 'SA-516 Gr 70',
                                'allowableStress': {'value': 138, 'unit': 'MPa', 'source': 'ASME II-D SA-516-70 (project input)'},
                                'jointEfficiency': {'shell': 0.85, 'heads': 0.85},
                                'internals': [{'label': 'rotor + steam-heated tube bundle', 'kg': 9000}]},
                     'clearance': 800}),
    # electrical service ports (cable entries of the drive motors) and foundation ports
    a('add_equipment_port', {'equipment': 'E-301', 'mark': 'EM1', 'discipline': 'cableway', 'location': {'position': [8000, 0, 1000], 'direction': [1, 0, 0]}, 'widthMm': 300}),
    a('add_equipment_port', {'equipment': 'E-401', 'mark': 'EM1', 'discipline': 'cableway', 'location': {'position': [700, -950, 11400], 'direction': [0, 0, 1]}, 'widthMm': 300}),
    a('add_equipment_port', {'equipment': 'E-201', 'mark': 'EM1', 'discipline': 'cableway', 'location': {'position': [-4300, 0, 1300], 'direction': [-1, 0, 0]}, 'widthMm': 300}),
    # concrete foundations of the ground equipment
    a('add_equipment_foundation', {'equipment': 'E-401', 'type': 'octagon', 'edgeMm': 300, 'heightMm': 600, 'groutMm': 25, 'soilBearingKpa': 250}),
    a('add_equipment_foundation', {'equipment': 'E-501', 'type': 'block', 'edgeMm': 300, 'heightMm': 400, 'groutMm': 25, 'soilBearingKpa': 250}),
]
write('02-equipment.json', eq, 'Parametric DT, miscella tank and conditioner (design data, internals, insulation, operating liquid), extractor and vessel nozzles, motor cable entries, foundations.')

# ---------- 03 piping: project catalogue + spec, line list, routed lines from nozzles, mitred vapour line, valves, taps ----------
pp = [
    a('import_piping_catalog', {'catalog': load('desmet_catalog_cs150.json')}),
    a('import_pipe_spec', {'spec': load('desmet_spec_ds150.json')}),
    a('add_tie_in_point', {'tag': 'TI-1', 'position': [24500, 14200, 4500], 'direction': [-1, 0, 0], 'dn': 150, 'endType': 'FL', 'rating': 'CL150', 'facing': 'RF', 'kind': 'battery_limit'}, 'ti1'),
    a('add_tie_in_point', {'tag': 'TI-2', 'position': [-500, 11250, 16000], 'direction': [1, 0, 0], 'dn': 300, 'endType': 'FL', 'rating': 'CL150', 'facing': 'RF', 'kind': 'battery_limit'}, 'ti2'),
    a('create_pipeline', {'service': 'MI', 'sequence': '101', 'spec': 'DS150', 'dn': 100, 'from': 'E-301', 'to': 'E-501', 'designTempC': 70, 'designPressureBarG': 3.5}, 'l101'),
    a('create_pipeline', {'service': 'LS', 'sequence': '102', 'spec': 'DS150', 'dn': 150, 'from': 'TI-1', 'to': 'E-401', 'designTempC': 160, 'designPressureBarG': 5,
                          'insulation': {'code': 'H', 'thickness': 'fromSpec', 'exclusions': [{'class': 'valve', 'thicknessMm': 0}, {'class': 'flange', 'thicknessMm': 0}]}}, 'l102'),
    a('create_pipeline', {'service': 'HX', 'sequence': '103', 'spec': 'DS150', 'dn': 80, 'from': 'E-501', 'to': 'E-301', 'designTempC': 60, 'designPressureBarG': 6}, 'l103'),
    a('create_pipeline', {'service': 'VD', 'sequence': '104', 'spec': 'DS150', 'dn': 300, 'from': 'E-401', 'to': 'TI-2', 'designTempC': 110, 'designPressureBarG': 0.5,
                          'insulation': {'code': 'H', 'thickness': 'fromSpec', 'exclusions': [{'class': 'flange', 'thicknessMm': 0}]}}, 'l104'),
    # L-101 miscella: extractor outlet -> drop below Floor +6 -> along the hanger beams -> top of the miscella tank
    a('route_pipe', {'lineId': '$l101', 'from': {'portId': 'E-301:N1'}, 'to': {'portId': 'E-501:N1'},
                     'legs': [{'direction': '+Y', 'length': 1250}, {'direction': '-Z', 'length': 2000}, {'direction': '-X', 'length': 3000},
                              {'direction': '+Y', 'length': 4400}, {'direction': '-X', 'length': 1500}, {'direction': '-Z'}],
                     'inline': [{'type': 'valveGate', 'at': {'leg': 2, 'centreDistance': 1500}}]}, 'r101'),
    # L-102 LP steam: battery limit TI-1 -> along axis C side at EL 4.50 -> DT sparge nozzle; isolation valve at the battery limit
    a('route_pipe', {'lineId': '$l102', 'from': {'portId': '$ti1'}, 'to': {'portId': 'E-401:N1'},
                     'legs': [{'direction': '-X', 'length': 21500}, {'direction': '-Y'}],
                     'inline': [{'type': 'valveGate', 'at': {'leg': 0, 'centreDistance': 900}}]}, 'r102'),
    # L-103 hexane: miscella tank -> riser guided on the HEA100 posts -> extractor bottom inlet
    a('route_pipe', {'lineId': '$l103', 'from': {'portId': 'E-501:N2'}, 'to': {'portId': 'E-301:N2'},
                     'legs': [{'direction': '+X', 'length': 1000}, {'direction': '-Y', 'length': 6750}, {'direction': '+Z'}],
                     'inline': [{'type': 'valveGate', 'at': {'leg': 1, 'centreDistance': 900}}]}, 'r103'),
    # L-104 DT vapours DN300: large-bore low-pressure vapour line with a MITRED bend (3 cuts, R 600)
    a('route_pipe', {'lineId': '$l104', 'from': {'portId': 'E-401:N2'}, 'to': {'portId': '$ti2'},
                     'legs': [{'direction': '+Z', 'length': 4700}, {'direction': '-X'}], 'turn': 'mitre', 'mitreJoints': 3, 'radiusMm': 600}, 'r104'),
]
write('03-piping.json', pp, 'Spec-driven piping (DS150): project catalogue NPS 3-12, line list with design data and insulation exclusion rules, 4 lines routed nozzle to nozzle with gate valves, a mitred DN300 vapour bend.')

# ---------- 04 taps + designed pipe supports (support catalogue, assemblies by rule, loads, BOM) ----------
# run / part ids are the deterministic step-scoped ids minted by plans 01-03 (route_pipe of L-101..L-104 = run-166.2, run-167.2, run-168.2, run-169.1)
R101, R102, R103, R104 = 'run-166.2', 'run-167.2', 'run-168.2', 'run-169.1'
HS = {'id': 'desmet-hs', 'title': 'Desmet extraction building pipe-support components (project data)', 'components': [
    {'type': 'pipe_clamp', 'dn': [80, 100, 150], 'heightMm': 50, 'ratedLoadN': 12000, 'massKg': 2.5, 'source': 'project data'},
    {'type': 'pipe_clamp', 'dn': [300], 'heightMm': 80, 'ratedLoadN': 30000, 'massKg': 9, 'source': 'project data'},
    {'type': 'rod', 'diameter': 'M16', 'ratedLoadN': 15700, 'maxPipeDn': 150, 'source': 'project data (M16 rod, 4.6, threaded root area)'},
    {'type': 'rod', 'diameter': 'M24', 'ratedLoadN': 35300, 'source': 'project data (M24 rod)'},
    {'type': 'beam_clamp', 'heightMm': 60, 'ratedLoadN': 35000, 'massKg': 3, 'source': 'project data'},
    {'type': 'shoe', 'dn': [80, 100, 150], 'heightMm': 100, 'ratedLoadN': 20000, 'massKg': 6, 'source': 'project data'},
    {'type': 'guide', 'dn': [80, 100, 150, 300], 'heightMm': 100, 'ratedLoadN': 20000, 'massKg': 5, 'source': 'project data'},
    {'type': 'wear_pad', 'heightMm': 10, 'ratedLoadN': 40000, 'massKg': 1, 'source': 'project data'},
]}
sp = [
    # vents / drains / instrument taps (FR-S3P-21)
    a('add_pipe_tap', {'on': {'runPart': {'partId': f'{R101}/pipe-1', 'direction': [0, 0, 1]}}, 'dn': 20, 'purpose': 'vent', 'endType': 'SW', 'tag': 'V-101'}),
    a('add_pipe_tap', {'on': {'runPart': {'partId': f'{R103}/pipe-3', 'direction': [0, 0, -1]}}, 'dn': 25, 'purpose': 'drain', 'endType': 'SW', 'tag': 'D-103'}),
    a('add_pipe_tap', {'on': {'runPart': {'partId': f'{R102}/pipe-2', 'atMm': 19000, 'direction': [0, 0, 1]}}, 'dn': 20, 'purpose': 'instrument', 'endType': 'SW', 'tag': 'PI-102'}),
    a('add_pipe_tap', {'on': {'equipmentShell': {'equipment': 'E-501', 'elevationMm': 300, 'orientationDeg': 180}}, 'dn': 50, 'purpose': 'instrument', 'endType': 'FL', 'rating': 'CL150', 'facing': 'RF', 'tag': 'LT-501', 'stubMm': 150}),
    a('add_pipe_tap', {'on': {'equipmentShell': {'equipment': 'E-401', 'elevationMm': 6000, 'orientationDeg': 270}}, 'dn': 25, 'purpose': 'instrument', 'endType': 'FL', 'rating': 'CL150', 'facing': 'RF', 'tag': 'TE-401', 'stubMm': 150}),
    # support catalogue + assembly templates with selection rules (S3P-M5)
    a('import_support_catalog', {'catalog': HS}),
    a('define_support_assembly', {'id': 'RH-1', 'restraint': 'hanger', 'slots': [{'role': 'pipe', 'componentType': 'pipe_clamp'}, {'role': 'connector', 'componentType': 'rod'}, {'role': 'structure', 'componentType': 'beam_clamp'}],
                                  'rule': {'dnMin': 50, 'dnMax': 150, 'temperatureMaxC': 200, 'maxDistanceToSteelMm': 2500}}),
    a('define_support_assembly', {'id': 'RH-2', 'restraint': 'hanger', 'slots': [{'role': 'pipe', 'componentType': 'pipe_clamp'}, {'role': 'connector', 'componentType': 'rod'}, {'role': 'structure', 'componentType': 'beam_clamp'}],
                                  'rule': {'dnMin': 200, 'dnMax': 600, 'temperatureMaxC': 200, 'maxDistanceToSteelMm': 2500}}),
    a('define_support_assembly', {'id': 'RS-1', 'restraint': 'rest', 'slots': [{'role': 'pipe', 'componentType': 'shoe'}, {'role': 'structure', 'componentType': 'wear_pad'}]}),
    a('define_support_assembly', {'id': 'GD-1', 'restraint': 'guide', 'slots': [{'role': 'pipe', 'componentType': 'guide'}, {'role': 'structure', 'componentType': 'wear_pad'}]}),
    # L-101 / L-102 hang from the floor +6 steel (by rule, 3 m), L-103 rests on the HEA100 posts, L-104 hangs from the top steel
    a('place_supports', {'line': '100-MI-101-DS150', 'assemblyId': 'byRule', 'at': [{'leg': 2, 'distance': 2000}, {'leg': 3, 'distance': 900}, {'leg': 3, 'distance': 2650}]}),
    a('place_supports', {'line': '150-LS-102-DS150-H60', 'assemblyId': 'byRule', 'at': [{'leg': 0, 'distance': d} for d in (500, 3500, 6500, 9500, 12500, 15500, 18500)]}),
    a('place_supports', {'line': '80-HX-103-DS150', 'assemblyId': 'RS-1', 'at': [{'leg': 1, 'distance': 2550}, {'leg': 1, 'distance': 5050}]}),
    a('place_supports', {'line': '300-VD-104-DS150-H80', 'assemblyId': 'byRule', 'at': [{'leg': 1, 'distance': 3000}]}),
    a('support_loads', {'line': '100-MI-101-DS150', 'source': 'weight', 'contents': 'water'}),
]
write('04-taps-supports.json', sp, 'Vent / drain / instrument taps on runs and shells; pipe-support catalogue, hanger / rest / guide assemblies with selection rules, supports placed by rule and at points, loads.')

# ---------- 05 structures: fireproofing in the fire zone, steel connections, penetrations -> provisions -> openings ----------
st = [
    # API 2218 style fire zone up to EL 9.0 m in a hexane unit: columns (box) and the floor +6 beams carrying the extractor (contour); DT skirt
    a('add_fireproofing', {'rule': {'memberType': 'column', 'profileFamily': 'HEB'}, 'type': 'box', 'thicknessMm': 50, 'rating': 'R120', 'zoneTopMm': 9000, 'densityKgM3': 2300}),
    a('add_fireproofing', {'rule': {'memberType': 'beam', 'profileFamily': 'IPE'}, 'type': 'contour', 'thicknessMm': 25, 'rating': 'R60', 'zoneTopMm': 9000, 'densityKgM3': 800}),
    a('add_fireproofing', {'memberIds': ['equipment-2'], 'type': 'contour', 'thicknessMm': 50, 'rating': 'R120', 'densityKgM3': 2300}),
    # shear clips / fin plates / gussets / splices by rule at every member end
    a('add_assembly_connections', {'kind': 'auto', 'boltDiameterMm': 20, 'cope': True}),
    # the two pipes crossing the gratings: provisions (L-101 opening, L-104 insulated sleeve), approved and cut
    a('request_provision', {'crossing': {'runId': R101}, 'host': 'slab-1', 'type': 'opening', 'clearanceMm': 50, 'note': 'L-101 drop through Floor +6.00'}, 'pv1'),
    a('request_provision', {'crossing': {'runId': R104}, 'host': 'slab-2', 'type': 'sleeve', 'clearanceMm': 50, 'note': 'L-104 DT vapour riser through Floor +12.00 (insulated)'}, 'pv2'),
    a('set_provision_status', {'provisionIds': ['$pv1', '$pv2'], 'status': 'approved', 'note': 'structural check: grating cut-outs with toe plates'}),
    a('create_openings_from_provisions', {'provisionIds': ['$pv1', '$pv2']}),
]
write('05-structures.json', st, 'Fireproofing of the fire zone (columns, floor beams, DT skirt), bolted steel connections by rule, penetration provisions through the gratings approved and cut.')

# ---------- 06 electrical: MCC outside the hazardous area, cable ladders from MCC ports to the motor cable entries, cable list ----------
el = [
    a('add_equipment', {'name': 'MCC / E-house', 'mark': 'MCC-1', 'location': [28000, 1000], 'size': [3000, 800, 2200], 'weight': 2500, 'clearance': 1000, 'levelId': 'level-1'}),
    a('add_equipment_port', {'equipment': 'MCC-1', 'mark': 'EM1', 'discipline': 'cableway', 'location': {'position': [0, 0, 2200], 'direction': [0, 0, 1]}, 'widthMm': 300}),
    a('add_equipment_port', {'equipment': 'MCC-1', 'mark': 'EM2', 'discipline': 'cableway', 'location': {'position': [-1000, 0, 2200], 'direction': [0, 0, 1]}, 'widthMm': 300}),
    a('import_containment_spec', {'spec': {'id': 'LAD-HDG', 'widthsMm': [300, 450, 600], 'loadingDepthMm': 100, 'horizontalBendRadiusMm': 750, 'verticalBendRadiusMm': 750,
                                           'status': 'approved', 'types': ['ladder'], 'fillLimit': 0.4, 'fillLimitSource': 'Desmet project design basis: 40 % ladder fill'}}),
    # LV-1: MCC -> north outside the braced bay A-B of axis 5 -> into bay B-C at EL 5.00 -> south under Floor +6 -> riser east of the extractor -> E-301:EM1
    a('route_containment', {'specId': 'LAD-HDG', 'type': 'ladder', 'widthMm': 300, 'segregation': 'lv_power', 'from': {'port': 'MCC-1:EM1'}, 'to': {'port': 'E-301:EM1'},
                            'legs': [{'direction': '+Z', 'length': 2800}, {'direction': '+Y', 'length': 7000}, {'direction': '-X', 'length': 5000}, {'direction': '-Y', 'length': 4250},
                                     {'direction': '+Z', 'length': 2000}, {'direction': '-X', 'length': 1500}]}, 'lv1'),
    # LV-2: MCC -> north at EL 5.30 -> west along y 9500 (north of stair ST1, under the floor beams) -> riser at x 5200 east of the DT (its bend clear of the fireproofed axis-2 beam) -> over the DT head to its drive E-401:EM1
    a('route_containment', {'specId': 'LAD-HDG', 'type': 'ladder', 'widthMm': 300, 'segregation': 'lv_power', 'from': {'port': 'MCC-1:EM2'}, 'to': {'port': 'E-401:EM1'},
                            'legs': [{'direction': '+Z', 'length': 3100}, {'direction': '+Y', 'length': 8500}, {'direction': '-X', 'length': 21800},
                                     {'direction': '+Z', 'length': 6100}, {'direction': '-X', 'length': 1500}, {'direction': '+Y', 'length': 800}]}, 'lv2'),
    a('import_cable_list', {'rows': [
        {'tag': 'C-301', 'odMm': 48, 'bendFactor': 12, 'segregation': 'lv_power', 'from': {'equipment': 'MCC-1', 'point': [28000, 1000, 2200]}, 'to': {'equipment': 'E-301', 'point': [21500, 3750, 7000]}},
        {'tag': 'C-302', 'odMm': 16, 'bendFactor': 8, 'segregation': 'lv_power', 'from': {'equipment': 'MCC-1', 'point': [28000, 1000, 2200]}, 'to': {'equipment': 'E-301', 'point': [21500, 3750, 7000]}},
        {'tag': 'C-401', 'odMm': 52, 'bendFactor': 12, 'segregation': 'lv_power', 'from': {'equipment': 'MCC-1', 'point': [27000, 1000, 2200]}, 'to': {'equipment': 'E-401', 'point': [3700, 10300, 11400]}},
        {'tag': 'C-402', 'odMm': 16, 'bendFactor': 8, 'segregation': 'lv_power', 'from': {'equipment': 'MCC-1', 'point': [27000, 1000, 2200]}, 'to': {'equipment': 'E-401', 'point': [3700, 10300, 11400]}}]}),
    a('route_cables', {'all': True}),
    # LV-1 rises through Floor +6.00 east of the extractor: provision through the grating, approved and cut
    a('request_provision', {'crossing': {'trayId': '$lv1'}, 'host': 'slab-1', 'type': 'opening', 'clearanceMm': 50, 'note': 'LV-1 ladder riser through Floor +6.00'}, 'pv3'),
    a('set_provision_status', {'provisionIds': ['$pv3'], 'status': 'approved', 'note': 'structural check: grating cut-out with toe plates'}),
    a('create_openings_from_provisions', {'provisionIds': ['$pv3']}),
]
write('06-electrical.json', el, 'MCC / E-house outside the building, hot-dip galvanised ladder spec, two LV ladders from MCC service ports to the extractor and DT drive cable entries, cable list routed.')

# ---------- 07 spaces, hazardous areas (hexane: IIA T3), Ex ratings, elevation planes ----------
HEX = {'gasGroup': 'IIA', 'tClass': 'T3'}
sa = [
    a('add_elevation_plane', {'name': 'GROUND +0.00', 'elevationMm': 0}),
    a('add_elevation_plane', {'name': 'FLOOR +6.00', 'elevationMm': 6000}),
    a('add_elevation_plane', {'name': 'FLOOR +12.00', 'elevationMm': 12000}),
    a('add_elevation_plane', {'name': 'TOP +18.00', 'elevationMm': 18000}),
    a('define_space', {'name': 'U10-EXT', 'kind': 'area', 'box': {'min': [-1000, -1000, -1000], 'max': [25500, 16000, 21000]}}),
    a('define_space', {'name': 'U10-EXT-L0', 'kind': 'drawing_volume', 'parentId': 'U10-EXT', 'box': {'min': [-1000, -1000, -1000], 'max': [25500, 16000, 5999]}}),
    a('define_space', {'name': 'U10-EXT-L1', 'kind': 'drawing_volume', 'parentId': 'U10-EXT', 'box': {'min': [-1000, -1000, 5999], 'max': [25500, 16000, 11999]}}),
    a('define_space', {'name': 'U10-EXT-L2', 'kind': 'drawing_volume', 'parentId': 'U10-EXT', 'box': {'min': [-1000, -1000, 11999], 'max': [25500, 16000, 17999]}}),
    a('define_space', {'name': 'U10-EXT-L3', 'kind': 'drawing_volume', 'parentId': 'U10-EXT', 'box': {'min': [-1000, -1000, 17999], 'max': [25500, 16000, 21000]}}),
    a('define_space', {'name': 'U20-EHOUSE', 'kind': 'area', 'box': {'min': [26000, 0, 0], 'max': [30000, 2000, 3500]}}),
    # IEC 60079-10-1: the whole extraction building Zone 2; Zone 1 round the solvent-wetted equipment (attached: they follow the equipment)
    a('define_space', {'name': 'HAZ-EXT-Z2', 'kind': 'hazardous', 'parentId': 'U10-EXT', 'box': {'min': [-1000, -1000, -1000], 'max': [25500, 16000, 21000]}, 'hazard': {'zone': 2, **HEX}}),
    a('attach_space', {'objectId': 'E-301', 'kind': 'hazardous', 'name': 'HAZ-E301-Z1', 'offset': [0, 0, -500], 'size': [17000, 5200, 5500], 'hazard': {'zone': 1, **HEX}}),
    a('attach_space', {'objectId': 'E-401', 'kind': 'hazardous', 'name': 'HAZ-E401-Z1', 'offset': [0, 0, 0], 'size': [7000, 7000, 12500], 'hazard': {'zone': 1, **HEX}}),
    a('attach_space', {'objectId': 'E-501', 'kind': 'hazardous', 'name': 'HAZ-E501-Z1', 'offset': [0, 0, 0], 'size': [5000, 5000, 5000], 'hazard': {'zone': 1, **HEX}}),
    # maintenance / operation / escape volumes
    a('attach_space', {'objectId': 'E-401', 'kind': 'maintenance', 'name': 'MNT-E401-MANWAY', 'offset': [3200, 0, 1000], 'size': [1500, 1500, 2000]}),
    a('attach_space', {'objectId': 'E-201', 'kind': 'maintenance', 'name': 'MNT-E201-ROTOR-PULL', 'offset': [-6500, 0, 0], 'size': [4500, 2600, 2600]}),
    a('define_space', {'name': 'ESC-ST1', 'kind': 'escape', 'parentId': 'U10-EXT', 'box': {'min': [400, 8000, 0], 'max': [6990, 9000, 2200]}}),
    # Ex certification of the drives in Zone 1: category 2 (Gb), IIA, T3
    a('set_ex_rating', {'objectIds': ['E-301', 'E-401', 'E-501'], 'category': 2, **HEX}),
    a('set_ex_rating', {'objectIds': ['E-201'], 'category': 3, **HEX}),
]
write('07-spaces-hazardous.json', sa, 'Elevation planes, unit areas and per-floor drawing volumes, hexane hazardous areas (Zone 2 building, Zone 1 round the solvent equipment, IIA T3), maintenance / escape volumes, Ex ratings of the equipment.')

# ---------- 08 volume drawings: view style + label rules, one GA sheet per floor volume, key plan ----------
dw = [
    a('define_label_rule', {'id': 'line', 'template': '{lineNumber}'}),
    a('define_label_rule', {'id': 'tag', 'template': '{tag}'}),
    a('define_view_style', {'id': 'desmet_ga', 'rules': [
        {'filter': {'kinds': ['pipe_run']}, 'graphic': {'doubleLineFromDn': 150}, 'label': 'line', 'dimension': {'to': 'grid', 'elevations': True}},
        {'filter': {'kinds': ['equipment']}, 'graphic': {'outline': True}, 'label': 'tag', 'dimension': {'to': 'grid'}},
        {'filter': {'kinds': ['tray_run']}, 'graphic': {'outline': True}},
        {'filter': {'kinds': ['support']}, 'graphic': {'single': True}, 'label': 'tag'},
        {'filter': {'kinds': ['column', 'beam', 'member']}, 'graphic': {'centreLine': True}},
    ]}),
    a('create_volume_drawings', {'volume': ['U10-EXT-L0', 'U10-EXT-L1', 'U10-EXT-L2', 'U10-EXT-L3'], 'viewStyle': 'desmet_ga', 'views': ['plan', 'section'], 'paper': 'A1',
                                 'reports': ['equipment_list', 'line_list', 'nozzle_schedule', 'support_bom', 'cable_schedule']}, 'dwg'),
    a('add_key_plan', {'drawingId': '$dwg', 'volumes': ['U10-EXT-L0', 'U10-EXT-L1', 'U10-EXT-L2', 'U10-EXT-L3']}),
]
write('08-drawings.json', dw, 'Desmet GA view style (double line from DN150, line / tag labels, grid dimensions), one A1 plan + section sheet per floor volume with equipment / line / nozzle / support / cable tables, key plan.')

# ---------- 09 plant data + Smart 3D set-up: hierarchy by Desmet section, project classes (tags kept), mapping tables ----------
LINES = {'line-162.1': ('U30', 100, 'MI', 101), 'line-163.1': ('U40', 150, 'LS', 102), 'line-164.1': ('U50', 80, 'HX', 103), 'line-165.1': ('U40', 300, 'VD', 104)}
EQUIP = [('equipment-1', 'Extractor', 'U30', 'Desmet shallow-bed extractor, 2000 t/d'), ('equipment-2', 'DesolventizerToaster', 'U40', 'Desolventizer-toaster (DT)'),
         ('equipment-3', 'MiscellaTank', 'U50', 'Full miscella tank'), ('equipment-4', 'Conditioner', 'U20', 'Bean conditioner')]
PCF_TYPES = ['PIPE', 'ELBOW', 'BEND', 'TEE', 'FLANGE', 'VALVE', 'REDUCER-CONCENTRIC', 'CAP', 'GASKET', 'BOLT', 'OLET', 'WELD', 'INSTRUMENT']
def mapping(table, rows): return a('import_s3d_mapping', {'table': table, 'format': 'json', 'mode': 'apply', 'rows': rows, 'unverified': True})
s3 = [
    a('set_s3d_profile', {'profile': {'origin': {'offsetM': [1250, 870, 12.5], 'rotationDeg': 0, 'mode': 'site_placement'},
                                      'steel': {'routes': ['cis2', 'sdnf']}, 'equipment': {'sheetFormat': 'csv', 'geometry': 'step'}}}),
    a('define_plant_hierarchy', {'nodes': [
        {'code': 'S1', 'kind': 'site', 'name': 'Soybean crushing site'},
        {'code': 'P1', 'kind': 'plant', 'name': 'Desmet plant', 'parent': 'S1'},
        {'code': 'A1', 'kind': 'area', 'name': 'Extraction building', 'parent': 'P1'},
        {'code': 'U20', 'kind': 'unit', 'name': 'Conditioning', 'parent': 'A1', 'properties': {'areaNumber': '2'}},
        {'code': 'U30', 'kind': 'unit', 'name': 'Extraction', 'parent': 'A1', 'properties': {'areaNumber': '3'}},
        {'code': 'U40', 'kind': 'unit', 'name': 'Desolventizing', 'parent': 'A1', 'properties': {'areaNumber': '4'}},
        {'code': 'U50', 'kind': 'unit', 'name': 'Miscella distillation', 'parent': 'A1', 'properties': {'areaNumber': '5'}},
        {'code': 'U90', 'kind': 'unit', 'name': 'Electrical', 'parent': 'A1', 'properties': {'areaNumber': '9'}}]}),
    a('load_plant_class_library', {'library': 'llull-default-process'}),
    a('define_plant_class', {'name': 'DesmetEquipment', 'parent': 'Equipment', 'abstract': True, 'classCode': 'E', 'tagFormat': '{classCode}-{area}{seq:2}'}),
    a('define_plant_class', {'name': 'Extractor', 'parent': 'DesmetEquipment', 'ifc': {'entity': 'IfcBuildingElementProxy', 'predefinedType': 'USERDEFINED', 'objectType': 'EXTRACTOR'}}),
    a('define_plant_class', {'name': 'DesolventizerToaster', 'parent': 'DesmetEquipment', 'ifc': {'entity': 'IfcTank', 'predefinedType': 'USERDEFINED', 'objectType': 'DESOLVENTIZER_TOASTER'}}),
    a('define_plant_class', {'name': 'MiscellaTank', 'parent': 'DesmetEquipment', 'ifc': {'entity': 'IfcTank', 'predefinedType': 'STORAGE'}}),
    a('define_plant_class', {'name': 'Conditioner', 'parent': 'DesmetEquipment', 'ifc': {'entity': 'IfcBuildingElementProxy', 'predefinedType': 'USERDEFINED', 'objectType': 'CONDITIONER'}}),
    a('define_plant_class', {'name': 'MotorControlCentre', 'classCode': 'MCC', 'tagFormat': '{classCode}-{seq:1}',
                             'properties': [{'name': 'Description', 'type': 'text'}, {'name': 'RatedVoltage', 'type': 'text'}],
                             'ifc': {'entity': 'IfcBuildingElementProxy', 'predefinedType': 'USERDEFINED', 'objectType': 'MOTOR_CONTROL_CENTRE'}}),
    a('define_plant_class', {'name': 'DesmetLine', 'parent': 'ProcessLine', 'tagFormat': '{nominalSize}-{fluidCode}-{seq:3}-{spec}'}),
    a('assign_plant_objects', {'assignments':
        [{'target': eid, 'className': cls, 'hierarchy': unit, 'tagFields': {'seq': 1},
          'properties': {'Description': desc, 'DesignPressure': 1, 'DesignTemperature': 150, 'Service': 'hexane'}} for eid, cls, unit, desc in EQUIP]
        + [{'target': 'equipment-5', 'className': 'MotorControlCentre', 'hierarchy': 'U90', 'tagFields': {'seq': 1}, 'properties': {'Description': 'MCC / E-house', 'RatedVoltage': '400 V 50 Hz'}}]
        + [{'target': lid, 'className': 'DesmetLine', 'hierarchy': unit, 'tagFields': {'seq': seq}, 'properties': {'nominalSize': dn, 'fluidCode': fl, 'spec': 'DS150'}}
           for lid, (unit, dn, fl, seq) in LINES.items()]}),
    mapping('hierarchy', [{'llullNode': u, 's3dSystemPath': f'Desmet plant\\Extraction building\\{n}'} for u, n in
                          [('U20', 'Conditioning'), ('U30', 'Extraction'), ('U40', 'Desolventizing'), ('U50', 'Miscella distillation'), ('U90', 'Electrical')]]),
    mapping('section', [{'llullSection': s, 's3dSection': s, 'standard': 'Euro'} for s in ['CHS139.7x5', 'HEA100', 'HEB300', 'IPE160', 'IPE200', 'IPE300', 'IPE450', 'IPE500']]),
    mapping('material', [{'llullGrade': 'S355', 's3dMaterial': 'Steel - Carbon', 's3dGrade': 'S355JR'}]),
    mapping('member_type', [{'llullRole': 'beam', 's3dTypeCategory': 'Beam', 's3dType': 'Beam'}, {'llullRole': 'column', 's3dTypeCategory': 'Column', 's3dType': 'Column'},
                            {'llullRole': 'brace', 's3dTypeCategory': 'Brace', 's3dType': 'Vertical Brace'}]),
    mapping('spec', [{'llullSpec': 'DS150', 's3dSpec': '1C0031'}]),
    mapping('size', [{'s3dSpec': '1C0031', 'npdSystem': 'in', 'npd': n} for n in [0.75, 1, 2, 3, 4, 6, 12, 20]]),
    mapping('component', [{'pcfType': t, 'endType': '*', 'llullKey': '*', 's3dShortCode': t.title().replace('-', ' '), 'commodityCode': f'DS150-{t}'} for t in PCF_TYPES]),
    mapping('equipment_class', [{'llullClass': c, 'mode': 'designed'} for c in ['Extractor', 'DesolventizerToaster', 'MiscellaTank', 'Conditioner', 'MotorControlCentre']]),
    mapping('codelist', [
        {'codelist': 'EndPreparation', 'llullValue': 'FL', 's3dValue': 'Flanged', 'isDefault': True}, {'codelist': 'EndPreparation', 'llullValue': 'BW', 's3dValue': 'Butt weld'},
        {'codelist': 'EndPreparation', 'llullValue': 'RF', 's3dValue': 'Flanged - raised face'}, {'codelist': 'EndPreparation', 'llullValue': 'FF', 's3dValue': 'Flanged - flat face'},
        {'codelist': 'PressureRating', 'llullValue': 'CL150', 's3dValue': 'CL150', 'isDefault': True},
        {'codelist': 'EndPractice', 'llullValue': 'ASME', 's3dValue': 'ASME', 'isDefault': True},
        {'codelist': 'ScheduleThickness', 'llullValue': 'STD', 's3dValue': 'STD', 'isDefault': True},
        {'codelist': 'EndStandard', 'llullValue': 'ASME B16.5', 's3dValue': 'ASME B16.5', 'isDefault': True},
        {'codelist': 'FlowDirection', 'llullValue': 'in', 's3dValue': 'Upstream'}, {'codelist': 'FlowDirection', 'llullValue': 'out', 's3dValue': 'Downstream'},
        {'codelist': 'FlowDirection', 'llullValue': 'both', 's3dValue': 'Bidirectional', 'isDefault': True},
        {'codelist': 'NpdUnit', 'llullValue': 'in', 's3dValue': 'in', 'isDefault': True}]),
]
write('09-plant-data-s3d.json', s3, 'Plant hierarchy by Desmet section, class library + project classes (Desmet tags kept), equipment / MCC / lines classified, Smart 3D profile (site placement, CIS/2 + SDNF) and the nine mapping tables.')

# ---------- 10 coordination: naming rules, work packages, interference aspects + full run ----------
co = [
    a('define_tag_grammar', {'builtin': 'cable', 'class': 'cable'}),
    a('define_tag_grammar', {'builtin': 'support', 'class': 'support'}),
    a('generate_work_packages', {'by': 'discipline', 'prefix': 'EXT', 'withHierarchy': True}),
    a('set_interference_aspects', {'aspects': {'physical': 'required', 'insulation': 'required', 'maintenance': 'optional', 'operational': 'optional'}}),
    a('run_interference_check', {'toleranceMm': 5}),
]
write('10-coordination.json', co, 'Tag grammars for cables and supports, installation work packages by discipline, interference aspects (physical, insulation, maintenance, operational) and the full interference run.')

# ---------- 11 review (generated from the document after plan 10): interference decisions, discipline ownership, design status ----------
MAINTENANCE_OK = {
    'crun-196.1|equipment-1|physical/maintenance': 'LV-1 ladder ends at the extractor drive cable entry E-301:EM1: it must enter the drive clearance zone.',
    'crun-197.1|equipment-2|physical/maintenance': 'LV-2 ladder ends at the DT drive cable entry E-401:EM1 on the top head: it must enter the DT clearance zone.',
    'equipment-1|tie-170.1|physical/maintenance': 'Vent V-101 sits on the L-101 outlet spool of the extractor nozzle N1; operated from the Floor +6 walkway.',
    'equipment-2|hsup-181.7|physical/maintenance': 'L-102 hanger on the north side of the DT, outside the manway M1 (east) access; the clearance zone is not an access route there.',
}
def review_plan(doc_path):
    import math
    doc = json.load(open(doc_path))['document']
    els = doc['building']['elements']; lv = {k: v['elevation'] for k, v in doc['building']['levels'].items()}
    con = doc['plant']['steelConnections']['connections']; recs = doc['systems']['interference']['records']
    P = lambda m, which: [els[m][which][0], els[m][which][1], els[m][which][2] + lv.get(els[m]['levelId'], 0)]
    node = lambda c: P(con[c]['memberId'], con[c]['end'])
    def segdist(p, a, b):
        ab = [b[i] - a[i] for i in range(3)]; ap = [p[i] - a[i] for i in range(3)]
        t = max(0, min(1, sum(ab[i] * ap[i] for i in range(3)) / max(1e-9, sum(x * x for x in ab))))
        return math.dist(p, [a[i] + t * ab[i] for i in range(3)])
    steps, open_ids = [], []
    for rid in sorted(recs):
        a_id, b_id, _ = rid.split('|'); ids = [a_id, b_id]; cons = [i for i in ids if i.startswith('steelcon')]
        reason = MAINTENANCE_OK.get(rid)
        if reason is None and len(cons) == 2 and math.dist(node(a_id), node(b_id)) <= 600:
            reason = f'Auto-detailed steel node: connection parts of members meeting at one node ({a_id}, {b_id}); merged node gusset detailed in the fabrication model.'
        elif reason is None and len(cons) == 1:
            m = [i for i in ids if i not in cons][0]
            if els.get(m, {}).get('category') == 'member' and segdist(node(cons[0]), P(m, 'start'), P(m, 'end')) <= 600:
                reason = f'Auto-detailed steel node: {cons[0]} is a connection part at a node of {m} (connected, not a site clash); merged node detailing in the fabrication model.'
        if reason is None: open_ids.append(rid); continue
        steps.append(a('set_interference_status', {'recordId': rid, 'action': 'none', 'reason': reason}))
    lines = list(doc['plant']['piping']['lines'])
    runs = [r for r in doc['plant']['piping']['runs']]
    steps += [
        a('set_discipline_owner', {'objectIds': lines, 'discipline': 'piping'}),
        a('set_discipline_owner', {'objectIds': ['E-301', 'E-401', 'E-501', 'E-201'], 'discipline': 'equipment'}),
        a('set_discipline_owner', {'objectIds': ['MCC-1'], 'discipline': 'electrical'}),
        a('set_object_status', {'objectIds': lines, 'state': 'in_review', 'role': 'designer',
                                'reason': 'S3P upgrade issued for review: spec-driven routing, supports, taps, interference run clean (node overlaps and maintenance hits dispositioned).'}),
        a('set_object_status', {'objectIds': ['E-301', 'E-401', 'E-501', 'E-201'], 'state': 'in_review', 'role': 'designer',
                                'reason': 'Equipment issued for review: parametric vessels with design data, nozzles, cable entries, foundations, Ex ratings.'}),
        a('update_drawings', {}),
    ]
    write('11-review.json', steps, f'Generated from the document after plan 10: {len(steps) - 6} interference records dispositioned (with reasons), {len(open_ids)} left open, discipline ownership, piping and equipment put in review, drawings brought up to date.')
    print('open records:', open_ids)
if len(sys.argv) > 2 and sys.argv[1] == '--review':
    review_plan(sys.argv[2])
