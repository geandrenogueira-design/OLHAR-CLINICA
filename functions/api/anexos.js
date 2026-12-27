// ==========================================================================
// OLHAR — Anexos do prontuário na nuvem (Cloudflare Pages Function + D1)
//
// POST /api/anexos   (autenticado por X-Clinic-Key, a mesma chave do Portal)
//
//   put_chunk { id, idx, data, sha256 }     -> grava um pedaço (base64 do texto cifrado)
//   commit    { id, pacienteId, chunks, tamanho, criadoEm, aparelho } -> fecha o anexo
//   get_meta  { id }                         -> dados do anexo (sem o conteúdo)
//   get_chunk { id, idx }                    -> um pedaço
//   list      { ids: [...] }                 -> quais destes ids já estão completos aqui
//   remove    { id }                         -> marca como removido (o conteúdo fica guardado)
//
// O servidor NUNCA vê o arquivo aberto: o aparelho cifra (AES-GCM 256) com a
// chave de anexos, que vive dentro do banco cifrado da clínica. Aqui só fica
// texto cifrado em base64, partido em pedaços porque o D1 limita o tamanho de
// cada linha (~2 MB). Cada pedaço é conferido pelo SHA-256 ao chegar.
//
// Prontuário tem prazo legal de guarda: "remover" só esconde o anexo; não há
// ação que apague o conteúdo.
//
// Tabelas criadas sozinhas na primeira chamada. Bindings: env.DB e env.CLINIC_KEY.
// ==========================================================================

const CHUNK_MAX = 950_000;   // caracteres de base64 por pedaço
const MAX_CHUNKS = 40;       // ~26 MB de texto cifrado por anexo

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

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function ensureTables(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS anexos (
      id TEXT PRIMARY KEY, pacienteId TEXT, tamanho INTEGER, chunks INTEGER,
      criadoEm INTEGER, recebidoEm INTEGER, completo INTEGER NOT NULL DEFAULT 0,
      removidoEm INTEGER, aparelho TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS anexo_chunks (
      anexoId TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, sha256 TEXT NOT NULL,
      PRIMARY KEY (anexoId, idx))`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_anexos_paciente ON anexos(pacienteId)`),
  ]);
}

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

async function putChunk(env, b) {
  const id = String(b.id || ''), idx = Number(b.idx), data = b.data, sha = String(b.sha256 || '');
  if (!ID.test(id)) return fail('Id de anexo inválido');
  if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_CHUNKS) return fail('Pedaço fora do limite');
  if (typeof data !== 'string' || !data.length || data.length > CHUNK_MAX || !B64.test(data)) return fail('Pedaço inválido');
  const got = await sha256Hex(data);
  if (got !== sha) return fail('Pedaço chegou corrompido (SHA-256 não confere)', 422);
  const meta = await env.DB.prepare(`SELECT completo FROM anexos WHERE id = ?`).bind(id).first();
  if (meta && meta.completo) return json({ ok: true, ja: true });
  await env.DB.prepare(`INSERT OR REPLACE INTO anexo_chunks (anexoId, idx, data, sha256) VALUES (?, ?, ?, ?)`).bind(id, idx, data, sha).run();
  return json({ ok: true, idx });
}

async function commit(env, b) {
  const id = String(b.id || ''), chunks = Number(b.chunks);
  if (!ID.test(id)) return fail('Id de anexo inválido');
  if (!Number.isInteger(chunks) || chunks < 1 || chunks > MAX_CHUNKS) return fail('Número de pedaços inválido');
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM anexo_chunks WHERE anexoId = ? AND idx < ?`).bind(id, chunks).first();
  if (!row || row.n !== chunks) return fail('Faltam pedaços do anexo (' + (row ? row.n : 0) + ' de ' + chunks + ')', 409);
  await env.DB.prepare(
    `INSERT INTO anexos (id, pacienteId, tamanho, chunks, criadoEm, recebidoEm, completo, aparelho)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(id) DO UPDATE SET completo = 1, chunks = excluded.chunks, tamanho = excluded.tamanho`
  ).bind(id, String(b.pacienteId || '').slice(0, 64) || null, Number(b.tamanho) || 0, chunks,
         Number(b.criadoEm) || Date.now(), Date.now(), String(b.aparelho || '').slice(0, 64) || null).run();
  return json({ ok: true, id });
}

async function getMeta(env, b) {
  const id = String(b.id || '');
  const m = await env.DB.prepare(`SELECT id, pacienteId, tamanho, chunks, criadoEm, removidoEm FROM anexos WHERE id = ? AND completo = 1`).bind(id).first();
  if (!m) return fail('Anexo não encontrado na nuvem', 404);
  return json({ ok: true, anexo: m });
}

async function getChunk(env, b) {
  const id = String(b.id || ''), idx = Number(b.idx);
  const c = await env.DB.prepare(`SELECT data, sha256 FROM anexo_chunks WHERE anexoId = ? AND idx = ?`).bind(id, idx).first();
  if (!c) return fail('Pedaço não encontrado', 404);
  return json({ ok: true, idx, data: c.data, sha256: c.sha256 });
}

async function list(env, b) {
  const ids = Array.isArray(b.ids) ? b.ids.filter(x => ID.test(String(x))).slice(0, 2000) : [];
  if (!ids.length) return json({ ok: true, completos: [] });
  const { results } = await env.DB.prepare(
    `SELECT id FROM anexos WHERE completo = 1 AND id IN (SELECT value FROM json_each(?))`
  ).bind(JSON.stringify(ids)).all();
  return json({ ok: true, completos: results.map(r => r.id) });
}

async function remove(env, b) {
  const id = String(b.id || '');
  if (!ID.test(id)) return fail('Id de anexo inválido');
  await env.DB.prepare(`UPDATE anexos SET removidoEm = ? WHERE id = ? AND removidoEm IS NULL`).bind(Date.now(), id).run();
  return json({ ok: true });
}

export async function onRequestPost({ request, env }) {
  const problem = checkClinicKey(request, env);
  if (problem) return fail(problem, 401);
  let body;
  try { body = await request.json(); } catch (e) { return fail('Corpo inválido (esperado JSON)'); }
  try {
    await ensureTables(env);
    switch (String(body.action || '')) {
      case 'put_chunk': return await putChunk(env, body);
      case 'commit': return await commit(env, body);
      case 'get_meta': return await getMeta(env, body);
      case 'get_chunk': return await getChunk(env, body);
      case 'list': return await list(env, body);
      case 'remove': return await remove(env, body);
    }
    return fail('Ação desconhecida', 400);
  } catch (e) {
    return fail('Erro no servidor de anexos: ' + (e && e.message ? e.message : e), 500);
  }
}

export async function onRequest(context) {
  if (context.request.method === 'POST') return onRequestPost(context);
  return fail('Este endpoint aceita apenas POST', 405);
}
