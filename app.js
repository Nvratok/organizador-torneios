{
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = x => (x * 100).toFixed(1).replace('.', ',') + '%';
const dec = x => x.toFixed(3).replace('.', ',');
const st = { list: [], regs: {}, profiles: {}, cur: null, tab: 'rodada', mode: 'loading', me: null, org: false, profile: null, session: null, auth: 'login', recover: false };

/* ---------- armazenamento (Supabase) ---------- */
const CFG = window.TORNEIO_CONFIG || {};
let sb = null;
try { if (CFG.url && CFG.key && window.supabase) sb = window.supabase.createClient(CFG.url, CFG.key); } catch {}
async function initStore() {
  if (!sb) { st.mode = 'noconfig'; return render(); }
  const { data } = await sb.auth.getSession();
  st.session = data.session; await loadProfile();
  sb.auth.onAuthStateChange((ev, s) => {
    if (ev === 'PASSWORD_RECOVERY') st.recover = true;
    if ((s?.user?.id || null) !== st.me || ev === 'SIGNED_OUT') { st.session = s; loadProfile().then(safeRender); }
  });
  await loadAll();
  sb.channel('tudo').on('postgres_changes', { event: '*', schema: 'public' }, () => { clearTimeout(st.lt); st.lt = setTimeout(loadAll, 250); }).subscribe();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadAll(); });
}
let profP = null;
function loadProfile() { return profP ||= _loadProfile().finally(() => { profP = null; }); }
async function _loadProfile() {
  st.me = st.session?.user?.id || null; st.profile = null; st.org = false;
  if (!st.me) return;
  const get = async () => (await sb.from('profiles').select('*').eq('id', st.me).maybeSingle()).data;
  let data = await get();
  const pendingNick = (() => { try { return localStorage.getItem('torneio-nick'); } catch { return null; } })();
  if (!data && pendingNick) { await sb.from('profiles').insert({ id: st.me, nick: pendingNick.slice(0, 40) }); data = await get(); }
  if (data) { try { localStorage.removeItem('torneio-nick'); } catch {} }
  st.profile = data; st.org = !!data?.is_admin;
}
async function loadAll() {
  const [ev, pr, rg, rp] = await Promise.all([
    sb.from('events').select('data'), sb.from('profiles').select('id,nick,code'),
    sb.from('registrations').select('event_id,user_id'), sb.from('reports').select('event_id,user_id,key,value')]);
  if (ev.error || pr.error || rg.error || rp.error) { st.mode = 'error'; return safeRender(); }
  st.list = ev.data.map(r => r.data).filter(t => t && t.id);
  st.profiles = Object.fromEntries(pr.data.map(p => [p.id, p]));
  const regs = {};
  for (const p of pr.data) regs[p.id] = { nick: p.nick, code: p.code, inscr: {}, rep: {} };
  for (const r of rg.data) if (regs[r.user_id]) regs[r.user_id].inscr[r.event_id] = true;
  for (const r of rp.data) if (regs[r.user_id]) regs[r.user_id].rep[r.key] = r.value;
  st.regs = regs; st.mode = 'db';
  if (st.me && st.profile) st.profile = { ...st.profile, ...(st.profiles[st.me] || {}) };
  safeRender();
}
// não redesenha enquanto alguém digita; redesenha ao sair do campo
function safeRender() { if (document.activeElement?.matches?.('input,textarea,select')) { st.dirty = true; return; } render(); }
document.addEventListener('focusout', () => setTimeout(() => { if (st.dirty && !document.activeElement?.matches?.('input,textarea,select')) { st.dirty = false; render(); } }, 0));
const fail = (m) => r => { if (r?.error) { toast(m); loadAll(); } };
function save(t) {
  t.updated = Date.now();
  const clean = JSON.parse(JSON.stringify(t));
  const i = st.list.findIndex(x => x.id === t.id);
  if (i < 0) st.list.push(clean); else st.list[i] = clean;
  render();
  sb.from('events').upsert({ id: t.id, data: clean, starts_at: t.when ? new Date(t.when).toISOString() : null, updated_at: new Date().toISOString() }).then(fail('Não foi possível salvar. Só o organizador edita o torneio.'));
}
function remove(t) {
  st.list = st.list.filter(x => x.id !== t.id); st.cur = null; render();
  sb.from('events').delete().eq('id', t.id).then(fail('Não foi possível excluir.'));
}
const cur = () => st.list.find(t => t.id === st.cur);
const edit = fn => { const t = JSON.parse(JSON.stringify(cur())); fn(t); save(t); };
const mine = () => st.regs[st.me] || { nick: '', inscr: {}, rep: {} };
function localMine(fn) { const d = JSON.parse(JSON.stringify(mine())); fn(d); st.regs = { ...st.regs, [st.me]: d }; render(); }
function join(tid) {
  localMine(d => d.inscr[tid] = true);
  sb.from('registrations').insert({ event_id: tid, user_id: st.me }).then(fail('Não foi possível se inscrever. As inscrições deste evento podem estar fechadas.'));
}
function leave(tid) {
  localMine(d => delete d.inscr[tid]);
  sb.from('registrations').delete().eq('event_id', tid).eq('user_id', st.me).then(fail('Não foi possível cancelar a inscrição.'));
}
function report(tid, key, v) {
  const old = mine().rep[key], clear = !v || old === v;
  localMine(d => { if (clear) delete d.rep[key]; else d.rep[key] = v; });
  const q = clear ? sb.from('reports').delete().eq('event_id', tid).eq('user_id', st.me).eq('key', key)
    : sb.from('reports').upsert({ event_id: tid, user_id: st.me, key, value: v, updated_at: new Date().toISOString() }, { onConflict: 'event_id,user_id,key' });
  q.then(fail('Não foi possível enviar o resultado. Só quem está inscrito no evento pode reportar.'));
}
const code = uid => st.profiles[uid]?.code;

