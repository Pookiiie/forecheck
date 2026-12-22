// Rebuilds habs-tv.json from the NHL's Canadian broadcast list. Run once a day by .github/workflows/habs-tv.yml.
// The file is only rewritten when the list itself changed, and never when the NHL's answer looks incomplete.
const fs = require('fs');
const FILE = process.env.TV_FILE || 'habs-tv.json';
const SRC = process.env.TV_SRC || 'https://api-web.nhle.com/v1/club-schedule-season/MTL/now';

function build(j) {
  const games = (j.games || []).map(g => {
    const home = (g.homeTeam || {}).abbrev === 'MTL';
    return {
      t: new Date(g.startTimeUTC).toISOString().replace('.000Z', 'Z'), h: home ? 'MTL' : 'OPP', a: home ? 'OPP' : 'MTL',
      tv: (g.tvBroadcasts || []).filter(b => b.countryCode === 'CA').map(b => ({ n: b.network, m: b.market }))
    };
  }).sort((x, y) => x.t < y.t ? -1 : x.t > y.t ? 1 : 0);
  return { season: j.currentSeason, games };
}
// why a new list can't be trusted ('' = fine)
function problem(old, next) {
  const listed = l => l.games.filter(g => g.tv.length).length;
  if (!next.season || !next.games.length) return 'no games in the answer';
  if (next.season < old.season) return 'older season';
  if (next.season === old.season && next.games.length < old.games.length - 5) return `only ${next.games.length} games, had ${old.games.length}`;
  if (next.season === old.season && listed(next) < listed(old) - 5) return `only ${listed(next)} games with channels, had ${listed(old)}`;
  return '';
}
async function main() {
  const old = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const r = await fetch(SRC, { headers: { 'user-agent': 'Mozilla/5.0 Forecheck' } });
  if (!r.ok) throw new Error('NHL answered ' + r.status);
  const next = build(await r.json());
  const bad = problem(old, next); if (bad) throw new Error('Kept the old list: ' + bad);
  if (next.season === old.season && JSON.stringify(next.games) === JSON.stringify(old.games)) { console.log(`No change (${next.games.length} games).`); return; }
  const was = new Map(old.games.map(g => [g.t + g.h, JSON.stringify(g)]));
  console.log(`Updated: ${next.games.filter(g => was.get(g.t + g.h) !== JSON.stringify(g)).length} of ${next.games.length} games differ.`);
  fs.writeFileSync(FILE, JSON.stringify({ season: next.season, updated: new Date().toISOString().slice(0, 19) + 'Z', games: next.games }));
}
module.exports = { build, problem };
if (require.main === module) main().catch(e => { console.log(e.message); process.exit(1); });
