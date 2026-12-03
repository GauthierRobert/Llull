#!/usr/bin/env python3
"""Generator of the S3P upgrade stages of the sugar factory (plant-18 .. plant-25).

The plans apply on the document built by stages 1 .. 17. Ids are the deterministic step-scoped ids those stages mint,
so the generator only needs the stage 17 document to read members, profiles and line sizes:

    python3 docs/demo/sugar-factory/s3p/build_plans.py <stage-17 document>
    python3 docs/demo/sugar-factory/s3p/build_plans.py --review <stage-24 document>   # interference decisions (plant-25)
    npx prettier --write docs/demo/sugar-factory/plant-*.plan.json                       # the committed plans are Prettier-formatted
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.dirname(HERE)


def a(command, params, alias=None):
    step = {'command': command, 'params': params}
    if alias:
        step['as'] = alias
    return step


def write(name, actions, description):
    with open(os.path.join(OUT, name), 'w') as f:
        json.dump({'description': description, 'actions': actions}, f, indent=1)
        f.write('\n')
    print(f'{name}: {len(actions)} step(s)')


def load_doc(path):
    return json.load(open(path))['document']


# ---------------------------------------------------------------- 18 foundations, steel connections, fireproofing
PUMPS = ['P-2%02d' % n for n in range(1, 15)] + ['P-101A', 'P-101B', 'P-102A', 'P-401', 'P-601', 'P-901A', 'P-901B', 'P-902A', 'P-902B',
                                                  'P-811A', 'P-811B', 'P-812A', 'P-812B', 'P-251', 'P-252']
# deeper blocks under the heavy pumps: concrete >= 3 x machine mass (EQF_MASS_RATIO), 5 % margin, rounded up to 50 mm
HEAVY_PUMP_BLOCK = {'P-101A': 700, 'P-101B': 700, 'P-252': 750, 'P-901A': 1000, 'P-901B': 1000, 'P-902A': 1000, 'P-902B': 1000, 'P-812A': 1300, 'P-812B': 1300}
TANKS = ['T-101', 'T-102', 'T-601', 'T-901', 'T-811', 'T-251', 'T-252']
SKIRTED = ['E-301', 'E-302', 'E-303', 'E-304', 'E-305', 'C-301', 'SU-251']
LEGGED = ['VP-401', 'VP-402', 'VP-403', 'VP-404']
SADDLED = ['H-201', 'H-202', 'H-203']


def stage18(doc):
    els = doc['building']['elements']
    # turbine house main frame columns (HEA600) in the turbo-alternator lube-oil fire zone
    th_columns = sorted((e['id'] for e in els.values() if e.get('category') == 'member' and e.get('role') == 'column' and e.get('profile') == 'HEA600'
                         and 71000 <= e['start'][0] <= 98000 and -15000 <= e['start'][1] <= 2000), key=lambda i: int(i.split('-')[1]))
    # crane girders bear on their brackets as simple spans (no splices): every other member is detailed by rule
    detailed = sorted((e['id'] for e in els.values() if e.get('category') == 'member' and e.get('role') != 'crane'), key=lambda i: int(i.split('-')[1]))
    steps = []
    for tag in PUMPS:
        steps.append(a('add_equipment_foundation', {'equipment': tag, 'type': 'block', 'edgeMm': 150, 'heightMm': HEAVY_PUMP_BLOCK.get(tag, 600), 'groutMm': 25,
                                                    'soilBearingKpa': 150}))
    for tag in TANKS:
        steps.append(a('add_equipment_foundation', {'equipment': tag, 'type': 'octagon', 'edgeMm': 300, 'heightMm': 800, 'soilBearingKpa': 250}))
    for tag in SKIRTED:
        steps.append(a('add_equipment_foundation', {'equipment': tag, 'type': 'octagon', 'edgeMm': 400, 'heightMm': 1000, 'groutMm': 25, 'soilBearingKpa': 250}))
    for tag in LEGGED:
        steps.append(a('add_equipment_foundation', {'equipment': tag, 'type': 'pedestal', 'edgeMm': 300, 'heightMm': 800, 'groutMm': 25, 'boltInsetMm': 175, 'soilBearingKpa': 250}))
    for tag in SADDLED:
        steps.append(a('add_equipment_foundation', {'equipment': tag, 'type': 'block', 'edgeMm': 200, 'heightMm': 500, 'groutMm': 25, 'soilBearingKpa': 150}))
    steps += [
        # bolted connections by rule at every member end of the plant steel (shear clips, splices, gussets; column heads and post tops are bearing joints)
        a('add_assembly_connections', {'memberIds': detailed, 'kind': 'auto', 'boltDiameterMm': 20, 'cope': True}),
        # lube-oil pool fire zone of the turbo-alternator: main frame columns boxed to 9 m (the crane girders sit at 10.5 m)
        a('add_fireproofing', {'memberIds': th_columns, 'type': 'box', 'thicknessMm': 50, 'rating': 'R120', 'zoneTopMm': 9000, 'densityKgM3': 2300}),
    ]
    write('plant-18-foundations-steel.plan.json', steps,
          'S3P stage 18: concrete foundations under every pump, tank, evaporator, vacuum pan and juice heater (block / octagon / pedestal, grout, '
          'mass ratio and soil bearing), bolted steel connections by rule over the whole plant, fireproofing of the turbine house columns.')


# ---------------------------------------------------------------- 19 electrical: tagged MCC / switchgear, E-house, containment, cables
MCC_BOXES = [('MCC-01', 'box-1989.1'), ('MCC-02', 'box-1991.1'), ('MCC-03', 'box-1993.1'), ('MCC-04', 'box-1995.1'), ('MCC-05', 'box-1997.1')]
SWG_BOXES = [('SWG-01', 'box-1999.1'), ('SWG-02', 'box-2001.1'), ('SWG-03', 'box-2003.1')]
LIMING_LOADS = [('C-251', 'P-251', 25), ('C-252', 'P-252', 32), ('C-T251', 'T-251', 25), ('C-T252', 'T-252', 25)]
CW_LOADS = [('C-901A', 'P-901A', 42), ('C-901B', 'P-901B', 42), ('C-902A', 'P-902A', 42), ('C-902B', 'P-902B', 42)]
# runs of this stage by plan alias: convert_cable_tray affects [power run, instrumentation run] (tray-1, tray-2)
POWER_TRAY, INSTRUMENT_TRAY, LV2_RUN = '$cv', '$cv[1]', '$lv2'
DIFFUSER_LOADS = [('C-2%02d' % n, 'P-2%02d' % n, 32) for n in range(1, 15)]


def stage19():
    cableway = lambda mark, z, width: {'mark': mark, 'discipline': 'cableway', 'position': [0, 0, z], 'direction': [0, 0, 1], 'size': {'widthMm': width}}
    steps = []
    for tag, box in MCC_BOXES:
        steps.append(a('add_equipment_from_shape', {'tag': tag, 'name': f'{tag} motor control centre section, 400 V', 'shape': box, 'levelId': 'level-1',
                                                    'weightKg': 650, 'clearance': 1000, 'ports': [cableway('EM1', 2200, 600)]}))
    for tag, box in SWG_BOXES:
        steps.append(a('add_equipment_from_shape', {'tag': tag, 'name': f'{tag} 6.6 kV switchgear panel', 'shape': box, 'levelId': 'level-1',
                                                    'weightKg': 1400, 'clearance': 1200}))
    steps += [
        a('add_equipment_from_shape', {'tag': 'UPS-01', 'name': 'UPS battery racks (vented lead-acid)', 'shape': 'box-2007.1', 'levelId': 'level-1', 'weightKg': 3200, 'clearance': 800}),
        a('add_equipment_from_shape', {'tag': 'DCS-01', 'name': 'DCS operator console and marshalling', 'shape': 'box-2005.1', 'levelId': 'level-1', 'weightKg': 900,
                                       'clearance': 1000, 'ports': [cableway('EI1', 750, 300)]}),
        # the tagged equipment carries the bodies now: the plain boxes of stage 5 go
        a('delete_entities', {'ids': [box for _, box in MCC_BOXES + SWG_BOXES] + ['box-2007.1', 'box-2005.1']}),
        # E-house of the diffuser pump row, south of the pumps, clear of the CD-8001 condensate return (x 1900, y -10000)
        a('add_equipment', {'name': 'Diffuser pumps E-house (MCC-2)', 'mark': 'EH-201', 'location': [-3000, -6500], 'size': [4000, 2000, 3000], 'weight': 6000,
                            'clearance': 1000, 'levelId': 'level-1'}),
        a('add_equipment_port', {'equipment': 'EH-201', 'mark': 'EM1', 'discipline': 'cableway', 'location': {'position': [0, 0, 3000], 'direction': [0, 0, 1]}, 'widthMm': 450}),
        a('import_containment_spec', {'spec': {'id': 'SUG-CMT', 'types': ['ladder', 'tray'], 'widthsMm': [300, 450, 600], 'loadingDepthMm': 100,
                                               'horizontalBendRadiusMm': 600, 'verticalBendRadiusMm': 600, 'fittings': ['bend', 'tee'], 'status': 'approved',
                                               'fillLimit': 0.4, 'fillLimitSource': 'sugar factory demo design basis: 40 % fill of ladders and trays'}}),
        # the two stage 5 trays become spec-driven runs (power -> LV power, instrumentation)
        a('convert_cable_tray', {'specId': 'SUG-CMT', 'all': True, 'classBySystem': {'power': 'lv_power', 'instrumentation': 'instrumentation'}}, 'cv'),
        # the converted runs replace the legacy tray elements (their posts stay)
        a('delete_building_element', {'elementIds': ['tray-1', 'tray-2']}),
        # LV-1: a branch tee on the first (+Y) leg of the converted power tray, 900 mm from its start, so the bend sits outside the north wall;
        # west, then south through the wall and down onto MCC-05. The tray is continued from its end (-36000, 49500) over the liming station.
        a('route_containment', {'specId': 'SUG-CMT', 'type': 'tray', 'widthMm': 600, 'segregation': 'lv_power', 'from': {'run': POWER_TRAY, 'at': 900},
                                'to': {'port': 'MCC-05:EM1'},
                                'legs': [{'direction': '-X', 'length': 2000}, {'direction': '-Y', 'length': 2550}, {'direction': '-Z', 'length': 1700}]}, 'lv1'),
        a('route_containment', {'specId': 'SUG-CMT', 'type': 'tray', 'from': {'run': POWER_TRAY, 'end': 'end'}, 'legs': [{'direction': '+X', 'length': 19000}]}),
        # IN-1: the same on the instrumentation tray, east to x 21500 (between the control room windows at x 19500 and 23000), through the north wall,
        # over the DCS console and down onto it
        a('route_containment', {'specId': 'SUG-CMT', 'type': 'tray', 'widthMm': 300, 'segregation': 'instrumentation', 'from': {'run': INSTRUMENT_TRAY, 'at': 900},
                                'to': {'port': 'DCS-01:EI1'},
                                'legs': [{'direction': '+X', 'length': 3000}, {'direction': '-Y', 'length': 3550}, {'direction': '+X', 'length': 1500},
                                         {'direction': '-Z', 'length': 3150}]}, 'in1'),
        # LV-2: MCC-04 at EL 3.30 under the power tray, north of the substation, east along y 62000 (west of the cooling tower basin), south to the CW pumps
        a('route_containment', {'specId': 'SUG-CMT', 'type': 'ladder', 'widthMm': 300, 'segregation': 'lv_power', 'from': {'port': 'MCC-04:EM1'},
                                'legs': [{'direction': '+Z', 'length': 1100}, {'direction': '+Y', 'length': 5500}, {'direction': '+X', 'length': 29500},
                                         {'direction': '-Y', 'length': 8000}, {'direction': '+X', 'length': 2000}, {'direction': '-Y', 'length': 7500}]}, 'lv2'),
        # LV-2 branch: tee on its last leg at y 53000, east at EL 3.30 over the injection water pumps P-902A/B (between the CWS risers at y 52125 and the CWS-9013 header)
        a('route_containment', {'specId': 'SUG-CMT', 'type': 'ladder', 'widthMm': 300, 'segregation': 'lv_power', 'from': {'run': LV2_RUN, 'at': 47100},
                                'legs': [{'direction': '+X', 'length': 18500}]}),
        # LV-3: E-house EH-201 along the diffuser pump row at EL 3.80, 2 m south of the pumps
        a('route_containment', {'specId': 'SUG-CMT', 'type': 'ladder', 'widthMm': 450, 'segregation': 'lv_power', 'from': {'port': 'EH-201:EM1'},
                                'legs': [{'direction': '+Z', 'length': 800}, {'direction': '+X', 'length': 65500}]}, 'lv3'),
    ]
    rows = []
    for tag, load, od in LIMING_LOADS:
        rows.append({'tag': tag, 'odMm': od, 'bendFactor': 12, 'segregation': 'lv_power', 'kgPerM': 1.6, 'type': 'NYY-J 4x16', 'from': 'MCC-05', 'to': load})
    for tag, load, od in CW_LOADS:
        rows.append({'tag': tag, 'odMm': od, 'bendFactor': 12, 'segregation': 'lv_power', 'kgPerM': 3.4, 'type': 'NYY-J 4x70', 'from': 'MCC-04', 'to': load})
    for tag, load, od in DIFFUSER_LOADS:
        rows.append({'tag': tag, 'odMm': od, 'bendFactor': 12, 'segregation': 'lv_power', 'kgPerM': 2.2, 'type': 'NYY-J 4x35', 'from': 'EH-201', 'to': load})
    for tag, load in [('I-901A', 'P-901A'), ('I-901B', 'P-901B')]:
        rows.append({'tag': tag, 'odMm': 14, 'bendFactor': 8, 'segregation': 'instrumentation', 'kgPerM': 0.3, 'type': 'LiYCY 4x2x0.75 (vibration, pressure)',
                     'from': 'DCS-01', 'to': load})
    steps += [a('import_cable_list', {'rows': rows}), a('route_cables', {'all': True})]
    # the three runs leaving the substation cross its north wall (masonry, 300 mm): fire-stopped transits, approved and cut
    wall_runs = [('$lv1', 'LV-1 tray to MCC-05'), ('$in1', 'IN-1 instrument tray to DCS-01'), ('$lv2', 'LV-2 ladder from MCC-04')]
    for i, (run, note) in enumerate(wall_runs):
        steps.append(a('request_provision', {'crossing': {'trayId': run}, 'host': 'wall-3', 'type': 'opening', 'clearanceMm': 50, 'requiredRatingMin': 60,
                                             'note': f'{note} through the substation north wall: EI 60 cable transit'}, f'wp{i}'))
    steps += [a('set_provision_status', {'provisionIds': [f'$wp{i}' for i in range(len(wall_runs))], 'status': 'approved',
                                         'note': 'civil check: lintels over the openings, EI 60 transit seals'}),
              a('assign_firestop', {'provisionIds': [f'$wp{i}' for i in range(len(wall_runs))], 'product': 'Cable transit, mineral wool board + ablative coating, EI 60',
                                    'ratingMin': 60}),
              a('create_openings_from_provisions', {'provisionIds': [f'$wp{i}' for i in range(len(wall_runs))]})]
    write('plant-19-electrical.plan.json', steps,
          'S3P stage 19: MCC, switchgear and UPS of the substation tagged as equipment with cable entries, diffuser pumps E-house EH-201, '
          'containment spec, stage 5 trays converted, three LV ladders, 22 motor cables routed.')
    return steps


# ---------------------------------------------------------------- 20 HVAC of the substation
HVAC_SPEC = {
    'id': 'SUG-HVAC', 'shapes': ['rect', 'round'], 'roundSizesMm': [160, 200, 250, 315, 400, 500],
    'rectWidthsMm': [200, 250, 300, 400, 500, 600, 800], 'rectDepthsMm': [200, 250, 300, 400],
    'roughnessMm': 0.09, 'aspectRatioMax': 3, 'maxVelocityMs': 7, 'maxVelocitySource': 'sugar factory demo design basis: 7 m/s in occupied electrical rooms',
    'coverings': [{'id': 'INS-25', 'kind': 'insulation', 'material': 'mineral wool mat, foil faced', 'thicknessMm': 25, 'source': 'demo design basis'}],
    'fittings': [
        {'type': 'elbow90', 'shape': 'rect', 'radiusFactor': 1.0, 'lossCoefficient': 0.22, 'source': 'demo design basis (ASHRAE DFDB CR3-1 order of magnitude, unverified)'},
        {'type': 'elbow90', 'shape': 'round', 'radiusFactor': 1.5, 'lossCoefficient': 0.15, 'source': 'demo design basis (ASHRAE DFDB CD3-1 order of magnitude, unverified)'},
        {'type': 'tee', 'shape': 'any', 'lossCoefficient': 0.5, 'source': 'demo design basis'},
        {'type': 'takeoff', 'shape': 'any', 'lossCoefficient': 0.6, 'source': 'demo design basis (C on the upstream velocity: side diffusers have no branch duct)'},
        {'type': 'transition', 'shape': 'any', 'lossCoefficient': 0.05, 'source': 'demo design basis'},
        {'type': 'end_cap', 'shape': 'any', 'lossCoefficient': 1.0, 'source': 'demo design basis'},
    ],
    'status': 'approved',
}


def stage20():
    hvac_port = lambda mark, shape, size: {'mark': mark, 'discipline': 'hvac', 'location': {'position': [0, 0, 0], 'direction': [0, 0, -1]}, 'shape': shape, **size}
    steps = [
        a('add_level', {'name': 'Substation roof', 'elevation': 4750, 'height': 3000, 'makeActive': False}, 'roof'),
        a('add_equipment', {'name': 'Substation air handling unit (cooling, filtered, pressurised)', 'mark': 'AHU-01', 'location': [8000, 54000],
                            'size': [3000, 1500, 1800], 'weight': 1200, 'clearance': 1000, 'levelId': '$roof'}),
        a('add_equipment_port', {'equipment': 'AHU-01', **hvac_port('SA1', 'rect', {'widthMm': 600, 'depthMm': 400})}),
        a('add_equipment', {'name': 'Battery room hydrogen extract fan (ATEX, IIC T1)', 'mark': 'EF-01', 'location': [20000, 49000], 'size': [800, 800, 700],
                            'weight': 90, 'clearance': 600, 'levelId': '$roof'}),
        a('add_equipment_port', {'equipment': 'EF-01', **hvac_port('EA1', 'round', {'diameterMm': 250})}),
        a('import_hvac_spec', {'spec': HVAC_SPEC}),
        a('create_hvac_system', {'id': 'SA-1', 'name': 'Substation supply air', 'type': 'supply', 'temperatureC': 18}),
        a('create_hvac_system', {'id': 'EA-1', 'name': 'Battery room extract', 'type': 'exhaust', 'temperatureC': 30}),
        # SA-1: down through the roof slab, east at EL 3.75 along y 54000 over the MCC room, through the MCC / control room wall at x 17000
        a('route_duct', {'systemId': 'SA-1', 'specId': 'SUG-HVAC', 'shape': 'rect', 'size': 'auto', 'from': {'portId': 'AHU-01:SA1'},
                         'legs': [{'direction': '-Z', 'length': 1000}, {'direction': '+X', 'length': 15000}], 'insulationId': 'INS-25'}, 'sa'),
        # EA-1: battery room extract at high level (hydrogen is lighter than air), from the roof fan straight down to a grille under the ceiling
        a('route_duct', {'systemId': 'EA-1', 'systemType': 'exhaust', 'specId': 'SUG-HVAC', 'shape': 'round', 'size': 'auto', 'from': {'portId': 'EF-01:EA1'},
                         'legs': [{'direction': '-Z', 'length': 1500}]}, 'ea'),
        # supply diffusers: two in the MCC room, two in the control room (0.35 m3/s each); the extract grille 0.15 m3/s
        a('add_air_terminal', {'runId': '$sa', 'at': {'leg': 1, 'distance': 2500}, 'type': 'diffuser', 'designFlowM3s': 0.35, 'pressureDropPa': 25, 'spaceId': 'E01'}),
        a('add_air_terminal', {'runId': '$sa', 'at': {'leg': 1, 'distance': 6500}, 'type': 'diffuser', 'designFlowM3s': 0.35, 'pressureDropPa': 25, 'spaceId': 'E01'}),
        a('add_air_terminal', {'runId': '$sa', 'at': {'leg': 1, 'distance': 11500}, 'type': 'diffuser', 'designFlowM3s': 0.35, 'pressureDropPa': 25, 'spaceId': 'E02'}),
        a('add_air_terminal', {'runId': '$sa', 'port': 'end', 'type': 'diffuser', 'designFlowM3s': 0.35, 'pressureDropPa': 25, 'spaceId': 'E02'}),
        a('add_air_terminal', {'runId': '$ea', 'port': 'end', 'type': 'grille', 'designFlowM3s': 0.15, 'pressureDropPa': 20, 'spaceId': 'E03'}),
        # fire damper where SA-1 crosses the MCC room / control room wall (x 17000)
        a('insert_duct_component', {'runId': '$sa', 'at': {'leg': 1, 'distance': 9000}, 'type': 'fire_damper', 'fireRatingMin': 60, 'lengthMm': 300,
                                    'lossCoefficient': 0.2, 'lossSource': 'demo design basis (maker data to follow)'}),
        a('size_ducts', {'systemId': 'SA-1', 'method': 'equal_friction', 'targetPaPerM': 1.0}),
        a('size_ducts', {'systemId': 'EA-1', 'method': 'velocity', 'maxVelocityMs': 5}),
        # roof slab and wall crossings of both ducts: provisions, approved, sealed and cut
        a('request_provision', {'crossing': {'ductId': '$sa'}, 'type': 'opening', 'clearanceMm': 50, 'requiredRatingMin': 60, 'note': 'SA-1 through the roof slab and the MCC / control room wall'}, 'hp1'),
        a('request_provision', {'crossing': {'ductId': '$ea'}, 'type': 'opening', 'clearanceMm': 50, 'requiredRatingMin': 60, 'note': 'EA-1 through the roof slab'}, 'hp2'),
        a('set_provision_status', {'provisionIds': ['$hp1', '$hp1[1]', '$hp2'], 'status': 'approved', 'note': 'civil check: trimmed slab opening, lintel in the wall'}),
        a('assign_firestop', {'provisionIds': ['$hp1', '$hp1[1]', '$hp2'], 'product': 'Duct penetration seal, ablative batt EI 60 (fire damper in the wall)', 'ratingMin': 60}),
        a('create_openings_from_provisions', {'provisionIds': ['$hp1', '$hp1[1]', '$hp2']}),
    ]
    write('plant-20-hvac.plan.json', steps,
          'S3P stage 20: substation HVAC: roof AHU supply SA-1 to the MCC and control rooms (diffusers, fire damper, insulated, sized by equal friction), '
          'battery room hydrogen extract EA-1 to an ATEX roof fan, roof and wall provisions sealed EI 60.')
    return steps


# ---------------------------------------------------------------- 21 spaces: elevation planes, areas, drawing volumes, battery room hydrogen, escape / operation
AREAS = [  # name, description, box min, box max (world mm)
    ('AREA-100', 'Diffuser extraction and recirculation pumps', [-6000, -12000, -1500], [66000, 13000, 16000]),
    ('AREA-200', 'Liming and sulphitation', [-42000, 42000, -1500], [-14000, 50500, 14000]),
    ('AREA-300', 'Juice heating and evaporation', [-20000, 20000, -1500], [70000, 42000, 26000]),
    ('AREA-400', 'Pan floor, crystallisers and centrifugals', [80000, 24000, -1500], [112000, 62000, 22000]),
    ('AREA-600', 'Molasses and sugar storage', [112000, 24000, -1500], [150000, 80000, 36000]),
    ('AREA-800', 'Boiler, turbine house and feed water', [60000, -30000, -1500], [120000, 3000, 60000]),
    ('AREA-900', 'Cooling water', [42000, 42000, -1500], [66000, 68000, 14000]),
    ('AREA-E00', 'Substation and control room', [4500, 45500, -1500], [29500, 58500, 7000]),
]
VOLUMES = [  # drawing volumes: name, parent area, z bands
    ('DV-100-L0', 'AREA-100', -1500, 7999), ('DV-300-L0', 'AREA-300', -1500, 6999), ('DV-300-L1', 'AREA-300', 6999, 26000),
    ('DV-900-L0', 'AREA-900', -1500, 14000), ('DV-E00-L0', 'AREA-E00', -1500, 7000),
]
H2 = {'gasGroup': 'IIC', 'tClass': 'T1'}


def stage21():
    box = {name: (lo, hi) for name, _, lo, hi in AREAS}
    steps = [a('add_elevation_plane', {'name': name, 'elevationMm': z}) for name, z in
             [('GRADE +0.00', 0), ('DIFFUSER BASE +5.30', 5300), ('DECK +6.60', 6600), ('DEAERATOR DECK +12.00', 12000), ('SUBSTATION ROOF +4.75', 4750)]]
    steps += [a('define_space', {'name': name, 'kind': 'area', 'box': {'min': lo, 'max': hi}}) for name, _, lo, hi in AREAS]
    for name, parent, z0, z1 in VOLUMES:
        lo, hi = box[parent]
        steps.append(a('define_space', {'name': name, 'kind': 'drawing_volume', 'parentId': parent, 'box': {'min': [lo[0], lo[1], z0], 'max': [hi[0], hi[1], z1]}}))
    steps += [
        # IEC 62485-2 / IEC 60079-10-1: vented lead-acid batteries release hydrogen (IIC, T1). Zone 2 round the racks (safety distance) and
        # in the ceiling layer of the battery room, where the extract takes the gas away; the ATEX extract fan is category 3 IIC T3
        a('attach_space', {'objectId': 'UPS-01', 'kind': 'hazardous', 'name': 'HAZ-E03-RACKS-Z2', 'offset': [0, 0, 0], 'size': [5000, 1700, 2300], 'hazard': {'zone': 2, **H2}}),
        a('define_space', {'name': 'HAZ-E03-CEILING-Z2', 'kind': 'hazardous', 'parentId': 'AREA-E00', 'box': {'min': [17100, 46150, 3900], 'max': [22900, 51900, 4500]},
                           'hazard': {'zone': 2, **H2}}),
        a('set_ex_rating', {'objectIds': ['EF-01'], 'category': 3, 'gasGroup': 'IIC', 'tClass': 'T3'}),
        # operator space in front of the DCS console and the escape routes out of the substation (kept clear)
        a('define_space', {'name': 'OPS-DCS-01', 'kind': 'operation', 'parentId': 'AREA-E00', 'box': {'min': [20000, 53300, 0], 'max': [26000, 54850, 2000]}}),
        a('define_space', {'name': 'ESC-E01-SOUTH', 'kind': 'escape', 'parentId': 'AREA-E00', 'box': {'min': [9800, 43500, 0], 'max': [12200, 45850, 2200]}}),
        a('define_space', {'name': 'ESC-E02-SOUTH', 'kind': 'escape', 'parentId': 'AREA-E00', 'box': {'min': [25400, 43500, 0], 'max': [26600, 45850, 2200]}}),
        a('define_space', {'name': 'ESC-E01-WEST', 'kind': 'escape', 'parentId': 'AREA-E00', 'box': {'min': [2500, 53400, 0], 'max': [4850, 54600, 2200]}}),
    ]
    write('plant-21-spaces.plan.json', steps,
          'S3P stage 21: elevation planes, eight plant areas, five drawing volumes, battery room hydrogen zones (IIC T1, Zone 2) with the ATEX extract fan rated, '
          'DCS operator space and the substation escape routes.')


# ---------------------------------------------------------------- 22 volume drawings
def stage22():
    vols = [name for name, _, _, _ in VOLUMES]
    steps = [
        a('define_label_rule', {'id': 'line', 'template': '{lineNumber}'}),
        a('define_label_rule', {'id': 'tag', 'template': '{tag}'}),
        a('define_view_style', {'id': 'sugar_ga', 'rules': [
            {'filter': {'kinds': ['pipe_run']}, 'graphic': {'doubleLineFromDn': 250}, 'label': 'line', 'dimension': {'to': 'grid', 'elevations': True}},
            {'filter': {'kinds': ['equipment']}, 'graphic': {'outline': True}, 'label': 'tag', 'dimension': {'to': 'grid'}},
            {'filter': {'kinds': ['tray_run']}, 'graphic': {'outline': True}},
            {'filter': {'kinds': ['support']}, 'graphic': {'single': True}, 'label': 'tag'},
            {'filter': {'kinds': ['column', 'beam', 'member']}, 'graphic': {'centreLine': True}},
        ]}),
        a('create_volume_drawings', {'volume': vols, 'viewStyle': 'sugar_ga', 'views': ['plan', 'section'], 'paper': 'A1',
                                     'reports': ['equipment_list', 'line_list', 'nozzle_schedule', 'support_bom', 'cable_schedule']}, 'dwg'),
        a('add_key_plan', {'drawingId': '$dwg', 'volumes': vols}),
    ]
    write('plant-22-drawings.plan.json', steps,
          'S3P stage 22: GA view style (double line from DN250, line / tag labels, grid dimensions), one A1 plan + section sheet per drawing volume with '
          'equipment, line, nozzle, support and cable tables, key plan.')


# ---------------------------------------------------------------- 23 plant data + Smart 3D set-up
NEW_EQUIPMENT = [  # tag, class, description
    ('MCC-01', 'MotorControlCentre', 'Motor control centre section 1, 400 V'), ('MCC-02', 'MotorControlCentre', 'Motor control centre section 2, 400 V'),
    ('MCC-03', 'MotorControlCentre', 'Motor control centre section 3, 400 V'), ('MCC-04', 'MotorControlCentre', 'Motor control centre section 4 (cooling water), 400 V'),
    ('MCC-05', 'MotorControlCentre', 'Motor control centre section 5 (liming), 400 V'), ('EH-201', 'EHouse', 'Diffuser pumps E-house (MCC-2)'),
    ('SWG-01', 'Switchgear', '6.6 kV switchgear panel 1'), ('SWG-02', 'Switchgear', '6.6 kV switchgear panel 2'), ('SWG-03', 'Switchgear', '6.6 kV switchgear panel 3'),
    ('UPS-01', 'UpsBattery', 'UPS battery racks (vented lead-acid)'), ('DCS-01', 'ControlConsole', 'DCS operator console and marshalling'),
    ('AHU-01', 'AirHandlingUnit', 'Substation air handling unit'), ('EF-01', 'ExtractFan', 'Battery room hydrogen extract fan (ATEX)'),
]
HIERARCHY = [('A1', 'Extraction and storage'), ('A2', 'Juice heating and diffusion'), ('A3', 'Evaporation'), ('A4', 'Pan boiling and crystallising'),
             ('A5', 'Centrifugal station'), ('A6', 'Molasses'), ('A7', 'Sugar storage'), ('A8', 'Steam and power'), ('A9', 'Utilities - cooling water'),
             ('A10', 'Electrical and control')]
EQUIPMENT_CLASSES = ['Diffuser', 'StorageTank', 'ProcessPump', 'DutyStandbyPump', 'Evaporator', 'BarometricCondenser', 'JuiceHeater', 'VacuumPan', 'Crystalliser',
                     'BatchCentrifuge', 'SugarSilo', 'BagasseBoiler', 'TurboAlternator', 'CoolingTower', 'Deaerator', 'SulphitationTower',
                     'MotorControlCentre', 'EHouse', 'Switchgear', 'UpsBattery', 'ControlConsole', 'AirHandlingUnit', 'ExtractFan']
PCF_TYPES = ['PIPE', 'ELBOW', 'BEND', 'TEE', 'FLANGE', 'VALVE', 'REDUCER-CONCENTRIC', 'REDUCER-ECCENTRIC', 'CAP', 'GASKET', 'BOLT', 'OLET', 'WELD', 'INSTRUMENT']
NPS = {15: 0.5, 20: 0.75, 25: 1, 40: 1.5, 50: 2, 80: 3, 100: 4, 150: 6, 200: 8, 250: 10, 300: 12, 350: 14, 400: 16, 500: 20, 600: 24}


def mapping(table, rows):
    return a('import_s3d_mapping', {'table': table, 'format': 'json', 'mode': 'apply', 'rows': rows, 'unverified': True})


def proxy(object_type):
    return {'entity': 'IfcBuildingElementProxy', 'predefinedType': 'USERDEFINED', 'objectType': object_type}


def stage23(doc):
    els = doc['building']['elements']
    profiles = sorted({e['profile'] for e in els.values() if e.get('category') == 'member'})
    roles = sorted({e['role'] for e in els.values() if e.get('category') == 'member'})
    pp = doc['plant']['piping']
    dns = sorted({pp['lines'][r['lineId']]['dn'] for r in pp['runs'].values()} | {15, 20, 25, 50, 600})  # 600: the 24 in evaporator vapour and condenser nozzles
    role_type = {'beam': ('Beam', 'Beam'), 'column': ('Column', 'Column'), 'brace': ('Brace', 'Vertical Brace'), 'bracket': ('Beam', 'Bracket'),
                 'purlin': ('Beam', 'Purlin'), 'rail': ('Beam', 'Girt'), 'rafter': ('Beam', 'Rafter'), 'crane': ('Beam', 'Crane Girder')}
    first = 1 + max(int(k.split('-')[1]) for k, e in els.items() if e.get('category') == 'equipment' and k.startswith('equipment-'))
    created = ['MCC-01', 'MCC-02', 'MCC-03', 'MCC-04', 'MCC-05', 'SWG-01', 'SWG-02', 'SWG-03', 'UPS-01', 'DCS-01', 'EH-201', 'AHU-01', 'EF-01']
    element_of = {tag: f'equipment-{first + i}' for i, tag in enumerate(created)}  # stages 19-20 create them in this order
    steps = [
        a('set_s3d_profile', {'profile': {'origin': {'offsetM': [21500, 48300, 9.5], 'rotationDeg': 0, 'mode': 'site_placement'},
                                          'steel': {'routes': ['cis2', 'sdnf']}, 'equipment': {'sheetFormat': 'csv', 'geometry': 'step'}}}),
        a('define_plant_hierarchy', {'nodes': [{'code': 'A10', 'kind': 'area', 'name': 'Electrical and control', 'parent': 'P1', 'properties': {'areaNumber': '10'}}]}),
        a('define_plant_class', {'name': 'MotorControlCentre', 'parent': 'Equipment', 'tagFormat': '{classCode}-{seq:2}', 'classCode': 'MCC', 'ifc': proxy('MOTOR_CONTROL_CENTRE')}),
        a('define_plant_class', {'name': 'EHouse', 'parent': 'Equipment', 'tagFormat': '{classCode}-{section:1}{seq:2}', 'classCode': 'EH', 'ifc': proxy('E_HOUSE')}),
        a('define_plant_class', {'name': 'Switchgear', 'parent': 'Equipment', 'tagFormat': '{classCode}-{seq:2}', 'classCode': 'SWG', 'ifc': proxy('SWITCHGEAR')}),
        a('define_plant_class', {'name': 'UpsBattery', 'parent': 'Equipment', 'tagFormat': '{classCode}-{seq:2}', 'classCode': 'UPS', 'ifc': proxy('UPS_BATTERY')}),
        a('define_plant_class', {'name': 'ControlConsole', 'parent': 'Equipment', 'tagFormat': '{classCode}-{seq:2}', 'classCode': 'DCS', 'ifc': proxy('CONTROL_CONSOLE')}),
        a('define_plant_class', {'name': 'AirHandlingUnit', 'parent': 'Equipment', 'tagFormat': '{classCode}-{seq:2}', 'classCode': 'AHU', 'ifc': proxy('AIR_HANDLING_UNIT')}),
        a('define_plant_class', {'name': 'ExtractFan', 'parent': 'Equipment', 'tagFormat': '{classCode}-{seq:2}', 'classCode': 'EF', 'ifc': proxy('EXTRACT_FAN')}),
        a('assign_plant_objects', {'assignments': [{'target': element_of[tag], 'className': cls, 'hierarchy': 'A10', 'tag': tag, 'properties': {'Description': desc, 'DesignPressure': {'value': 0, 'unit': 'barg'}},
                                                    'provenance': {'DesignPressure': {'source': 'datasheet', 'ref': 'atmospheric (non-pressure equipment)'}}}
                                                   for tag, cls, desc in NEW_EQUIPMENT]}),
        mapping('hierarchy', [{'llullNode': code, 's3dSystemPath': f'Cane sugar factory\\{name}'} for code, name in HIERARCHY]),
        mapping('section', [{'llullSection': prof, 's3dSection': prof, 'standard': 'Euro'} for prof in profiles]),
        mapping('material', [{'llullGrade': 'S355', 's3dMaterial': 'Steel - Carbon', 's3dGrade': 'S355JR'}]),
        mapping('member_type', [{'llullRole': role, 's3dTypeCategory': role_type[role][0], 's3dType': role_type[role][1]} for role in roles]),
        mapping('spec', [{'llullSpec': 'SUG150', 's3dSpec': '1C0151'}, {'llullSpec': 'SUGHP', 's3dSpec': '1C0601'}]),
        mapping('size', [{'s3dSpec': spec, 'npdSystem': 'in', 'npd': NPS[dn]} for spec in ('1C0151', '1C0601') for dn in dns]),
        mapping('component', [{'pcfType': t, 'endType': '*', 'llullKey': '*', 's3dShortCode': t.title().replace('-', ' '), 'commodityCode': f'SUG-{t}'} for t in PCF_TYPES]),
        mapping('equipment_class', [{'llullClass': c, 'mode': 'designed'} for c in EQUIPMENT_CLASSES]),
        mapping('codelist', [
            {'codelist': 'EndPreparation', 'llullValue': 'FL', 's3dValue': 'Flanged', 'isDefault': True}, {'codelist': 'EndPreparation', 'llullValue': 'BW', 's3dValue': 'Butt weld'},
            {'codelist': 'EndPreparation', 'llullValue': 'SW', 's3dValue': 'Socket weld'},
            {'codelist': 'EndPreparation', 'llullValue': 'RF', 's3dValue': 'Flanged - raised face'}, {'codelist': 'EndPreparation', 'llullValue': 'FF', 's3dValue': 'Flanged - flat face'},
            {'codelist': 'PressureRating', 'llullValue': 'CL150', 's3dValue': 'CL150', 'isDefault': True}, {'codelist': 'PressureRating', 'llullValue': 'CL300', 's3dValue': 'CL300'},
            {'codelist': 'PressureRating', 'llullValue': 'CL600', 's3dValue': 'CL600'},
            {'codelist': 'EndPractice', 'llullValue': 'ASME', 's3dValue': 'ASME', 'isDefault': True},
            {'codelist': 'ScheduleThickness', 'llullValue': 'STD', 's3dValue': 'STD', 'isDefault': True},
            {'codelist': 'EndStandard', 'llullValue': 'ASME B16.5', 's3dValue': 'ASME B16.5', 'isDefault': True},
            {'codelist': 'FlowDirection', 'llullValue': 'in', 's3dValue': 'Upstream'}, {'codelist': 'FlowDirection', 'llullValue': 'out', 's3dValue': 'Downstream'},
            {'codelist': 'FlowDirection', 'llullValue': 'both', 's3dValue': 'Bidirectional', 'isDefault': True},
            {'codelist': 'NpdUnit', 'llullValue': 'in', 's3dValue': 'in', 'isDefault': True}]),
    ]
    write('plant-23-plant-data-s3d.plan.json', steps,
          'S3P stage 23: electrical and HVAC equipment classified in a new area A10 with project classes, Smart 3D profile (site placement, CIS/2 + SDNF, '
          'equipment sheets + STEP) and the nine mapping tables.')


# ---------------------------------------------------------------- 24 coordination: tag grammars, work packages, interference
def stage24():
    steps = [
        a('define_tag_grammar', {'builtin': 'cable', 'class': 'cable'}),
        a('define_tag_grammar', {'builtin': 'support', 'class': 'support'}),
        a('generate_work_packages', {'by': 'discipline', 'prefix': 'SUG', 'withHierarchy': True}),
        a('set_interference_aspects', {'aspects': {'physical': 'required', 'insulation': 'required', 'maintenance': 'optional', 'operational': 'optional'}}),
        a('run_interference_check', {'toleranceMm': 5}),
    ]
    write('plant-24-coordination.plan.json', steps,
          'S3P stage 24: tag grammars for cables and supports, installation work packages by discipline and area, interference aspects and the full run.')


# ---------------------------------------------------------------- 25 review (generated from the stage 24 document)
def base_id(object_id):
    return object_id.split('#')[0].split('/')[0]


def decide(doc, record):
    """(action, reason) of one interference record, by the kinds of its two objects."""
    els = doc['building']['elements']
    cons = doc['plant']['steelConnections']['connections']
    a_id, b_id = (base_id(x) for x in record['pair'])
    kinds = []
    for i in (a_id, b_id):
        e = els.get(i)
        kinds.append(e['category'] if e else ('steelcon' if i in cons else i.split('-')[0]))
    mark = {i: (els.get(i) or {}).get('mark', i) for i in (a_id, b_id)}
    pair = set(kinds)
    if pair == {'arr'}:
        return 'none', 'landscape planting: canopies of the tree scatter overlap by design (site dressing, not a plant object)'
    if pair == {'grating', 'steelcon'}:
        return 'edit', (f'top flange cover plate of splice {b_id} lifts grating {mark[a_id]}: re-detail as a web-only (or flush, countersunk) splice '
                        'under the grating; the llull detailer has no flush splice yet')
    if pair == {'equipment', 'railing'}:
        return 'none', f'platform guardrail {mark[b_id]} serves {mark[a_id]} inside its maintenance zone: removable section on the lifting side'
    if pair == {'equipment', 'pipe'} or pair == {'equipment', 'run'}:
        return 'none', f'{mark[a_id]} own connected line in its maintenance zone: flanged spool removed for maintenance'
    if pair == {'equipment'}:
        return 'none', f'{mark[a_id]} and {mark[b_id]} form one switchgear lineup: the withdrawal and maintenance space is at the front'
    if pair == {'equipment', 'wall'}:
        return 'none', f'{mark[a_id]} is front-access: its rear maintenance envelope against {mark[b_id]} is not needed'
    if pair == {'run'}:
        return 'none', 'duty / standby pump lines side by side: the maintenance envelopes overlap, each line is isolated and removed on its own'
    if pair == {'member', 'run'}:
        return 'none', 'pipe support post beside the line it carries: the operating space is reached from the other side'
    return 'undefined', ''


def stage25(doc):
    records = sorted(doc['systems']['interference']['records'].values(), key=lambda r: r['id'])
    steps = []
    edits = 0
    for record in records:
        if record.get('state') == 'resolved':
            continue
        action, reason = decide(doc, record)
        if action == 'undefined':
            raise SystemExit(f'no review rule for {record["id"]}')
        edits += action == 'edit'
        params = {'recordId': record['id'], 'action': action}
        if reason:
            params['reason'] = reason
        steps.append(a('set_interference_status', params))
    electrical = ['MCC-01', 'MCC-02', 'MCC-03', 'MCC-04', 'MCC-05', 'SWG-01', 'SWG-02', 'SWG-03', 'UPS-01', 'DCS-01', 'EH-201']
    electrical += doc['systems']['electrical']['runOrder']  # containment runs (crun-*)
    hvac = ['AHU-01', 'EF-01'] + doc['systems']['hvac']['runOrder']  # duct runs (duct-*)
    steps += [
        a('set_discipline_owner', {'objectIds': electrical, 'discipline': 'electrical'}),
        a('set_discipline_owner', {'objectIds': hvac, 'discipline': 'hvac'}),
        a('set_object_status', {'objectIds': electrical + hvac, 'state': 'in_review', 'role': 'designer',
                                'reason': 'electrical and HVAC layout of the S3P stages issued for discipline review'}),
    ]
    write('plant-25-review.plan.json', steps,
          f'S3P stage 25 (generated from the stage 24 document): decision on each of the {len(records)} interference records '
          f'({edits} to edit), discipline ownership of the electrical and HVAC equipment, containment runs and duct runs, and their review status.')


if __name__ == '__main__':
    if len(sys.argv) >= 2 and sys.argv[1] != '--review':
        doc = load_doc(sys.argv[1])
        stage18(doc)
        stage19()
        stage20()
        stage21()
        stage22()
        stage23(doc)
        stage24()
    elif len(sys.argv) >= 3:
        stage25(load_doc(sys.argv[2]))
    else:
        raise SystemExit(__doc__)
