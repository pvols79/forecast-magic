import { z } from 'zod';
import { Router } from 'express';
import { requireAdmin } from '../auth.js';
import { execute, operations } from '../services/forecastOperations.js';

export function forecastRoutes() {
  const router = Router();
  router.use(requireAdmin);
  router.get('/contracts', (_req,res) => res.json(Object.fromEntries(Object.entries(operations)
    .map(([name,op]) => [name,{ method:op.method.toUpperCase(), path:'/api/v2' + op.path,
      description:op.description, write:op.write, input:z.toJSONSchema(op.schema,{ io:'input', unrepresentable:'any' }) }]))));
  for (const [name, op] of Object.entries(operations)) {
    router[op.method](op.path, async (req,res) => {
      if (op.method !== 'get' && !req.is('application/json')) return res.sendStatus(415);
      const actor = { id: 'admin:' + (req.sessionDigest || req.user?.name || 'local'), read:true, write:true };
      const input = op.method === 'get' ? req.query : req.body;
      if (Object.keys(req.params).some(key => Object.hasOwn(input, key))) return res.sendStatus(400);
      res.set('Cache-Control','no-store').json(await execute(name,{ ...input, ...req.params },actor));
    });
  }
  return router;
}