/* ---------- inscrições e reportes ---------- */
const pending = t => st.mode !== 'db' || (t.status !== 'reg' && t.status !== 'swiss') ? [] :
  Object.entries(st.regs).filter(([u, d]) => d?.inscr?.[t.id] && !t.players.some(p => p.uid === u) && !(t.refused || []).includes(u)).map(([u, d]) => ({ uid: u, name: String(d.nick || 'Jogador').slice(0, 40) }));
const myPlayer = t => st.me && t.players.find(p => p.uid === st.me);
const repOf = (t, pid, key) => { const p = t.players.find(p => p.id === pid); return p?.uid ? st.regs[p.uid]?.rep?.[key] : undefined; };
const mkey = (t, ri, m) => `${t.id}_${t.rounds[ri].k || ri + 1}_${m.t}`;
const pair = t => ({ ...L.pairRound(t), k: L.uid() });
// resultado efetivo de uma mesa: decisão do organizador, senão o que os jogadores reportaram
function eff(t, ri, m) {
  if (m.p2 == null) return { r: 'B' };
  if (m.r) return { r: m.r, src: 'org' };
  const k = mkey(t, ri, m), conv = (v, side) => !v ? null : v === 'D' ? 'D' : (v === 'W') === (side === 1) ? '1' : '2';
  const a = conv(repOf(t, m.p1, k), 1), b = conv(repOf(t, m.p2, k), 2);
  if (a && b && a !== b) return { r: null, conflict: true, a, b };
  return { r: a || b, src: a || b ? 'rep' : null, both: !!(a && b) };
}
const resTxt = (t, m, r) => r === 'D' ? 'empate' : r === 'DL' ? 'derrota dupla' : r === '1' ? `vitória de ${pname(t, m.p1)}` : r === '2' ? `vitória de ${pname(t, m.p2)}` : '';
function poRep(t, ri, mi, m) {
  const k = `${t.id}_po${ri}_${mi}`, a = repOf(t, m.p1, k), b = repOf(t, m.p2, k);
  const wa = a ? (a === 'W' ? m.p1 : m.p2) : null, wb = b ? (b === 'W' ? m.p2 : m.p1) : null;
  if (wa && wb && wa !== wb) return { conflict: true };
  return { w: wa || wb };
}

