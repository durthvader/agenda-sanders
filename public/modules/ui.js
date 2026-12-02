export const weekdays = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];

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

export function brl(cents) {
  return moneyFormat.format((Number(cents) || 0) / 100);
}

export function valueCents(value) {
  const text = String(value ?? '').trim().replace(/^R\$\s*/, '');
  if (!text) return NaN;
  const decimal = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text;
  return /^\d+(?:\.\d{1,2})?$/.test(decimal) ? Math.round(Number(decimal) * 100) : NaN;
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
