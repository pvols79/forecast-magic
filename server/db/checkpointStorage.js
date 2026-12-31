// Optional, reversible maintenance for inactive history only. No startup job.
import { gzipSync, gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { closeDatabase, withTransaction } from './database.js';

export function checkpointStorage(mode = 'report') {
  if (!['report', 'compress', 'restore'].includes(mode)) throw Error('Use report, compress or restore.');
  return withTransaction(db => {
    const summary = { mode, eligible: 0, compressed: 0, changed: 0, bytesBefore: 0, bytesAfter: 0 };
    const ids = db.prepare(`SELECT id FROM forecast_validations v WHERE baseline_json IS NOT NULL
      AND datetime(saved_at) < datetime('now','-90 days')
      AND EXISTS (SELECT 1 FROM forecast_validations n WHERE n.account_key = v.account_key AND n.id > v.id)`).all();
    const read = db.prepare('SELECT baseline_json FROM forecast_validations WHERE id=?');
    const update = db.prepare('UPDATE forecast_validations SET baseline_json=? WHERE id=?');
    for (const { id } of ids) {
      const { baseline_json: original } = read.get(id);
      const baseline = JSON.parse(original);
      const unpack = encoded => gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8');
      const bytes = Buffer.byteLength(original);
      let next = original;
      if (baseline.gzipBaseline) {
        summary.compressed++;
        if (mode === 'restore') {
          next = unpack(baseline.gzipBaseline);
          if (JSON.parse(next).day !== baseline.day) throw Error('Checkpoint day mismatch.');
        }
      } else if (mode === 'compress') {
        const gzipBaseline = gzipSync(original).toString('base64');
        if (unpack(gzipBaseline) !== original) throw Error('Checkpoint round trip failed.');
        const packed = JSON.stringify({ day: baseline.day, gzipBaseline });
        if (Buffer.byteLength(packed) < bytes) next = packed;
      }
      summary.eligible++;
      summary.bytesBefore += bytes;
      summary.bytesAfter += Buffer.byteLength(next);
      if (next !== original) {
        update.run(next, id);
        summary.changed++;
      }
    }
    return summary;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(checkpointStorage(process.argv[2])); }
  finally { closeDatabase(); }
}

export function decodeBaseline(raw) {
  const value = JSON.parse(raw);
  if (!value?.gzipBaseline) return value;
  const decoded = JSON.parse(gunzipSync(Buffer.from(value.gzipBaseline, 'base64')).toString('utf8'));
  if (decoded.day !== value.day) throw Error('Checkpoint day mismatch.');
  return decoded;
}
