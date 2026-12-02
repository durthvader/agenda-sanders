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
const suggestedSubjects = ['Matemática', 'Português', 'Ciências', 'História', 'Geografia', 'Inglês', 'Física', 'Química', 'Biologia', 'Redação'];

export function e(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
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

export function halfHourPrice(hourlyCents) {
  if (hourlyCents == null) return '';
  const decimals = hourlyCents % 2 ? 3 : 2;
  return (hourlyCents / 200).toFixed(decimals).replace('.', ',');
}

export function hourlyRateCents(halfHourValue) {
  const text = String(halfHourValue ?? '').trim();
  const cents = valueCents(text);
  if (Number.isInteger(cents)) return cents * 2;
  // An old hourly price may convert to an exact half cent.
  return /[.,]\d{2}5$/.test(text) ? valueCents(text.slice(0, -1)) * 2 + 1 : NaN;
}

export function subjectField(lessons, selected = '') {
  const names = new Map();
  for (const name of [...suggestedSubjects, ...lessons.map((lesson) => lesson.subject), selected]) {
    if (name) names.set(name.toLocaleLowerCase('pt-BR'), name);
  }
  const subjects = [...names.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  return `<div class="stack wide">
    <label class="field">Matéria
      <select name="subject">
        <option value="">Definir depois</option>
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

export function dateLabel(date, options = { day: 'numeric', month: 'short' }) {
  if (!date) return '';
  return new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: 'UTC' }).format(new Date(date.slice(0, 10) + 'T12:00:00Z'));
}

export function addDays(date, count) {
  const value = new Date(date + 'T12:00:00Z');
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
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
