"""Regenerates tests/fixtures/crs/crs_reference.json, the pinned pyproj reference of the RV-M7 CRS layer (packages/core/src/lib/crs).

Pinned: pyproj 3.7.1 (PROJ 9.5.1, EPSG registry bundled in the wheel; no network, no grid files needed).
Command (from the repo root):
    python3 -m venv venv && venv/bin/pip install pyproj==3.7.1
    venv/bin/python -I tests/fixtures/crs/generate_crs_reference.py > tests/fixtures/crs/crs_reference.json && npx prettier --write tests/fixtures/crs/crs_reference.json

Two sections:
  crs      one entry per bundled EPSG code: the points are geographic WGS 84 [lon, lat, h] and the same position in the CRS ([E, N, h]), produced
           with the EPSG datum-shift operation named in `operation` (the Helmert / translation operation llull bundles), always_xy=True.
  methods  one entry per projection test case on a bare ellipsoid (no datum shift), from a PROJ string, to exercise every method / branch.
Points are placed on a fixed grid of fractions inside each area of use, so the file is deterministic.
"""

import json
import warnings

import pyproj
from pyproj import CRS, Proj
from pyproj.transformer import TransformerGroup

warnings.simplefilter('ignore')

# EPSG operation code per CRS whose datum is not treated as equal to WGS 84; the others use the registry's zero-parameter operation.
OPERATION = {27700: 1314, 28992: 4833, 2056: 1676, 31370: 15929}
UTM_SAMPLE = [32601, 32617, 32631, 32660, 32701, 32722, 32737, 32760]
CODES = [4326, 4258, 3857, *UTM_SAMPLE, *range(25828, 25839), 2154, 3812, 31370, 27700, 28992, 2056, 3035, 2193, 3006]
FRACTIONS = [(0.5, 0.5, 0.0), (0.15, 0.2, 120.0), (0.85, 0.8, 35.5), (0.3, 0.92, 700.0), (0.92, 0.1, -20.0)]

METHODS = [
    ('lcc_1sp_clarke1866', '+proj=lcc +lat_1=40 +lat_0=40 +lon_0=-100 +k_0=0.9999 +x_0=500000 +y_0=-1000 +ellps=clrk66', [(-110, 35), (-90, 48), (-100, 41), (-120, 25)]),
    ('lcc_2sp_southern_grs80', '+proj=lcc +lat_1=-20 +lat_2=-30 +lat_0=-25 +lon_0=135 +x_0=1000000 +y_0=2000000 +ellps=GRS80', [(125, -22), (150, -35), (135, -25), (140, -41)]),
    ('tmerc_airy_far', '+proj=tmerc +lat_0=49 +lon_0=-2 +k_0=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy', [(-8, 52), (1.7, 60), (-2, 49), (-5, 50)]),
    ('tmerc_grs80_southern', '+proj=tmerc +lat_0=-10 +lon_0=170 +k_0=0.9996 +x_0=1600000 +y_0=10000000 +ellps=GRS80', [(166, -45), (178, -37), (170, -10), (172, -60)]),
    ('sterea_bessel_far', '+proj=sterea +lat_0=52.15616055555555 +lon_0=5.387638888888889 +k=0.9999079 +x_0=155000 +y_0=463000 +ellps=bessel', [(3.3, 50.8), (7.2, 53.5), (5.4, 52.2), (10, 47)]),
    ('somerc_bessel_far', '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel', [(6, 45.9), (10.4, 47.7), (7.44, 46.95), (9, 46)]),
    ('laea_grs80_equatorial', '+proj=laea +lat_0=0 +lon_0=20 +x_0=0 +y_0=0 +ellps=GRS80', [(10, 10), (30, -20), (20, 0), (45, 35)]),
    ('laea_grs80_southern', '+proj=laea +lat_0=-30 +lon_0=-60 +x_0=1000 +y_0=-2000 +ellps=GRS80', [(-70, -25), (-50, -40), (-60, -30), (-40, -50)]),
    ('merc_pseudo', '+proj=webmerc +lat_0=0 +lon_0=0 +x_0=0 +y_0=0 +ellps=WGS84', [(-170, 80), (170, -80), (0, 0), (13.4, 52.5)]),
]


def datum_operation_code(transformer):
    """EPSG code of the datum-shift step (the step named '... to WGS 84 (n)'), None for a ballpark or no shift."""
    root = transformer.to_json_dict()
    for step in root.get('steps', [root]):
        if 'WGS 84' in (step.get('name') or '') and 'allpark' not in step['name'] and 'id' in step:
            return step['id']['code']
    return None


def operation_transformer(crs_code):
    group = TransformerGroup(4326, crs_code, always_xy=True)
    wanted = OPERATION.get(crs_code)
    for transformer in group.transformers:
        code = datum_operation_code(transformer)
        if wanted is not None and code == wanted:
            return transformer, code
        if wanted is None and transformer.accuracy in (1.0, 0.0) and code is not None:
            return transformer, code
    if wanted is not None:
        raise SystemExit(f'operation {wanted} not found for {crs_code}')
    # no registered zero-parameter operation covers the area (WGS 84 itself, UTM on WGS 84, ETRS89 zone 38N): the null shift
    return group.transformers[0], None


def crs_entry(code):
    crs = CRS.from_epsg(code)
    west, south, east, north = crs.area_of_use.bounds
    transformer, operation = operation_transformer(code)
    points = []
    for fx, fy, height in FRACTIONS:
        lon = west + (east - west) * fx
        lat = south + (north - south) * fy
        if code == 3857:
            lat = max(-85.0, min(85.0, lat))
        x, y, z = transformer.transform(lon, lat, height)
        # the opposite direction (CRS -> WGS 84) uses the operation's forward formula: llull matches it to 1 mm
        lon_back, lat_back, _ = transformer.transform(x, y, z, direction='INVERSE')
        points.append({'lonlat': [lon, lat, height], 'grid': [x, y, z], 'lonlatFromGrid': [lon_back, lat_back]})
    return {'epsg': code, 'name': crs.name, 'operation': operation, 'area': [west, south, east, north], 'points': points}


def method_entry(case_id, proj, lonlats):
    p = Proj(proj)
    return {'id': case_id, 'proj': proj, 'points': [{'lonlat': [lon, lat], 'grid': list(p(lon, lat))} for lon, lat in lonlats]}


print(
    json.dumps(
        {
            'generator': 'tests/fixtures/crs/generate_crs_reference.py',
            'pyproj': pyproj.__version__,
            'proj': pyproj.proj_version_str,
            'crs': [crs_entry(c) for c in CODES],
            'methods': [method_entry(*m) for m in METHODS],
        },
        indent=1,
    )
)
