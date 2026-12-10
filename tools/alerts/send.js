// Forecheck game alerts. Run by .github/workflows/game-alerts.yml every 5 minutes.
// Sends a push notification about an hour before each favourite-team game (Habs, Vikings).
// Secrets (never in the repo): VAPID_PRIVATE, PUSH_SUBS (JSON array of FCA1 alert codes from Settings › Game alerts).
// Logs are public, so nothing about the subscriber is printed.
const fs = require('fs');
const crypto = require('crypto');
const webpush = require('web-push');

const VAPID_PUB = 'BAzZCeigPuhwyG4aQLeZnp4nf4HG4AkYJbdriANYK-f0-CUACgX1ctDsZKkO7-m1fzpUWAprhuC_7qjcMDjT7B4';
const STATE = process.env.STATE_FILE || 'alerts-state/sent.json';
const MODE = process.env.MODE || 'send';          // send | test | dry
const WINDOW = 62 * 60e3;                          // alert when the game starts within this
const TZ = 'America/Toronto';

const PROV = { rds: 'RDS app', sn: 'Sportsnet+', tva: 'TVA Sports Direct', tsn: 'TSN app', prime: 'Prime Video' };
const LANG = { rds: 'FR', sn: 'EN', tva: 'FR', tsn: 'EN', prime: 'EN/FR' };
const NETP = n => /^SN/i.test(n) ? 'sn' : /^TVA/i.test(n) ? 'tva' : /^RDS/i.test(n) ? 'rds' : /^TSN/i.test(n) ? 'tsn' : /prime/i.test(n) ? 'prime' : null;

