import { execute, operations } from '../services/forecastOperations.js';

export function registerForecast(server, actor) {
  if (!actor) return;
  for (const [name, op] of Object.entries(operations)) {
    if (!(op.write ? actor.write : actor.read)) continue;
    server.registerTool(name, { description: op.description, inputSchema: op.schema,
      annotations: { readOnlyHint: !op.write, destructiveHint: op.write, idempotentHint: !op.write, openWorldHint: true } },
    async args => {
      try {
        const data = await execute(name,args,actor);
        return { content:[{ type:'text', text:JSON.stringify(data) }], structuredContent:data };
      } catch (err) {
        const status = err.status || 502;
        return { isError:true, content:[{ type:'text', text:JSON.stringify({ status,
          message:status >= 500 ? 'Forecast unavailable. Refresh and retry.' : err.message, retryable:status >= 500 }) }] };
      }
    });
  }
}
