/* Frutazzy Produção — app de relatório de produção, estoque e usuários.
   Funciona offline: tudo é salvo primeiro no aparelho e enviado quando há internet.
   Servidor: Firebase (quando configurado em config.js) ou o banco do link do Claude (demonstração). */
{
const CFG = window.FZ_CONFIG || {};
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const numD = v => { if (v === '' || v == null) return 0; const s = String(v).trim(); const n = parseFloat(s.includes(',') ? s.replace(/\./g,'').replace(',','.') : s); return isNaN(n) ? 0 : n; };
const fmt = (n, d = 2) => Number(n || 0).toLocaleString('pt-BR', {maximumFractionDigits: d});
const pad = n => String(n).padStart(2, '0');
const isoDia = d => d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate());
const hoje = () => isoDia(new Date());
const addDias = (s, n) => { const [y,m,d] = s.split('-').map(Number); return isoDia(new Date(y, m-1, d + n)); };
const dBR = s => s ? esc(String(s).split('-').reverse().join('/')) : '';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const COLS = ['usuarios','cadastro','relatorios','movimentos'];
let IN_CLAUDE = !!(window.claude && window.claude.use);

/* ---------------- armazenamento local + fila de envio ---------------- */
const LS = 'fz2';
const vazio = () => ({docs:{usuarios:{},cadastro:{},relatorios:{},movimentos:{}}, outbox:{}, sessao:null, sync:0});
let S = vazio();
try { const j = JSON.parse(localStorage.getItem(LS)); if (j && j.docs) S = Object.assign(vazio(), j); } catch {}
COLS.forEach(c => S.docs[c] = S.docs[c] || {});
let persistT; const persist = () => { clearTimeout(persistT); persistT = setTimeout(() => { try { localStorage.setItem(LS, JSON.stringify(S)); } catch {} }, 150); };
const all = col => Object.entries(S.docs[col]).filter(([,d]) => !d._del).map(([id, d]) => ({id, ...d}));
const get = (col, id) => { const d = S.docs[col][id]; return d && !d._del ? {id, ...d} : null; };
function put(col, id, dados, quiet) {
  const d = {...dados, _u: Date.now(), _by: me?.id || ''}; delete d.id;
  S.docs[col][id] = d; S.outbox[col + '/' + id] = {col, id}; persist();
  if (!quiet) refresh(); agendaSync();
}
const del = (col, id) => { const d = S.docs[col][id]; if (d) put(col, id, {...d, _del: true}); };
function merge(col, id, d) { // dado vindo do servidor
  const k = col + '/' + id, loc = S.docs[col][id];
  if (S.outbox[k] && loc && (loc._u || 0) > (d._u || 0)) return false;
  if (loc && (loc._u || 0) === (d._u || 0) && !!loc._del === !!d._del) return false;
  S.docs[col][id] = d; if (S.outbox[k] && (d._u||0) >= (loc?._u||0)) delete S.outbox[k];
  return true;
}
const pendentes = () => Object.keys(S.outbox).length;

/* ---------------- servidor ---------------- */
let B = null;          // backend ativo
let online = navigator.onLine, sincronizando = false, carregado = false;
const BackLocal = { nome: 'Só neste aparelho', async start() { carregado = true; }, async push() { return true; } };

function BackClaude(db) { return {
  nome: 'Demonstração (link do Claude)',
  async start() {
    let n = 0;
    COLS.forEach(col => db.collection(col).onSnapshot(s => {
      let mudou = false; s.docs.forEach(doc => { if (merge(col, doc.id, doc.data())) mudou = true; });
      if (!s.metadata.fromCache && ++n >= COLS.length) carregado = true;
      if (mudou || carregado) { persist(); refresh(); }
      if (!s.metadata.fromCache) carregado = carregado || n >= COLS.length;
    }, () => {}));
    setTimeout(() => { if (!carregado) { carregado = true; refresh(); } }, 8000);
  },
  async push(col, id, d) { await db.collection(col).doc(id).set(d); return true; },
  async lerFoto(blob, prompt) { const sample = await claude.use('sample'); if (!sample) throw new Error('indisponivel'); return await sample.json(prompt, {images: [blob]}); }
}; }

async function BackFirebase(cfg) {
  const v = '10.12.2', base = `https://www.gstatic.com/firebasejs/${v}/`;
  const [A, AU, FS, FN] = await Promise.all(['firebase-app', 'firebase-auth', 'firebase-firestore', 'firebase-functions'].map(m => import(base + m + '.js')));
  const app = A.initializeApp(cfg); const auth = AU.getAuth(app);
  const fs = FS.initializeFirestore(app, {localCache: FS.persistentLocalCache()});
  let unsub = [];
  const f = {
    nome: 'Firebase', auth, AU,
    temAdmin: null,
    async start() {
      unsub.forEach(u => u()); unsub = []; let n = 0;
      if (!auth.currentUser) { try { const d = await FS.getDoc(FS.doc(fs, 'publico', 'estado')); f.temAdmin = d.exists() && !!d.data().temAdmin; } catch { f.temAdmin = true; } carregado = true; return; }
      COLS.forEach(col => unsub.push(FS.onSnapshot(FS.collection(fs, col), s => {
        let mudou = false; s.docs.forEach(doc => { if (merge(col, doc.id, doc.data())) mudou = true; });
        if (!s.metadata.fromCache && ++n >= COLS.length) carregado = true;
        if (mudou) persist(); refresh();
      }, e => { console.warn('escuta', col, e?.code); clearTimeout(f._rt); f._rt = setTimeout(() => { if (auth.currentUser) f.start(); }, e?.code === 'permission-denied' ? 15000 : 4000); })));
      // o próprio perfil continua legível mesmo bloqueado: é por ele que o app percebe o bloqueio
      unsub.push(FS.onSnapshot(FS.doc(fs, 'usuarios', auth.currentUser.uid), d => { if (d.exists() && merge('usuarios', d.id, d.data())) { persist(); refresh(); } }, () => {}));
      setTimeout(() => { if (!carregado) { carregado = true; refresh(); } }, 8000);
    },
    async push(col, id, d) { await FS.setDoc(FS.doc(fs, col, id), d); return true; },
    async marcarAdmin() { await FS.setDoc(FS.doc(fs, 'publico', 'estado'), {temAdmin: true}); f.temAdmin = true; },
    async login(email, senha) { await AU.signInWithEmailAndPassword(auth, email, senha); await f.start(); return auth.currentUser.uid; },
    async logout() { await AU.signOut(auth); },
    async criarConta(email, senha) { // app secundário para não deslogar o administrador
      const a2 = A.initializeApp(cfg, 'cad' + Date.now()); const au2 = AU.getAuth(a2);
      const c = await AU.createUserWithEmailAndPassword(au2, email, senha); const id = c.user.uid; await AU.signOut(au2); return id;
    },
    async trocarSenha(nova) { await AU.updatePassword(auth.currentUser, nova); },
    async esqueci(email) { auth.languageCode = 'pt'; await AU.sendPasswordResetEmail(auth, email); },
    async lerFoto(blob, prompt) {
      const b64 = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(blob); });
      const fn = FN.httpsCallable(FN.getFunctions(app, 'southamerica-east1'), 'lerFicha');
      const res = await fn({imagem: b64, prompt}); return res.data;
    }
  };
  await new Promise(ok => { const u = AU.onAuthStateChanged(auth, () => { u(); ok(); }); });
  return f;
}

let syncT; const agendaSync = () => { clearTimeout(syncT); syncT = setTimeout(sync, 600); };
async function sync() {
  if (!B || sincronizando || !online) return badge();
  sincronizando = true; badge();
  for (const k of Object.keys(S.outbox)) {
    const {col, id} = S.outbox[k]; const d = S.docs[col][id]; if (!d) { delete S.outbox[k]; continue; }
    try { await B.push(col, id, d); if (S.docs[col][id] === d) delete S.outbox[k]; }
    catch (e) { console.warn('sync', k, e); if (/permission|invalid_argument|PERMISSION/.test(String(e?.code||e?.message))) { delete S.outbox[k]; toast('O servidor recusou uma alteração (sem permissão).'); } else break; }
  }
  S.sync = Date.now(); persist(); sincronizando = false; badge();
}
addEventListener('online', () => { online = true; sync(); });
addEventListener('offline', () => { online = false; badge(); });
setInterval(() => { if (pendentes()) sync(); }, 20000);
function badge() {
  const b = $('#sync'); if (!b) return; const n = pendentes();
  b.textContent = !online ? `Sem internet${n ? ' · ' + n + ' para enviar' : ''}` : sincronizando ? 'Enviando…' : n ? n + ' para enviar' : 'Tudo enviado ✓';
}

/* ---------------- senhas (modo demonstração) ---------------- */
async function hash(senha, sal) {
  try { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sal + '|' + senha)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
  catch { let h = 0; for (const c of sal + senha) h = (h * 31 + c.charCodeAt(0)) | 0; return 'x' + h; }
}
const gerarSenha = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; const r = new Uint32Array(8); (crypto.getRandomValues ? crypto.getRandomValues(r) : r.forEach((_, i) => r[i] = Math.random() * 1e9)); r.forEach(x => s += a[x % a.length]); return s.slice(0,4) + '-' + s.slice(4); };

