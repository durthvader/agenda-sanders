export const weekdays = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const lessonBlockMinutes = 30;
export const defaultLessonDuration = 90;

export function isLessonDuration(minutes) {
  return Number.isInteger(minutes) && minutes > 0 && minutes <= 1440 && minutes % lessonBlockMinutes === 0;
}

export function durationInputRules(savedDuration) {
  const legacy = savedDuration != null && !isLessonDuration(savedDuration);
  return legacy ? 'min="1" max="1440" step="1"' : 'min="30" max="1440" step="30"';
}

const moneyFormat = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function e(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

export function searchText(value) {
  return String(value || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

export function brl(cents) {
  return moneyFormat.format((Number(cents) || 0) / 100);
}

export function valueCents(value) {
  const text = String(value ?? '').trim().replace(/^R\$\s*/, '');
  if (!text) return NaN;
  const decimal = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text;
  return /^\d+(?:\.\d{1,2})?$/.test(decimal) ? Math.round(Number(decimal) * 100) : NaN;
}

export function moneyInput(cents) {
  return cents == null ? '' : (cents / 100).toFixed(2).replace('.', ',');
}

export function subjectField(catalog = [], selected = '', { required = false } = {}) {
  const names = new Map(catalog.map((name) => [name.toLocaleLowerCase('pt-BR'), name]));
  if (selected) names.set(selected.toLocaleLowerCase('pt-BR'), selected);
  const subjects = [...names.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  return `<div class="stack wide">
    <label class="field">Matéria
      <select name="subject"${required ? ' required' : ''}>
        <option value="">${required ? 'Selecione a matéria' : 'Definir depois'}</option>
        ${subjects.map((name) => `<option value="${e(name)}"${selected === name ? ' selected' : ''}>${e(name)}</option>`).join('')}
        <option value="__other_subject__" data-other-subject>Outra matéria</option>
      </select>
    </label>
    <label class="field" data-subject-text hidden>Nome da matéria
      <input name="customSubject" maxlength="120" required disabled>
    </label>
  </div>`;
}

export function connectSubjectField(form) {
  const picker = form.elements.namedItem('subject');
  const input = form.elements.namedItem('customSubject');
  const other = () => picker.selectedOptions[0]?.hasAttribute('data-other-subject');
  picker.addEventListener('change', () => {
    const useText = other();
    input.disabled = !useText;
    input.closest('[data-subject-text]').hidden = !useText;
  });
  return () => other() ? input.value.trim() : picker.value;
}

export function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(value + 'T12:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function monthRange(month) {
  const start = month + '-01';
  if (!validDate(start)) return null;
  const end = new Date(start + 'T12:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { start, end: end.toISOString().slice(0, 10) };
}

export function dateLabel(date, options = { day: 'numeric', month: 'short' }) {
  if (!date) return '';
  return new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: 'UTC' }).format(new Date(date.slice(0, 10) + 'T12:00:00Z'));
}

export function weekdayDateTime(date, time) {
  const weekday = dateLabel(date, { weekday: 'long' }).replace(/-feira$/, '').replace(/^./, letter => letter.toUpperCase());
  const dayMonth = dateLabel(date, { day: '2-digit', month: '2-digit' });
  return `${weekday}, ${dayMonth} às ${time}`;
}

export function addDays(date, count) {
  const value = new Date(date + 'T12:00:00Z');
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

export function lessonEnded(lesson, { today, localTime }, now = Date.now()) {
  const end = Date.parse(lesson.endsAt);
  if (Number.isFinite(end)) return end <= now;
  if (!validDate(lesson.date) || !/^\d{2}:\d{2}$/.test(lesson.time)) return false;
  const [hours, minutes] = lesson.time.split(':').map(Number);
  const total = hours * 60 + minutes + Number(lesson.duration);
  if (!Number.isFinite(total)) return false;
  const endDate = addDays(lesson.date, Math.floor(total / 1440));
  const endTime = String(Math.floor(total % 1440 / 60)).padStart(2, '0') + ':' +
    String(total % 60).padStart(2, '0');
  return endDate < today || (endDate === today && endTime <= localTime);
}

export function localDateTime(timezone, date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return { date: fields.year + '-' + fields.month + '-' + fields.day, time: fields.hour + ':' + fields.minute };
}

export function errors(form, error) {
  const output = form.querySelector('[data-error]');
  if (!output) return;
  output.hidden = !error;
  output.textContent = error?.message ?? error ?? '';
}

export function confirmRemoval(ctx, parent, { title, description, action, id, message }) {
  const dialog = ctx.dialog(title, `
    <form class="stack">
      <p>${e(description)}</p>
      <p class="notice" data-error hidden role="alert"></p>
      <div class="actions">
        <button class="btn subtle" type="button" data-keep>Voltar</button>
        <button class="btn danger" type="submit">${e(title)}</button>
      </div>
    </form>`)
  const form = dialog.querySelector('form')
  const submit = form.querySelector('[type="submit"]')
  form.querySelector('[data-keep]').onclick = () => dialog.close()
  form.onsubmit = async event => {
    event.preventDefault()
    if (submit.disabled) return
    submit.disabled = true
    try {
      await ctx.write(action, { id })
      dialog.close()
      parent.close()
      ctx.redraw()
      ctx.toast(message)
    } catch (error) {
      errors(form, error)
    } finally {
      submit.disabled = false
    }
  }
}
