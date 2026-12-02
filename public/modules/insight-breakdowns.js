import { e } from './ui.js';

function lessonCount(value) {
  return value === 1 ? 'aula' : 'aulas';
}

function emptyBreakdown(message) {
  return `<p class="insight-breakdown-empty">${message}</p>`;
}

function subjectBars(subjects) {
  if (!subjects.length) return emptyBreakdown('Nenhuma matéria registrada no período.');

  const max = Math.max(...subjects.map(([, value]) => value));
  return `<ul class="insight-subject-bars" role="list">
    ${subjects.map(([label, value]) => `<li>
      <div class="insight-breakdown-value"><span>${e(label)}</span><strong>${value}<span class="insight-breakdown-sr"> ${lessonCount(value)}</span></strong></div>
      <meter class="insight-meter" min="0" max="${max}" value="${value}" aria-hidden="true"></meter>
    </li>`).join('')}
  </ul>`;
}

function studentRanks(students) {
  if (!students.length) return emptyBreakdown('Nenhuma aula realizada no período.');

  return `<ul class="insight-student-ranks" role="list">
    ${students.map(([label, value]) => `<li class="insight-breakdown-value"><span>${e(label)}</span><strong>${value} <span>${lessonCount(value)}</span></strong></li>`).join('')}
  </ul>`;
}

function hourColumns(hours) {
  if (!hours.length) return emptyBreakdown('Nenhuma aula realizada no período.');

  const points = [...hours].sort(([first], [second]) => Number.parseInt(first, 10) - Number.parseInt(second, 10));
  const step = Math.ceil(Math.max(...points.map(([, value]) => value)) / 2);
  const ticks = [step * 2, step, 0];
  return `<p class="insight-breakdown-caption">Aulas por hora de início</p>
    <div class="insight-hour-chart">
      <div class="insight-hour-axis" aria-hidden="true">${ticks.map((value) => `<span>${value}</span>`).join('')}</div>
      <div class="insight-hour-plot">
        <div class="insight-hour-grid" aria-hidden="true">${ticks.map(() => '<span></span>').join('')}</div>
        <ul class="insight-hour-columns" role="list">
          ${points.map(([label, value]) => `<li>
            <div class="insight-hour-bar" aria-hidden="true">
              <meter class="insight-meter" min="0" max="${step * 2}" value="${value}"></meter>
            </div>
            <span>${e(label)}</span><strong>${value}<span class="insight-breakdown-sr"> ${lessonCount(value)}</span></strong>
          </li>`).join('')}
        </ul>
      </div>
    </div>`;
}

export function breakdownPanels({ subjects, students, hours }) {
  return `<div class="insight-breakdowns">
    <section class="card insight-breakdown" aria-labelledby="insight-subjects-heading">
      <h2 id="insight-subjects-heading">Matérias mais dadas</h2>
      ${subjectBars(subjects)}
    </section>
    <section class="card insight-breakdown" aria-labelledby="insight-hours-heading">
      <h2 id="insight-hours-heading">Horários mais usados</h2>
      ${hourColumns(hours)}
    </section>
    <section class="card insight-breakdown" aria-labelledby="insight-students-heading">
      <h2 id="insight-students-heading">Alunos com mais aulas</h2>
      ${studentRanks(students)}
    </section>
  </div>`;
}
