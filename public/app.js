import { renderAgenda } from './modules/agenda.js';
import { renderStudents, resetStudentsView } from './modules/students.js';
import { financeNavCounts, renderLessons, renderBilling, renderReceipts, renderInsights } from './modules/operations.js';
import { renderSettings } from './modules/settings.js';
import { leaveFixedFullscreen, renderFixedSchedule } from './modules/fixed-schedule.js';
import { copyPhone, updatePhoneField } from './modules/phone-actions.js';
import { dateLabel, e, errors, lessonEnded, localDateTime } from './modules/ui.js';

const app = document.querySelector('#app');
const login = document.querySelector('#login');
const loading = document.querySelector('#loading');
const root = document.querySelector('#view');
const viewTitle = document.querySelector('#view-title');
const loginForm = document.querySelector('#login-form');
const loadingMessage = loading.querySelector('[data-loading-message]');
const startupError = loading.querySelector('[data-startup-error]');
const startupRetry = loading.querySelector('[data-retry-startup]');
const appTitle = document.title;
const views = {
  agenda: { title: 'Agenda', render: renderAgenda },
  fixed: { title: 'Escala fixa', render: renderFixedSchedule },
  students: { title: 'Alunos', render: renderStudents },
  lessons: { title: 'Aulas', render: renderLessons },
  billing: { title: 'Cobranças', render: renderBilling },
  receipts: { title: 'Recebimentos', render: renderReceipts },
  insights: { title: 'Indicadores', render: renderInsights },
  settings: { title: 'Ajustes', render: renderSettings }
};
let model;
let route = readRoute();
let timer;
let stateActivity = 0;
let writesInFlight = 0;
let loggingOut = false;
let fixedRenderedAt;
let fixedRenderedRevision;
let fixedSyncDeferred = false;
let studentsRenderedDate;

function readRoute() {
  const [view, query] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(query);
  if (view === 'schools') {
    history.replaceState(history.state, '', '#settings?section=schools');
    return { view: 'settings', params: { section: 'schools' } };
  }
  if (view === 'pending') {
    params.set('tab', 'review');
    history.replaceState(history.state, '', '#lessons?' + params.toString());
    return { view: 'lessons', params: Object.fromEntries(params) };
  }
  return { view: Object.hasOwn(views, view) ? view : 'agenda', params: Object.fromEntries(params) };
}

function navigate(view, params = {}) {
  if (view === 'students') resetStudentsView();
  if (view !== 'fixed') fixedSyncDeferred = false;
  const query = new URLSearchParams(params).toString();
  const hash = '#' + view + (query ? '?' + query : '');
  if (hash !== location.hash) history.pushState(null, '', hash);
  route = { view, params };
  const focusTarget = render();
  window.scrollTo({ top: 0 });
  focusView(focusTarget);
  if (view === 'fixed') void syncFixedView(route);
}

function focusView(target) {
  if (app.hidden || document.querySelector('dialog[open]')) return;
  if (target) target.focus();
  else viewTitle.focus({ preventScroll: true });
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
  const hitBackdrop = (event) => {
    if (event.target !== element) return false;
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  };
  let startedOnBackdrop = false;
  element.addEventListener('pointerdown', (event) => {
    startedOnBackdrop = event.isPrimary && event.button === 0 && hitBackdrop(event);
  });
  element.addEventListener('pointercancel', () => { startedOnBackdrop = false; });
  element.addEventListener('click', (event) => {
    if (startedOnBackdrop && hitBackdrop(event)) element.close();
    startedOnBackdrop = false;
  });
  element.addEventListener('close', () => {
    element.remove();
    retryDeferredFixedSync();
  }, { once: true });
  document.body.append(element);
  element.showModal();
  return element;
}

