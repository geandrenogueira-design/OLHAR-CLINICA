// ==========================================================================
// OLHAR — Log de acessos (quem fez o quê, quando, em qual aparelho)
//
// POST /api/acessos   (autenticado por X-Clinic-Key, a mesma chave do Portal)
//
//   put   { eventos: [...] }                       -> grava (idempotente pelo id)
//   list  { de, ate, usuarioId?, pacienteId?, acao?, limite?, pular? }
//
// Só ACRESCENTA. Não existe ação de apagar ou editar: o registro serve para
// responder "quem abriu o prontuário de fulano" mesmo que alguém mexa no
// aparelho. Nome de paciente e conteúdo clínico NÃO entram aqui — só o id
// interno do paciente, que só faz sentido junto do banco cifrado da clínica.
//
// As tabelas são criadas sozinhas na primeira chamada (IF NOT EXISTS).
// Bindings (os mesmos do Portal e do Backup): env.DB e env.CLINIC_KEY.
// ==========================================================================

const MAX_EVENTOS = 200;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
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

function checkClinicKey(request, env) {
  const provided = request.headers.get('X-Clinic-Key');
  if (!env.CLINIC_KEY) return 'CLINIC_KEY não configurada no Cloudflare';
  if (!env.DB) return 'Banco D1 (binding DB) não configurado no Cloudflare';
  if (!provided) return 'Chave da clínica ausente';
  if (!constantTimeEqual(provided, env.CLINIC_KEY)) return 'Chave da clínica inválida';
  return '';
}

async function ensureTables(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS acessos (
      id TEXT PRIMARY KEY, ts INTEGER NOT NULL, recebidoEm INTEGER NOT NULL,
      aparelho TEXT, aparelhoNome TEXT, usuarioId TEXT, usuario TEXT, papel TEXT,
      acao TEXT NOT NULL, pacienteId TEXT, alvo TEXT, detalhe TEXT, ip TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_acessos_ts ON acessos(ts DESC)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_acessos_usuario ON acessos(usuarioId, ts DESC)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_acessos_paciente ON acessos(pacienteId, ts DESC)`),
  ]);
}

const txt = (v, n) => (v == null ? null : String(v).slice(0, n));

async function actionPut(env, body, ip) {
  const lista = Array.isArray(body.eventos) ? body.eventos : null;
  if (!lista || !lista.length) return fail('Nenhum evento');
  if (lista.length > MAX_EVENTOS) return fail('Eventos demais num envio (máx. ' + MAX_EVENTOS + ')', 413);
  const agora = Date.now();
  const limpos = [];
  for (const e of lista) {
    if (!e || typeof e !== 'object') continue;
    const id = String(e.id || '');
    const ts = Number(e.ts);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id) || !Number.isFinite(ts)) continue;
    if (!/^[a-z_]{2,40}$/.test(String(e.acao || ''))) continue;
    limpos.push({
      id, ts: Math.floor(ts), recebidoEm: agora,
      aparelho: txt(e.aparelho, 64), aparelhoNome: txt(e.aparelhoNome, 80),
      usuarioId: txt(e.usuarioId, 64), usuario: txt(e.usuario, 60), papel: txt(e.papel, 10),
      acao: String(e.acao), pacienteId: txt(e.pacienteId, 64), alvo: txt(e.alvo, 64),
      detalhe: txt(e.detalhe, 300), ip: txt(ip, 64),
    });
  }
  if (!limpos.length) return fail('Nenhum evento válido');
  // um único comando, com os eventos num parâmetro JSON: cabe no limite de
  // consultas e de parâmetros por chamada do plano gratuito do D1
  const r = await env.DB.prepare(
    `INSERT OR IGNORE INTO acessos (id, ts, recebidoEm, aparelho, aparelhoNome, usuarioId, usuario, papel, acao, pacienteId, alvo, detalhe, ip)
     SELECT json_extract(value,'$.id'), json_extract(value,'$.ts'), json_extract(value,'$.recebidoEm'),
            json_extract(value,'$.aparelho'), json_extract(value,'$.aparelhoNome'), json_extract(value,'$.usuarioId'),
            json_extract(value,'$.usuario'), json_extract(value,'$.papel'), json_extract(value,'$.acao'),
            json_extract(value,'$.pacienteId'), json_extract(value,'$.alvo'), json_extract(value,'$.detalhe'),
            json_extract(value,'$.ip')
     FROM json_each(?)`
  ).bind(JSON.stringify(limpos)).run();
  return json({ ok: true, recebidos: limpos.length, gravados: (r.meta && r.meta.changes) || 0, ids: limpos.map(e => e.id) });
}

async function actionList(env, body) {
  const de = Number(body.de) || 0;
  const ate = Number(body.ate) || Date.now() + 86400000;
  const limite = Math.min(Math.max(parseInt(body.limite, 10) || 300, 1), 1000);
  const pular = Math.max(parseInt(body.pular, 10) || 0, 0);
  const onde = ['ts >= ?', 'ts <= ?'];
  const args = [de, ate];
  if (body.usuarioId) { onde.push('usuarioId = ?'); args.push(String(body.usuarioId)); }
  if (body.pacienteId) { onde.push('pacienteId = ?'); args.push(String(body.pacienteId)); }
  if (body.acao) { onde.push('acao = ?'); args.push(String(body.acao)); }
  args.push(limite, pular);
  const { results } = await env.DB.prepare(
    `SELECT id, ts, recebidoEm, aparelho, aparelhoNome, usuarioId, usuario, papel, acao, pacienteId, alvo, detalhe, ip
     FROM acessos WHERE ${onde.join(' AND ')} ORDER BY ts DESC LIMIT ? OFFSET ?`
  ).bind(...args).all();
  return json({ ok: true, eventos: results });
}

export async function onRequestPost({ request, env }) {
  const problem = checkClinicKey(request, env);
  if (problem) return fail(problem, 401);
  let body;
  try { body = await request.json(); } catch (e) { return fail('Corpo inválido (esperado JSON)'); }
  const ip = request.headers.get('CF-Connecting-IP') || '';
  try {
    await ensureTables(env);
    switch (String(body.action || '')) {
      case 'put': return await actionPut(env, body, ip);
      case 'list': return await actionList(env, body);
    }
    return fail('Ação desconhecida', 400);
  } catch (e) {
    return fail('Erro no servidor de acessos: ' + (e && e.message ? e.message : e), 500);
  }
}

export async function onRequest(context) {
  if (context.request.method === 'POST') return onRequestPost(context);
  return fail('Este endpoint aceita apenas POST', 405);
}
