import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';

const check = process.argv[2] === '--check';
const input = check ? null : z.object({
  accountKey: z.string().regex(/^plaid:\d+$/),
  startDate: z.string().date(),
  included: z.array(z.tuple([z.string().regex(/^\d+$/), z.number().int().safe()])).min(1),
  verifiedAt: z.string().datetime({ offset: true }).refine(t => Date.parse(t) <= Date.now()),
  workingBalanceCents: z.number().int().safe(),
  confirmedReconciled: z.literal(true),
  reason: z.string().trim().min(1).max(4000),
}).strict().parse(JSON.parse(readFileSync(0, 'utf8')));
const client = new Client({ name: 'forecast-validation', version: '1.0.0' });
let stage = 'Keychain access';
try {
  const token = execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'Forecast Magic Write', '-w'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (!token) throw Error();
  stage = 'Write endpoint authentication or connection';
  await client.connect(new StreamableHTTPClientTransport(new URL('https://forecast.quillofphil.com/mcp/write'), {
    requestInit: { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' },
  }));
  const names = (await client.listTools()).tools.map(t => t.name);
  stage = 'Validation tools unavailable on deployed server';
  if (!['record_forecast_validation', 'get_forecast_validation'].every(n => names.includes(n))) throw Error();
  if (check) console.log('Validation tools available. No write attempted.');
  else {
    stage = 'Saving validation';
    const saved = await client.callTool({ name: 'record_forecast_validation', arguments: input });
    if (saved.isError || !saved.structuredContent?.result?.affectsBalance) throw Error();
    stage = 'Read-back verification after write';
    const reply = await client.callTool({ name: 'get_forecast_validation', arguments: { accountKey: input.accountKey } });
    const row = reply.structuredContent?.result;
    if (reply.isError || !row?.baselineDay || Date.parse(row.verifiedAt) !== Date.parse(input.verifiedAt) ||
        row.workingBalanceCents !== input.workingBalanceCents || row.reason !== input.reason) throw Error();
    console.log(JSON.stringify({ accountKey: input.accountKey, verifiedAt: row.verifiedAt,
      workingBalanceCents: row.workingBalanceCents, savedAt: row.savedAt, verified: true }));
  }
} catch {
  console.error(stage + ' failed. No validation confirmed.');
  process.exitCode = 1;
} finally { await client.close(); }
