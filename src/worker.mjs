import { applyAction } from './domain.mjs';
import { commitState, readState } from './storage.mjs';
import { presentState } from './presentation.mjs';

const cookieName = 'agenda_session';
const sessionSeconds = 7 * 24 * 60 * 60;
const encoder = new TextEncoder();

function bytesHex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hash(text) {
  return bytesHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

async function sign(secret, value) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return bytesHex(await crypto.subtle.sign('HMAC', key, encoder.encode('Agenda Sanders session v1:' + value)));
}

function sameValue(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

async function verifiedSession(request, secret) {
  const header = request.headers.get('Cookie') || '';
  const cookie = header.split(';').map((entry) => entry.trim()).find((entry) => entry.startsWith(cookieName + '='));
  const token = cookie?.slice(cookieName.length + 1);
  if (!token || !/^\d{10}:[0-9a-f-]{36}\.[a-f0-9]{64}$/.test(token)) return false;
  const [value, signature] = token.split('.');
  const expires = Number(value.split(':')[0]);
  if (expires <= nowSeconds() || expires > nowSeconds() + sessionSeconds) return false;
  return sameValue(await sign(secret, value), signature);
}

function sessionCookie(value, age, url) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return cookieName + '=' + value + '; Path=/; Max-Age=' + age + '; HttpOnly; SameSite=Strict' + secure;
}

function protect(headers) {
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src blob:; frame-src blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  return headers;
}

function json(body, status = 200, extra = {}) {
  const headers = protect(new Headers({ 'Content-Type': 'application/json; charset=utf-8', ...extra }));
  return new Response(JSON.stringify(body), { status, headers });
}

async function bodyOf(request) {
  if (Number(request.headers.get('Content-Length')) > 100_000) {
    throw Object.assign(new Error('Reduza o tamanho dos dados enviados.'), { status: 413 });
  }
  const reader = request.body?.getReader();
  try {
    if (!reader) throw new Error();
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 100_000) {
        await reader.cancel();
        throw Object.assign(new Error('Reduza o tamanho dos dados enviados.'), { status: 413 });
      }
      text += decoder.decode(value, { stream: true });
    }
    const parsed = JSON.parse(text + decoder.decode());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch (error) {
    if (error.status) throw error;
    throw Object.assign(new Error('Revise os dados enviados.'), { status: 400 });
  }
}

async function api(request, url, env) {
  const secret = env.AGENDA_KEY_HASH?.trim().toLowerCase();
  if (!secret || !/^[0-9a-f]{64}$/.test(secret)) {
    return json({ message: 'A chave de acesso ainda precisa ser configurada.' }, 503);
  }
  if (request.method === 'POST' && request.headers.get('Origin') !== url.origin) {
    return json({ message: 'Abra a agenda e repita a ação na mesma página.' }, 403);
  }

  if (url.pathname === '/api/login' && request.method === 'POST') {
    const { key } = await bodyOf(request);
    const trimmed = typeof key === 'string' ? key.trim() : '';
    if (trimmed.length < 8 || key.length > 256 || !sameValue(await hash(trimmed), secret)) {
      return json({ message: 'Confira a chave de acesso e tente de novo.' }, 401);
    }
    const content = (nowSeconds() + sessionSeconds) + ':' + crypto.randomUUID();
    const signature = await sign(secret, content);
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(content + '.' + signature, sessionSeconds, url) });
  }
  if (url.pathname === '/api/logout' && request.method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0, url) });
  }
  if (!await verifiedSession(request, secret)) {
    return json({ message: 'Entre com a chave de acesso para abrir a agenda.' }, 401);
  }

  if (url.pathname === '/api/state' && request.method === 'GET') {
    const { state, revision } = await readState(env.DB);
    return json({ state: presentState(state), revision });
  }
  if (url.pathname === '/api/export' && request.method === 'GET') {
    const { state } = await readState(env.DB);
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: state.settings.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts();
    const date = ['year', 'month', 'day'].map((field) => parts.find(({ type }) => type === field).value).join('-');
    return json({ version: 1, exportedAt: new Date().toISOString(), state: presentState(state) }, 200, {
      'Content-Disposition': 'attachment; filename="agenda-sanders-' + date + '.json"'
    });
  }
  if (url.pathname === '/api/actions' && request.method === 'POST') {
    const { action, data, revision, requestId } = await bodyOf(request);
    if (typeof action !== 'string' || !data || typeof data !== 'object' || Array.isArray(data) ||
        !Number.isSafeInteger(revision) || revision < 0 || typeof requestId !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(requestId)) {
      return json({ message: 'Revise os dados enviados.' }, 400);
    }
    const snapshot = await readState(env.DB);
    if (snapshot.token === requestId) {
      return json({ state: presentState(snapshot.state), revision: snapshot.revision });
    }
    const conflict = { message: 'A agenda foi atualizada em outra aba. Revise os dados e tente de novo.', code: 'OUTDATED' };
    if (snapshot.revision !== revision) return json(conflict, 409);
    if (action === 'payment.add' || action === 'payment.addBatch') {
      return json({ message: 'Marque a cobrança como enviada em Cobrar e registre o pagamento em Receber.' }, 409);
    }
    const result = applyAction(snapshot.state, action, data);
    if (!await commitState(env.DB, snapshot, requestId)) return json(conflict, 409);
    const state = presentState(snapshot.state);
    const presentedResult = action === 'student.save' ? state.students.find(student => student.id === result.id) : result;
    return json({ state, revision: revision + 1, result: presentedResult });
  }
  return json({ message: 'Esse endereço não existe.' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await api(request, url, env);
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const assetUrl = new URL('/', url);
        const page = await env.ASSETS.fetch(new Request(assetUrl, request));
        return new Response(page.body, { status: page.status, headers: protect(new Headers(page.headers)) });
      }
      return await env.ASSETS.fetch(request);
    } catch (error) {
      if (Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
        return json({ message: error.message }, error.status);
      }
      console.error('Erro ao processar a solicitação da agenda.', error.name);
      return json({ message: 'A agenda encontrou um erro. Tente de novo em instantes.' }, 500);
    }
  }
};
