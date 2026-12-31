import { getDatabase } from '../db/database.js';
import { LunchMoneyService } from '../services/lunchMoneyService.js';
import { captureBaseline } from '../services/forecastValidationService.js';
import { page, escape } from './pages.js';
import { random } from './provider.js';

const balance = cents => (cents / 100).toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});

function review(input) {
  const { accountKey, workingBalanceCents, startDate, verifiedAt, included, verifiedFuture = [], reason } = input;
  return page('Review working balance', `
    <p>Account <strong>${escape(accountKey)}</strong></p>
    <h2>${balance(workingBalanceCents)} (${workingBalanceCents} cents)</h2>
    <p>From ${escape(startDate)} through ${escape(verifiedAt)}</p>
    <p>Proposed reconciliation note</p><blockquote>${escape(reason)}</blockquote>
    ${verifiedFuture.length ? `<h3>Future LM entries already included · net ${balance(verifiedFuture.reduce((n,r) => n + r.cents, 0))}</h3>
    <p>Included once in the proposed balance. Check each against independent bank evidence.</p>
    ${verifiedFuture.map(r => `<p>LM #${escape(r.id)} · ${escape(r.date)} · ${balance(r.cents)} · ${escape(r.bankStatus)}<br>${escape(r.evidence)}</p>`).join('')}` : ''}
    ${input.resolvedFuture?.length ? '<h3>Prior exceptions resolved in this new balance</h3>' +
      input.resolvedFuture.map(r => `<p>LM #${escape(r.id)} · ${escape(r.outcome)} ${r.replacementId ? 'by #' + escape(r.replacementId) : ''}<br>${escape(r.evidence)}</p>`).join('') : ''}
    <details><summary>${included.length} transactions · ID and signed amount</summary>
    ${included.map(([id, cents]) => escape(id) + ' · ' + balance(cents)).join('<br>')}</details>
    <p>Confirm only if you reconciled this account. Saving checks the live Lunch Money register
    and sets the local forecast opening before reservations. Lunch Money stays unchanged.</p>
    <form method="post"><button name="decision" value="save" class="primary">Confirm and save balance</button>
    <button name="decision" value="cancel">Cancel</button></form>`);
}

export function installCheckpoints(app, issuer, sameOrigin, form) {
  const pending = new Map();
  const path = '/oauth/checkpoints/';
  const db = getDatabase();
  const active = db.prepare(`SELECT 1 FROM oauth_grants g JOIN fm_users u ON u.name=g.checkpoint_admin
    WHERE g.id=? AND g.checkpoint_admin=? AND g.revoked IS NULL AND g.refresh_until>?
    AND u.role='admin' AND u.disabled=0`);
  const valid = item => item && item.until > Date.now() && active.get(item.grantId, item.name, Date.now());

  app.route(path + ':id').all((req, res, next) => {
    if (!req.user) return res.status(401).send(page('Sign in required',
      '<a href="/signin" target="_blank" rel="noopener">Sign in to Forecast Magic</a> in a new tab, then reload this page.'));
    if (!req.isAdmin) return res.sendStatus(403);
    const item = pending.get(req.params.id);
    if (!valid(item) || item.name !== req.user.name) return res.sendStatus(410);
    res.locals.item = item;
    next();
  }).get((req, res) => res.send(review(res.locals.item.input)))
    .post(sameOrigin, form, async (req, res) => {
      const item = res.locals.item;
      if (!['save', 'cancel'].includes(req.body?.decision)) return res.sendStatus(400);
      if (!pending.delete(req.params.id)) return res.sendStatus(410);
      if (req.body.decision === 'cancel') return res.send(page('Cancelled', 'No checkpoint saved.'));
      try {
        const saved = await captureBaseline(item.input, new LunchMoneyService(), {
          name: item.name, grantId: item.grantId,
          // Recheck after the network call inside the checkpoint transaction.
          check() {
            if (!valid(item)) throw Error('Approval expired or revoked');
          },
        });
        res.send(page('Checkpoint verified', `<p>${escape(saved.accountKey)} · ${balance(saved.workingBalanceCents)}
          · ${escape(saved.verifiedAt)}</p><a href="/">Dashboard</a>`));
      } catch {
        res.status(409).send(page('Checkpoint not saved',
          'Check your connection, evidence dates and current Lunch Money transactions before requesting another review.'));
      }
    });

  return (grant, input) => {
    for (const [id, item] of pending) if (item.until <= Date.now()) pending.delete(id);
    if (pending.size >= 50) throw Error('Too many pending reviews. Try again later.');
    const id = random();
    const until = Date.now() + 600000;
    pending.set(id, { grantId: grant.id, name: grant.checkpoint_admin, until, input });
    return { status: 'pending_admin_confirmation', saved: false, reviewUrl: issuer + path + id,
      expiresAt: new Date(until).toISOString() };
  };
}