/* ---------------- dados de referência ---------------- */
const PAPEIS = {admin: 'Administrador', escritorio: 'Escritório', conferente: 'Conferente'};
const STATUS = {rascunho: 'Rascunho', enviado: 'Enviado', devolvido: 'Devolvido p/ correção', aprovado: 'Aprovado', baixado: 'Baixa no estoque'};
const TIPOS = {ingrediente: 'Ingrediente', cartonado: 'Cartonado', canudo: 'Canudo', caixa: 'Caixa de papelão', outro: 'Outro'};
const BASES = {L: 'por 1000 L', cx: 'por caixa', un: 'por unidade'};
const FIXAS = {turnos: ['Manhã','Tarde','Noite'], resultado: ['Aprovado','Reprovado','Em análise'], ok: ['Conforme','Não conforme']};
const cad = () => ({marcas: [], sabores: [], insumos: [], receitas: {}, linhas: [], tanques: [], motivos: [], ...(get('cadastro', 'geral') || {})});
const SEC = [
  ['Identificação', [['data','Data','date'],['turno','Turno','sel:turnos'],['linha','Linha / máquina','sel:linhas'],['marca','Marca','sel:marcas'],['sabor','Sabor','sel:sabores'],['lote','Lote','text','ex.: 2026E300'],['validade','Validade','date'],['palIni','Nº controle inicial','int','ex.: 20263804'],['palFim','Nº controle final','int','ex.: 20263823'],['hIni','Hora de início','time'],['hFim','Hora de fim','time']]],
  ['Tanque e xarope', [['tanque','Tanque','sel:tanques'],['litros','Quantidade no tanque (L)','dec'],['brix','Brix (°Bx)','dec','ex.: 3,4'],['temp','Temperatura do tanque (°C)','dec','ex.: 86,9'],['ph','pH','dec'],['acidez','Acidez (%)','dec'],['loteAcucar','Lote do açúcar','text','ex.: 21/09/27'],['lotePolpa','Lote da polpa / concentrado','text']]],
  ['Controle de qualidade', [['tEnvase','Temperatura de envase (°C)','dec'],['qAspecto','Cor e aspecto','sel:ok'],['qSabor','Sabor e odor','sel:ok'],['qVedacao','Vedação das embalagens','sel:ok'],['qImpressao','Data e lote impressos','sel:ok'],['qResultado','Resultado','sel:resultado']]],
  ['Produção', [['cx','CX total (caixas prontas)','int'],['unCx','Unidades por caixa','int'],['pallets','Pallets montados','int'],['cxPallet','Caixas por pallet','int']]],
  ['Percas', [['pCart','Perca cartonado (un)','int'],['pCan','Perca canudo (un)','int'],['pCx','Perca caixa de papelão (un)','int'],['pProd','Perca de produto (L)','dec'],['pMotivo','Motivo das percas','text']]],
  ['Assinaturas', [['obs','Observação','area'],['conf','Conferente','text'],['receb','Recebido por','text']]]
];
const CAMPOS = SEC.flatMap(s => s[1]);
const corSab = n => ({laranja:'#ff8a00',morango:'#e0245e',uva:'#6a2c91',abacaxi:'#f2c200','maracujá':'#d9a400',goiaba:'#f06d7a',caju:'#ffae42',manga:'#ffb627','limão':'#7cc242',pêssego:'#ffb38a'})[(n||'').toLowerCase()] || '#ec5d1a';

/* ---------------- cálculos ---------------- */
function prod(r) { const c = cad(); const s = c.sabores.find(x => x.nome === r.sabor) || {}; const cx = numD(r.cx), unCx = numD(r.unCx) || numD(s.unPorCx), un = cx * unCx; const litros = numD(r.litros) || un * numD(s.ml) / 1000; return {cx, unCx, un, litros, ml: numD(s.ml)}; }
function consumo(r) {
  const c = cad(), p = prod(r), out = {}; const add = (id, q) => { if (id && q) out[id] = (out[id] || 0) + q; };
  for (const it of (c.receitas[r.sabor] || [])) { const q = numD(it.qtd); add(it.insumo, it.base === 'L' ? q * p.litros / 1000 : it.base === 'cx' ? q * p.cx : q * p.un); }
  const perca = {cartonado: numD(r.pCart), canudo: numD(r.pCan), caixa: numD(r.pCx)};
  for (const t in perca) { if (!perca[t]) continue; const ins = Object.keys(out).find(id => c.insumos.find(i => i.id === id)?.tipo === t) || c.insumos.find(i => i.tipo === t)?.id; add(ins, perca[t]); }
  return Object.entries(out).map(([id, q]) => { const i = c.insumos.find(x => x.id === id) || {nome: id, un: ''}; return {id, nome: i.nome, un: i.un, qtd: q}; });
}
const saldo = id => numD(cad().insumos.find(x => x.id === id)?.ini) + all('movimentos').filter(m => m.insumo === id).reduce((a, m) => a + numD(m.qtd), 0);
const paradaMin = r => (r.paradas || []).reduce((a, p) => a + numD(p.min), 0);

/* ---------------- estado da tela ---------------- */
let me = null, rota = 'inicio', ED = null, edId = null, detId = null, filtro = {q: '', de: '', ate: '', sabor: '', status: '', periodo: 'hoje'};
const pode = {
  admin: () => me?.papel === 'admin',
  escritorio: () => me?.papel === 'admin' || me?.papel === 'escritorio',
};
const MENU = () => [['inicio', me.papel === 'conferente' ? 'Meus relatórios' : 'Painel'], ['relatorios', 'Relatórios'], ...(pode.escritorio() ? [['estoque', 'Estoque']] : []), ...(pode.admin() ? [['cadastros', 'Cadastros'], ['usuarios', 'Usuários']] : []), ['perfil', 'Minha conta']];
function lerHash() { const h = location.hash.slice(1); rota = h || 'inicio'; }
addEventListener('hashchange', () => { lerHash(); ED = null; detId = null; render(); scrollTo(0, 0); });

let toastT; function toast(t) { const b = $('#toast'); b.textContent = t; b.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => b.style.display = 'none', 3800); }
function modal(html) { $('#modal').innerHTML = html ? `<div class="modal" data-act="fecharFora"><div role="dialog" aria-modal="true">${html}</div></div>` : ''; $('#modal input')?.focus(); }
function refresh() { const ativo = document.activeElement, digitando = ativo && ativo.closest('#app') && /INPUT|SELECT|TEXTAREA/.test(ativo.tagName); if (!me) { if (carregado && !digitando) render(); return; } badge(); if (ED || $('#modal').innerHTML || digitando) return; render(); }