/* ---------- utilidades de UI ---------- */
let tt;
function toast(m) { const e = $('#toast'); e.textContent = m; e.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => e.classList.remove('on'), 2800); }
function ask(msg, okLabel, fn) {
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="card"><p>${esc(msg)}</p><div class="row" style="justify-content:flex-end"><button class="btn" data-x>Cancelar</button><button class="btn pri" data-ok>${esc(okLabel)}</button></div></div>`;
  m.onclick = e => { if (e.target === m || e.target.dataset.x !== undefined) m.remove(); if (e.target.dataset.ok !== undefined) { m.remove(); fn(); } };
  document.body.append(m); m.querySelector('[data-ok]').focus();
}
async function copy(text) { try { await navigator.clipboard.writeText(text); toast('Copiado'); } catch { toast('Não deu para copiar neste navegador'); } }
const pname = (t, id) => esc(t.players.find(p => p.id === id)?.name ?? '?');
const statusTxt = t => ({ reg: 'Inscrições abertas', swiss: `Rodada ${t.rounds.length} de ${t.totalRounds}`, playoff: `Top ${t.cut}`, done: 'Encerrado' }[t.status]);
const when = t => { if (!t.when) return ''; const [d, h] = t.when.split('T'), [y, m, dd] = d.split('-').map(Number); const dt = new Date(y, m - 1, dd); return dt.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }) + (h ? ' às ' + h : ''); };
const H = (txt, s = 22) => `<h2 style="font-size:${s}px;margin-bottom:8px">${txt}</h2>`;

/* ---------- telas ---------- */
function render() {
  const t = cur();
  if (!t) return renderHome();
  const tabs = [['rodada', st.org ? (t.status === 'reg' ? 'Configurar' : 'Rodada') : (t.status === 'reg' ? 'Inscrição' : 'Minha mesa')], ['jogadores', 'Jogadores'], ['classificacao', 'Classificação']];
  if (t.cut && t.status !== 'reg') tabs.push(['top', 'Top ' + t.cut]);
  if (!tabs.some(x => x[0] === st.tab)) st.tab = 'rodada';
  const n = t.players.filter(p => !p.dropped).length + (t.status === 'reg' ? pending(t).length : 0);
  $('#top').innerHTML = `<div class="in"><a href="#" class="back" data-a="home">← Todos os torneios</a><h1>${esc(t.name)}</h1>
    <p class="sub">${t.when ? esc(when(t)) + ' · ' : ''}${esc(t.format || 'Torneio')} · ${n} jogadores · ${statusTxt(t)}</p>
    ${whoLine()}<nav class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${st.tab === k ? 'on' : ''}">${l}</button>`).join('')}</nav></div>`;
  const v = { jogadores: vPlayers, rodada: st.org ? (t.status === 'reg' ? vSetup : t.status === 'swiss' ? vRound : vRoundDone) : vMine, classificacao: vStandings, top: vTop }[st.tab];
  $('#main').innerHTML = `<div class="wrap">${modeNote()}${v(t)}</div>`;
}
function modeNote() {
  if (st.mode === 'error') return `<div class="note">Não consegui carregar os dados. Confira a internet e recarregue a página.</div>`;
  return '';
}
function authCard() {
  if (st.recover) return `<form class="card" id="newPass"><h3 style="font-size:22px">Nova senha</h3><label for="np1">Digite a nova senha</label><input id="np1" type="password" minlength="6" required autocomplete="new-password"><div class="row" style="margin-top:12px"><button class="btn pri">Salvar senha</button></div></form>`;
  if (st.me && !st.profile) return `<form class="card" id="mkProf"><h3 style="font-size:22px">Escolha seu nome de jogador</h3><p class="mute">É assim que você vai aparecer nos pareamentos.</p><label for="nk">Nome</label><input id="nk" maxlength="40" required><div class="row" style="margin-top:12px"><button class="btn pri">Criar meu ID de jogador</button></div></form>`;
  if (st.me) return '';
  const up = st.auth === 'signup';
  return `<form class="card" id="auth"><h3 style="font-size:22px">${up ? 'Criar conta de jogador' : 'Entrar'}</h3>
    <p class="mute">${up ? 'Você ganha um ID de jogador para se inscrever nos eventos e reportar resultados.' : 'Entre para se inscrever nos eventos e reportar seus resultados.'}</p>
    ${up ? '<label for="anick">Nome de jogador</label><input id="anick" maxlength="40" required autocomplete="nickname">' : ''}
    <label for="aem">E-mail</label><input id="aem" type="email" required autocomplete="email">
    <label for="apw">Senha</label><input id="apw" type="password" minlength="6" required autocomplete="${up ? 'new-password' : 'current-password'}">
    <div class="row" style="margin-top:12px"><button class="btn pri">${up ? 'Criar conta' : 'Entrar'}</button><button type="button" class="btn" data-a="authToggle">${up ? 'Já tenho conta' : 'Criar conta'}</button></div>
    ${up ? '' : '<div class="extra"><button type="button" data-a="forgot">Esqueci a senha</button></div>'}</form>`;
}
const whoLine = () => st.me && st.profile ? `<p class="sub" style="margin-top:-8px">Você: ${esc(st.profile.nick)} · ID ${esc(st.profile.code)}${st.org ? ' · organizador' : ''} · <a href="#" data-a="logout" style="color:#fff">Sair</a></p>` : '';
function renderHome() {
  $('#top').innerHTML = `<div class="in"><h1>Organizador de torneios</h1><p class="sub">Suíço com regras oficiais de pareamento e desempate, com top 4 ou top 8 opcional.</p>${whoLine()}</div>`;
  if (st.mode === 'noconfig') { $('#main').innerHTML = `<div class="wrap"><div class="card">Falta configurar o endereço e a chave do Supabase em config.js.</div></div>`; return; }
  if (st.mode === 'loading') { $('#main').innerHTML = `<div class="wrap"><p class="mute">Carregando torneios…</p></div>`; return; }
  const list = st.list.slice().sort((a, b) => (b.when || '').localeCompare(a.when || '') || (b.updated || 0) - (a.updated || 0));
  const cards = list.length ? list.map(t => `<button class="card" data-open="${esc(t.id)}"><h3>${esc(t.name)}</h3><span class="pill">${statusTxt(t)}</span> <span class="mute">${t.when ? esc(when(t)) + ' · ' : ''}${esc(t.format || '')} · ${t.players.length + (t.status === 'reg' ? pending(t).length : 0)} jogadores</span>${st.me && (myPlayer(t) || mine().inscr?.[t.id]) ? ' <span class="pill">Você está inscrito</span>' : ''}</button>`).join('')
    : `<div class="card mute">${st.org ? 'Nenhum torneio ainda. Crie o primeiro ao lado.' : 'Nenhum torneio marcado ainda.'}</div>`;
  $('#main').innerHTML = `<div class="wrap">${modeNote()}<div class="grid">
    ${authCard()}
    ${st.org ? `<form class="card" id="newT"><h3 style="font-size:22px">Novo torneio</h3>
      <label for="nm">Nome</label><input id="nm" required placeholder="Armory de quinta">
      <label for="dt">Data e horário</label><input id="dt" type="datetime-local">
      <label for="fm">Formato</label><input id="fm" placeholder="Clássico, Blitz, Draft…">
      <label for="pl">Jogadores sem conta, um por linha (opcional)</label><textarea id="pl" rows="4" placeholder="Quem não for se inscrever pelo site"></textarea>
      <p class="mute">Quem tem conta se inscreve sozinho pelo site.</p>
      <div class="row" style="margin-top:8px"><button class="btn pri">Criar torneio</button></div></form>` : ''}
    <div class="tlist" style="display:grid;gap:14px;align-content:start">${cards}</div>
  </div></div>`;
}
function joinBox(t) {
  if (st.mode !== 'db') return '';
  if (!st.me || !st.profile) return (t.status === 'reg' || t.status === 'swiss') ? `<p class="mute">Entre com sua conta de jogador para se inscrever.</p><button class="btn pri" data-a="home">Entrar ou criar conta</button>` : '';
  const d = mine(), inT = myPlayer(t), refused = (t.refused || []).includes(st.me), on = d.inscr?.[t.id] && !refused;
  if (inT) return `<p>Você está jogando como <b>${esc(inT.name)}</b>.</p>`;
  if (t.status !== 'reg' && t.status !== 'swiss') return '';
  if (refused) return `<p class="mute">Sua inscrição foi recusada pelo organizador.</p>`;
  if (on) return `<p>Você está inscrito como <b>${esc(st.profile.nick)}</b> (ID ${esc(st.profile.code)}).${t.status === 'swiss' ? ' O organizador vai te colocar na próxima rodada.' : ''}</p><button class="btn red" data-a="leave">Cancelar inscrição</button>`;
  return `<p>Você vai entrar como <b>${esc(st.profile.nick)}</b> (ID ${esc(st.profile.code)}).</p><button class="btn pri" data-a="join">${st.org ? 'Também vou jogar' : 'Me inscrever'}</button>`;
}
function vSetup(t) {
  const n = t.players.filter(p => !p.dropped).length + pending(t).length, rec = L.recommended(n);
  return `<div class="grid"><div class="card"><h3 style="font-size:20px">Estrutura</h3>
    <p class="mute">Recomendado pela tabela oficial para ${n} jogadores: ${rec.rounds} rodadas${rec.cut ? ' e top ' + rec.cut : ' sem eliminatória'}.</p>
    <label for="dt2">Data e horário</label><input id="dt2" type="datetime-local" value="${esc(t.when || '')}">
    <label for="rd">Rodadas suíças</label><input id="rd" type="number" min="1" max="15" value="${t.totalRounds}">
    <label for="ct">Eliminatória depois do suíço</label><select id="ct">${[[0, 'Sem eliminatória'], [4, 'Top 4'], [8, 'Top 8']].map(([v, l]) => `<option value="${v}" ${t.cut === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <div class="row" style="margin-top:14px"><button class="btn" data-a="rec">Usar recomendado</button><button class="btn pri" data-a="start" ${n < 2 ? 'disabled' : ''}>Fechar inscrições e começar</button></div></div>
    <div class="card"><h3 style="font-size:20px">Inscrições pelo site</h3><p class="mute">Os jogadores criam uma conta no site, ganham um ID e se inscrevem aqui; aparecem na aba Jogadores na hora. Durante as rodadas, cada um reporta o resultado da própria mesa.</p>${joinBox(t)}</div>
    <div class="card"><h3 style="font-size:20px">Como funciona</h3><p class="mute">Vitória e bye valem 1 ponto; empate e derrota valem 0. Na rodada 1 o pareamento é aleatório. Depois, quem tem os mesmos pontos joga entre si, sem revanche. O bye vai para o jogador de pior colocação que ainda não teve bye.</p><p class="mute">Desempates, nesta ordem: pontos cumulativos (quem venceu mais cedo fica na frente), menor % de derrotas, menor % de derrotas dos oponentes, maior média de pontos cumulativos dos oponentes e, por fim, sorteio.</p></div></div>`;
}
function vPlayers(t) {
  const can = st.org && (t.status === 'reg' || t.status === 'swiss'), pend = pending(t);
  const pendHtml = pend.map(p => `<li><span>${esc(p.name)} <span class="mute">ID ${esc(code(p.uid) || '')}</span> <span class="pill">inscrito pelo site</span></span>${st.org ? `<span class="row">${t.status === 'swiss' ? `<button class="btn pri" data-acc="${esc(p.uid)}">Colocar no torneio</button>` : ''}<button class="btn red" data-ref="${esc(p.uid)}">Recusar</button></span>` : ''}</li>`).join('');
  return `<div class="card">${can ? `<form id="addP" class="row" style="margin-bottom:12px"><input id="np" placeholder="Adicionar jogador manualmente" style="flex:1 1 200px" required><button class="btn pri">Adicionar</button></form>${t.status === 'swiss' ? '<p class="mute">Quem entra atrasado começa com 0 pontos e joga a partir da próxima rodada pareada.</p>' : ''}` : ''}
    ${!st.org ? joinBox(t) : ''}
    ${t.status === 'swiss' && pend.length ? `<h3 style="font-size:17px;margin:12px 0 4px">Querem entrar</h3><ul class="plist">${pendHtml}</ul><h3 style="font-size:17px;margin:16px 0 4px">No torneio</h3>` : ''}
    <ul class="plist">${t.players.map(p => `<li><span>${esc(p.name)}${p.uid && code(p.uid) ? ` <span class="mute">ID ${esc(code(p.uid))}</span>` : ''}${p.dropped ? ' <span class="mute">(saiu)</span>' : ''}${p.uid && p.uid === st.me ? ' <span class="pill">você</span>' : ''}</span>${can ? (t.status === 'reg' ? `<button class="btn red" data-delp="${p.id}">Remover</button>` : `<button class="btn ${p.dropped ? '' : 'red'}" data-drop="${p.id}">${p.dropped ? 'Voltar' : 'Sair do torneio'}</button>`) : ''}</li>`).join('')}${t.status === 'reg' ? pendHtml : ''}</ul>
    ${!t.players.length && !pend.length ? '<p class="mute">Ninguém inscrito ainda.</p>' : ''}</div>
    ${st.org ? `<div class="row" style="margin-top:16px"><button class="btn red" data-a="del">Excluir torneio</button></div>` : ''}`;
}
function vRound(t) {
  const ri = t.rounds.length - 1, r = t.rounds[ri], S = L.stats(t);
  const E = r.matches.map(m => eff(t, ri, m));
  const missing = E.filter(e => !e.r).length, conflicts = E.filter(e => e.conflict).length;
  const anyRes = r.matches.some((m, i) => m.p2 != null && E[i].r);
  const matches = r.matches.map((m, i) => {
    if (m.p2 == null) return `<div class="match"><div class="tno">–</div><div class="bye"><b>${pname(t, m.p1)}</b> recebe bye (1 ponto)</div></div>`;
    const e = E[i];
    const b = (v, inner, cls = '') => `<button class="${cls} ${e.r === v ? 'on' : ''}" data-res="${i}" data-v="${v}">${inner}</button>`;
    const pts = id => `<span class="pts">${S[id]?.mp ?? 0} pts</span>`;
    const info = e.conflict ? `<span class="warn">Conflito: ${pname(t, m.p1)} diz ${resTxt(t, m, e.a)}, ${pname(t, m.p2)} diz ${resTxt(t, m, e.b)}. Toque no resultado certo.</span>`
      : e.src === 'rep' ? `<span class="okr">${e.both ? 'Confirmado pelos dois jogadores' : 'Reportado por um jogador'}</span>` : '';
    return `<div class="match"><div class="tno"><small>Mesa</small>${m.t}</div><div><div class="res">${b('1', pname(t, m.p1) + pts(m.p1))}${b('D', 'Empate', 'dr')}${b('2', pname(t, m.p2) + pts(m.p2))}</div>
      <div class="extra">${info}<button data-res="${i}" data-v="DL" class="${e.r === 'DL' ? 'on' : ''}">Derrota dupla</button>${m.r ? `<button data-res="${i}" data-v="">Limpar</button>` : ''}</div></div></div>`;
  }).join('');
  return `<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:6px"><h2 style="font-size:24px">Rodada ${r.n} de ${t.totalRounds}</h2><span class="mute">${conflicts ? conflicts + ' conflito(s) · ' : ''}${missing ? missing + ' resultado(s) faltando' : 'Todos os resultados lançados'}</span></div>
    <p class="mute">${st.mode === 'db' ? 'Os jogadores inscritos reportam pela aba Minha mesa e o resultado aparece aqui sozinho. ' : ''}Toque em quem venceu para lançar ou corrigir.</p>${matches}
    <div class="row" style="margin-top:16px"><button class="btn pri" data-a="close" ${missing ? 'disabled' : ''}>Fechar rodada ${r.n}</button><button class="btn" data-a="copyPair">Copiar pareamentos</button><button class="btn red" data-a="repair" ${anyRes ? 'disabled title="Limpe os resultados para refazer"' : ''}>Refazer pareamento</button>${t.rounds.length > 1 && !anyRes ? '<button class="btn red" data-a="reopen">Reabrir rodada anterior</button>' : ''}</div></div>`;
}
function pairList(t) {
  const ri = t.rounds.length - 1, r = t.rounds[ri]; if (!r) return '';
  return `<div class="card" style="margin-top:16px">${H(`Pareamentos da rodada ${r.n}`, 20)}<ul class="plist">${r.matches.map(m => m.p2 == null ? `<li><span>Bye: ${pname(t, m.p1)}</span></li>` : `<li><span><b>Mesa ${m.t}</b> · ${pname(t, m.p1)} x ${pname(t, m.p2)}</span><span class="mute">${resTxt(t, m, eff(t, ri, m).r)}</span></li>`).join('')}</ul></div>`;
}
function vMine(t) {
  if (t.status === 'reg') return `<div class="card">${H('Inscrição')}${st.mode === 'db' ? joinBox(t) : ''}<p class="mute" style="margin-top:14px">Quando o organizador começar o torneio, sua mesa aparece aqui.</p></div>`;
  const me = myPlayer(t);
  if (!me) return `<div class="card">${H('Você não está neste torneio')}${joinBox(t)}</div>${t.status === 'swiss' ? pairList(t) : ''}`;
  if (t.status === 'swiss') {
    const ri = t.rounds.length - 1, r = t.rounds[ri], m = r.matches.find(m => m.p1 === me.id || m.p2 === me.id);
    if (me.dropped) return `<div class="card">${H('Você saiu do torneio')}</div>${pairList(t)}`;
    if (!m) return `<div class="card">${H(`Rodada ${r.n}`)}<p>Você entra na próxima rodada.</p></div>${pairList(t)}`;
    if (m.p2 == null) return `<div class="card">${H(`Rodada ${r.n}: bye`)}<p>Você não joga nesta rodada e ganha 1 ponto.</p></div>${pairList(t)}`;
    const opp = m.p1 === me.id ? m.p2 : m.p1, k = mkey(t, ri, m), myRep = mine().rep?.[k], oppRep = repOf(t, opp, k), e = eff(t, ri, m);
    const btn = (v, l) => `<button class="${myRep === v ? 'on' : ''}" data-rep="${k}" data-v="${v}">${l}</button>`;
    const flip = { W: 'L', L: 'W', D: 'D' };
    const status = e.src === 'org' ? `<p class="okr">Resultado confirmado pelo organizador: ${resTxt(t, m, e.r)}.</p>`
      : !myRep ? '<p class="mute">Toque no seu resultado quando a partida acabar.</p>'
      : !oppRep ? '<p class="mute">Enviado. Esperando o oponente confirmar; o organizador já vê o seu reporte.</p>'
      : flip[oppRep] === myRep ? '<p class="okr">Confirmado pelos dois jogadores.</p>'
      : '<p class="warn">Seu oponente reportou outro resultado. Conversem ou chamem o organizador.</p>';
    return `<div class="card">${H(`Rodada ${r.n} · Mesa ${m.t}`, 26)}<p style="font-size:18px;margin-top:0">Você joga contra <b>${pname(t, opp)}</b>.</p>
      ${e.src === 'org' ? '' : `<div class="res mine">${btn('W', 'Venci')}${btn('D', 'Empatei')}${btn('L', 'Perdi')}</div>`}${status}
      ${myRep && e.src !== 'org' ? `<div class="extra"><button data-rep="${k}" data-v="">Apagar meu reporte</button></div>` : ''}</div>${pairList(t)}`;
  }
  if (t.status === 'playoff') {
    const ri = t.playoff.rounds.length - 1, mi = t.playoff.rounds[ri].findIndex(m => m.p1 === me.id || m.p2 === me.id), m = t.playoff.rounds[ri][mi];
    if (m && !m.w) {
      const k = `${t.id}_po${ri}_${mi}`, myRep = mine().rep?.[k], opp = m.p1 === me.id ? m.p2 : m.p1;
      return `<div class="card">${H('Eliminatória', 26)}<p style="font-size:18px;margin-top:0">Você joga contra <b>${pname(t, opp)}</b>. Não existe empate.</p><div class="res mine two"><button class="${myRep === 'W' ? 'on' : ''}" data-rep="${k}" data-v="W">Venci</button><button class="${myRep === 'L' ? 'on' : ''}" data-rep="${k}" data-v="L">Perdi</button></div><p class="mute">O organizador confirma e avança a chave.</p></div>`;
    }
  }
  return `<div class="card">${H(t.status === 'done' ? 'Torneio encerrado' : 'Sem partida pendente')}<div class="row"><button class="btn" data-tab="classificacao">Ver classificação</button>${t.cut ? `<button class="btn pri" data-tab="top">Ver top ${t.cut}</button>` : ''}</div></div>`;
}
function vRoundDone(t) {
  return `<div class="card"><h2 style="font-size:24px">Suíço concluído</h2><p class="mute">${t.rounds.length} rodadas jogadas.</p><div class="row"><button class="btn" data-tab="classificacao">Ver classificação</button>${t.cut ? `<button class="btn pri" data-tab="top">Ver top ${t.cut}</button>` : ''}</div></div>`;
}
function vStandings(t) {
  const list = L.standings(t), closed = t.rounds.filter(r => r.closed).length;
  if (!closed) return `<div class="card mute">A classificação aparece depois que a primeira rodada for fechada.</div>`;
  let pos = 0;
  const rows = list.map(s => { if (!s.dropped) pos++; return `<tr class="${s.dropped ? 'drop' : ''} ${t.cut && !s.dropped && pos === t.cut ? 'cut' : ''}"><td class="pos">${s.dropped ? '–' : pos}</td><td>${esc(s.name)}${s.dropped ? ' <span class="mute">(saiu)</span>' : ''}</td><td><b>${s.mp}</b></td><td>${s.w}-${s.l}-${s.d}${s.b ? ` <span class="mute">+${s.b}B</span>` : ''}</td><td>${dec(s.cmp)}</td><td>${pct(s.mlp)}</td><td class="hide-s">${pct(s.oml)}</td><td class="hide-s">${dec(s.ocmp)}</td></tr>`; }).join('');
  return `<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:8px"><h2 style="font-size:24px">Classificação após a rodada ${closed}</h2><button class="btn" data-a="copyStand">Copiar</button></div>
    <div class="scroll"><table><thead><tr><th>#</th><th>Jogador</th><th>Pts</th><th>V-D-E</th><th title="Pontos cumulativos">PC</th><th title="% de derrotas">%D</th><th class="hide-s" title="% de derrotas dos oponentes">%D op.</th><th class="hide-s" title="Pontos cumulativos dos oponentes">PC op.</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="mute" style="margin-top:12px">PC: pontos cumulativos (1 = venceu todas). %D: derrotas sobre partidas jogadas, sem contar bye. Em telas pequenas as colunas dos oponentes ficam escondidas.</p></div>`;
}
function vTop(t) {
  if (!t.playoff) return `<div class="card mute">A eliminatória começa quando a rodada ${t.totalRounds} for fechada.</div>`;
  const po = t.playoff, names = ['Quartas', 'Semifinal', 'Final'].slice(3 - Math.log2(t.cut));
  const seed = id => po.seeds.indexOf(id) + 1;
  const cols = names.map((nm, ri) => {
    const r = po.rounds[ri];
    const ms = r ? r.map((m, mi) => { const rep = !m.w && ri === po.rounds.length - 1 ? poRep(t, ri, mi, m) : {};
      return `<div class="bm">${[m.p1, m.p2].map(id => `<button data-po="${ri}.${mi}" data-w="${id}" class="${m.w === id ? 'on' : ''}" ${!st.org || ri < po.rounds.length - 1 ? 'disabled' : ''}><span>${pname(t, id)}${rep.w === id ? ' <span class="pill">reportou vitória</span>' : ''}</span><span class="sd">${seed(id)}º</span></button>`).join('')}${rep.conflict ? '<p class="warn" style="margin:0;padding:8px 12px">Reportes diferentes</p>' : ''}</div>`; }).join('')
      : `<div class="bm mute" style="padding:14px">A definir</div>`;
    return `<div class="col"><h3>${nm}</h3>${ms}</div>`;
  }).join('');
  const fin = po.rounds.length === Math.log2(t.cut) && po.rounds.at(-1)[0].w;
  return `${fin ? `<div class="card champ" style="margin-bottom:16px"><span class="pill">Campeão</span><h2>${pname(t, fin)}</h2></div>` : ''}
    <div class="card"><p class="mute" style="margin-top:0">Eliminação simples, sem empate. ${st.org ? 'Toque em quem venceu para confirmar.' : 'Reporte sua partida na aba Minha mesa.'} O jogador de melhor colocação no suíço escolhe quem começa.</p><div class="bracket">${cols}</div>
    ${st.org && (po.rounds.length > 1 || po.rounds[0].some(m => m.w)) ? `<div class="row" style="margin-top:14px"><button class="btn red" data-a="undoPo">Desfazer última fase</button></div>` : ''}</div>`;
}

/* ---------- ações ---------- */
const newP = (name, uid) => ({ id: L.uid(), name, dropped: false, rnd: Math.random(), ...(uid ? { uid } : {}) });
document.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'newT') {
    const names = $('#pl').value.split('\n').map(s => s.trim()).filter(Boolean);
    const rec = L.recommended(Math.max(names.length, 2));
    const t = { id: L.uid(), name: $('#nm').value.trim() || 'Torneio', format: $('#fm').value.trim(), when: $('#dt').value || null, created: Date.now(), status: 'reg', totalRounds: rec.rounds, cut: rec.cut, players: names.map(n => newP(n)), rounds: [], playoff: null, refused: [] };
    st.cur = t.id; st.tab = 'rodada'; save(t);
  }
  if (e.target.id === 'addP') {
    const n = $('#np').value.trim(); if (!n) return;
    edit(t => t.players.push(newP(n)));
    setTimeout(() => $('#np')?.focus(), 0);
  }
  if (e.target.id === 'auth') authSubmit();
  if (e.target.id === 'mkProf') mkProfile($('#nk').value.trim().slice(0, 40));
  if (e.target.id === 'newPass') sb.auth.updateUser({ password: $('#np1').value }).then(r => { if (r.error) return toast('Não foi possível trocar a senha.'); st.recover = false; toast('Senha trocada'); render(); });
});
async function authSubmit() {
  const email = $('#aem').value.trim(), password = $('#apw').value, btn = $('#auth .pri');
  btn.disabled = true;
  if (st.auth === 'signup') {
    const nick = $('#anick').value.trim().slice(0, 40);
    try { localStorage.setItem('torneio-nick', nick); } catch {}
    const r = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
    btn.disabled = false;
    if (r.error) return toast(r.error.message.includes('registered') ? 'Este e-mail já tem conta. Use Entrar.' : 'Não foi possível criar a conta: ' + r.error.message);
    if (!r.data.session) { toast('Conta criada. Confirme pelo link que chegou no seu e-mail.'); st.auth = 'login'; return render(); }
    st.session = r.data.session; await loadProfile(); await loadAll(); render();
  } else {
    const r = await sb.auth.signInWithPassword({ email, password });
    btn.disabled = false;
    if (r.error) return toast(r.error.message.includes('confirm') ? 'Confirme seu e-mail pelo link que você recebeu.' : 'E-mail ou senha incorretos.');
    st.session = r.data.session; await loadProfile(); render();
  }
}
async function mkProfile(nick) {
  if (!nick) return;
  const r = await sb.from('profiles').insert({ id: st.me, nick });
  await loadProfile();
  if (!st.profile) return toast('Não foi possível criar o perfil: ' + (r.error?.message || 'erro desconhecido'));
  await loadAll(); render();
}
document.addEventListener('change', e => {
  if (e.target.id === 'rd') edit(t => t.totalRounds = Math.max(1, Math.min(15, +e.target.value || 1)));
  if (e.target.id === 'dt2') edit(t => t.when = e.target.value || null);
  if (e.target.id === 'ct') edit(t => t.cut = +e.target.value);
});
document.addEventListener('click', e => {
  const el = e.target.closest('[data-a],[data-open],[data-tab],[data-res],[data-po],[data-drop],[data-delp],[data-rep],[data-acc],[data-ref]'); if (!el) return;
  const d = el.dataset;
  if (el.tagName === 'A') e.preventDefault();
  if (d.open) { st.cur = d.open; st.tab = 'rodada'; return render(); }
  if (d.tab) { st.tab = d.tab; return render(); }
  if (d.rep) return report(st.cur, d.rep, d.v);
  if (d.res !== undefined) return edit(t => { const m = t.rounds.at(-1).matches[+d.res]; m.r = !d.v || m.r === d.v ? null : d.v; });
  if (d.drop) return edit(t => { const p = t.players.find(p => p.id === d.drop); p.dropped = !p.dropped; });
  if (d.delp) return edit(t => t.players = t.players.filter(p => p.id !== d.delp));
  if (d.acc) return edit(t => { const p = pending(t).find(p => p.uid === d.acc); if (p) t.players.push(newP(p.name, p.uid)); });
  if (d.ref) return ask('Recusar esta inscrição?', 'Recusar', () => edit(t => { (t.refused ||= []).push(d.ref); }));
  if (d.po) return edit(t => {
    const [ri, mi] = d.po.split('.').map(Number); const m = t.playoff.rounds[ri][mi];
    m.w = m.w === d.w ? null : d.w;
    L.nextPlayoff(t.playoff);
    t.status = t.playoff.rounds.length === Math.log2(t.cut) && t.playoff.rounds.at(-1)[0].w ? 'done' : 'playoff';
  });
  const t = cur();
  switch (d.a) {
    case 'home': st.cur = null; return render();
    case 'leave': return leave(st.cur);
    case 'join': return join(st.cur);
    case 'authToggle': st.auth = st.auth === 'signup' ? 'login' : 'signup'; return render();
    case 'forgot': { const em = $('#aem').value.trim(); if (!em) return toast('Digite seu e-mail primeiro.'); return sb.auth.resetPasswordForEmail(em, { redirectTo: location.origin + location.pathname }).then(r => toast(r.error ? 'Não foi possível enviar.' : 'Enviamos um link para trocar a senha.')); }
    case 'logout': try { localStorage.removeItem('torneio-nick'); } catch {} return sb.auth.signOut().then(() => { st.session = null; loadProfile().then(render); });
    case 'rec': return edit(t => { const r = L.recommended(t.players.filter(p => !p.dropped).length + pending(t).length); t.totalRounds = r.rounds; t.cut = r.cut; });
    case 'start': {
      const n = t.players.filter(p => !p.dropped).length + pending(t).length;
      if (t.cut && n <= t.cut) return toast(`Precisa de mais de ${t.cut} jogadores para top ${t.cut}. Ajuste a eliminatória.`);
      return ask(`Fechar as inscrições com ${n} jogadores e parear a rodada 1?`, 'Começar', () => edit(t => { for (const p of pending(t)) t.players.push(newP(p.name, p.uid)); t.status = 'swiss'; t.rounds.push(pair(t)); }));
    }
    case 'repair': return ask('Gerar um novo pareamento para esta rodada?', 'Refazer', () => edit(t => { t.rounds.pop(); t.rounds.push(pair(t)); }));
    case 'close': {
      const isLast = t.rounds.length >= t.totalRounds;
      const msg = isLast ? (t.cut ? `Fechar a última rodada e montar o top ${t.cut}?` : 'Fechar a última rodada e encerrar o torneio?') : `Fechar a rodada e parear a rodada ${t.rounds.length + 1}?`;
      return ask(msg, 'Fechar rodada', () => edit(t => {
        const ri = t.rounds.length - 1, r = t.rounds[ri];
        for (const m of r.matches) m.r = eff(t, ri, m).r;
        r.closed = true;
        if (!isLast) t.rounds.push(pair(t));
        else if (t.cut && t.players.filter(p => !p.dropped).length > t.cut) { t.playoff = L.startPlayoff(t); t.status = 'playoff'; st.tab = 'top'; }
        else { t.status = 'done'; st.tab = 'classificacao'; }
      }));
    }
    case 'reopen': return ask('Apagar o pareamento atual e reabrir a rodada anterior para corrigir resultados?', 'Reabrir', () => edit(t => { t.rounds.pop(); t.rounds.at(-1).closed = false; }));
    case 'undoPo': return ask('Desfazer a última fase da eliminatória?', 'Desfazer', () => edit(t => {
      const po = t.playoff;
      if (po.rounds.at(-1).some(m => m.w)) po.rounds.at(-1).forEach(m => m.w = null); else { po.rounds.pop(); po.rounds.at(-1).forEach(m => m.w = null); }
      t.status = 'playoff';
    }));
    case 'copyPair': { const r = t.rounds.at(-1); return copy(`${t.name} · Rodada ${r.n}\n` + r.matches.map(m => m.p2 == null ? `Bye: ${t.players.find(p => p.id === m.p1).name}` : `Mesa ${m.t}: ${t.players.find(p => p.id === m.p1).name} x ${t.players.find(p => p.id === m.p2).name}`).join('\n')); }
    case 'copyStand': { let i = 0; return copy(`${t.name} · Classificação\n` + L.standings(t).filter(s => !s.dropped).map(s => `${++i}. ${s.name} · ${s.mp} pts (${s.w}-${s.l}-${s.d})`).join('\n')); }
    case 'del': return ask(`Excluir "${t.name}" para sempre?`, 'Excluir', () => remove(t));
  }
});
render();
initStore();
}
