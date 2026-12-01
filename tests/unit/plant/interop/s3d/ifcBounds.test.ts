/** Plant 11 S3D M2: the model box of a written IFC (`data.s3d.bboxModelM`) on hand-made STEP text. */

import { describe, expect, it } from 'vitest';
import { readStep } from '@lib/stepRead';
import { modelBoundsM } from '@aec/building/exchange/ifcS3dBounds';

const GUID = '0123456789012345678901';
const file = (records: string[]): ReturnType<typeof readStep> =>
  readStep(
    [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      ...records.map((record, index) => `#${index + 1}=${record};`),
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n'),
  );

/** #1 origin, #2 +Z, #3 +Y, #4 frame turned 90 degrees, #5 site placement (rotated: ignored), #6 site, #7 point, #8 frame at it, #9 product placement. */
const BASE = [
  'IFCCARTESIANPOINT((0.,0.,0.))',
  'IFCDIRECTION((0.,0.,1.))',
  'IFCDIRECTION((0.,1.,0.))',
  'IFCAXIS2PLACEMENT3D(#1,#2,#3)',
  'IFCLOCALPLACEMENT($,#4)',
  `IFCSITE('${GUID}',$,'Site',$,$,#5,$,$,.ELEMENT.,$,$,$,$,$)`,
  'IFCCARTESIANPOINT((1000.,0.,0.))',
  'IFCAXIS2PLACEMENT3D(#7,$,$)',
  'IFCLOCALPLACEMENT(#5,#8)',
];

const product = (placement: number, shape: string): string =>
  `IFCBUILDINGELEMENTPROXY('${GUID}',$,'P',$,$,#${placement},${shape},$,.ELEMENT.)`;

describe('modelBoundsM', () => {
  it('is null when nothing is placed', () => {
    expect(modelBoundsM(file([]))).toBeNull();
    expect(modelBoundsM(file(BASE))).toBeNull();
  });

  it('takes the sweep corners of an extruded circle through the placement chain, ignoring the site placement', () => {
    const records = [
      ...BASE,
      'IFCAXIS2PLACEMENT2D(#11,$)',
      'IFCCARTESIANPOINT((0.,0.))',
      'IFCCIRCLEPROFILEDEF(.AREA.,$,#10,500.)',
      'IFCEXTRUDEDAREASOLID(#12,#8,#2,2000.)',
      "IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#13))",
      'IFCPRODUCTDEFINITIONSHAPE($,$,(#14))',
      product(9, '#15'),
    ];
    const box = modelBoundsM(file(records));
    expect(box?.min).toEqual([1.5, -0.5, 0]);
    expect(box?.max).toEqual([2.5, 0.5, 2]);
  });

  it('reads an arbitrary closed profile in a rotated frame, a polycurve profile, an I-shape, a revolved rectangle and a product without solids', () => {
    const records = [
      ...BASE,
      'IFCCARTESIANPOINT((0.,0.))',
      'IFCCARTESIANPOINT((1000.,0.))',
      'IFCCARTESIANPOINT((1000.,1000.))',
      'IFCCARTESIANPOINT((0.,1000.))',
      'IFCPOLYLINE((#10,#11,#12,#13,#10))',
      'IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#14)',
      'IFCEXTRUDEDAREASOLID(#15,#4,#2,1000.)',
      "IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#16))",
      'IFCPRODUCTDEFINITIONSHAPE($,$,(#17))',
      'IFCLOCALPLACEMENT(#9,#4)',
      product(19, '#18'),
      'IFCCARTESIANPOINTLIST2D(((0.,0.),(500.,0.),(500.,500.)),$)',
      'IFCINDEXEDPOLYCURVE(#21,$,$)',
      'IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#22)',
      'IFCISHAPEPROFILEDEF(.AREA.,$,$,300.,600.,10.,10.,$,$,$,$,$)',
      'IFCEXTRUDEDAREASOLID(#23,#8,#0,100.)',
      'IFCEXTRUDEDAREASOLID(#24,#8,#2,100.)',
      "IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#25,#26))",
      'IFCPRODUCTDEFINITIONSHAPE($,$,(#27))',
      product(9, '#28'),
      'IFCAXIS1PLACEMENT(#1,#3)',
      'IFCCARTESIANPOINT((500.,0.))',
      'IFCAXIS2PLACEMENT2D(#31,$)',
      'IFCRECTANGLEPROFILEDEF(.AREA.,$,#32,400.,1000.)',
      'IFCREVOLVEDAREASOLID(#33,#8,#30,6.283185307)',
      "IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#34))",
      'IFCPRODUCTDEFINITIONSHAPE($,$,(#35))',
      product(9, '#36'),
      product(9, '$'),
      product(9, '#29'),
    ];
    const box = modelBoundsM(file(records));
    expect(box).not.toBeNull();
    expect(box?.min[0]).toBeLessThanOrEqual(0);
    expect(box?.min[1]).toBeLessThanOrEqual(-1);
    expect(box?.max[2]).toBeGreaterThanOrEqual(0.5);
  });

  it('survives degenerate records: zero directions, short points, missing profiles and axes, unknown solids', () => {
    const records = [
      ...BASE,
      'IFCDIRECTION((0.,0.,0.))',
      'IFCAXIS2PLACEMENT3D(#1,#10,$)',
      'IFCLOCALPLACEMENT(#9,#11)',
      'IFCEXTRUDEDAREASOLID(#99,#11,#10,10.)',
      'IFCCARTESIANPOINT((5.))',
      'IFCAXIS2PLACEMENT3D(#14,$,$)',
      'IFCRECTANGLEPROFILEDEF(.AREA.,$,$,100.,100.)',
      'IFCREVOLVEDAREASOLID(#16,#15,$,1.)',
      'IFCFACETEDBREP($)',
      "IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#13,#17,#18))",
      'IFCPRODUCTDEFINITIONSHAPE($,$,(#19))',
      product(12, '#20'),
      'IFCPOLYLINE((#99))',
      'IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#22)',
      'IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,$)',
      'IFCEXTRUDEDAREASOLID(#23,#11,#2,10.)',
      'IFCEXTRUDEDAREASOLID(#24,#11,#2,10.)',
      "IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#25,#26))",
      'IFCPRODUCTDEFINITIONSHAPE($,$,(#27))',
      product(12, '#28'),
    ];
    const box = modelBoundsM(file(records));
    expect(box).not.toBeNull();
    expect(box?.min[0]).toBeLessThanOrEqual(1);
  });
});
