// ==========================================================================
// OLHAR — Portal do paciente (links pessoais enviados pelo WhatsApp)
//
// POST /api/paciente
//
// Ações da CLÍNICA (exigem X-Clinic-Key, a mesma do Portal das Óticas):
//   config  { chavePublica?, disponibilidade?, clinica? }   -> publica configurações
//   criar   { tipo, ref, publico, expiraEm }                -> devolve { id, token }
//   estado  { ids: [...] }                                  -> situação de cada link
//   revogar { id }                                          -> cancela o link
//   puxar   {}                                              -> respostas novas
//   ack     { itens: [{ id, respondidoEm }] }               -> marca como recebidas
//   liberar { id }                                          -> solta o horário reservado
//
// Ações do PACIENTE (só com o token do link, sem chave):
//   ver       { token }
//   responder { token, resposta }
//
// Regras que valem para todos os tipos:
// - o servidor guarda só o hash do token; quem tem o banco não tem os links;
// - "publico" é o que a clínica escolheu mostrar (primeiro nome, data, hora,
//   tipo de atendimento, valores). Nunca há dado clínico ali;
// - pré-anamnese e aceite de proposta chegam CIFRADOS no navegador do paciente
//   com a chave pública da clínica (RSA-OAEP + AES-GCM). A chave privada fica no
//   banco cifrado da clínica. O servidor não consegue ler o conteúdo;
// - um link nunca altera cadastro: a clínica revisa tudo antes de aplicar.
//
// Tabelas criadas sozinhas. Bindings: env.DB e env.CLINIC_KEY.
// ==========================================================================

