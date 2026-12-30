export const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export const page = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Forecast Magic</title>
<style>
body{background:#f4f6fb;color:#182241;font:16px/1.55 system-ui;margin:5vh auto;padding:1rem;max-width:40rem}
main{background:white;border:1px solid #dce1ef;padding:clamp(1rem,5vw,2rem);border-radius:18px;overflow-wrap:anywhere}
header,a{color:#5241ab;font-weight:650}h1{font-size:1.6rem}small{color:#526077}
button,input,select{font:inherit;padding:.65rem .9rem;border:1px solid #bdc6da;border-radius:8px}
button{cursor:pointer;background:#f5f6fa;color:inherit}button.primary{background:#5241ab;color:white}
input,select{display:block;box-sizing:border-box;width:100%;margin:.4rem 0 1rem}
article{border-top:1px solid #dce1ef;margin-top:1rem;padding:1rem 0}
</style><main><header>Forecast Magic</header><h1>${title}</h1>${body}</main></html>`;

export const consent = (uri, nonce, multiUser, write) => page(write ? 'Allow reads and checkpoint requests?' : 'Allow read access?', `
<p>Only approve if you started this connection and recognize the destination.</p>
<strong>${escape(uri)}</strong>
<p>This app can read balances, transactions, audit findings and forecasts and run financial checks.
${write ? 'It can also propose a verified working balance. You must review and confirm each save in Forecast Magic. This changes your local forecast only.' : 'It cannot edit your financial records or change settings.'}</p>
<p>Access lasts up to 90 days. Revoke it anytime in Connected Applications.</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="nonce" value="${nonce}">
${multiUser ? '<label>Administrator username<input name="name" autocomplete="username" required></label><label>Authenticator or recovery code<input name="code" autocomplete="one-time-code" required></label>' : ''}
<label>Forecast Magic admin password<input type="password" name="password" autocomplete="current-password" required></label>
<button class="primary" name="decision" value="allow">${write ? 'Allow reads and checkpoint requests' : 'Allow read access'}</button>
<button name="decision" value="deny" formnovalidate>Cancel</button></form>`);

const date = ms => new Date(ms).toUTCString();
const revoke = (id, label) => `<form method="post"><button name="id" value="${id}">${label}</button></form>`;
export const connections = (rows, activity) => page('Connected Applications', `
<p><a href="/">Return to dashboard</a></p>
<section><h2>Recent OAuth requests</h2>
<small>Last 10 minutes, newest first. Includes all clients and unauthenticated MCP probes.
<a href="/oauth/connections">Refresh</a></small>
<p>${activity.map(event => `<small>${date(event.time)} · ${event.status} ${event.method} ${event.path}${event.reason ? ' · ' + escape(event.reason) : ''}</small>`).join('<br>') ||
    'No recent requests.'}</p></section>
<p>Revoking a connection immediately invalidates its tokens.
Static API keys are managed separately.</p>
${rows.length ? revoke('all', 'Revoke all OAuth connections') : 'No connections yet.'}
${rows.map(row => {
    const status = row.revoked ? row.reason + ' · ' + date(row.revoked) :
      row.expires <= Date.now() ? 'Expired' : '';
    return `<article><strong>${escape(row.redirect)}</strong><br>
    <small>Read${row.checkpoint_admin ? ' + checkpoint requests by ' + escape(row.checkpoint_admin) : ''} · ${row.id.slice(0, 8)}<br>Approved ${date(row.created)}<br>
    Last used ${row.last_used ? date(row.last_used) : 'Never'}<br>
    ${status || 'Active until ' + date(row.expires)}</small>
    ${status ? '' : revoke(row.id, 'Revoke access')}</article>`;
  }).join('')}`);
