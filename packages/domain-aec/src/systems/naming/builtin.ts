/** The built-in grammars (TR-SVC-14): fixed, never stored in a document; a project binds them to an object class with `define_tag_grammar { builtin }`. */

import type { TagGrammar } from './grammar';

const LETTERS_81346 = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'K', 'L', 'M', 'N', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'];

export const BUILTIN_GRAMMARS: Readonly<Record<string, TagGrammar>> = {
  iso81346: {
    id: 'iso81346',
    description: 'ISO / IEC 81346-2 product designation: "-" + class letter + number, e.g. -P101.',
    separator: '',
    segments: [
      { kind: 'literal', text: '-' },
      { kind: 'enum', name: 'classLetter', values: LETTERS_81346 },
      { kind: 'number', name: 'sequence', sequence: true },
    ],
  },
  kks: {
    id: 'kks',
    description:
      'KKS identification: plant digit, system code (3 letters) + system number (2 digits), equipment code (2 letters) + equipment number (3 digits), e.g. 1LAB10AA001.',
    separator: '',
    segments: [
      { kind: 'number', name: 'plant', width: 1 },
      { kind: 'reference', name: 'system', of: 'system', pattern: '[A-Z]{3}' },
      { kind: 'number', name: 'systemNumber', width: 2 },
      { kind: 'reference', name: 'equipmentCode', of: 'equipment class', pattern: '[A-Z]{2}' },
      { kind: 'number', name: 'sequence', width: 3, sequence: true },
    ],
  },
  lineNumber: {
    id: 'lineNumber',
    description: 'Line number of the 08 DAT / 02 RTE template: DN-service-sequence-spec, e.g. 100-P-1001-CS150.',
    separator: '-',
    segments: [
      { kind: 'number', name: 'dn' },
      { kind: 'reference', name: 'service', of: 'service', pattern: '[A-Z]{1,3}' },
      { kind: 'number', name: 'sequence', sequence: true },
      { kind: 'reference', name: 'spec', of: 'pipe spec', pattern: '[A-Za-z0-9]+' },
    ],
  },
  room: {
    id: 'room',
    description: 'Room number: building - level (2 digits) - room (3 digits), e.g. A-01-101.',
    separator: '-',
    segments: [
      { kind: 'reference', name: 'building', of: 'building', pattern: '[A-Z0-9]+' },
      { kind: 'number', name: 'level', width: 2 },
      { kind: 'number', name: 'sequence', width: 3, sequence: true },
    ],
  },
  cable: {
    id: 'cable',
    description: 'Cable tag: C - type (P power, C control, I instrumentation, T telecom) - number (4 digits), e.g. C-P-0001.',
    separator: '-',
    segments: [
      { kind: 'literal', text: 'C' },
      { kind: 'enum', name: 'type', values: ['P', 'C', 'I', 'T'] },
      { kind: 'number', name: 'sequence', width: 4, sequence: true },
    ],
  },
  support: {
    id: 'support',
    description: 'Pipe support mark as place_supports writes it: HS - number (4 digits), e.g. HS-0001.',
    separator: '-',
    segments: [
      { kind: 'literal', text: 'HS' },
      { kind: 'number', name: 'sequence', width: 4, sequence: true },
    ],
  },
  duct: {
    id: 'duct',
    description: 'Duct run tag: D - system (SA supply, RA return, EA exhaust, OA outside air) - number (3 digits), e.g. D-SA-001.',
    separator: '-',
    segments: [
      { kind: 'literal', text: 'D' },
      { kind: 'enum', name: 'system', values: ['SA', 'RA', 'EA', 'OA'] },
      { kind: 'number', name: 'sequence', width: 3, sequence: true },
    ],
  },
  tray: {
    id: 'tray',
    description: 'Cable tray tag: CT - area - number (3 digits), e.g. CT-A1-001.',
    separator: '-',
    segments: [
      { kind: 'literal', text: 'CT' },
      { kind: 'reference', name: 'area', of: 'area', pattern: '[A-Z0-9]+' },
      { kind: 'number', name: 'sequence', width: 3, sequence: true },
    ],
  },
  drawing: {
    id: 'drawing',
    description:
      'Drawing number: discipline (P piping, E electrical, M mechanical, C civil, S structural, H HVAC) - type (PL plan, EL elevation, SE section, IS isometric, DT detail) - number (4 digits), e.g. P-PL-0001.',
    separator: '-',
    segments: [
      { kind: 'enum', name: 'discipline', values: ['P', 'E', 'M', 'C', 'S', 'H'] },
      { kind: 'enum', name: 'type', values: ['PL', 'EL', 'SE', 'IS', 'DT'] },
      { kind: 'number', name: 'sequence', width: 4, sequence: true },
    ],
  },
};

export const BUILTIN_IDS = Object.keys(BUILTIN_GRAMMARS);
