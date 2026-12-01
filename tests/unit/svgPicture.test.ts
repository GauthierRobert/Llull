import { describe, expect, it } from 'vitest';
import { embeddedPng } from '@ui/svgPicture';

const image = (b64: string): string => `<image href="data:image/png;base64,${b64}"/>`;

describe('embeddedPng', () => {
  it('decodes exactly one embedded PNG', () => {
    expect([...(embeddedPng(`<svg>${image('AQID')}</svg>`) ?? [])]).toEqual([1, 2, 3]);
  });
  it('is null for none or several', () => {
    expect(embeddedPng('<svg><line/></svg>')).toBeNull();
    expect(embeddedPng(`<svg>${image('AQID')}${image('AQID')}</svg>`)).toBeNull();
  });
});
