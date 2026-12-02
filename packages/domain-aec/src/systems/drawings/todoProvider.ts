/** To Do List provider of the drawings (FR-S3P-27, FR-S3P-37): SVC_DRAWING_OUT_OF_DATE and DRW_STYLE_UNKNOWN (a dangling source is the integrity provider's), active only when the document has drawings. */

import type { TodoProvider } from '../coordination/todoProviders';
import { drawingFindings } from './findings';

export const drawingsTodoProvider: TodoProvider = {
  name: 'refresh_drawings',
  discipline: 'drawings',
  collect: (doc) =>
    drawingFindings(doc).map((finding) =>
      finding.code === 'SVC_DRAWING_OUT_OF_DATE'
        ? {
            code: finding.code,
            severity: 'warning',
            state: 'out_of_date',
            objectIds: [finding.drawingId],
            message: finding.message,
            fixCommand: 'update_drawings',
          }
        : {
            code: finding.code,
            severity: 'warning',
            state: 'inconsistent',
            objectIds: [finding.drawingId],
            message: finding.message,
            fixCommand: 'define_view_style',
          },
    ),
};
