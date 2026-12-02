/** Delivered view styles (FR-S3P-39): built in, not stored in the document; a style of the document with the same id wins. */

import { own } from '../shared/own';
import { type DrawingsSlice, type StyleRule, type ViewSpec, type ViewStyle } from './model';

const PLAN: readonly ViewSpec[] = [{ view: 'plan' }];
const rule = (kinds: string[], rest: Omit<StyleRule, 'filter'>): StyleRule => ({ filter: { kinds }, ...rest });
const context = (kinds: string[]): StyleRule => rule(kinds, { graphic: { colour: 'grey' } });

const STYLES: readonly ViewStyle[] = [
  {
    id: 'piping_plan',
    defaultViews: PLAN,
    rules: [
      rule(['pipe_run'], { graphic: { doubleLineFromDn: 100 }, label: ['{lineNumber}'], dimension: { elevations: true } }),
      rule(['equipment'], { graphic: { outline: true }, label: ['{tag}'], dimension: { to: 'grid' } }),
      context(['support', 'pipeSupport']),
    ],
  },
  {
    id: 'equipment_plan',
    defaultViews: PLAN,
    rules: [
      rule(['equipment'], {
        graphic: { outline: true, centreLine: true },
        label: ['{tag}', '{name}'],
        dimension: { to: 'grid', elevations: true },
      }),
      context(['column', 'wall']),
    ],
  },
  {
    id: 'structural_framing_plan',
    defaultViews: PLAN,
    rules: [
      rule(['member', 'beam'], { graphic: { outline: true }, label: ['{tag}'], dimension: { to: 'grid', elevations: true } }),
      rule(['column', 'footing', 'plate', 'slab'], { graphic: { outline: true }, label: ['{tag}'] }),
      rule(['grating', 'railing', 'ladder', 'steelStair', 'radialStair', 'assembly'], { graphic: { outline: true }, label: ['{tag}'] }),
    ],
  },
  {
    id: 'hvac_plan',
    defaultViews: PLAN,
    rules: [
      rule(['duct_run'], { graphic: { outline: true, centreLine: true }, label: ['{system}'], dimension: { elevations: true } }),
      context(['equipment']),
    ],
  },
  {
    id: 'cable_tray_plan',
    defaultViews: PLAN,
    rules: [
      rule(['tray_run'], { graphic: { outline: true }, label: ['{type}'], dimension: { elevations: true } }),
      context(['column', 'wall']),
    ],
  },
  {
    id: 'support_side',
    defaultViews: [{ view: 'elevation', direction: 'south' }],
    rules: [
      rule(['support', 'pipeSupport'], { graphic: { outline: true }, label: ['{tag}'], dimension: { elevations: true } }),
      rule(['pipe_run'], { graphic: { doubleLineFromDn: 100 }, label: ['{lineNumber}'] }),
      rule(['member', 'beam', 'column'], { graphic: { colour: 'grey' } }),
    ],
  },
  {
    id: 'support_end',
    defaultViews: [{ view: 'elevation', direction: 'east' }],
    rules: [
      rule(['support', 'pipeSupport'], { graphic: { outline: true }, label: ['{tag}'], dimension: { elevations: true } }),
      rule(['pipe_run'], { graphic: { doubleLineFromDn: 100 }, label: ['{lineNumber}'] }),
      rule(['member', 'beam', 'column'], { graphic: { colour: 'grey' } }),
    ],
  },
];

export const DELIVERED_STYLE_IDS: readonly string[] = STYLES.map((style) => style.id);

/** The style `id`: one defined in the document, else a delivered one. */
export function resolveStyle(slice: DrawingsSlice, id: string): ViewStyle | undefined {
  return own(slice.viewStyles, id) ?? STYLES.find((style) => style.id === id);
}
