import { brl, dateLabel, e } from './ui.js';

const axisWidth = 1000;
const axisHeight = 200;
const compactNumber = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 2 });
const fullDate = { day: 'numeric', month: 'short', year: 'numeric' };

const series = {
  lessons: {
    label: 'Aulas', unit: 'Aulas realizadas', key: 'lessons',
    value: (count) => `${count} ${count === 1 ? 'aula' : 'aulas'}`,
    axis: (count) => compactNumber.format(count),
    empty: 'Nenhuma aula realizada no período.'
  },
  received: {
    label: 'Recebimentos', unit: 'Pela data da aula', key: 'receivedCents',
    value: brl,
    axis: (cents) => 'R$ ' + compactNumber.format(cents / 100),
    empty: 'Nenhum pagamento para as aulas do período.'
  }
};

function tickStep(maximum) {
  const target = maximum / 3;
  const scale = 10 ** Math.max(0, Math.floor(Math.log10(target)));
  return [1, 2, 3, 5, 10].map((value) => value * scale).find((step) => step >= target);
}

function windowLabel({ start, end }) {
  if (start === end) return dateLabel(start, fullDate);
  if (start.slice(0, 7) === end.slice(0, 7)) return `${Number(start.slice(8))} a ${dateLabel(end, fullDate)}`;
  const startOptions = start.slice(0, 4) === end.slice(0, 4) ? undefined : fullDate;
  return `${dateLabel(start, startOptions)} a ${dateLabel(end, fullDate)}`;
}

function chart(buckets, metric, values) {
  const maximum = Math.max(...values);
  const step = tickStep(maximum);
  const intervals = Math.ceil(maximum / step);
  const ticks = Array.from({ length: intervals + 1 }, (_, index) => (intervals - index) * step);
  const points = buckets.map((bucket, index) => ({
    x: (index + 0.5) * axisWidth / buckets.length,
    y: axisHeight * (1 - values[index] / (intervals * step)),
    value: metric.value(values[index]),
    range: windowLabel(bucket)
  }));
  const selected = values.findLastIndex((value) => value > 0);
  const line = points.map(({ x, y }, index) => `${index ? 'L' : 'M'} ${x} ${y}`).join(' ');
  const pointMarkup = ({ x, y }, index) => `<line class="insight-trend-dot" data-insight-trend-mark="${index}"${index === selected ? ' data-selected' : ''}
    x1="${x}" x2="${x}" y1="${y}" y2="${y + .001}" vector-effect="non-scaling-stroke" />`;
  const guideMarkup = ({ x }, index) => `<line class="insight-trend-guide" data-insight-trend-guide="${index}"${index === selected ? '' : ' hidden'}
    x1="${x}" x2="${x}" y1="0" y2="${axisHeight}" vector-effect="non-scaling-stroke" />`;
  const first = buckets[0].start;
  const last = buckets.at(-1).end;
  const axisDate = first.slice(0, 4) === last.slice(0, 4)
    ? { day: '2-digit', month: '2-digit' } : { month: '2-digit', year: '2-digit' };
  const labels = (buckets.length >= 5 ? [0, Math.floor(buckets.length / 2), buckets.length - 1] : [0, buckets.length - 1])
    .filter((index, position, indices) => indices.indexOf(index) === position);

  return `<div class="insight-trend-chart">
    <div class="insight-trend-y" aria-hidden="true">${ticks.map((tick) => `<span>${e(metric.axis(tick))}</span>`).join('')}</div>
    <div class="insight-trend-plot">
      <svg viewBox="0 0 ${axisWidth} ${axisHeight}" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        ${ticks.map((_, index) => {
          const y = axisHeight * index / intervals;
          return `<line class="insight-trend-gridline" x1="0" x2="${axisWidth}" y1="${y}" y2="${y}" vector-effect="non-scaling-stroke" />`;
        }).join('')}
        ${points.length > 1 ? `<path class="insight-trend-area" d="${line} L ${points.at(-1).x} ${axisHeight} H ${points[0].x} Z" />` : ''}
        ${points.map(guideMarkup).join('')}
        ${points.length > 1 ? `<path class="insight-trend-line" d="${line}" vector-effect="non-scaling-stroke" />` : ''}
        ${points.map(pointMarkup).join('')}
      </svg>
      <div class="insight-trend-targets" role="group" aria-label="Consultar valores do gráfico">
        ${points.map(({ range, value }, index) => `<button type="button" data-insight-trend-point="${index}"
          data-range="${e(range)}" data-value="${e(value)}" aria-label="${e(`${range}, ${value}`)}"
          aria-pressed="${index === selected}" tabindex="${index === selected ? 0 : -1}"></button>`).join('')}
      </div>
    </div>
    <div class="insight-trend-x" aria-hidden="true">
      ${buckets.map(({ start }, index) => `<div>${labels.includes(index) ? `<span>${e(dateLabel(start, axisDate))}</span>` : ''}</div>`).join('')}
    </div>
  </div>
  <p class="insight-trend-reading" role="status">
    <span data-insight-trend-range>${e(points[selected].range)}</span>
    <strong data-insight-trend-value>${e(points[selected].value)}</strong>
  </p>`;
}