const decode = c => JSON.parse(Buffer.from(String(c).trim().replace(/^FCA1\./, ''), 'base64url').toString('utf8'));
const hash = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 10);
const hhmm = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const day = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, weekday: 'short' }).format(d);
const getJSON = async u => { const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0 Forecheck alerts' } }); if (!r.ok) throw new Error(r.status + ' ' + u); return r.json(); };

async function schedule(sp, ab) {
  const path = sp === 'nhl' ? 'hockey/nhl' : 'football/nfl';
  const out = [];
  for (const st of [2, 3]) {   // regular season, playoffs
    try {
      const j = await getJSON(`https://site.api.espn.com/apis/site/v2/sports/${path}/teams/${ab.toLowerCase()}/schedule?seasontype=${st}`);
      for (const e of j.events || []) {
        const c = (e.competitions || [])[0] || {}; const cs = c.competitors || [];
        const me = cs.find(x => (x.team || {}).abbreviation === ab), op = cs.find(x => x !== me);
        if (!me || !op) continue;
        out.push({ sp, id: e.id, t: Date.parse(c.date || e.date), state: ((c.status || e.status || {}).type || {}).state || 'pre',
          home: me.homeAway === 'home', me: me.team, op: op.team, venue: (c.venue || {}).fullName || '' });
      }
    } catch (x) { if (st === 2) throw x; }
  }
  return out;
}

let NHLTV = null;
async function habsTV(g) {
  try {
    NHLTV = NHLTV || await getJSON('https://api-web.nhle.com/v1/club-schedule-season/MTL/now');
    const x = (NHLTV.games || []).find(e => Math.abs(Date.parse(e.startTimeUTC) - g.t) < 3 * 36e5); if (!x) return null;
    const side = x.homeTeam && x.homeTeam.abbrev === 'MTL' ? 'H' : 'A', seen = new Set(), items = [];
    for (const b of x.tvBroadcasts || []) {
      if (b.countryCode && b.countryCode !== 'CA') continue;
      if (b.market !== 'N' && b.market !== side) continue;
      const p = NETP(b.network); if (!p || seen.has(p)) continue; seen.add(p); items.push({ p, only: b.network === 'SN+' });
    }
    return items;
  } catch (e) { console.log('NHL broadcast list unavailable:', e.message); return null; }
}

const nick = (sp, t) => sp === 'nhl' && t.abbreviation === 'MTL' ? 'Habs' : (t.shortDisplayName || t.name || t.abbreviation);

async function message(g, sub, test) {
  const mins = Math.max(1, Math.round((g.t - Date.now()) / 60e3));
  const d = new Date(g.t), when = mins > 12 * 60 ? `${day(d)} ${hhmm(d)}` : hhmm(d);
  const me = nick(g.sp, g.me), op = nick(g.sp, g.op);
  const icon = g.sp === 'nhl' ? '🏒' : '🏈';
  const title = `${icon} ${me} ${g.home ? 'vs' : '@'} ${op} · ${when}`;
  const lead = mins > 12 * 60 ? 'Next game' : `${g.sp === 'nhl' ? 'Puck drop' : 'Kickoff'} in ${mins} min`;
  let where = g.sp === 'nfl' && g.venue ? g.venue : '';
  if (g.sp === 'nhl' && g.me.abbreviation === 'MTL') {
    const items = await habsTV(g);
    if (items && items.length) {
      const mine = (sub.w || ['rds', 'sn']).map(k => items.find(i => i.p === k)).filter(Boolean);
      const name = i => `${PROV[i.p]} (${LANG[i.p]})`;
      where = mine.length ? `📺 ${mine.slice(0, 2).map(name).join(' or ')}`
                          : `📺 Not on your services: ${items.map(i => PROV[i.p]).join(', ')}`;
    }
  }
  return { title, body: [lead, where].filter(Boolean).join(' · ') + (test ? '\nTest alert from Forecheck' : ''),
    tag: `${g.sp}:${g.id}`, g: `${g.sp}:${g.id}`, ts: g.t };
}

(async () => {
  let subs = [];
  try { subs = JSON.parse(process.env.PUSH_SUBS || '[]').map(decode); } catch (e) { console.log('PUSH_SUBS is not valid'); process.exit(1); }
  if (MODE !== 'dry' && !subs.length) { console.log('No subscribers yet.'); return; }
  if (MODE === 'dry' && !subs.length) subs = [{ nhl: 'MTL', nfl: 'MIN', w: ['rds', 'sn'], s: null }];
  if (MODE !== 'dry') webpush.setVapidDetails('https://pookiiie.github.io/forecheck/', VAPID_PUB, process.env.VAPID_PRIVATE);

  let sent = {}; try { sent = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) {}
  for (const k in sent) if (Date.now() - sent[k] > 3 * 864e5) delete sent[k];
  const before = JSON.stringify(sent);

  const cache = {};
  const games = async (sp, ab) => (cache[sp + ab] = cache[sp + ab] || schedule(sp, ab).catch(e => { console.log(`${sp} ${ab} schedule unavailable: ${e.message}`); return []; }));

  for (const [i, sub] of subs.entries()) {
    for (const [sp, ab] of [['nhl', sub.nhl], ['nfl', sub.nfl]]) {
      if (!ab) continue;
      const all = (await games(sp, ab)).filter(g => g.state === 'pre' && g.t > Date.now()).sort((a, b) => a.t - b.t);
      const due = MODE === 'send' ? all.filter(g => g.t - Date.now() <= WINDOW) : all.slice(0, 1);
      for (const g of due) {
        const key = `${g.sp}:${g.id}:${sub.s ? hash(sub.s.endpoint) : 'dry'}`;
        if (MODE === 'send' && sent[key]) continue;
        const msg = await message(g, sub, MODE === 'test');
        if (MODE === 'dry') { console.log('Would send:', msg.title, '|', msg.body); continue; }
        try {
          await webpush.sendNotification(sub.s, JSON.stringify(msg), { TTL: 3600, urgency: 'high' });
          console.log(`Sent to subscriber ${i + 1}: ${msg.title}`);
          if (MODE === 'send') sent[key] = Date.now();
        } catch (e) {
          const code = e.statusCode || 0;
          console.log(`Subscriber ${i + 1}: ${code === 404 || code === 410 ? 'subscription expired; turn alerts on again in Settings and send a new code' : 'send failed (' + (code || e.message) + ')'}`);
          if (code === 404 || code === 410) sent[key] = Date.now();
        }
      }
    }
  }
  if (JSON.stringify(sent) !== before) { fs.mkdirSync(require('path').dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(sent)); fs.writeFileSync(STATE + '.changed', '1'); }
})().catch(e => { console.log('Alert run failed:', e.message); process.exit(1); });