function showLogin(focus = false) {
  leaveFixedFullscreen();
  fixedSyncDeferred = false;
  const wasOpen = !app.hidden;
  model = undefined;
  app.hidden = true;
  loading.hidden = true;
  login.hidden = false;
  root.replaceChildren();
  document.querySelectorAll('dialog[open]').forEach((element) => element.close());
  document.title = appTitle;
  errors(loginForm);
  if (focus || wasOpen) login.querySelector('h1').focus({ preventScroll: true });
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

// The scale can remain open while another device changes the agenda. Do not
// apply a background response over a new visit, an in-flight write or a form.
async function syncFixedView(visit) {
  if (!model || app.hidden || document.hidden || visit.view !== 'fixed') return;
  if (writesInFlight || loggingOut || document.querySelector('dialog[open]')) {
    fixedSyncDeferred = true;
    return;
  }
  const previous = model;
  const activity = stateActivity;
  const viewNode = root.firstElementChild;
  const sameContext = () => model === previous && route === visit && stateActivity === activity &&
    root.firstElementChild === viewNode && !app.hidden && !document.hidden && !writesInFlight && !loggingOut;
  try {
    const latest = await api('state');
    if (!sameContext()) {
      // A concurrent read may have rendered an older revision first. Re-read
      // for the current view rather than discarding evidence of a newer one.
      if (model && model !== previous && route === visit && stateActivity === activity &&
          !writesInFlight && !loggingOut && latest.revision > model.revision) {
        void syncFixedView(visit);
      }
      return;
    }
    if (document.querySelector('dialog[open]')) {
      fixedSyncDeferred = true;
      return;
    }
    fixedSyncDeferred = false;
    const local = localDateTime(latest.state.settings.timezone);
    if (latest.revision > previous.revision) {
      model = latest;
      render();
    } else if (fixedRenderedRevision !== previous.revision || fixedRenderedAt !== local.date + 'T' + local.time) {
      render();
    }
  } catch (error) {
    if (!sameContext()) return;
    if (document.querySelector('dialog[open]')) {
      fixedSyncDeferred = true;
      return;
    }
    if (error.status === 401) showLogin(true);
    else toast('Não foi possível atualizar a escala. Confira a conexão.');
  }
}

function retryDeferredFixedSync() {
  if (!fixedSyncDeferred || !model || app.hidden || document.hidden || writesInFlight || loggingOut ||
      route.view !== 'fixed' || document.querySelector('dialog[open]')) return;
  fixedSyncDeferred = false;
  void syncFixedView(route);
}

function setNavCount(view, count, singular, plural) {
  const link = document.querySelector(`.nav-link[data-view="${view}"]`);
  const badge = link.querySelector('.nav-count');
  badge.hidden = count === 0;
  badge.textContent = count > 99 ? '99+' : String(count);
  if (count) link.setAttribute('aria-description', count + ' ' + (count === 1 ? singular : plural));
  else link.removeAttribute('aria-description');
}

function updateNav() {
  document.querySelectorAll('[data-view].nav-link, .mobile-actions [data-view]').forEach((element) => {
    if (element.dataset.view === (route.view === 'fixed' ? 'agenda' : route.view)) element.setAttribute('aria-current', 'page');
    else element.removeAttribute('aria-current');
  });
  const now = new Date();
  const local = localDateTime(model.state.settings.timezone, now);
  const date = document.querySelector('.header-date');
  date.dateTime = local.date;
  date.textContent = dateLabel(local.date, { weekday: 'long', day: 'numeric', month: 'long' });
  const asOf = { today: local.date, localTime: local.time };
  const count = model.state.lessons.filter((lesson) => lesson.status === 'scheduled' && lessonEnded(lesson, asOf, now.getTime())).length;
  const { billing, receipts } = financeNavCounts(model.state, local.date);
  setNavCount('lessons', count, 'aula para confirmar', 'aulas para confirmar');
  setNavCount('billing', billing, 'aluno a cobrar do mês anterior', 'alunos a cobrar do mês anterior');
  setNavCount('receipts', receipts, 'cobrança a receber', 'cobranças a receber');
  return local;
}

async function write(action, data) {
  if (!model) throw new Error('Entre para editar a agenda.');
  stateActivity += 1;
  writesInFlight += 1;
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
  } finally {
    writesInFlight -= 1;
    retryDeferredFixedSync();
  }
}

