/**
 * POST /import/dwg: the binary upload transport of the `import_dwg` exchange tool (one pipeline: the tool converts with `dwgConvert.ts` and
 * runs import_dxf / import_survey_dxf on the command bus). Body: raw `application/octet-stream` bytes (params in the query string) or JSON
 * `{ base64, target, ...params }`; the params are the tool's (target, sourceUnit, layers, name, sources, keepZeroElevation; query-string
 * lists and booleans are typed by the tool's schema). 400 bad magic / body / params, 413 too big, 422 failed conversion, 503 no converter,
 * 504 timeout.
 */

import express, { Router, type RequestHandler } from 'express';
import { errorMessage } from '@lib/errorMessage';
import { isRecord } from '@lib/isRecord';
import { buildExchangeToolDefinitions, type DwgConverterPort } from '@protocol/index';
import type { DwgImportResponseBody, ErrorResponseBody } from '@protocol/restProtocol';
import type { ParamsSchema } from '@core/commands/types';
import { convertDwgLimited, dwgConfigFromEnv, DwgConvertError } from '../exchange/dwgConvert';
import { runLiveExchangeTool } from '../live/liveExchange';
import type { ExchangeOptions } from '../exchange/pythonExchange';
import { guardMutation } from './security';

const TOOL = 'import_dwg';
/** Content params of the tool: the route's body is the content, a path in the exchange directory is not an HTTP input. */
const CONTENT_KEYS: ReadonlySet<string> = new Set(['dwgBase64', 'path']);

function toolSchema(): ParamsSchema {
  const schema = buildExchangeToolDefinitions().find((tool) => tool.name === TOOL)?.inputSchema;
  if (schema === undefined) throw new Error(`${TOOL} is not an exchange tool (wiring bug)`);
  return schema;
}

/** The tool's params out of a query string or JSON body: a string list is split on commas, a string boolean is "true" / "1"; '' is absent. */
function toolParams(source: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(toolSchema().properties)) {
    const value = source[key];
    if (CONTENT_KEYS.has(key) || value === undefined || value === '') continue;
    if (spec.type === 'array' && typeof value === 'string')
      params[key] = value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '');
    else if (spec.type === 'boolean' && typeof value === 'string') params[key] = value === 'true' || value === '1';
    else params[key] = value;
  }
  return params;
}

/** The upload's bytes and params, or null for a body that is neither. */
function uploadOf(body: unknown, query: Readonly<Record<string, unknown>>): { bytes: Buffer; source: Record<string, unknown> } | null {
  if (Buffer.isBuffer(body)) return { bytes: body, source: { ...query } };
  if (isRecord(body) && typeof body['base64'] === 'string')
    return { bytes: Buffer.from(body['base64'], 'base64'), source: { ...query, ...body } };
  return null;
}

export function buildImportRouter(restLimiter: RequestHandler, exchange: ExchangeOptions): Router {
  const router = Router();
  const limit = (): number => dwgConfigFromEnv().maxBytes;
  // Body parsers are built per request so LLULL_DWG_MAX_BYTES is honoured; JSON gets +33% for base64.
  const raw: RequestHandler = (req, res, next) => express.raw({ type: 'application/octet-stream', limit: limit() })(req, res, next);
  const json: RequestHandler = (req, res, next) => express.json({ limit: Math.ceil(limit() * 1.4) + 4096 })(req, res, next);

  router.post('/dwg', restLimiter, guardMutation(), raw, json, (req, res) => {
    const upload = uploadOf(req.body as unknown, req.query);
    if (upload === null)
      return void res.status(400).json({ error: 'Send the DWG as application/octet-stream bytes or JSON { "base64": "..." }.' });
    // The converter as the tool's port: the route keeps its HTTP status (413 / 422 / 503 / 504) and the DXF size.
    // Any converter failure keeps an HTTP status: its own for a DwgConvertError, 500 for a spawn / IO error.
    let conversionError: { status: number; message: string } | null = null;
    let dxfBytes = 0;
    const dwg: DwgConverterPort = {
      convertDwg: async (dwgBase64) => {
        try {
          const text = await convertDwgLimited(Buffer.from(dwgBase64, 'base64'));
          dxfBytes = Buffer.byteLength(text);
          return text;
        } catch (error) {
          conversionError =
            error instanceof DwgConvertError
              ? { status: error.status, message: error.message }
              : { status: 500, message: errorMessage(error) };
          throw error;
        }
      },
    };
    const params: Record<string, unknown> = { ...toolParams(upload.source), dwgBase64: upload.bytes.toString('base64') };
    runLiveExchangeTool(TOOL, params, { ...exchange, dwg }, 'rest')
      .then((outcome) => {
        const failed: { status: number; message: string } | null = conversionError;
        if (failed !== null) return void res.status(failed.status).json({ error: failed.message } satisfies ErrorResponseBody);
        if (outcome === null) throw new Error(`${TOOL} is not an exchange tool (wiring bug)`);
        if (outcome.error?.code === 'CMD_INVALID_PARAMS')
          return void res.status(400).json({ error: outcome.summary } satisfies ErrorResponseBody);
        const command = params['target'] === 'survey' ? 'import_survey_dxf' : 'import_dxf';
        res.status(200).json({ ...outcome, command, dxfBytes } satisfies DwgImportResponseBody);
      })
      .catch((error: unknown) => res.status(500).json({ error: errorMessage(error) } satisfies ErrorResponseBody));
  });

  return router;
}