/* ---------------- telas ---------------- */
function render() {
  const app = $('#app');
  if (me && !get('usuarios', me.id)?.ativo && carregado && B !== BackLocal) { const u = get('usuarios', me.id); if (u && !u.ativo) { sair(true); return; } }
  if (!me) { app.innerHTML = telaLogin(); return; }
  me = {...me, ...(get('usuarios', me.id) || {})};
  const menu = MENU(); if (!menu.some(m => m[0] === rota)) rota = 'inicio';
  app.innerHTML = `<header><div class="top"><div class="logo">${logo()}<div><h1>Frutazzy</h1><div style="font-size:13px;opacity:.9">${esc(me.nome)} · ${PAPEIS[me.papel] || ''}</div></div></div><div class="row" style="gap:8px">${instalado() || IN_CLAUDE ? '' : '<button class="sync" data-act="instalar" data-instalar>📲 Instalar</button>'}<button class="sync" id="sync" data-act="sincronizar"></button></div></div>
  <nav>${menu.map(([k, t]) => `<a href="#${k}"${k === rota ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</nav></header>
  <main>${!online ? '<div class="banner">Você está sem internet. Pode continuar trabalhando: tudo fica salvo no aparelho e é enviado quando a internet voltar.</div>' : ''}${ED ? telaEditor() : detId ? telaDetalhe() : (TELAS[rota] || TELAS.inicio)()}</main>`;
  badge(); depois();
}
const logo = () => `<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="22" r="15" fill="#ffd23f"/><circle cx="20" cy="22" r="11" fill="#fff3c2"/><path d="M20 11v22M9 22h22M12 14l16 16M28 14L12 30" stroke="#ffb100" stroke-width="1.6"/><path d="M20 7c3-4 8-4 10-2-3 3-7 3-10 2z" fill="#3c9a4a"/></svg>`;
let depoisFn = []; const depois = () => { const f = depoisFn; depoisFn = []; f.forEach(x => x()); };

function telaLogin() {
  const semUsuarios = !all('usuarios').length && (B?.temAdmin === undefined || B?.temAdmin === false);
  if (semUsuarios && !carregado) return `<div class="login"><div class="card"><h2>Frutazzy</h2><p class="mute">Conectando…</p></div></div>`;
  if (semUsuarios) return `<div class="login"><form class="card grid" data-form="primeiroAdmin"><div class="row">${logo()}<h2>Primeiro acesso</h2></div><p class="mute" style="margin:0">Crie a conta do administrador. Depois, ele cria as contas dos funcionários.</p>
   <div><label for="pNome">Seu nome</label><input id="pNome" name="nome" required autocomplete="name"></div>
   <div><label for="pEmail">E-mail</label><input id="pEmail" name="email" type="email" required autocomplete="email"></div>
   <div><label for="pSenha">Senha (mínimo 6 letras ou números)</label><input id="pSenha" name="senha" type="password" minlength="6" required autocomplete="new-password"></div>
   <button class="p">Criar administrador</button>${botaoInstalar('g')}</form></div>`;
  return `<div class="login"><form class="card grid" data-form="entrar"><div class="row">${logo()}<div><h2>Frutazzy</h2><div class="mute">Produção diária</div></div></div>
   <div><label for="lEmail">E-mail</label><input id="lEmail" name="email" type="email" required autocomplete="username"></div>
   <div><label for="lSenha">Senha</label><input id="lSenha" name="senha" type="password" required autocomplete="current-password"></div>
   <button class="p">Entrar</button>${B?.esqueci ? '<button type="button" class="g" data-act="esqueci">Esqueci minha senha</button>' : '<p class="mute" style="margin:0">Esqueceu a senha? Peça ao administrador uma senha nova.</p>'}
   ${B?.nome && B !== BackLocal ? '' : '<p class="mute" style="margin:0">Modo de teste: os dados ficam só neste aparelho.</p>'}${botaoInstalar('g')}</form></div>`;
}

const TELAS = {};
const visiveis = () => all('relatorios').filter(r => pode.escritorio() || r._dono === me.id || r.status !== 'rascunho').sort((a, b) => (b.data || '').localeCompare(a.data || '') || (b.criado || 0) - (a.criado || 0));
const tag = s => `<span class="tag t-${esc(s)}">${esc(STATUS[s] || s)}</span>`;
function itemRel(r) { const p = prod(r); return `<button class="item" data-act="abrirRel" data-id="${esc(r.id)}"><span class="row" style="gap:12px;flex-wrap:nowrap"><span class="dot" style="background:${corSab(r.sabor)}"></span><span><b>${esc(r.sabor)}</b> · ${esc(r.marca)}${r.turno ? ' · ' + esc(r.turno) : ''}<br><span class="mute">${dBR(r.data)}${r.lote ? ' · lote ' + esc(r.lote) : ''}${p.cx ? ' · ' + fmt(p.cx, 0) + ' cx' : ''}${r.conf ? ' · ' + esc(r.conf) : ''}</span></span></span>${tag(r.status)}</button>`; }
function grupos(list) { const g = {}; list.forEach(r => (g[r.data] = g[r.data] || []).push(r)); return Object.keys(g).sort().reverse().map(d => `<div class="day">${dBR(d)}</div><div class="list">${g[d].map(itemRel).join('')}</div>`).join(''); }
const blocoNovo = () => { const c = cad(); return `<form class="card" data-form="novoRel"><h3>Novo relatório</h3><p class="mute" style="margin:4px 0 12px">Comece pela data e o sabor. O relatório já aparece no escritório.</p>
  <div class="grid g2"><div><label for="nData">Data</label><input type="date" id="nData" name="data" value="${hoje()}" required></div>
  <div><label for="nSabor">Sabor</label><select id="nSabor" name="sabor" required>${c.sabores.map(s => `<option>${esc(s.nome)}</option>`).join('')}</select></div>
  <div><label for="nMarca">Marca</label><select id="nMarca" name="marca">${c.marcas.map(m => `<option>${esc(m)}</option>`).join('')}</select></div></div>
  ${c.sabores.length ? '<button class="p" style="margin-top:14px">Criar relatório</button>' : '<p class="neg">Nenhum sabor cadastrado. Peça ao administrador para cadastrar.</p>'}</form>`; };

TELAS.inicio = () => {
  if (me.papel === 'conferente') {
    const meus = visiveis().filter(r => r._dono === me.id); const dev = meus.filter(r => r.status === 'devolvido');
    return `<h2>Olá, ${esc(me.nome.split(' ')[0])}</h2><div style="margin-top:14px">${blocoNovo()}</div>
    ${dev.length ? `<div class="day" style="color:var(--bad)">Devolvidos para correção</div><div class="list">${dev.map(itemRel).join('')}</div>` : ''}
    ${meus.length ? grupos(meus.filter(r => r.status !== 'devolvido').slice(0, 40)) : '<p class="mute" style="margin-top:16px">Você ainda não fez relatórios.</p>'}`;
  }
  return painel();
};
function painel() {
  const P = {hoje: [hoje(), hoje(), 'Hoje'], semana: [addDias(hoje(), -6), hoje(), 'Últimos 7 dias'], mes: [hoje().slice(0, 8) + '01', hoje(), 'Este mês']};
  const [de, ate, nome] = P[filtro.periodo] || P.hoje;
  const rs = all('relatorios').filter(r => r.status !== 'rascunho' && r.data >= de && r.data <= ate);
  let cx = 0, un = 0, L = 0, pc = 0, parado = 0; const porSab = {};
  rs.forEach(r => { const p = prod(r); cx += p.cx; un += p.un; L += p.litros; pc += numD(r.pCart); parado += paradaMin(r); porSab[r.sabor] = (porSab[r.sabor] || 0) + p.cx; });
  const perda = un + pc ? pc / (un + pc) * 100 : 0, max = Math.max(1, ...Object.values(porSab));
  const aguard = all('relatorios').filter(r => r.status === 'enviado'), aprov = all('relatorios').filter(r => r.status === 'aprovado');
  const baixos = cad().insumos.filter(i => numD(i.min) && saldo(i.id) <= numD(i.min));
  return `<div class="row sb"><h2>Painel da produção</h2><div class="pill" role="group" aria-label="Período">${Object.entries(P).map(([k, v]) => `<button data-act="periodo" data-p="${k}" aria-pressed="${filtro.periodo === k}">${v[2]}</button>`).join('')}</div></div>
  <div class="grid g4" style="margin-top:14px"><div class="kpi hero"><b>Caixas produzidas</b><span>${fmt(cx, 0)}</span></div><div class="kpi"><b>Unidades</b><span>${fmt(un, 0)}</span></div><div class="kpi"><b>Litros envasados</b><span>${fmt(L, 0)}</span></div><div class="kpi"><b>Perda de cartonado</b><span>${fmt(perda, 1)}%</span></div><div class="kpi"><b>Tempo parado</b><span>${fmt(parado, 0)} min</span></div><div class="kpi"><b>Relatórios</b><span>${rs.length}</span></div></div>
  <div class="grid g2" style="margin-top:18px;align-items:start">
   <div class="card"><h3>Caixas por sabor · ${nome}</h3><div class="bars" style="margin-top:12px">${Object.keys(porSab).length ? Object.entries(porSab).sort((a, b) => b[1] - a[1]).map(([s, v]) => `<div class="bar"><span>${esc(s)}</span><span><i style="width:${v / max * 100}%;background:${corSab(s)}"></i></span><b>${fmt(v, 0)}</b></div>`).join('') : '<p class="mute">Nenhum relatório enviado neste período.</p>'}</div></div>
   <div class="card"><h3>Precisa de atenção</h3><div class="list" style="margin-top:12px">
    ${aguard.length ? `<p style="margin:0"><b>${aguard.length}</b> relatório(s) esperando conferência do escritório.</p>${aguard.slice(0, 4).map(itemRel).join('')}` : ''}
    ${aprov.length ? `<p style="margin:0"><b>${aprov.length}</b> aprovado(s) aguardando baixa no estoque.</p>` : ''}
    ${baixos.length ? `<p style="margin:0" class="neg">Estoque baixo: ${baixos.map(i => esc(i.nome) + ' (' + fmt(saldo(i.id)) + ' ' + esc(i.un) + ')').join(', ')}</p>` : ''}
    ${!aguard.length && !aprov.length && !baixos.length ? '<p class="mute">Tudo em dia.</p>' : ''}</div></div></div>
  <div style="margin-top:18px">${blocoNovo()}</div>`;
}

TELAS.relatorios = () => {
  const c = cad(), f = filtro, q = f.q.trim().toLowerCase();
  const list = visiveis().filter(r => (!f.de || r.data >= f.de) && (!f.ate || r.data <= f.ate) && (!f.sabor || r.sabor === f.sabor) && (!f.status || r.status === f.status) && (!q || [r.lote, r.palIni, r.palFim, r.sabor, r.marca, r.conf, r.obs, r.loteAcucar, r.lotePolpa, r.tanque].join(' ').toLowerCase().includes(q) || (numD(q) && numD(r.palIni) <= numD(q) && numD(q) <= numD(r.palFim))));
  return `<div class="row sb"><h2>Relatórios</h2><div class="row noprint"><button class="b" data-act="csvRel">Planilha dos relatórios</button>${pode.escritorio() ? '<button class="g" data-act="csvCons">Planilha de consumo</button>' : ''}</div></div>
  <div class="grid g4" style="margin:14px 0"><div style="grid-column:1/-1"><label for="fQ">Pesquisar (lote, nº de controle, conferente, observação…)</label><input id="fQ" data-f="q" value="${esc(f.q)}" placeholder="ex.: 2026E300 ou 20263810" type="search"></div>
   <div><label for="fDe">De</label><input type="date" id="fDe" data-f="de" value="${f.de}"></div><div><label for="fAte">Até</label><input type="date" id="fAte" data-f="ate" value="${f.ate}"></div>
   <div><label for="fSab">Sabor</label><select id="fSab" data-f="sabor"><option value="">Todos</option>${c.sabores.map(s => `<option${s.nome === f.sabor ? ' selected' : ''}>${esc(s.nome)}</option>`).join('')}</select></div>
   <div><label for="fSt">Situação</label><select id="fSt" data-f="status"><option value="">Todas</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}"${k === f.status ? ' selected' : ''}>${v}</option>`).join('')}</select></div></div>
  <p class="mute">${list.length} relatório(s)${f.q || f.de || f.ate || f.sabor || f.status ? ' · <button class="g sm" data-act="limparFiltro">Limpar filtros</button>' : ''}</p>
  ${list.length ? grupos(list) : '<p class="mute">Nada encontrado.</p>'}`;
};

/* ---------- editor do relatório ---------- */
function campoHTML([k, t, tipo, ph]) {
  const v = ED[k] ?? '', c = cad(), id = 'f_' + k, ia = ED._ia?.includes(k) ? ' class="ia"' : '';
  if (tipo.startsWith('sel:')) { const lista = tipo === 'sel:sabores' ? c.sabores.map(s => s.nome) : FIXAS[tipo.slice(4)] || c[tipo.slice(4)] || []; const ops = [...new Set([...(v && !lista.includes(v) ? [v] : []), ...lista])]; return `<div><label for="${id}">${t}</label><select id="${id}" name="${k}"${ia}><option value="">—</option>${ops.map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`; }
  if (tipo === 'area') return `<div style="grid-column:1/-1"><label for="${id}">${t}</label><textarea id="${id}" name="${k}"${ia}>${esc(v)}</textarea></div>`;
  const it = {date: 'type="date"', time: 'type="time"', int: 'inputmode="numeric"', dec: 'inputmode="decimal"', text: ''}[tipo] || '';
  return `<div><label for="${id}">${t}</label><input id="${id}" name="${k}" ${it} value="${esc(v)}"${ph ? ` placeholder="${esc(ph)}"` : ''}${ia}></div>`;
}
function telaEditor() {
  const p = prod(ED), c = cad();
  return `<form data-form="editor" autocomplete="off"><button type="button" class="g" data-act="fecharEditor">← Voltar</button>
  <div class="row sb" style="margin:14px 0"><h2>${esc(ED.sabor || 'Relatório')} · ${dBR(ED.data)}</h2>${tag(ED.status)}</div>
  ${ED.status === 'devolvido' && ED.motivoDev ? `<div class="banner">Devolvido pelo escritório: ${esc(ED.motivoDev)}</div>` : ''}
  <div class="photo"><img id="fotoPrev" alt="" class="hide"><div style="flex:1;min-width:180px"><h3>Preencher pela foto da ficha</h3><div class="mute" id="fotoMsg">Fotografe a ficha feita à mão e o app preenche os campos. Confira antes de enviar.</div></div>
   <input id="foto" type="file" accept="image/*" capture="environment" class="hide" aria-label="Foto da ficha"><button type="button" class="b" data-act="foto">📷 Tirar foto</button></div>
  ${SEC.map(([t, cs]) => `<div class="sec"><h3>${t}</h3></div><div class="grid g2">${cs.map(campoHTML).join('')}</div>${t === 'Produção' ? `<p class="mute" id="calcProd">Total: <b>${fmt(p.un, 0)}</b> unidades · <b>${fmt(p.litros, 0)}</b> litros</p>` : ''}`).join('')}
  <div class="sec"><h3>Paradas de máquina</h3></div>
  <div class="list" id="paradas">${(ED.paradas || []).map((x, i) => `<div class="row" style="flex-wrap:nowrap"><select aria-label="Motivo" data-par="${i}" data-pf="motivo" style="flex:3"><option value="">Motivo…</option>${[...new Set([...(x.motivo && !c.motivos.includes(x.motivo) ? [x.motivo] : []), ...c.motivos])].map(m => `<option${m === x.motivo ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select><input aria-label="Minutos" data-par="${i}" data-pf="min" inputmode="numeric" placeholder="min" value="${esc(x.min)}" style="flex:1"><button type="button" class="g sm" data-act="delParada" data-i="${i}" aria-label="Remover parada">✕</button></div>`).join('') || '<p class="mute" style="margin:0">Nenhuma parada registrada.</p>'}</div>
  <button type="button" class="g" data-act="addParada" style="margin-top:10px">+ Parada</button>
  <div class="row" style="margin-top:26px"><button type="button" class="g" data-act="salvarRasc">Salvar rascunho</button><button class="p">Enviar para o escritório</button></div>
  <p class="mute">O rascunho é salvo sozinho enquanto você digita, mesmo sem internet.</p></form>`;
}
function abrirEditor(id) { const r = get('relatorios', id); if (!r) return; ED = JSON.parse(JSON.stringify(r)); edId = id; if (!ED.conf) ED.conf = me.nome; if (!ED.unCx) { const s = cad().sabores.find(x => x.nome === ED.sabor); if (s?.unPorCx) ED.unCx = s.unPorCx; } if (!ED.validade) { const s = cad().sabores.find(x => x.nome === ED.sabor); if (s?.validadeDias && ED.data) ED.validade = addDias(ED.data, numD(s.validadeDias)); } detId = null; render(); scrollTo(0, 0); }
let autoT; function autoSalvar() { clearTimeout(autoT); autoT = setTimeout(() => { if (ED && edId) put('relatorios', edId, limpaED(), true); }, 1200); }
const limpaED = () => { const o = {...ED}; delete o.id; delete o._ia; delete o._u; delete o._by; return o; };
function salvarED(status) {
  if (!ED) return; clearTimeout(autoT); const o = limpaED(); if (status) { o.status = status; if (status === 'enviado') { o.enviado = Date.now(); o.motivoDev = ''; } }
  put('relatorios', edId, o, true); const st = status; ED = null; edId = null; detId = null;
  toast(st === 'enviado' ? (online ? 'Enviado para o escritório ✓' : 'Salvo no aparelho. Será enviado quando a internet voltar.') : 'Rascunho salvo'); render(); scrollTo(0, 0);
}

/* ---------- detalhe ---------- */
function telaDetalhe() {
  const r = get('relatorios', detId); if (!r) { detId = null; return TELAS[rota](); }
  const p = prod(r), cs = consumo(r), dono = r._dono === me.id, esc2 = pode.escritorio();
  const val = (k, tipo) => { const v = r[k]; if (v == null || v === '') return '—'; return tipo === 'date' ? dBR(v) : v; };
  const podeEditar = pode.admin() || (dono && ['rascunho', 'devolvido'].includes(r.status));
  return `<div class="row sb noprint"><button class="g" data-act="voltarDet">← Voltar</button><div class="row">${IN_CLAUDE ? '' : '<button class="g" data-act="imprimir">Imprimir / PDF</button>'}<button class="g" data-act="csvUm">Planilha</button></div></div>
  <div class="card" style="margin-top:14px"><div class="row sb"><div><div class="mute">Relatório de produção · ${dBR(r.data)} · ${esc(r.marca)}</div><div class="big">${esc(r.sabor)}</div></div>${tag(r.status)}</div>
  ${r.motivoDev && r.status === 'devolvido' ? `<div class="banner" style="margin-top:12px">Motivo da devolução: ${esc(r.motivoDev)}</div>` : ''}
  <div class="grid g4" style="margin-top:14px"><div class="kpi hero"><b>CX total</b><span>${fmt(p.cx, 0)}</span></div><div class="kpi"><b>Unidades</b><span>${fmt(p.un, 0)}</span></div><div class="kpi"><b>Litros</b><span>${fmt(p.litros, 0)}</span></div><div class="kpi"><b>Paradas</b><span>${fmt(paradaMin(r), 0)} min</span></div></div>
  ${SEC.map(([t, cs2]) => `<h3 style="margin:18px 0 8px">${t}</h3><div class="kv">${cs2.map(([k, l, tp]) => `<div><b>${l}</b><span>${esc(val(k, tp))}</span></div>`).join('')}</div>`).join('')}
  ${(r.paradas || []).length ? `<h3 style="margin:18px 0 8px">Paradas</h3><table><tbody>${r.paradas.map(x => `<tr><td>${esc(x.motivo)}</td><td class="n">${esc(x.min)} min</td></tr>`).join('')}</tbody></table>` : ''}
  <h3 style="margin:18px 0 8px">Consumo de insumos (pela receita)</h3>
  ${cs.length ? `<div class="scroll"><table><thead><tr><th>Insumo</th><th class="n">Gasto</th>${esc2 ? '<th class="n">Saldo atual</th>' : ''}</tr></thead><tbody>${cs.map(x => `<tr><td>${esc(x.nome)}</td><td class="n">${fmt(x.qtd)} ${esc(x.un)}</td>${esc2 ? `<td class="n">${fmt(saldo(x.id))} ${esc(x.un)}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<p class="mute">Este sabor ainda não tem receita cadastrada.</p>'}
  <p class="mute">Criado em ${new Date(r.criado || 0).toLocaleString('pt-BR')}${r.enviado ? ' · enviado em ' + new Date(r.enviado).toLocaleString('pt-BR') : ''}${r.baixaEm ? ' · baixa em ' + new Date(r.baixaEm).toLocaleString('pt-BR') : ''}</p>
  <div class="row noprint" style="margin-top:14px">
   ${podeEditar ? '<button class="p" data-act="editarDet">Editar</button>' : ''}
   ${esc2 && r.status === 'enviado' ? '<button class="b" data-act="aprovar">Aprovar</button><button class="r" data-act="devolver">Devolver para correção</button>' : ''}
   ${esc2 && ['enviado', 'aprovado'].includes(r.status) && cs.length ? '<button class="p" data-act="baixa">Dar baixa no estoque</button>' : ''}
   ${pode.admin() && r.status === 'baixado' ? '<button class="g" data-act="estorno">Desfazer baixa</button>' : ''}
   ${(pode.admin() && r.status !== 'baixado') || (dono && r.status === 'rascunho') ? '<button class="r" data-act="apagarRel">Apagar</button>' : ''}</div></div>`;
}

/* ---------- estoque ---------- */
TELAS.estoque = () => {
  if (!pode.escritorio()) return '';
  const c = cad(), movs = all('movimentos').sort((a, b) => (b.em || 0) - (a.em || 0)), fi = filtro.insumo || '';
  return `<h2>Estoque de insumos</h2><p class="mute">Saldo = estoque inicial + entradas − baixas dos relatórios ± ajustes de inventário.</p>
  <div class="scroll"><table class="stack"><thead><tr><th>Insumo</th><th>Tipo</th><th class="n">Inicial</th><th class="n">Entradas</th><th class="n">Saídas</th><th class="n">Mínimo</th><th class="n">Saldo</th></tr></thead><tbody>
  ${c.insumos.map(i => { const m = movs.filter(x => x.insumo === i.id); const en = m.filter(x => x.qtd > 0).reduce((a, x) => a + x.qtd, 0), sa = m.filter(x => x.qtd < 0).reduce((a, x) => a + x.qtd, 0), s = saldo(i.id), baixo = numD(i.min) && s <= numD(i.min);
    return `<tr><td><b>${esc(i.nome)}</b></td><td>${esc(TIPOS[i.tipo] || i.tipo)}</td><td class="n">${fmt(numD(i.ini))}</td><td class="n">${fmt(en)}</td><td class="n">${fmt(sa)}</td><td class="n">${i.min ? fmt(numD(i.min)) : '—'}</td><td class="n${baixo || s < 0 ? ' neg' : ''}"><b>${fmt(s)} ${esc(i.un)}</b>${baixo ? ' ⚠' : ''}</td></tr>`; }).join('') || '<tr><td colspan="7" class="mute">Cadastre os insumos em Cadastros.</td></tr>'}</tbody></table></div>
  <div class="grid g2" style="margin-top:18px;align-items:start">
   <form class="card" data-form="entrada"><h3>Entrada de compra</h3><div class="grid" style="margin-top:10px"><div><label for="eIns">Insumo</label><select id="eIns" name="insumo">${c.insumos.map(i => `<option value="${esc(i.id)}">${esc(i.nome)} (${esc(i.un)})</option>`).join('')}</select></div><div><label for="eQtd">Quantidade</label><input id="eQtd" name="qtd" inputmode="decimal" required></div><div><label for="eNf">Nota fiscal / fornecedor</label><input id="eNf" name="obs"></div></div><button class="p" style="margin-top:12px">Lançar entrada</button></form>
   <form class="card" data-form="ajuste"><h3>Ajuste de inventário</h3><p class="mute" style="margin:4px 0 0">Digite quanto tem de verdade no estoque. O app lança a diferença.</p><div class="grid" style="margin-top:10px"><div><label for="aIns">Insumo</label><select id="aIns" name="insumo">${c.insumos.map(i => `<option value="${esc(i.id)}">${esc(i.nome)} (${esc(i.un)})</option>`).join('')}</select></div><div><label for="aQtd">Quantidade contada</label><input id="aQtd" name="qtd" inputmode="decimal" required></div></div><button class="b" style="margin-top:12px">Ajustar saldo</button></form></div>
  <div class="row sb" style="margin-top:24px"><h3>Movimentações</h3><select data-f="insumo" aria-label="Filtrar insumo" style="width:auto"><option value="">Todos os insumos</option>${c.insumos.map(i => `<option value="${esc(i.id)}"${i.id === fi ? ' selected' : ''}>${esc(i.nome)}</option>`).join('')}</select></div>
  <div class="scroll" style="margin-top:8px"><table class="stack"><thead><tr><th>Data</th><th>Insumo</th><th>Origem</th><th class="n">Quantidade</th><th></th></tr></thead><tbody>${movs.filter(m => !fi || m.insumo === fi).slice(0, 150).map(m => { const i = c.insumos.find(x => x.id === m.insumo) || {nome: m.insumo, un: ''}; return `<tr><td>${dBR(m.data)}</td><td>${esc(i.nome)}</td><td>${esc(m.origem)}</td><td class="n${m.qtd < 0 ? ' neg' : ''}">${m.qtd > 0 ? '+' : ''}${fmt(m.qtd)} ${esc(i.un)}</td><td>${pode.admin() && !m.rel ? `<button class="g sm" data-act="apagarMov" data-id="${esc(m.id)}" aria-label="Apagar movimentação">✕</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="5" class="mute">Nenhuma movimentação.</td></tr>'}</tbody></table></div>
  <button class="g" data-act="csvMov" style="margin-top:10px">Planilha das movimentações</button>`;
};

/* ---------- cadastros ---------- */
let recSab = '', recEd = null;
const linhaCad = (cols, d) => `<div class="row" style="flex-wrap:nowrap">${cols.map(([f, ph, w, sel]) => sel ? `<select data-c="${f}" aria-label="${ph}" style="flex:${w}">${Object.entries(sel).map(([v, t]) => `<option value="${v}"${v === d[f] ? ' selected' : ''}>${t}</option>`).join('')}</select>` : `<input data-c="${f}" placeholder="${ph}" aria-label="${ph}" value="${esc(d[f])}" style="flex:${w}">`).join('')}<button type="button" class="g sm" data-act="delLinha" aria-label="Remover">✕</button></div>`;
const COLS_CAD = {sabores: [['nome', 'Sabor', 3], ['unPorCx', 'Un/cx', 1], ['ml', 'ml', 1], ['validadeDias', 'Validade (dias)', 1.5]], insumos: [['nome', 'Insumo', 3], ['un', 'Un', 1], ['tipo', 'Tipo', 2, TIPOS], ['ini', 'Inicial', 1.5], ['min', 'Mínimo', 1.5]], marcas: [['nome', 'Marca', 1]], linhas: [['nome', 'Linha / máquina', 1]], tanques: [['nome', 'Tanque', 1]], motivos: [['nome', 'Motivo de parada', 1]]};
TELAS.cadastros = () => {
  if (!pode.admin()) return ''; const c = cad(); if (!recSab || !c.sabores.some(s => s.nome === recSab)) recSab = c.sabores[0]?.nome || ''; if (!recEd || recEd.s !== recSab) recEd = {s: recSab, l: JSON.parse(JSON.stringify(c.receitas[recSab] || []))};
  const bloco = (k, t, dica) => `<div class="card"><h3>${t}</h3>${dica ? `<p class="mute" style="margin:4px 0 8px">${dica}</p>` : ''}<div class="list" data-lista="${k}">${(c[k] || []).map(x => linhaCad(COLS_CAD[k], typeof x === 'string' ? {nome: x} : x)).join('')}</div><button type="button" class="g" data-act="addLinha" data-k="${k}" style="margin-top:8px">+ Adicionar</button></div>`;
  return `<h2>Receitas por sabor</h2><p class="mute">Quanto cada sabor gasta de cada insumo. "por 1000 L" usa a quantidade do tanque; "por caixa" e "por unidade" usam o CX total. As percas de cartonado, canudo e caixa entram sozinhas.</p>
  <div class="row"><label for="rSab" style="margin:0">Sabor</label><select id="rSab" data-act-change="recSabor" style="width:auto">${c.sabores.map(s => `<option${s.nome === recSab ? ' selected' : ''}>${esc(s.nome)}</option>`).join('')}</select></div>
  <div class="scroll" style="margin-top:10px"><table><thead><tr><th>Insumo</th><th>Quantidade</th><th>Base</th><th></th></tr></thead><tbody>${recEd.l.map((it, k) => `<tr><td><select data-rec="${k}" data-rf="insumo" aria-label="Insumo">${c.insumos.map(i => `<option value="${esc(i.id)}"${i.id === it.insumo ? ' selected' : ''}>${esc(i.nome)}</option>`).join('')}</select></td><td><input data-rec="${k}" data-rf="qtd" value="${esc(it.qtd)}" inputmode="decimal" aria-label="Quantidade" style="min-width:90px"></td><td><select data-rec="${k}" data-rf="base" aria-label="Base">${Object.entries(BASES).map(([b, t]) => `<option value="${b}"${b === it.base ? ' selected' : ''}>${t}</option>`).join('')}</select></td><td><button class="g sm" data-act="delRec" data-i="${k}" aria-label="Remover">✕</button></td></tr>`).join('') || '<tr><td colspan="4" class="mute">Sem insumos nesta receita.</td></tr>'}</tbody></table></div>
  <div class="row" style="margin-top:10px"><button class="g" data-act="addRec">+ Insumo na receita</button><button class="p" data-act="salvarRec">Salvar receita</button></div>
  <h2 style="margin-top:32px">Cadastros</h2>
  <div class="grid g2" style="margin-top:12px;align-items:start">${bloco('sabores', 'Sabores', 'Nome; unidades por caixa; ml por unidade; validade em dias')}${bloco('insumos', 'Insumos', 'Nome; unidade (kg, L, un); tipo; estoque inicial; estoque mínimo para alerta')}${bloco('marcas', 'Marcas')}${bloco('linhas', 'Linhas / máquinas')}${bloco('tanques', 'Tanques')}${bloco('motivos', 'Motivos de parada')}</div>
  <button class="p" data-act="salvarCad" style="margin-top:14px">Salvar cadastros</button>`;
};

/* ---------- usuários ---------- */
TELAS.usuarios = () => {
  if (!pode.admin()) return '';
  const us = all('usuarios').sort((a, b) => (a.nome || '').localeCompare(b.nome || ''));
  return `<h2>Usuários</h2><p class="mute">Crie a conta de cada funcionário. O app gera uma senha para você passar para ele.</p>
  <form class="card" data-form="novoUsuario" style="margin-top:12px"><h3>Nova conta</h3><div class="grid g2" style="margin-top:10px"><div><label for="uNome">Nome</label><input id="uNome" name="nome" required></div><div><label for="uEmail">E-mail</label><input id="uEmail" name="email" type="email" required></div><div><label for="uPapel">Função</label><select id="uPapel" name="papel">${Object.entries(PAPEIS).map(([k, v]) => `<option value="${k}"${k === 'conferente' ? ' selected' : ''}>${v}</option>`).join('')}</select></div></div><button class="p" style="margin-top:12px">Criar conta e gerar senha</button></form>
  <div class="scroll" style="margin-top:18px"><table class="stack"><thead><tr><th>Nome</th><th>E-mail</th><th>Função</th><th>Situação</th><th></th></tr></thead><tbody>${us.map(u => `<tr><td><b>${esc(u.nome)}</b></td><td>${esc(u.email)}</td><td><select data-papel="${esc(u.id)}" aria-label="Função de ${esc(u.nome)}"${u.id === me.id ? ' disabled' : ''}>${Object.entries(PAPEIS).map(([k, v]) => `<option value="${k}"${k === u.papel ? ' selected' : ''}>${v}</option>`).join('')}</select></td><td>${u.ativo ? 'Ativo' : '<span class="neg">Bloqueado</span>'}</td><td><div class="row">${u.id !== me.id ? `<button class="g sm" data-act="ativar" data-id="${esc(u.id)}">${u.ativo ? 'Bloquear' : 'Liberar'}</button>${B?.criarConta ? '' : `<button class="g sm" data-act="novaSenha" data-id="${esc(u.id)}">Nova senha</button>`}` : '<span class="mute">Você</span>'}</div></td></tr>`).join('')}</tbody></table></div>
  ${B?.criarConta ? '<p class="mute">Para trocar a senha de alguém, a própria pessoa troca em "Minha conta". Se ela esqueceu, bloqueie a conta antiga e crie outra.</p>' : ''}`;
};

TELAS.perfil = () => `<h2>Minha conta</h2><div class="grid g2" style="margin-top:14px;align-items:start">
  <div class="card"><h3>${esc(me.nome)}</h3><p class="mute">${esc(me.email)} · ${PAPEIS[me.papel]}</p><p>Conexão: <b>${esc(B?.nome || '')}</b><br>${pendentes() ? pendentes() + ' alteração(ões) esperando internet.' : 'Tudo enviado.'}${S.sync ? '<br><span class="mute">Última sincronização: ' + new Date(S.sync).toLocaleString('pt-BR') + '</span>' : ''}</p><div class="row"><button class="b" data-act="sincronizar">Sincronizar agora</button><button class="r" data-act="sair">Sair</button></div></div>
  <form class="card" data-form="trocarSenha"><h3>Trocar senha</h3><div class="grid" style="margin-top:10px">${B?.criarConta ? '' : '<div><label for="sAt">Senha atual</label><input id="sAt" name="atual" type="password" required autocomplete="current-password"></div>'}<div><label for="sNv">Nova senha</label><input id="sNv" name="nova" type="password" minlength="6" required autocomplete="new-password"></div></div><button class="p" style="margin-top:12px">Salvar nova senha</button></form>
  <div class="card"><h3>Instalar como aplicativo</h3>${instalado() ? '<p>✓ Você já está usando o app instalado.</p>' : `<p class="mute">Funciona no Android, iPhone e computador. Instalado, ele abre em tela cheia e funciona sem internet.</p>${botaoInstalar()}`}<p class="mute" style="margin-top:10px"><a href="instalar.html" target="_blank" rel="noopener">Guia de instalação para cada aparelho</a></p></div></div>`;

/* ---------------- planilhas ---------------- */
const cel = v => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const n2 = v => v === '' || v == null ? '' : String(v).replace('.', ',');
async function baixar(nome, linhas) {
  const txt = '﻿' + linhas.map(l => l.map(cel).join(';')).join('\r\n'), arq = nome.replace(/[^\w.-]+/g, '_') + '.csv';
  if (IN_CLAUDE) { try { const d = await claude.use('downloads'); if (d) { await d.save({filename: arq, data: txt}); return; } } catch (e) { if (e?.code === 'declined') return; } try { await navigator.clipboard.writeText(txt); toast('Planilha copiada. Cole no Excel.'); } catch { toast('Não foi possível baixar aqui.'); } return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], {type: 'text/csv'})); a.download = arq; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const linhaCSV = r => { const p = prod(r); return [...CAMPOS.map(([k, , t]) => t === 'date' ? dBR(r[k]) : t === 'dec' ? n2(r[k]) : r[k] ?? ''), fmt(p.un, 0).replace(/\./g, ''), n2(Math.round(p.litros * 100) / 100), paradaMin(r), STATUS[r.status] || r.status]; };
const cabCSV = () => [...CAMPOS.map(c => c[1]), 'Total unidades', 'Litros', 'Paradas (min)', 'Situação'];
function filtrados() { const f = filtro, q = f.q.trim().toLowerCase(); return visiveis().filter(r => r.status !== 'rascunho' && (!f.de || r.data >= f.de) && (!f.ate || r.data <= f.ate) && (!f.sabor || r.sabor === f.sabor) && (!f.status || r.status === f.status) && (!q || JSON.stringify(r).toLowerCase().includes(q))).reverse(); }

/* ---------------- foto ---------------- */
async function reduz(f) { const img = await createImageBitmap(f); const k = Math.min(1, 1600 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return await new Promise(r => c.toBlob(r, 'image/jpeg', .85)); }
async function lerFoto(file) {
  const msg = $('#fotoMsg'), btn = document.querySelector('[data-act=foto]');
  if (!online) { msg.textContent = 'A leitura da foto precisa de internet. Preencha à mão agora ou tente quando a internet voltar.'; return; }
  if (!B?.lerFoto) { msg.textContent = 'A leitura de foto ainda não foi ligada neste servidor (veja as instruções).'; return; }
  msg.textContent = 'Lendo a ficha…'; btn.disabled = true;
  try {
    const blob = await reduz(file); const pv = $('#fotoPrev'); pv.src = URL.createObjectURL(blob); pv.classList.remove('hide'); const c = cad();
    const prompt = `Você lê fichas manuscritas "PRODUÇÃO DIÁRIA" e cadernos de lote de uma fábrica de sucos (Frutazzy). A foto pode estar girada. Transcreva o que está escrito à mão. Responda SÓ com um objeto JSON com estas chaves (omita as que não aparecem): ${CAMPOS.map(c => c[0] + ' (' + c[1] + ')').join(', ')}. Datas no formato AAAA-MM-DD. Brix pode aparecer como "B=" e temperatura como "T=". Números com vírgula decimal. Marcas conhecidas: ${c.marcas.join(', ')}. Sabores conhecidos: ${c.sabores.map(s => s.nome).join(', ')}; use o nome conhecido mais parecido.`;
    const j = await B.lerFoto(blob, prompt); let n = 0; ED._ia = [];
    for (const [k] of CAMPOS) { const v = j?.[k]; if (v == null || v === '') continue; ED[k] = String(v); ED._ia.push(k); n++; }
    autoSalvar(); render(); const m2 = $('#fotoMsg'); if (m2) m2.textContent = n ? `Preenchi ${n} campos (em laranja). Confira cada um antes de enviar.` : 'Não consegui ler a ficha. Tente outra foto, com mais luz.';
  } catch (e) { const m2 = $('#fotoMsg'); if (m2) m2.textContent = 'Não deu para ler agora. Tente de novo em instantes.'; console.warn(e); }
  const b2 = document.querySelector('[data-act=foto]'); if (b2) b2.disabled = false;
}


/* ---------------- instalar como aplicativo ---------------- */
let promptInstalar = null;
const instalado = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const plataforma = () => { const ua = navigator.userAgent; if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios'; if (/Android/.test(ua)) return 'android'; return 'pc'; };
addEventListener('beforeinstallprompt', e => { e.preventDefault(); promptInstalar = e; refreshInstalar(); });
addEventListener('appinstalled', () => { promptInstalar = null; refreshInstalar(); toast('App instalado! Agora ele aparece junto com os outros aplicativos.'); });
const refreshInstalar = () => document.querySelectorAll('[data-instalar]').forEach(el => el.classList.toggle('hide', instalado() || IN_CLAUDE));
const botaoInstalar = (cls = 'b') => `<button type="button" class="${cls}" data-act="instalar" data-instalar${instalado() || IN_CLAUDE ? ' hidden' : ''}>📲 Instalar o app</button>`;
const GUIA = {
  android: ['Android (Chrome)', ['Abra o link no <b>Chrome</b>.', 'Toque nos <b>três pontinhos ⋮</b>, no canto de cima.', 'Toque em <b>"Instalar app"</b> (ou "Adicionar à tela inicial").', 'Confirme em <b>Instalar</b>. O ícone da Frutazzy aparece junto com os outros aplicativos.']],
  ios: ['iPhone e iPad (Safari)', ['Abra o link no <b>Safari</b>.', 'Toque no botão <b>Compartilhar</b> (quadrado com uma seta para cima), na barra de baixo.', 'Role a lista e toque em <b>"Adicionar à Tela de Início"</b>.', 'Toque em <b>Adicionar</b>, no canto de cima. O ícone aparece na tela inicial.']],
  pc: ['Computador (Chrome ou Edge)', ['Abra o link no <b>Google Chrome</b> ou no <b>Microsoft Edge</b>.', 'Na barra de endereço, clique no ícone de <b>instalar</b> (um monitor com uma seta), do lado direito.', 'Clique em <b>Instalar</b>.', 'Pronto: o app abre na própria janela e ganha um atalho na Área de Trabalho e no menu Iniciar.']]
};
const guiaHTML = k => `<h3>${GUIA[k][0]}</h3><ol style="padding-left:20px;margin:8px 0 0">${GUIA[k][1].map(x => `<li style="margin-bottom:6px">${x}</li>`).join('')}</ol>`;
/* ---------------- ações ---------------- */
let confT = 0, confK = '';
function confirmar(k, texto) { if (confK === k && Date.now() - confT < 5000) { confK = ''; return true; } confK = k; confT = Date.now(); toast(texto + ' Toque de novo para confirmar.'); return false; }
async function sair(bloqueado) { try { await B?.logout?.(); } catch {} S.sessao = null; me = null; persist(); ED = null; detId = null; location.hash = ''; render(); if (bloqueado) toast('Sua conta foi bloqueada pelo administrador.'); }
const A = {
  sincronizar: () => { if (!online) return toast('Sem internet agora. Vai enviar sozinho quando voltar.'); sync().then(() => toast(pendentes() ? 'Algumas alterações ainda não foram enviadas.' : 'Tudo enviado ✓')); },
  sair: () => { if (B !== BackLocal && pendentes() && !confirmar('sair', 'Há alterações que ainda não foram enviadas. Se sair agora elas continuam salvas neste aparelho.')) return; sair(); },
  periodo: el => { filtro.periodo = el.dataset.p; render(); },
  limparFiltro: () => { Object.assign(filtro, {q: '', de: '', ate: '', sabor: '', status: ''}); render(); },
  esqueci: async () => { const email = (document.getElementById('lEmail')?.value || '').trim(); if (!email) return toast('Digite o seu e-mail no campo acima e toque de novo.'); if (!online) return toast('Precisa de internet para isso.'); try { await B.esqueci(email); } catch (e) { if (!/user-not-found|invalid/.test(e.code || '')) return toast('Não foi possível enviar: ' + (e.code || e.message)); } toast('Se este e-mail tiver conta, chegou um link para criar uma senha nova. Veja também o spam.'); },
  abrirRel: el => { const r = get('relatorios', el.dataset.id); if (!r) return; if (r._dono === me.id && ['rascunho', 'devolvido'].includes(r.status)) abrirEditor(r.id); else { detId = r.id; render(); scrollTo(0, 0); } },
  voltarDet: () => { detId = null; render(); },
  editarDet: () => abrirEditor(detId),
  imprimir: () => { try { print(); } catch { toast('Não foi possível imprimir aqui.'); } },
  csvUm: () => { const r = get('relatorios', detId); baixar(`relatorio_${r.data}_${r.sabor}`, [cabCSV(), linhaCSV(r)]); },
  csvRel: () => baixar('relatorios_producao_' + hoje(), [cabCSV(), ...filtrados().map(linhaCSV)]),
  csvCons: () => { const L = [['Data', 'Sabor', 'Lote', 'Insumo', 'Quantidade', 'Unidade', 'Situação']]; filtrados().forEach(r => consumo(r).forEach(x => L.push([dBR(r.data), r.sabor, r.lote, x.nome, n2(Math.round(x.qtd * 1000) / 1000), x.un, STATUS[r.status]]))); baixar('consumo_insumos_' + hoje(), L); },
  csvMov: () => { const c = cad(); baixar('movimentacoes_estoque_' + hoje(), [['Data', 'Insumo', 'Unidade', 'Quantidade', 'Origem'], ...all('movimentos').sort((a, b) => (a.data || '').localeCompare(b.data || '')).map(m => { const i = c.insumos.find(x => x.id === m.insumo) || {}; return [dBR(m.data), i.nome || m.insumo, i.un || '', n2(Math.round(m.qtd * 1000) / 1000), m.origem]; })]); },
  aprovar: () => { const r = get('relatorios', detId); put('relatorios', r.id, {...r, status: 'aprovado', aprovadoPor: me.nome, aprovadoEm: Date.now()}); toast('Relatório aprovado'); },
  devolver: () => modal(`<form data-form="devolver"><h3>Devolver para correção</h3><p class="mute">O conferente vai ver o motivo e poderá corrigir.</p><label for="mDev">O que precisa corrigir?</label><textarea id="mDev" name="motivo" required></textarea><div class="row" style="margin-top:12px"><button class="r">Devolver</button><button type="button" class="g" data-act="fecharModal">Cancelar</button></div></form>`),
  baixa: () => { const r = get('relatorios', detId); if (!confirmar('baixa' + r.id, 'Descontar do estoque o consumo deste relatório?')) return; consumo(r).forEach(x => put('movimentos', 'b_' + r.id + '_' + x.id, {insumo: x.id, qtd: -x.qtd, data: r.data, origem: `Relatório ${r.sabor} ${dBR(r.data)}${r.lote ? ' lote ' + r.lote : ''}`, rel: r.id, em: Date.now()}, true)); put('relatorios', r.id, {...r, status: 'baixado', baixaEm: Date.now(), baixaPor: me.nome}); toast('Baixa feita no estoque'); },
  estorno: () => { const r = get('relatorios', detId); if (!confirmar('est' + r.id, 'Desfazer a baixa deste relatório?')) return; all('movimentos').filter(m => m.rel === r.id).forEach(m => del('movimentos', m.id)); put('relatorios', r.id, {...r, status: 'aprovado'}); toast('Baixa desfeita'); },
  apagarRel: () => { const r = get('relatorios', detId); if (!confirmar('del' + r.id, 'Apagar este relatório?')) return; del('relatorios', r.id); detId = null; render(); toast('Relatório apagado'); },
  apagarMov: el => { if (!confirmar('dm' + el.dataset.id, 'Apagar esta movimentação?')) return; del('movimentos', el.dataset.id); toast('Movimentação apagada'); },
  fecharEditor: () => { if (ED) { clearTimeout(autoT); put('relatorios', edId, limpaED(), true); } ED = null; edId = null; render(); },
  salvarRasc: () => salvarED(),
  foto: () => $('#foto').click(),
  addParada: () => { ED.paradas = [...(ED.paradas || []), {motivo: '', min: ''}]; render(); },
  delParada: el => { ED.paradas.splice(+el.dataset.i, 1); autoSalvar(); render(); },
  addLinha: el => { const k = el.dataset.k; document.querySelector(`[data-lista=${k}]`).insertAdjacentHTML('beforeend', linhaCad(COLS_CAD[k], k === 'insumos' ? {tipo: 'ingrediente'} : {})); document.querySelector(`[data-lista=${k}]`).lastElementChild.querySelector('input').focus(); },
  delLinha: el => el.parentElement.remove(),
  addRec: () => { recEd.l.push({insumo: cad().insumos[0]?.id || '', qtd: '', base: 'L'}); render(); },
  delRec: el => { recEd.l.splice(+el.dataset.i, 1); render(); },
  salvarRec: () => { const c = cad(); put('cadastro', 'geral', {...c, receitas: {...c.receitas, [recEd.s]: recEd.l.filter(x => x.insumo && x.qtd !== '')}}); recEd = null; toast('Receita salva'); },
  salvarCad: () => {
    const ler = k => [...document.querySelectorAll(`[data-lista=${k}] > .row`)].map(r => { const o = {}; r.querySelectorAll('[data-c]').forEach(i => o[i.dataset.c] = i.value.trim()); return o; }).filter(o => o.nome);
    const c = cad(), ins = ler('insumos').map(x => ({...x, id: c.insumos.find(i => i.nome === x.nome)?.id || x.nome.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || uid()}));
    put('cadastro', 'geral', {...c, sabores: ler('sabores'), insumos: ins, marcas: ler('marcas').map(x => x.nome), linhas: ler('linhas').map(x => x.nome), tanques: ler('tanques').map(x => x.nome), motivos: ler('motivos').map(x => x.nome)}); toast('Cadastros salvos');
  },
  ativar: el => { const u = get('usuarios', el.dataset.id); put('usuarios', u.id, {...u, ativo: !u.ativo}); toast(u.ativo ? 'Conta bloqueada' : 'Conta liberada'); },
  novaSenha: async el => { const u = get('usuarios', el.dataset.id); if (!confirmar('ns' + u.id, `Gerar uma senha nova para ${u.nome}?`)) return; const senha = gerarSenha(), sal = uid(); put('usuarios', u.id, {...u, sal, hash: await hash(senha, sal)}); mostrarSenha(u, senha); },
  fecharModal: () => modal(''),
  fecharFora: (el, e) => { if (e.target === el) modal(''); },
  instalar: async () => {
    if (promptInstalar) { promptInstalar.prompt(); try { await promptInstalar.userChoice; } catch {} promptInstalar = null; return; }
    const k = plataforma(), outroNav = k === 'ios' && /CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);
    modal(`${guiaHTML(k)}${outroNav ? '<p class="banner" style="margin-top:12px">No iPhone, a instalação é mais fácil pelo <b>Safari</b>. Copie o link e abra no Safari.</p>' : ''}<p class="mute">Depois de instalado, o app abre em tela cheia e funciona mesmo sem internet.</p><div class="row" style="margin-top:12px"><a href="instalar.html" target="_blank" rel="noopener" class="mute">Ver o guia para todos os aparelhos</a></div><div class="row" style="margin-top:12px"><button class="p" data-act="fecharModal">Entendi</button></div>`);
  },
  copiar: async el => { try { await navigator.clipboard.writeText(el.dataset.t); toast('Copiado'); } catch { toast('Copie manualmente: ' + el.dataset.t); } },
};
const mostrarSenha = (u, senha) => modal(`<h3>Conta de ${esc(u.nome)}</h3><p>Passe estes dados para o funcionário. A senha só aparece agora.</p><p class="mute" style="margin:0">E-mail</p><p style="margin:2px 0 10px"><b>${esc(u.email)}</b></p><p class="mute" style="margin:0">Senha</p><div class="pw">${esc(senha)}</div><div class="row" style="margin-top:14px"><button class="b" data-act="copiar" data-t="${esc('E-mail: ' + u.email + '\nSenha: ' + senha)}">Copiar</button><button class="g" data-act="fecharModal">Pronto</button></div>`);

const F = {
  async entrar(fd) {
    const email = fd.email.trim().toLowerCase(), senha = fd.senha;
    if (B?.login) { if (!online) { return toast('Para o primeiro acesso neste aparelho precisa de internet.'); } try { const id = await B.login(email, senha); await esperarPerfil(id); const u = get('usuarios', id); if (!u) return toast('Conta sem cadastro no app. Fale com o administrador.'); if (!u.ativo) { await B.logout(); return toast('Esta conta está bloqueada.'); } entrarComo(u); } catch (e) { toast('E-mail ou senha incorretos.'); } return; }
    const u = all('usuarios').find(x => (x.email || '').toLowerCase() === email); if (!u || u.hash !== await hash(senha, u.sal)) return toast('E-mail ou senha incorretos.'); if (!u.ativo) return toast('Esta conta está bloqueada. Fale com o administrador.'); entrarComo(u);
  },
  async primeiroAdmin(fd) {
    const email = fd.email.trim().toLowerCase(); let id;
    if (B?.criarConta) { try { id = await B.criarConta(email, fd.senha); await B.login(email, fd.senha); } catch (e) { return toast('Não foi possível criar: ' + (e.code || e.message)); } }
    else id = uid();
    const sal = uid(), u = {nome: fd.nome.trim(), email, papel: 'admin', ativo: true, criado: Date.now(), ...(B?.criarConta ? {} : {sal, hash: await hash(fd.senha, sal)})};
    me = {id, ...u}; put('usuarios', id, u, true); if (B?.marcarAdmin) { try { await B.push('usuarios', id, {...u, _u: Date.now(), _by: id}); await B.marcarAdmin(); await B.start(); } catch (e) { console.warn(e); } } entrarComo({id, ...u}); toast('Administrador criado. Comece pelos Cadastros.');
  },
  novoRel(fd) { const id = fd.data + '_' + uid(), s = cad().sabores.find(x => x.nome === fd.sabor) || {}; const r = {data: fd.data, sabor: fd.sabor, marca: fd.marca || '', status: 'rascunho', criado: Date.now(), _dono: me.id, conf: me.nome, unCx: s.unPorCx || '', validade: s.validadeDias ? addDias(fd.data, numD(s.validadeDias)) : ''}; put('relatorios', id, r, true); abrirEditor(id); },
  editor() { const falta = !numD(ED.cx) ? 'o CX total' : !ED.lote ? 'o lote' : ''; if (falta) return toast('Preencha ' + falta + ' antes de enviar.'); salvarED('enviado'); },
  entrada(fd) { const q = numD(fd.qtd); if (!q) return toast('Digite a quantidade.'); put('movimentos', 'm_' + uid(), {insumo: fd.insumo, qtd: q, data: hoje(), origem: 'Entrada: ' + (fd.obs || 'compra'), em: Date.now(), por: me.nome}); toast('Entrada lançada'); },
  ajuste(fd) { const contado = numD(fd.qtd), dif = contado - saldo(fd.insumo); if (!dif) return toast('O saldo já está igual à contagem.'); put('movimentos', 'm_' + uid(), {insumo: fd.insumo, qtd: dif, data: hoje(), origem: 'Ajuste de inventário (contado ' + fmt(contado) + ')', em: Date.now(), por: me.nome}); toast('Saldo ajustado'); },
  async novoUsuario(fd) {
    const email = fd.email.trim().toLowerCase(); if (all('usuarios').some(u => u.email === email)) return toast('Já existe uma conta com este e-mail.');
    const senha = gerarSenha(); let id; const base = {nome: fd.nome.trim(), email, papel: fd.papel, ativo: true, criado: Date.now(), criadoPor: me.nome};
    if (B?.criarConta) { if (!online) return toast('Para criar conta precisa de internet.'); try { id = await B.criarConta(email, senha); } catch (e) { return toast('Não foi possível criar: ' + (e.code || e.message)); } put('usuarios', id, base); }
    else { id = uid(); const sal = uid(); put('usuarios', id, {...base, sal, hash: await hash(senha, sal)}); }
    mostrarSenha({id, ...base}, senha);
  },
  async trocarSenha(fd) {
    if (B?.trocarSenha) { try { await B.trocarSenha(fd.nova); toast('Senha alterada'); } catch (e) { toast(/recent/.test(e.code || '') ? 'Por segurança, saia e entre de novo antes de trocar a senha.' : 'Não foi possível: ' + (e.code || e.message)); } return; }
    const u = get('usuarios', me.id); if (u.hash !== await hash(fd.atual, u.sal)) return toast('A senha atual está errada.'); const sal = uid(); put('usuarios', u.id, {...u, sal, hash: await hash(fd.nova, sal)}); toast('Senha alterada');
  },
  devolver(fd) { const r = get('relatorios', detId); put('relatorios', r.id, {...r, status: 'devolvido', motivoDev: fd.motivo, devolvidoPor: me.nome}, true); modal(''); toast('Devolvido ao conferente'); render(); },
};
async function esperarPerfil(id) { for (let i = 0; i < 40 && !get('usuarios', id); i++) await new Promise(r => setTimeout(r, 150)); }
function entrarComo(u) { me = {...u}; S.sessao = u.id; persist(); lerHash(); render(); }

document.addEventListener('click', e => { const el = e.target.closest('[data-act]'); if (!el) return; const f = A[el.dataset.act]; if (f) { if (el.tagName === 'A') e.preventDefault(); f(el, e); } });
document.addEventListener('submit', e => { const fm = e.target.closest('[data-form]'); if (!fm) return; e.preventDefault(); const fd = Object.fromEntries(new FormData(fm)); const btn = fm.querySelector('button:not([type=button])'); if (btn) btn.disabled = true; Promise.resolve(F[fm.dataset.form]?.(fd)).finally(() => { if (btn && btn.isConnected) btn.disabled = false; }); });
document.addEventListener('input', e => {
  const t = e.target;
  if (ED && t.closest('[data-form=editor]')) {
    if (t.name) { ED[t.name] = t.value; if (ED._ia) ED._ia = ED._ia.filter(k => k !== t.name); t.classList.remove('ia');
      if (t.name === 'sabor' || t.name === 'data') { const s = cad().sabores.find(x => x.nome === ED.sabor); if (s?.unPorCx && t.name === 'sabor') { ED.unCx = s.unPorCx; const u = $('#f_unCx'); if (u) u.value = s.unPorCx; } if (s?.validadeDias && ED.data) { ED.validade = addDias(ED.data, numD(s.validadeDias)); const v = $('#f_validade'); if (v) v.value = ED.validade; } }
      const cp = $('#calcProd'); if (cp) { const p = prod(ED); cp.innerHTML = `Total: <b>${fmt(p.un, 0)}</b> unidades · <b>${fmt(p.litros, 0)}</b> litros`; } }
    if (t.dataset.par != null) ED.paradas[+t.dataset.par][t.dataset.pf] = t.value;
    autoSalvar(); return;
  }
  if (t.dataset.f) { filtro[t.dataset.f] = t.value; if (t.tagName === 'SELECT' || t.type === 'date') render(); else { clearTimeout(t._t); t._t = setTimeout(() => { const pos = t.selectionStart; render(); const n = document.querySelector(`[data-f=${t.dataset.f}]`); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch {} } }, 350); } return; }
  if (t.dataset.rec != null) { recEd.l[+t.dataset.rec][t.dataset.rf] = t.value; return; }
  if (t.dataset.papel) { const u = get('usuarios', t.dataset.papel); put('usuarios', u.id, {...u, papel: t.value}, true); toast('Função alterada'); return; }
  if (t.dataset.actChange === 'recSabor') { recSab = t.value; recEd = null; render(); }
});
document.addEventListener('change', e => { if (e.target.id === 'foto' && e.target.files[0]) { const f = e.target.files[0]; e.target.value = ''; lerFoto(f); } });
addEventListener('keydown', e => { if (e.key === 'Escape' && $('#modal').innerHTML) modal(''); });

/* ---------------- início ---------------- */
(async () => {
  try {
    if (CFG.firebase && CFG.firebase.apiKey) B = await BackFirebase(CFG.firebase);
    else { for (let i = 0; i < 15 && !(window.claude && window.claude.use); i++) await new Promise(r => setTimeout(r, 100)); IN_CLAUDE = !!(window.claude && window.claude.use); }
    if (B) {} else if (IN_CLAUDE) { const db = await claude.use('db').catch(() => null); B = db ? BackClaude(db) : BackLocal; }
    else B = BackLocal;
  } catch (e) { console.warn('servidor', e); B = BackLocal; toast('Sem conexão com o servidor. Trabalhando só neste aparelho.'); }
  if (B.auth) { const cu = B.auth.currentUser; if (cu) S.sessao = cu.uid; else S.sessao = null; }
  if (S.sessao) { const u = get('usuarios', S.sessao); if (u && u.ativo) { me = {...u}; lerHash(); } }
  render(); await B.start(); if (S.sessao && !me) { const u = get('usuarios', S.sessao); if (u && u.ativo) { me = {...u}; lerHash(); } } render(); sync();
  if ('serviceWorker' in navigator && !IN_CLAUDE && (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname))) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
window.__fz = {S, A, F, get: () => ({me, B: B?.nome, ED, detId, rota})};
}