const TIPOS = new Set(['confirmacao', 'anamnese', 'proposta', 'agendamento']);
const MAX_PUBLICO = 16_000;
const MAX_RESPOSTA = 300_000;
const LIMITE_JANELA = 600_000;   // 10 minutos
const LIMITE_REQ = 120;          // pedidos por IP por janela (ações do paciente)

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  });
}
const fail = (message, status = 400) => json({ error: message }, status);

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function clinicProblem(request, env) {
  const provided = request.headers.get('X-Clinic-Key');
  if (!env.CLINIC_KEY) return 'CLINIC_KEY não configurada no Cloudflare';
  if (!provided) return 'Chave da clínica ausente';
  if (!constantTimeEqual(provided, env.CLINIC_KEY)) return 'Chave da clínica inválida';
  return '';
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function novoToken() {
  const a = crypto.getRandomValues(new Uint8Array(32));
  let s = ''; for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function ensureTables(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pp_config (k TEXT PRIMARY KEY, v TEXT NOT NULL, atualizadoEm INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pp_links (
      id TEXT PRIMARY KEY, tipo TEXT NOT NULL, ref TEXT, publico TEXT NOT NULL,
      criadoEm INTEGER NOT NULL, expiraEm INTEGER NOT NULL, revogadoEm INTEGER,
      abertoEm INTEGER, aberturas INTEGER NOT NULL DEFAULT 0,
      resposta TEXT, respondidoEm INTEGER, ackEm INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pp_reservas (bloco TEXT PRIMARY KEY, linkId TEXT NOT NULL, criadoEm INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pp_limite (ip TEXT NOT NULL, janela INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (ip, janela))`),
  ]);
}
async function getConfig(env, k) {
  const r = await env.DB.prepare(`SELECT v FROM pp_config WHERE k = ?`).bind(k).first();
  if (!r) return null;
  try { return JSON.parse(r.v); } catch (e) { return null; }
}
async function limitar(env, ip) {
  const janela = Math.floor(Date.now() / LIMITE_JANELA);
  const r = await env.DB.prepare(
    `INSERT INTO pp_limite (ip, janela, n) VALUES (?, ?, 1)
     ON CONFLICT(ip, janela) DO UPDATE SET n = n + 1 RETURNING n`
  ).bind(ip || '?', janela).first();
  if (Math.random() < 0.02) await env.DB.prepare(`DELETE FROM pp_limite WHERE janela < ?`).bind(janela - 6).run();
  return r && r.n > LIMITE_REQ;
}

/* ---------- horários: blocos de "passo" minutos ---------- */
function minutos(hhmm) { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); }
function hhmm(m) { return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
function blocosDe(data, hora, dur, passo) {
  const n = Math.max(1, Math.ceil(dur / passo)), ini = minutos(hora), out = [];
  for (let i = 0; i < n; i++) out.push(data + '|' + hhmm(ini + i * passo));
  return out;
}
async function reservados(env, exceto) {
  const { results } = await env.DB.prepare(`SELECT bloco, linkId FROM pp_reservas`).all();
  const s = new Set();
  results.forEach(r => { if (r.linkId !== exceto) s.add(r.bloco); });
  return s;
}
function horarioLivre(disp, ocupados, data, hora, dur) {
  if (!disp || !disp.dias || !Array.isArray(disp.dias[data])) return false;
  const livres = new Set(disp.dias[data]);
  const passo = disp.passo || 30;
  return blocosDe(data, hora, dur, passo).every(b => livres.has(b.split('|')[1]) && !ocupados.has(b));
}
async function reservar(env, linkId, data, hora, dur, passo) {
  await env.DB.prepare(`DELETE FROM pp_reservas WHERE linkId = ?`).bind(linkId).run();
  const blocos = blocosDe(data, hora, dur, passo);
  const r = await env.DB.prepare(
    `INSERT OR IGNORE INTO pp_reservas (bloco, linkId, criadoEm) SELECT value, ?, ? FROM json_each(?)`
  ).bind(linkId, Date.now(), JSON.stringify(blocos)).run();
  if (!r.meta || r.meta.changes !== blocos.length) {   // alguém pegou um bloco no meio do caminho
    await env.DB.prepare(`DELETE FROM pp_reservas WHERE linkId = ?`).bind(linkId).run();
    return false;
  }
  return true;
}

/* ---------- ações da clínica ---------- */
async function cConfig(env, b) {
  const agora = Date.now(), st = [];
  for (const k of ['chavePublica', 'disponibilidade', 'clinica']) {
    if (b[k] === undefined) continue;
    const v = JSON.stringify(b[k]);
    if (v.length > 200_000) return fail('Configuração grande demais: ' + k, 413);
    st.push(env.DB.prepare(`INSERT INTO pp_config (k, v, atualizadoEm) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, atualizadoEm = excluded.atualizadoEm`).bind(k, v, agora));
  }
  if (st.length) await env.DB.batch(st);
  return json({ ok: true, atualizadoEm: agora });
}
async function cCriar(env, b) {
  const tipo = String(b.tipo || '');
  if (!TIPOS.has(tipo)) return fail('Tipo de link inválido');
  const publico = JSON.stringify(b.publico || {});
  if (publico.length > MAX_PUBLICO) return fail('Conteúdo do link grande demais', 413);
  const expiraEm = Number(b.expiraEm) || (Date.now() + 14 * 86400000);
  if (expiraEm < Date.now() || expiraEm > Date.now() + 120 * 86400000) return fail('Validade fora do limite (até 120 dias)');
  const token = novoToken(), id = await sha256Hex(token);
  await env.DB.prepare(`INSERT INTO pp_links (id, tipo, ref, publico, criadoEm, expiraEm) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(id, tipo, String(b.ref || '').slice(0, 80) || null, publico, Date.now(), expiraEm).run();
  return json({ ok: true, id, token });
}
async function cEstado(env, b) {
  const ids = Array.isArray(b.ids) ? b.ids.map(String).filter(x => /^[0-9a-f]{64}$/.test(x)).slice(0, 1000) : [];
  if (!ids.length) return json({ ok: true, links: [] });
  const { results } = await env.DB.prepare(
    `SELECT id, tipo, criadoEm, expiraEm, revogadoEm, abertoEm, aberturas, respondidoEm FROM pp_links WHERE id IN (SELECT value FROM json_each(?))`
  ).bind(JSON.stringify(ids)).all();
  return json({ ok: true, links: results });
}
async function cRevogar(env, b) {
  const id = String(b.id || '');
  await env.DB.batch([
    env.DB.prepare(`UPDATE pp_links SET revogadoEm = ? WHERE id = ? AND revogadoEm IS NULL`).bind(Date.now(), id),
    env.DB.prepare(`DELETE FROM pp_reservas WHERE linkId = ?`).bind(id),
  ]);
  return json({ ok: true });
}
async function cPuxar(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, tipo, ref, resposta, respondidoEm FROM pp_links
     WHERE resposta IS NOT NULL AND (ackEm IS NULL OR respondidoEm > ackEm) ORDER BY respondidoEm LIMIT 100`
  ).all();
  return json({ ok: true, respostas: results.map(r => ({ ...r, resposta: JSON.parse(r.resposta) })) });
}
async function cAck(env, b) {
  const itens = Array.isArray(b.itens) ? b.itens.slice(0, 200) : [];
  if (!itens.length) return json({ ok: true });
  await env.DB.prepare(
    `UPDATE pp_links SET ackEm = (SELECT json_extract(value,'$.respondidoEm') FROM json_each(?1) WHERE json_extract(value,'$.id') = pp_links.id)
     WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?1))`
  ).bind(JSON.stringify(itens.map(x => ({ id: String(x.id), respondidoEm: Number(x.respondidoEm) || Date.now() })))).run();
  return json({ ok: true });
}
async function cLiberar(env, b) {
  await env.DB.prepare(`DELETE FROM pp_reservas WHERE linkId = ?`).bind(String(b.id || '')).run();
  return json({ ok: true });
}

/* ---------- ações do paciente ---------- */
async function linkDoToken(env, token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return { erro: fail('Link inválido', 404) };
  const id = await sha256Hex(token);
  const l = await env.DB.prepare(`SELECT * FROM pp_links WHERE id = ?`).bind(id).first();
  if (!l || l.revogadoEm) return { erro: fail('Este link não existe ou foi cancelado pela clínica.', 404) };
  if (l.expiraEm < Date.now()) return { erro: fail('Este link expirou. Peça um novo à clínica.', 410) };
  return { l };
}
function dispSemOcupados(disp, ocupados) {
  if (!disp || !disp.dias) return null;
  const dias = {};
  Object.keys(disp.dias).forEach(d => { dias[d] = disp.dias[d].filter(h => !ocupados.has(d + '|' + h)); });
  return { passo: disp.passo || 30, dias, atualizadoEm: disp.atualizadoEm };
}
async function pVer(env, b) {
  const { l, erro } = await linkDoToken(env, b.token);
  if (erro) return erro;
  await env.DB.prepare(`UPDATE pp_links SET abertoEm = COALESCE(abertoEm, ?), aberturas = aberturas + 1 WHERE id = ?`).bind(Date.now(), l.id).run();
  const out = { ok: true, tipo: l.tipo, publico: JSON.parse(l.publico), expiraEm: l.expiraEm, respondido: !!l.resposta, respondidoEm: l.respondidoEm || null };
  out.clinica = await getConfig(env, 'clinica');
  if (l.tipo === 'confirmacao' && l.resposta) { const r = JSON.parse(l.resposta); out.respostaAnterior = { acao: r.acao, data: r.data, hora: r.hora }; }
  if (l.tipo === 'proposta' && l.resposta) { const r = JSON.parse(l.resposta); out.respostaAnterior = { aceite: !!r.aceite }; }
  if (l.tipo === 'agendamento' && l.resposta) { const r = JSON.parse(l.resposta); out.respostaAnterior = { tipo: r.tipo, data: r.data, hora: r.hora }; }
  if (l.tipo === 'confirmacao' || l.tipo === 'agendamento') out.disponibilidade = dispSemOcupados(await getConfig(env, 'disponibilidade'), await reservados(env, l.id));
  if (l.tipo === 'anamnese' || l.tipo === 'proposta') out.chavePublica = await getConfig(env, 'chavePublica');
  return json(out);
}
function cifradoValido(c) {
  return c && typeof c === 'object' && typeof c.k === 'string' && typeof c.iv === 'string' && typeof c.ct === 'string' && c.k.length < 2000 && c.iv.length < 40;
}
async function pResponder(env, b) {
  const { l, erro } = await linkDoToken(env, b.token);
  if (erro) return erro;
  const r = b.resposta;
  if (!r || typeof r !== 'object') return fail('Resposta vazia');
  const texto = JSON.stringify(r);
  if (texto.length > MAX_RESPOSTA) return fail('Resposta grande demais', 413);
  const pub = JSON.parse(l.publico);
  let guardar;
  if (l.tipo === 'confirmacao') {
    if (r.acao === 'confirmar') { guardar = { acao: 'confirmar' }; await env.DB.prepare(`DELETE FROM pp_reservas WHERE linkId = ?`).bind(l.id).run(); }
    else if (r.acao === 'remarcar') {
      const data = String(r.data || ''), hora = String(r.hora || ''), dur = Number(pub.dur) || 30;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !/^\d{2}:\d{2}$/.test(hora)) return fail('Escolha um horário');
      const disp = await getConfig(env, 'disponibilidade');
      if (!horarioLivre(disp, await reservados(env, l.id), data, hora, dur)) return fail('Este horário acabou de ser ocupado. Escolha outro.', 409);
      if (!(await reservar(env, l.id, data, hora, dur, disp.passo || 30))) return fail('Este horário acabou de ser ocupado. Escolha outro.', 409);
      guardar = { acao: 'remarcar', data, hora, obs: String(r.obs || '').slice(0, 300) };
    } else if (r.acao === 'falar') { guardar = { acao: 'falar', obs: String(r.obs || '').slice(0, 300) }; }
    else return fail('Ação inválida');
  } else if (l.tipo === 'agendamento') {
    if (l.resposta) return fail('Este link já foi usado para agendar. Fale com a clínica para mudar.', 409);
    const tipo = String(r.tipo || ''), t = (pub.tipos || []).find(x => x.tipo === tipo);
    if (!t) return fail('Tipo de atendimento indisponível');
    const data = String(r.data || ''), hora = String(r.hora || '');
    const disp = await getConfig(env, 'disponibilidade');
    if (!horarioLivre(disp, await reservados(env, l.id), data, hora, Number(t.dur) || 30)) return fail('Este horário acabou de ser ocupado. Escolha outro.', 409);
    if (!(await reservar(env, l.id, data, hora, Number(t.dur) || 30, disp.passo || 30))) return fail('Este horário acabou de ser ocupado. Escolha outro.', 409);
    guardar = { tipo, data, hora, dur: Number(t.dur) || 30 };
  } else if (l.tipo === 'anamnese') {
    if (l.resposta) return fail('Este questionário já foi enviado. Obrigado!', 409);
    if (!cifradoValido(r.cifrado) || r.consentimento !== true) return fail('Questionário incompleto');
    guardar = { cifrado: r.cifrado, consentimento: true };
  } else if (l.tipo === 'proposta') {
    if (l.resposta) return fail('Esta proposta já foi respondida.', 409);
    if (r.aceite === true) { if (!cifradoValido(r.cifrado)) return fail('Aceite incompleto'); guardar = { aceite: true, cifrado: r.cifrado }; }
    else if (r.aceite === false) guardar = { aceite: false, obs: String(r.obs || '').slice(0, 300) };
    else return fail('Resposta inválida');
  }
  const agora = Date.now();
  await env.DB.prepare(`UPDATE pp_links SET resposta = ?, respondidoEm = ? WHERE id = ?`).bind(JSON.stringify(guardar), agora, l.id).run();
  return json({ ok: true, respondidoEm: agora });
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return fail('Banco D1 (binding DB) não configurado no Cloudflare', 500);
  let body;
  try { body = await request.json(); } catch (e) { return fail('Corpo inválido (esperado JSON)'); }
  const acao = String(body.action || '');
  try {
    await ensureTables(env);
    if (acao === 'ver' || acao === 'responder') {
      if (await limitar(env, request.headers.get('CF-Connecting-IP') || '')) return fail('Muitas tentativas. Espere alguns minutos.', 429);
      return acao === 'ver' ? await pVer(env, body) : await pResponder(env, body);
    }
    const problem = clinicProblem(request, env);
    if (problem) return fail(problem, 401);
    switch (acao) {
      case 'config': return await cConfig(env, body);
      case 'criar': return await cCriar(env, body);
      case 'estado': return await cEstado(env, body);
      case 'revogar': return await cRevogar(env, body);
      case 'puxar': return await cPuxar(env);
      case 'ack': return await cAck(env, body);
      case 'liberar': return await cLiberar(env, body);
    }
    return fail('Ação desconhecida', 400);
  } catch (e) {
    return fail('Erro no servidor do portal: ' + (e && e.message ? e.message : e), 500);
  }
}
export async function onRequest(context) {
  if (context.request.method === 'POST') return onRequestPost(context);
  return fail('Este endpoint aceita apenas POST', 405);
}
