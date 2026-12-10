/* Lógica do torneio: pontos, desempates e pareamento (política de pareamento/desempate de FaB) */
const L = (() => {
  const uid = () => Math.random().toString(36).slice(2, 10);
  const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  // Tabela oficial de rodadas (evento de 1 dia, construído)
  function recommended(n) {
    if (n <= 8) return { rounds: 3, cut: 0 };
    if (n <= 16) return { rounds: 5, cut: 4 };
    if (n <= 32) return { rounds: 5, cut: 8 };
    if (n <= 64) return { rounds: 6, cut: 8 };
    if (n <= 128) return { rounds: 7, cut: 8 };
    if (n <= 224) return { rounds: 8, cut: 8 };
    if (n <= 384) return { rounds: 9, cut: 8 };
    return { rounds: 10, cut: 8 };
  }

  // Resultado de um jogador numa partida: W, L, D, B
  function outcome(m, pid) {
    if (m.p2 == null) return m.p1 === pid ? 'B' : null;
    if (m.p1 !== pid && m.p2 !== pid) return null;
    if (!m.r) return null;
    if (m.r === 'D') return 'D';
    if (m.r === 'DL') return 'L';
    const won = (m.r === '1' && m.p1 === pid) || (m.r === '2' && m.p2 === pid);
    return won ? 'W' : 'L';
  }

  // Estatísticas sobre as rodadas suíças fechadas
  function stats(t) {
    const done = t.rounds.filter(r => r.closed);
    const S = {};
    for (const p of t.players) S[p.id] = { id: p.id, name: p.name, dropped: p.dropped, rnd: p.rnd, mp: 0, w: 0, l: 0, d: 0, b: 0, played: 0, opps: [], hist: [] };
    done.forEach((r, k) => {
      for (const m of r.matches) for (const pid of [m.p1, m.p2]) {
        if (pid == null || !S[pid]) continue;
        const o = outcome(m, pid); if (!o) continue;
        const s = S[pid];
        if (o === 'W') { s.w++; s.mp++; s.played++; }
        if (o === 'B') { s.b++; s.mp++; }
        if (o === 'L') { s.l++; s.played++; }
        if (o === 'D') { s.d++; s.played++; }
        if (m.p2 != null) s.opps.push(pid === m.p1 ? m.p2 : m.p1);
        s.hist[k] = o;
      }
      for (const s of Object.values(S)) s['mpAfter' + k] = s.mp;
    });
    const R = done.length;
    for (const s of Object.values(S)) {
      // Pontos de partida cumulativos: média ponderada das vitórias ao fim de cada rodada,
      // com peso dobrando a cada rodada (1, 2, 4, 8...). Normalizado: 1 = venceu todas, 0 = nenhuma.
      let num = 0, den = 0;
      for (let k = 0; k < R; k++) { const w = 2 ** k; num += w * s['mpAfter' + k]; den += w * (k + 1); }
      s.cmp = den ? num / den : 0;
      s.mlp = s.played ? s.l / s.played : 0;
    }
    for (const s of Object.values(S)) {
      const os = s.opps.map(o => S[o]).filter(Boolean);
      s.oml = os.length ? os.reduce((a, o) => a + o.mlp, 0) / os.length : 0;
      s.ocmp = os.length ? os.reduce((a, o) => a + o.cmp, 0) / os.length : 0;
    }
    return S;
  }

  const EPS = 1e-9;
  const near = (x, y) => Math.abs(x - y) < EPS;
  function standings(t) {
    const S = stats(t);
    const list = Object.values(S).sort((a, b) => {
      for (const [k, dir] of [['mp', -1], ['cmp', -1], ['mlp', 1], ['oml', 1], ['ocmp', -1]]) if (!near(a[k], b[k])) return dir * (a[k] - b[k]) < 0 ? -1 : 1;
      return a.rnd - b.rnd;
    });
    return list;
  }

  // Pareia a próxima rodada suíça
  function pairRound(t) {
    const S = stats(t);
    const ranked = standings(t).filter(s => !s.dropped);
    const played = new Set();
    for (const r of t.rounds) for (const m of r.matches) if (m.p2 != null) { played.add(m.p1 + '|' + m.p2); played.add(m.p2 + '|' + m.p1); }
    const hadBye = new Set();
    for (const r of t.rounds) for (const m of r.matches) if (m.p2 == null) hadBye.add(m.p1);
    const first = t.rounds.length === 0;
    let pool = ranked.map(s => s.id);
    let bye = null;
    if (pool.length % 2) {
      if (first) bye = pool[Math.floor(Math.random() * pool.length)];
      else {
        // bye para o jogador de pior colocação que ainda não recebeu bye
        for (let i = ranked.length - 1; i >= 0; i--) if (!hadBye.has(ranked[i].id)) { bye = ranked[i].id; break; }
        if (bye == null) bye = ranked[ranked.length - 1].id;
      }
      pool = pool.filter(id => id !== bye);
    }
    // ordem: por pontos, aleatório dentro de cada faixa de pontos
    const groups = {};
    for (const id of pool) (groups[S[id].mp] ||= []).push(id);
    const order = first ? shuffle(pool) : Object.keys(groups).map(Number).sort((a, b) => b - a).flatMap(k => shuffle(groups[k]));
    let pairs = solve(order, played, 20000) || solve(order, new Set(), 1e6);
    const matches = pairs.map(([a, b], i) => ({ t: i + 1, p1: a, p2: b, r: null }));
    if (bye != null) matches.push({ t: matches.length + 1, p1: bye, p2: null, r: 'B' });
    return { n: t.rounds.length + 1, matches, closed: false };
  }

  // Backtracking: pareia o primeiro livre com o mais próximo possível na ordem, sem revanche
  function solve(order, played, limit) {
    let steps = 0;
    const used = new Array(order.length).fill(false), out = [];
    function go() {
      if (++steps > limit) return false;
      let i = used.indexOf(false);
      if (i < 0) return true;
      used[i] = true;
      for (let j = i + 1; j < order.length; j++) {
        if (used[j] || played.has(order[i] + '|' + order[j])) continue;
        used[j] = true; out.push([order[i], order[j]]);
        if (go()) return true;
        used[j] = false; out.pop();
      }
      used[i] = false;
      return false;
    }
    return go() ? out : null;
  }

  // Eliminatória: 1x8, 4x5, 2x7, 3x6 (top 8) ou 1x4, 2x3 (top 4)
  function startPlayoff(t) {
    const top = standings(t).filter(s => !s.dropped).slice(0, t.cut).map(s => s.id);
    const seeds = t.cut === 8 ? [[0, 7], [3, 4], [1, 6], [2, 5]] : t.cut === 4 ? [[0, 3], [1, 2]] : [[0, 1]];
    return { seeds: top, rounds: [seeds.map(([a, b]) => ({ p1: top[a], p2: top[b], w: null }))] };
  }
  function nextPlayoff(po) {
    const last = po.rounds[po.rounds.length - 1];
    if (last.some(m => !m.w) || last.length === 1) return po;
    const nr = [];
    for (let i = 0; i < last.length; i += 2) nr.push({ p1: last[i].w, p2: last[i + 1].w, w: null });
    // jogador de melhor colocação fica como p1 (escolhe quem começa)
    for (const m of nr) if (po.seeds.indexOf(m.p2) < po.seeds.indexOf(m.p1)) [m.p1, m.p2] = [m.p2, m.p1];
    po.rounds.push(nr);
    return po;
  }

  return { uid, recommended, outcome, stats, standings, pairRound, startPlayoff, nextPlayoff, solve };
})();
if (typeof module !== 'undefined') module.exports = L;