export function trendPanel(buckets, mode = 'lessons', { future = false, throughToday = false } = {}) {
  const metric = series[mode];
  const values = buckets.map((bucket) => bucket[metric.key]);
  const hasValues = values.some((value) => value > 0);
  return `<section class="card insight-trend" aria-labelledby="insight-trend-title" data-insight-trend>
    <div class="insight-trend-head">
      <div>
        <h2 id="insight-trend-title">Evolução no período</h2>
        <p>${metric.unit}${hasValues && throughToday ? ' · até hoje' : ''}</p>
      </div>
      <div class="agenda-segment insight-trend-modes" role="group" aria-label="Indicador do gráfico">
        ${Object.entries(series).map(([id, { label }]) => `<button type="button" data-insight-trend-mode="${id}" aria-pressed="${id === mode}">${label}</button>`).join('')}
      </div>
    </div>
    ${hasValues ? chart(buckets, metric, values) : `<p class="insight-trend-empty">${future ? 'O período selecionado ainda não começou.' : metric.empty}</p>`}
  </section>`;
}

export function bindTrendPanel(container, onModeChange) {
  const panel = container.matches('[data-insight-trend]') ? container : container.querySelector('[data-insight-trend]');
  if (!panel) return;
  for (const mode of panel.querySelectorAll('[data-insight-trend-mode]')) {
    mode.addEventListener('click', () => {
      if (mode.getAttribute('aria-pressed') === 'false') onModeChange(mode.dataset.insightTrendMode);
    });
  }

  const points = Array.from(panel.querySelectorAll('[data-insight-trend-point]'));
  const marks = panel.querySelectorAll('[data-insight-trend-mark]');
  const guides = panel.querySelectorAll('[data-insight-trend-guide]');
  const shownRange = panel.querySelector('[data-insight-trend-range]');
  const shownValue = panel.querySelector('[data-insight-trend-value]');
  let active = points.findIndex((point) => point.getAttribute('aria-pressed') === 'true');
  function select(index) {
    if (index === active) return;
    const point = points[index];
    points[active].tabIndex = -1;
    points[active].setAttribute('aria-pressed', 'false');
    marks[active].removeAttribute('data-selected');
    guides[active].setAttribute('hidden', '');
    point.tabIndex = 0;
    point.setAttribute('aria-pressed', 'true');
    marks[index].setAttribute('data-selected', '');
    guides[index].removeAttribute('hidden');
    shownRange.textContent = point.dataset.range;
    shownValue.textContent = point.dataset.value;
    active = index;
  }

  points.forEach((point, index) => {
    point.addEventListener('click', () => select(index));
    point.addEventListener('keydown', (event) => {
      const choices = {
        ArrowLeft: Math.max(0, index - 1), ArrowRight: Math.min(points.length - 1, index + 1),
        Home: 0, End: points.length - 1
      };
      if (!Object.hasOwn(choices, event.key)) return;
      event.preventDefault();
      select(choices[event.key]);
      points[choices[event.key]].focus();
    });
  });
}
