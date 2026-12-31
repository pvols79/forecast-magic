import { getDatabase } from '../db/database.js';
import { invite } from './accounts.js';

const [, , name, action] = process.argv;
if (!process.env.FM_PUBLIC_ORIGIN) throw new Error('Set FM_PUBLIC_ORIGIN and recreate the service first.');
const current = getDatabase().prepare('SELECT role FROM fm_users WHERE name=?').get(name || '');
if (action && (action !== '--reset' || !current)) throw new Error('Use --reset only for an existing account.');
const token = invite(name, current?.role || 'admin', action === '--reset');
console.log('Private, single-use enrollment code valid for 30 minutes. Enter at %s/enroll\n%s',
  process.env.FM_PUBLIC_ORIGIN, token);
