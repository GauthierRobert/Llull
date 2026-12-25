/** Length units of a document. */
export const DOCUMENT_UNITS = ['mm', 'cm', 'm', 'in', 'ft'] as const;

export type DocumentUnit = (typeof DOCUMENT_UNITS)[number];
