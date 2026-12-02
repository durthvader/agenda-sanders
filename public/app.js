import { renderAgenda } from './modules/agenda.js';
import { renderStudents } from './modules/students.js';
import { renderPending, renderBilling, renderInsights } from './modules/operations.js';
import { renderSettings } from './modules/settings.js';
import { dateLabel, e, errors, localDateTime } from './modules/ui.js';

const app = document.querySelector('#app');
const login = document.querySelector('#login');
const loading = document.querySelector('#loading');
const root = document.querySelector('#view');
const loginForm = document.querySelector('#login-form');
const renderers = {
  agenda: renderAgenda, students: renderStudents, pending: renderPending,
  billing: renderBilling, insights: renderInsights, settings: renderSettings
};
let model;
let route = readRoute();
let timer;

function readRoute() {
  const [view, query] = location.hash.slice(1).split('?');
  return { view: Object.hasOwn(renderers, view) ? view : 'agenda', params: Object.fromEntries(new URLSearchParams(query)) };
}

function navigate(view, params = {}) {
  const query = new URLSearchParams(params).toString();
  const hash = '#' + view + (query ? '?' + query : '');
  if (hash !== location.hash) history.pushState(null, '', hash);
  route = { view, params };
  render();
  window.scrollTo({ top: 0 });
}

function toast(text) {
  const element = document.querySelector('#toast');
  element.textContent = text;
  element.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { element.hidden = true; }, 3700);
}

function dialog(title, html) {
  const element = document.createElement('dialog');
  const headingId = 'dialog-' + crypto.randomUUID();
  element.className = 'modal';
  element.setAttribute('aria-labelledby', headingId);
  element.innerHTML = '<header class="dialog-head"><h2 id="' + headingId + '">' + e(title) +
    '</h2><button type="button" class="icon-btn" aria-label="Fechar">×</button></header><div class="dialog-body">' +
    html + '</div>';
  element.querySelector('.dialog-head button').addEventListener('click', () => element.close());
  element.addEventListener('close', () => element.remove(), { once: true });
  document.body.append(element);
  element.showModal();
  return element;
}

function showLogin(error) {
  model = undefined;
  app.hidden = true;
  loading.hidden = true;
  login.hidden = false;
  root.replaceChildren();
  document.querySelectorAll('dialog[open]').forEach((element) => element.close());
  errors(loginForm, error);
}

async function api(path, body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  };
  const response = await fetch('/api/' + path, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.message || 'Tente de novo em instantes.'), {
    status: response.status, code: payload.code
  });
  return payload;
}

async function refresh() {
  try {
    model = await api('state');
    return model.state;
  } catch (error) {
    if (error.status === 401) showLogin();
    throw error;
  }
}

function updateNav() {
  document.querySelectorAll('[data-view].nav-link, .mobile-actions [data-view]').forEach((element) => {
    if (element.dataset.view === route.view) element.setAttribute('aria-current', 'page');
    else element.removeAttribute('aria-current');
  });
  const now = new Date();
  const local = localDateTime(model.state.settings.timezone, now);
  const date = document.querySelector('.header-date');
  date.dateTime = local.date;
  date.textContent = dateLabel(local.date, { weekday: 'long', day: 'numeric', month: 'long' });
  const count = model.state.lessons.filter((lesson) => lesson.status === 'scheduled' && lesson.endsAt && Date.parse(lesson.endsAt) <= now.getTime()).length;
  const badge = document.querySelector('.nav-count');
  badge.hidden = count === 0;
  badge.textContent = count > 99 ? '99+' : String(count);
  return local;
}

async function write(action, data) {
  if (!model) throw new Error('Entre para editar a agenda.');
  const request = { action, data, revision: model.revision, requestId: crypto.randomUUID() };
  try {
    let response;
    try {
      response = await api('actions', request);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      response = await api('actions', request);
    }
    model = response;
    updateNav();
    return response.result;
  } catch (error) {
    if (error.status === 401) showLogin();
    if (error.code === 'OUTDATED') await refresh();
    if (error instanceof TypeError) throw new Error('Confira sua conexão. Atualize a agenda antes de repetir a alteração.');
    throw error;
  }
}

function render() {
  if (!model) return;
  const local = updateNav();
  const ctx = {
    get state() { return model?.state; },
    params: route.params, navigate, refresh, write, redraw: render, toast, dialog,
    today: local.date, localTime: local.time
  };
  root.replaceChildren();
  renderers[route.view](root, ctx);
}

async function openApp() {
  const state = await refresh();
  if (!state) return;
  loading.hidden = true;
  login.hidden = true;
  app.hidden = false;
  render();
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = loginForm.querySelector('button[type="submit"]');
  errors(loginForm);
  button.disabled = true;
  try {
    await api('login', { key: new FormData(loginForm).get('key') });
    loginForm.reset();
    await openApp();
  } catch (error) {
    errors(loginForm, error);
  } finally {
    button.disabled = false;
  }
});

document.querySelectorAll('[data-logout]').forEach((button) => button.addEventListener('click', async () => {
  try {
    await api('logout', {});
    showLogin();
  } catch (error) {
    toast(error.message);
  }
}));

app.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-view]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(link.dataset.view);
});
window.addEventListener('popstate', () => {
  route = readRoute();
  render();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) openApp().catch(showLogin);
});

openApp().catch((error) => {
  if (error.status !== 401) showLogin(error);
});
setInterval(() => { if (model) updateNav(); }, 60_000);
