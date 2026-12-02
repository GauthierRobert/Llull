import type { CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { shapeToolCallContent, type ShapedToolResult } from '@protocol/toolResult';

/** `execute` + tool result shaping on a document, for tests (the CLI prints the same shaping). */
export function applyToolCall(
  doc: CadDocument,
  toolName: string,
  args: unknown,
): ShapedToolResult & { affected: string[]; document: CadDocument; data?: unknown } {
  const result = execute(doc, toolName, args);
  return {
    ...shapeToolCallContent({ summary: result.summary, affected: result.affected, isError: result.rejected === true, data: result.data }),
    affected: result.affected,
    document: result.document,
    ...(result.data !== undefined ? { data: result.data } : {}),
  };
}

/** A host tool's answer (exchange / FE / library handlers): the command-bus shape, shaped to text only when printed. */
type ToolOutcome = Parameters<typeof shapeToolCallContent>[0];

/** Text of a tool result as the CLI prints it (all content blocks joined), or '' for a null result. */
export function textOf(result: { content: Array<{ text: string }> } | ToolOutcome | null): string {
  if (result === null) return '';
  const shaped = 'content' in result ? result : shapeToolCallContent(result);
  return shaped.content.map((c) => c.text).join('\n');
}