function render() {
  if (!model) return;
  if (route.view !== 'fixed') leaveFixedFullscreen();
  const local = updateNav();
  if (route.view === 'students') studentsRenderedDate = local.date;
  if (route.view === 'fixed') {
    fixedRenderedAt = local.date + 'T' + local.time;
    fixedRenderedRevision = model.revision;
  }
  const view = views[route.view];
  viewTitle.textContent = view.title;
  const ctx = {
    get state() { return model?.state; },
    params: route.params, navigate, refresh, write, redraw, toast, dialog,
    today: local.date, localTime: local.time
  };
  root.replaceChildren();
  const focusTarget = view.render(root, ctx);
  document.title = route.view === 'agenda' ? appTitle : view.title + ' · ' + appTitle;
  return focusTarget;
}

function redraw() {
  const focusTarget = render();
  if (route.view === 'fixed') void syncFixedView(route);
  return focusTarget;
}

function connectionMessage(error) {
  return error instanceof TypeError ? 'Confira sua conexão e tente novamente.' : error.message;
}

async function startApp(focus = false) {
  app.hidden = true;
  login.hidden = true;
  loading.hidden = false;
  loadingMessage.hidden = false;
  startupError.hidden = true;
  try {
    await refresh();
  } catch (error) {
    if (error.status === 401) {
      if (focus) login.querySelector('h1').focus({ preventScroll: true });
      return;
    }
    loadingMessage.hidden = true;
    startupError.querySelector('[data-startup-message]').textContent = connectionMessage(error);
    startupError.hidden = false;
    startupRetry.focus({ preventScroll: true });
    return;
  }
  loading.hidden = true;
  app.hidden = false;
  const focusTarget = render();
  if (focus || focusTarget) focusView(focusTarget);
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = loginForm.querySelector('button[type="submit"]');
  errors(loginForm);
  button.disabled = true;
  button.textContent = 'Entrando…';
  button.setAttribute('aria-busy', 'true');
  try {
    await api('login', { key: new FormData(loginForm).get('key') });
    loginForm.reset();
    await startApp(true);
  } catch (error) {
    errors(loginForm, connectionMessage(error));
    loginForm.elements.key.focus();
  } finally {
    button.disabled = false;
    button.textContent = 'Entrar';
    button.removeAttribute('aria-busy');
  }
});

document.querySelectorAll('[data-logout]').forEach((button) => button.addEventListener('click', async () => {
  stateActivity += 1;
  loggingOut = true;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    await api('logout', {});
    showLogin(true);
  } catch (error) {
    toast(connectionMessage(error));
  } finally {
    loggingOut = false;
    retryDeferredFixedSync();
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}));

document.addEventListener('click', copyPhone);
document.addEventListener('input', (event) => {
  if (event.target.matches('input[type="tel"]')) updatePhoneField(event.target);
});

app.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-view]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(link.dataset.view);
});
app.querySelector('[data-skip-content]').addEventListener('click', (event) => {
  event.preventDefault();
  if (!app.hidden && !document.querySelector('dialog[open]')) root.focus();
});
window.addEventListener('popstate', () => {
  route = readRoute();
  if (route.view !== 'fixed') fixedSyncDeferred = false;
  if (route.view === 'students') resetStudentsView();
  focusView(render());
  if (route.view === 'fixed') void syncFixedView(route);
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) void startApp();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (route.view === 'fixed') void syncFixedView(route);
  if (model && route.view === 'students') refreshStudentDate(updateNav());
});

function refreshStudentDate(local) {
  if (route.view === 'students' && studentsRenderedDate !== local.date &&
      !document.querySelector('dialog[open]') && !root.contains(document.activeElement)) render();
}

startupRetry.addEventListener('click', () => { void startApp(true); });
void startApp();
setInterval(() => { if (model) refreshStudentDate(updateNav()); }, 60_000);
