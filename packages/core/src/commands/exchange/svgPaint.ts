/** SVG paint inheritance: the drawing colour of a shape is its stroke, else its fill, as `#rrggbb`. */

export interface Paint {
  readonly stroke: string | undefined;
  readonly fill: string | undefined;
  /** Inherited `fill-rule` (`nonzero` when absent). */
  readonly fillRule: string | undefined;
  readonly color: string | null;
}

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const RGB = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i;
const toHex = (value: number): string => Math.min(255, value).toString(16).padStart(2, '0');

/** `#rgb`, `#rrggbb` or `rgb(r,g,b)` as `#rrggbb`; null for none, url(...), names and anything else. */
export function parseColor(value: string | undefined): string | null {
  const text = value?.trim() ?? '';
  const hex = HEX.exec(text);
  if (hex !== null) {
    const digits = hex[1] as string;
    return `#${(digits.length === 3 ? [...digits].map((c) => c + c).join('') : digits).toLowerCase()}`;
  }
  const rgb = RGB.exec(text);
  return rgb === null ? null : `#${toHex(Number(rgb[1]))}${toHex(Number(rgb[2]))}${toHex(Number(rgb[3]))}`;
}

/** Paint of an element: its own `stroke` / `fill` override the inherited ones (`inherit` and absent keep them). */
export function paintOf(parent: Paint, read: (name: string) => string | undefined): Paint {
  const own = (name: string, inherited: string | undefined): string | undefined => {
    const value = read(name)?.trim();
    return value === undefined || value === '' || value === 'inherit' ? inherited : value;
  };
  const stroke = own('stroke', parent.stroke);
  const fill = own('fill', parent.fill);
  const fillRule = own('fill-rule', parent.fillRule);
  return { stroke, fill, fillRule, color: parseColor(stroke) ?? parseColor(fill) };
}
