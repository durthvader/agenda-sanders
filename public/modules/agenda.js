import { e, brl, dateLabel, addDays, connectSubjectField, defaultLessonDuration, durationInputRules,
  confirmRemoval, errors, isLessonDuration, lessonEnded, moneyInput, monthRange, subjectField, validDate, valueCents, weekdayDateTime } from './ui.js'
import { openLessonResolution } from './operations.js'
import { openFixedSeriesEditor } from './fixed-schedule.js'
import { scheduleConflict } from './schedule-conflict.js'
import { calculateLessonCharge, selectTariff } from './tariffs.js'

let selectedDate

const shortDate = { day: 'numeric', month: 'short' }
const longDate = { weekday: 'long', day: 'numeric', month: 'long' }
const monthAndYear = { month: 'long', year: 'numeric' }
const dayKeyOffsets = new Map([['ArrowLeft', -1], ['ArrowRight', 1], ['ArrowUp', -7], ['ArrowDown', 7]])
const statusLabels = {
  scheduled: 'Marcada',
  completed: 'Realizada',
  cancelled: 'Cancelada',
  'no-show': 'Falta',
  rescheduled: 'Remarcada'
}

function dayIndex(date) {
  return new Date(date + 'T12:00:00Z').getUTCDay()
}

function shiftMonth(date, amount) {
  const next = new Date(date.slice(0, 7) + '-01T12:00:00Z')
  next.setUTCMonth(next.getUTCMonth() + amount)
  const range = monthRange(next.toISOString().slice(0, 7))
  if (!range) return date
  const day = Math.min(Number(date.slice(-2)), Number(range.end.slice(-2)))
  return range.start.slice(0, 8) + String(day).padStart(2, '0')
}

function minutes(hhmm) {
  const [hour, minute] = hhmm.split(':').map(Number)
  return hour * 60 + minute
}

function clock(value) {
  const hour = String(Math.floor(value / 60)).padStart(2, '0')
  const minute = String(value % 60).padStart(2, '0')
  return `${hour}:${minute}`
}

function compareLessons(a, b) {
  return a.date.localeCompare(b.date) || a.time.localeCompare(b.time)
}

function isUpcoming(lesson, ctx) {
  return lesson.status === 'scheduled' && !lessonEnded(lesson, ctx)
}

function lessonInterval(lesson) {
  const start = minutes(lesson.time)
  return [start, start + lesson.duration]
}

function busyIntervals(day, state, ignoreId) {
  const dates = [addDays(day, -1), day, addDays(day, 1)]
  const offsets = new Map(dates.map((date, index) => [date, (index - 1) * 1440]))
  const lessons = state.lessons.filter(lesson =>
    offsets.has(lesson.date) && lesson.id !== ignoreId && lesson.status === 'scheduled')
  const blocks = state.blocks.filter(block => offsets.has(block.date))
  const interval = (item, kind, [start, end]) => {
    const offset = offsets.get(item.date)
    return { item, kind, from: start + offset, to: end + offset, end }
  }
  return [
    ...lessons.map(lesson => interval(lesson, 'lesson', lessonInterval(lesson))),
    ...blocks.map(block => interval(block, 'block', [minutes(block.start), minutes(block.end)]))
  ].sort((a, b) => a.from - b.from)
}

function busyDescription({ item, kind, end }, state) {
  return scheduleConflict({
    kind, date: item.date, start: item.time || item.start, end: clock(end % 1440),
    endDate: end >= 1440 ? addDays(item.date, 1) : item.date,
    studentName: state.students.find(student => student.id === item.studentId)?.name,
    blockReason: item.reason
  })
}

function freeIntervals(date, ctx) {
  if (date < ctx.today) return []
  const current = date === ctx.today ? Math.ceil(minutes(ctx.localTime) / 15) * 15 : 0
  const busy = busyIntervals(date, ctx.state)
  const periods = ctx.state.settings.availability.filter(hours => hours.day === dayIndex(date))
  const ranges = []
  for (const period of periods) {
    let cursor = Math.max(minutes(period.start), current)
    const end = minutes(period.end)
    for (const { from: busyStart, to: busyEnd } of busy) {
      if (busyEnd <= cursor) continue
      if (busyStart >= end) break
      if (busyStart > cursor) ranges.push([cursor, busyStart])
      cursor = Math.max(cursor, busyEnd)
    }
    if (cursor < end) ranges.push([cursor, end])
  }
  return ranges
}

function mapsLink(address) {
  return 'https://waze.com/ul?q=' + encodeURIComponent(address) + '&navigate=yes'
}

const mapPin = '<i class="glyph agenda-map-pin" aria-hidden="true"></i>'

function statusBadge(lesson, ctx) {
  const pending = lesson.status === 'scheduled' && !isUpcoming(lesson, ctx)
  const css = pending ? 'is-pending' : 'is-' + lesson.status
  return `<span class="badge agenda-status ${e(css)}">${pending ? 'Pendente' : statusLabels[lesson.status]}</span>`
}

function inDaySchedule(lesson) {
  return lesson.status === 'scheduled' || lesson.status === 'completed'
}

function appearsOnDate(lesson, date) {
  if (lesson.date === date) return true
  return inDaySchedule(lesson) &&
    lesson.date === addDays(date, -1) && lessonInterval(lesson)[1] > 1440
}

function lessonRow(lesson, ctx, date) {
  const student = ctx.state.students.find(item => item.id === lesson.studentId)
  const [, end] = lessonInterval(lesson)
  const continued = lesson.date !== date
  const startLabel = continued ? '00:00' : lesson.time
  const endLabel = clock(end % 1440) + (end >= 1440 && !continued ? ' do dia seguinte' : '')
  const location = lesson.location === 'online' ? 'Aula online' : lesson.address || 'Aula presencial'
  return `
    <li class="agenda-event">
      <div class="agenda-event-time"><strong>${e(startLabel)}</strong><span>${endLabel}</span></div>
      <div class="agenda-event-main">
        <button type="button" class="agenda-text-btn" data-lesson="${e(lesson.id)}">${e(student?.name || 'Aluno')}</button>
        <span>${e(lesson.subject || 'Matéria a definir')} · ${e(location)}</span>
        ${continued ? '<span class="agenda-series">Continua da véspera</span>' : lesson.seriesId ? '<span class="agenda-series">Aula semanal</span>' : ''}
      </div>
      <div class="agenda-event-actions">
        ${statusBadge(lesson, ctx)}
        ${inDaySchedule(lesson) && lesson.address && lesson.location !== 'online' ? `<a class="agenda-map" href="${e(mapsLink(lesson.address))}"
          target="_blank" rel="noopener noreferrer" aria-label="Abrir no Waze" title="Abrir no Waze">${mapPin}</a>` : ''}
      </div>
    </li>`
}

function isAllDayBlock(block) {
  return block.start === '00:00' && block.end === '24:00'
}

function blockRow(block) {
  const allDay = isAllDayBlock(block)
  return `
    <li class="agenda-event agenda-block${allDay ? ' agenda-block-all-day' : ''}">
      ${allDay ? '' : `<div class="agenda-event-time"><strong>${e(block.start)}</strong><span>${e(block.end === '24:00' ? '00:00' : block.end)}</span></div>`}
      <div class="agenda-event-main">
        <button type="button" class="agenda-text-btn" data-block="${e(block.id)}">${e(block.reason || (allDay ? 'Dia bloqueado' : 'Horário bloqueado'))}</button>
      </div>
      <div class="agenda-event-actions"><span class="badge agenda-status">${allDay ? 'Dia todo' : 'Bloqueio'}</span></div>
    </li>`
}

function eventList(date, ctx) {
  const lessons = ctx.state.lessons.filter(lesson => appearsOnDate(lesson, date))
  const history = lessons.filter(lesson => !inDaySchedule(lesson)).sort(compareLessons)
  const blocks = ctx.state.blocks.filter(block => block.date === date)
  const rows = [
    ...lessons.filter(inDaySchedule).map(lesson => [lesson.date === date ? lesson.time : '00:00', lessonRow(lesson, ctx, date)]),
    ...blocks.map(block => [block.start, blockRow(block)])
  ].sort((a, b) => a[0].localeCompare(b[0]))
  const schedule = rows.length
    ? `<ul class="agenda-events">${rows.map(([, html]) => html).join('')}</ul>`
    : '<p class="empty agenda-day-empty">Nenhuma aula ou bloqueio para este dia.</p>'
  return schedule + (history.length ? `
    <details class="agenda-day-history" data-day-history>
      <summary>Histórico do dia (${history.length})</summary>
      <ul class="agenda-events">${history.map(lesson => lessonRow(lesson, ctx, date)).join('')}</ul>
    </details>` : '')
}

function lessonCountsByDate(lessons) {
  const counts = new Map()
  const countLesson = day => counts.set(day, (counts.get(day) ?? 0) + 1)
  for (const lesson of lessons) {
    if (!inDaySchedule(lesson)) continue
    countLesson(lesson.date)
    if (lessonInterval(lesson)[1] > 1440) countLesson(addDays(lesson.date, 1))
  }
  return counts
}

const blockedDayMark = '<span class="agenda-day-blocked-mark" aria-hidden="true"></span>'

function monthGrid(date, today, counts, blockedDays) {
  const { start, end } = monthRange(date.slice(0, 7))
  const offset = (dayIndex(start) + 6) % 7
  const length = Math.ceil((offset + Number(end.slice(-2))) / 7) * 7
  const weekdays = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']
  const dates = Array.from({ length }, (_, index) => addDays(start, index - offset))
  return `<div class="agenda-month-grid" role="group" aria-label="Dias do mês" aria-description="Use as setas para navegar pelas datas.">
    ${weekdays.map(weekday => `<div class="agenda-month-weekday" aria-hidden="true">${weekday}</div>`).join('')}
    ${dates.map(day => {
      if (!validDate(day)) return '<div aria-hidden="true"></div>'
      const count = counts.get(day) ?? 0
      const countLabel = count === 1 ? 'aula' : 'aulas'
      const blocked = blockedDays.has(day)
      const selected = day === date
      const isToday = day === today
      const outside = day < start || day > end
      const wording = `${count} ${countLabel}`
      const status = blocked ? (count ? wording + ', dia todo bloqueado' : 'dia todo bloqueado') : wording
      const label = `${dateLabel(day, longDate)}, ${status}`
      return `<button type="button" class="agenda-month-day${selected ? ' is-selected' : ''}${isToday ? ' is-today' : ''}${outside ? ' is-outside' : ''}${blocked ? ' is-blocked' : ''}"
        data-day="${day}" tabindex="${selected ? 0 : -1}" aria-pressed="${selected}" ${isToday ? 'aria-current="date"' : ''} ${blocked ? 'title="Dia todo bloqueado"' : ''} aria-label="${e(label)}">
        <span class="agenda-month-number">${Number(day.slice(-2))}</span>
        ${blocked ? blockedDayMark : count ? `<span class="agenda-month-count" aria-hidden="true"><span class="agenda-month-count-number">${count}</span><span class="agenda-month-count-label">${countLabel}</span></span>` : ''}
      </button>`
    }).join('')}
  </div>`
}

function connectMonthPicker(panel, date, today, chooseDate) {
  const activeMonth = date.slice(0, 7)
  const months = panel.querySelector('.agenda-month-options')
  const yearLabel = panel.querySelector('[data-jump-year-label]')
  const previousYear = panel.querySelector('[data-jump-year="-1"]')
  const nextYear = panel.querySelector('[data-jump-year="1"]')
  let year = Number(date.slice(0, 4))

  const drawMonths = () => {
    yearLabel.textContent = year
    previousYear.disabled = year === 1
    nextYear.disabled = year === 9999
    months.innerHTML = Array.from({ length: 12 }, (_, index) => {
      const month = `${String(year).padStart(4, '0')}-${String(index + 1).padStart(2, '0')}`
      const start = month + '-01'
      const selected = month === activeMonth
      return `<button class="btn${selected ? ' subtle' : ''}" type="button" data-jump-month="${month}"
        aria-pressed="${selected}" aria-label="${e(dateLabel(start, monthAndYear))}"${selected ? ' autofocus' : ''}>
        ${e(dateLabel(start, { month: 'short' }).replace('.', ''))}</button>`
    }).join('')
  }

  panel.onbeforetoggle = event => {
    if (event.newState !== 'open') return
    year = Number(date.slice(0, 4))
    drawMonths()
  }
  previousYear.onclick = () => { year -= 1; drawMonths() }
  nextYear.onclick = () => { year += 1; drawMonths() }
  months.onclick = event => {
    const button = event.target.closest('[data-jump-month]')
    if (!button) return
    const month = button.dataset.jumpMonth
    const day = month === activeMonth ? date : today.startsWith(month) ? today : month + '-01'
    panel.hidePopover()
    chooseDate(day, '[data-date-trigger]')
  }
}

function upcomingList(ctx) {
  const upcoming = ctx.state.lessons.filter(lesson => isUpcoming(lesson, ctx)).sort(compareLessons).slice(0, 5)
  if (!upcoming.length) return '<p class="empty">Nenhuma próxima aula marcada.</p>'
  return `<ul class="agenda-upcoming">${upcoming.map(lesson => {
    const student = ctx.state.students.find(item => item.id === lesson.studentId)
    return `<li><button type="button" class="agenda-text-btn" data-upcoming="${e(lesson.id)}">${e(student?.name || 'Aluno')}</button>
          <span>${e(dateLabel(lesson.date, shortDate))} · ${e(lesson.time)}</span></li>`
  }).join('')}</ul>`
}

export function renderAgenda(root, ctx) {
  if (validDate(ctx.params?.date)) selectedDate = ctx.params.date
  selectedDate ||= ctx.today
  const date = selectedDate
  const ranges = freeIntervals(date, ctx)
  const monthTitle = dateLabel(date, monthAndYear).replace(/^./, letter => letter.toUpperCase())
  const compactMonthTitle = dateLabel(date, { month: 'short', year: 'numeric' }).replace(/^./, letter => letter.toUpperCase())
  const counts = lessonCountsByDate(ctx.state.lessons)
  const blockedDays = new Set(ctx.state.blocks.filter(isAllDayBlock).map(block => block.date))
  const canSchedule = ctx.state.students.some(student => student.active)
  const dayHeading = date === ctx.today
    ? `Hoje, ${dateLabel(date, { day: 'numeric', month: 'long' })}`
    : dateLabel(date, longDate)
  root.innerHTML = `
    <div class="page-actions page-create-actions">
      <button type="button" class="btn subtle" data-fixed-schedule>Escala fixa</button>
      <button type="button" class="icon-btn agenda-block-action" data-create-block aria-label="Bloquear horário" title="Bloquear horário">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M10 13l4 4m0-4-4 4"/></svg>
      </button>
      <button type="button" class="btn primary page-create" data-new-lesson>Nova aula</button>
    </div>
    <div class="agenda-layout">
      <section class="card agenda-calendar" aria-label="Calendário">
        <div class="agenda-toolbar">
          <button class="agenda-date-trigger" type="button" data-date-trigger popovertarget="agenda-jump-panel"
            aria-label="${e(monthTitle + ' · Escolher mês e ano')}">
            <span class="agenda-date-full">${e(monthTitle)}</span><span class="agenda-date-compact">${e(compactMonthTitle)}</span>
          </button>
          <div class="agenda-popover agenda-month-picker" id="agenda-jump-panel" popover="auto" role="group" aria-label="Escolher mês e ano">
            <div class="agenda-nav agenda-year-nav">
              <button class="icon-btn agenda-arrow" type="button" data-jump-year="-1" aria-label="Ano anterior"></button>
              <strong data-jump-year-label aria-live="polite"></strong>
              <button class="icon-btn agenda-arrow" type="button" data-jump-year="1" aria-label="Próximo ano"></button>
            </div>
            <div class="agenda-month-options"></div>
          </div>
          <div class="agenda-nav">
            <button type="button" class="icon-btn agenda-arrow" data-shift="-1" aria-label="Mês anterior"></button>
            <button type="button" class="btn agenda-today" data-today>Hoje</button>
            <button type="button" class="icon-btn agenda-arrow" data-shift="1" aria-label="Próximo mês"></button>
          </div>
        </div>
        ${monthGrid(date, ctx.today, counts, blockedDays)}
        <div class="agenda-day-panel">
          <h2 class="agenda-day-heading"><time datetime="${e(date)}">${e(dayHeading)}</time></h2>
          ${eventList(date, ctx)}
        </div>
      </section>
      <aside class="agenda-sidebar">
        <section class="card agenda-sidecard">
          <div class="card-head"><h2>Horários livres</h2></div>
          <p class="agenda-side-date muted">${e(dateLabel(date, shortDate))}</p>
          ${ranges.length ? `<div class="agenda-slots">${ranges.map(([from, to]) => `
            <button type="button" class="agenda-slot" data-free="${clock(from)}" aria-label="Agendar às ${clock(from)}">
              <span>${clock(from)} – ${clock(to)}</span><span aria-hidden="true">+</span>
            </button>`).join('')}</div>` : `<p class="empty">${date < ctx.today ? 'Este dia já passou.' : 'Sem horários livres no período de atendimento.'}</p>`}
        </section>
        <section class="card agenda-sidecard">
          <div class="card-head"><h2>Próximas aulas</h2></div>
          ${upcomingList(ctx)}
        </section>
      </aside>
    </div>`

  const chooseDate = (day, control) => {
    if (!validDate(day)) return
    selectedDate = day
    if (ctx.params?.date) delete ctx.params.date
    renderAgenda(root, ctx)
    root.querySelector(control)?.focus({ preventScroll: true })
  }
  const selectDay = day => chooseDate(day, `[data-day="${day}"]`)
  root.querySelectorAll('[data-day]').forEach(button => {
    button.onclick = () => selectDay(button.dataset.day)
    button.onkeydown = event => {
      const offset = dayKeyOffsets.get(event.key)
      if (!offset || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      selectDay(addDays(button.dataset.day, offset))
    }
  })
  root.querySelectorAll('[data-shift]').forEach(button => {
    const amount = Number(button.dataset.shift)
    button.onclick = () => {
      chooseDate(shiftMonth(date, amount), `[data-shift="${amount}"]`)
    }
  })
  root.querySelector('[data-today]').onclick = () => chooseDate(ctx.today, '[data-today]')
  connectMonthPicker(root.querySelector('#agenda-jump-panel'), date, ctx.today, chooseDate)
  const showCreate = (studentId, time) => {
    if (!canSchedule) {
      const dialog = ctx.dialog('Cadastre um aluno', '<p>Você precisa de um aluno ativo para marcar uma aula.</p><div class="actions"><button type="button" class="btn primary" data-students>Ir para Alunos</button></div>')
      dialog.querySelector('[data-students]').onclick = () => {
        dialog.close()
        ctx.navigate('students')
      }
      return
    }
    openLesson(ctx, { date, studentId, time })
  }
  root.querySelector('[data-new-lesson]').onclick = () => showCreate()
  root.querySelector('[data-fixed-schedule]').onclick = () => ctx.navigate('fixed')
  if (ctx.params?.newFixed === '1') {
    delete ctx.params.newFixed
    history.replaceState(history.state, '', '#agenda')
    if (canSchedule) openLesson(ctx, { date: ctx.today, fixed: true })
    else showCreate()
  }
  root.querySelectorAll('[data-free]').forEach(button => button.onclick = () => showCreate(undefined, button.dataset.free))
  root.querySelector('[data-create-block]').onclick = () => {
    const dialog = openBlock(ctx, { date })
    dialog.addEventListener('close', () => {
      root.querySelector('[data-create-block]')?.focus({ preventScroll: true })
    }, { once: true })
  }
  root.querySelectorAll('[data-block]').forEach(button => {
    button.onclick = () => openBlock(ctx, ctx.state.blocks.find(block => block.id === button.dataset.block))
  })
  root.querySelectorAll('[data-lesson], [data-upcoming]').forEach(button => {
    button.onclick = () => showLesson(ctx, ctx.state.lessons.find(lesson => lesson.id === (button.dataset.lesson || button.dataset.upcoming)))
  })
  if (ctx.params?.studentId) {
    const studentId = ctx.params.studentId
    delete ctx.params.studentId
    showCreate(studentId)
  }
}

function showLesson(ctx, lesson) {
  const student = ctx.state.students.find(item => item.id === lesson.studentId)
  const location = lesson.location === 'online' ? 'Aula online' : lesson.address || 'Aula presencial'
  const address = lesson.address && lesson.location !== 'online' ? `<a class="agenda-address" href="${e(mapsLink(lesson.address))}"
    target="_blank" rel="noopener noreferrer" title="Abrir no Waze">${mapPin}<span>${e(location)}</span></a>` : e(location)
  const edit = isUpcoming(lesson, ctx)
  const series = (ctx.state.fixedSeries || []).find(item => item.id === lesson.fixedSeriesId && item.studentId === lesson.studentId &&
    lesson.date >= item.startDate && lesson.date <= item.endDate && (!item.endedOn || lesson.date < item.endedOn))
  const editSeries = edit && series && !lesson.originalId && !lesson.replacementId
  const pending = lesson.status === 'scheduled' && !edit
  const action = edit
    ? '<button type="button" class="btn primary" data-edit>Editar aula</button><button type="button" class="btn subtle" data-change>Cancelar ou remarcar</button>'
    : pending
      ? '<button type="button" class="btn primary" data-confirm>A confirmar</button>'
      : '<button type="button" class="btn primary" data-change>Editar resultado</button>'
  const dialog = ctx.dialog(student?.name || 'Aula', `
    <div class="agenda-lesson-detail">
      ${statusBadge(lesson, ctx)}
      <div><strong>${e(lesson.subject || 'Matéria a definir')}</strong>
        <p><time datetime="${e(lesson.date + 'T' + lesson.time)}">${e(weekdayDateTime(lesson.date, lesson.time))}</time> · ${e(lesson.duration)}&nbsp;min</p>
      </div>
      <div><span>Local</span><p>${address}</p></div>
      <div><span>${lesson.chargeCents == null ? 'Valor previsto' : 'Valor da aula'}</span><p>${e(brl(lesson.chargeCents ?? lesson.estimateCents))}</p></div>
      ${lesson.actualDuration != null && lesson.actualDuration !== lesson.duration ? `<div><span>Duração real</span><p>${e(lesson.actualDuration)} min</p></div>` : ''}
      ${lesson.tariffName ? `<div><span>Ajuste de preço</span><p>${e(lesson.tariffName)} (${e(tariffLabel(lesson.adjustmentPercent, lesson.adjustmentCentsPerHour, lesson.adjustmentType))})</p></div>` : ''}
      ${lesson.reason ? `<div><span>Motivo</span><p>${e(lesson.reason)}</p></div>` : ''}
      ${editSeries ? '<p class="muted">Cancelar, remarcar ou excluir esta aula não altera o horário fixo.</p>' : ''}
    </div>
    <div class="actions agenda-detail-actions">${action}<button type="button" class="btn danger" data-remove-lesson>Excluir aula</button></div>`)
  dialog.querySelector('[data-remove-lesson]').onclick = () => confirmRemoval(ctx, dialog, {
    title: 'Excluir aula', action: 'lesson.delete', id: lesson.id,
    description: `${editSeries ? 'Somente esta aula será excluída; o horário fixo permanece na escala. ' : ''}Esta aula será excluída permanentemente. Antes, desfaça pagamentos, cobranças, resultados e toda a sequência de remarcações vinculados a ela.`,
    message: 'Aula excluída.'
  })
  dialog.querySelector('[data-edit]')?.addEventListener('click', () => {
    dialog.close()
    if (!editSeries) return openLesson(ctx, lesson)
    const choice = ctx.dialog('Editar aula fixa', `
      <div class="stack"><p>O que deseja alterar?</p>
        <button type="button" class="btn subtle" data-edit-one>Somente esta aula</button>
        <button type="button" class="btn subtle" data-edit-fixed>Horário fixo</button>
        <p class="muted">No horário fixo, você escolhe se as próximas aulas também serão atualizadas.</p>
      </div>`)
    choice.querySelector('[data-edit-one]').onclick = () => { choice.close(); openLesson(ctx, lesson) }
    choice.querySelector('[data-edit-fixed]').onclick = () => { choice.close(); openFixedSeriesEditor(ctx, series, lesson.date) }
  })
  dialog.querySelector('[data-change]')?.addEventListener('click', () => {
    dialog.close()
    openLessonResolution(lesson, ctx, { future: !lessonEnded(lesson, ctx) })
  })
  dialog.querySelector('[data-confirm]')?.addEventListener('click', () => {
    dialog.close()
    ctx.navigate('lessons', { tab: 'review', lessonId: lesson.id })
  })
}

function tariffLabel(percent, amountCents, type) {
  return type === 'fixed' ? `+${brl(amountCents)}/hora` : `${percent > 0 ? '+' : ''}${percent ?? 0}%`
}

function proposeTime(ctx, date) {
  return clock(freeIntervals(date, ctx)[0]?.[0] ?? 9 * 60)
}

function openLesson(ctx, original) {
  const state = ctx.state
  const options = state.students.filter(student => student.active || student.id === original.studentId)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
  const selected = options.find(student => student.id === original.studentId)
  const date = original.date || ctx.today
  const time = original.time || proposeTime(ctx, date)
  const studentDuration = isLessonDuration(selected?.duration) ? selected.duration : defaultLessonDuration
  const duration = original.duration ?? studentDuration
  const location = original.location || 'presencial'
  const addressFor = student => original.id && student?.id === original.studentId && location !== 'online'
    ? original.address ?? student?.address ?? ''
    : student?.address ?? ''
  const dialog = ctx.dialog(original.id ? 'Editar aula' : 'Nova aula', `
    <form class="agenda-form stack">
      <div class="field-grid">
        ${original.id ? '' : `<label class="field wide">Repetição<select name="recurrence"><option value="one">Aula avulsa</option><option value="fixed" ${original.fixed ? 'selected' : ''}>Aula fixa por semestre</option></select></label>`}
        <label class="field wide">Aluno<select name="studentId" required>
          <option value="">Selecione um aluno</option>
          ${options.map(student => `<option value="${e(student.id)}" ${student.id === selected?.id ? 'selected' : ''}>${e(student.name)}</option>`).join('')}
        </select></label>
        ${subjectField(state.settings.subjects, original.subject)}
        <label class="field"><span data-date-label>Data</span><input type="date" name="date" value="${e(date)}" required><small class="muted" data-fixed-weekday hidden></small></label>
        <label class="field">Início<input type="time" name="time" value="${e(time)}" required></label>
        ${original.id ? '' : `<label class="field wide" data-fixed-until hidden>Último dia do período<input type="date" name="fixedUntil" disabled><small class="muted">Até 104 semanas. A escala organiza as aulas por semestre.</small></label>`}
        <label class="field">Duração em minutos<input type="number" name="duration" ${durationInputRules(original.duration)} value="${e(duration)}" required></label>
        <label class="field">Valor por hora em R$<input name="rate" inputmode="decimal" value="${e(moneyInput(original.rateCents ?? selected?.rateCents))}" required></label>
        <label class="field wide">Local<select name="location">
          <option value="presencial" ${location === 'online' ? '' : 'selected'}>Presencial</option>
          <option value="online" ${location === 'online' ? 'selected' : ''}>Online</option>
        </select></label>
        <div class="field wide" data-location-field ${location === 'online' ? 'hidden' : ''}>
          <label for="lesson-address">Endereço</label>
          <input id="lesson-address" name="address" value="${e(addressFor(selected))}" maxlength="400" autocomplete="off" aria-describedby="lesson-address-hint" ${location === 'online' ? 'disabled' : ''}>
          <small class="muted" id="lesson-address-hint" hidden>A ficha do aluno está sem endereço.</small>
        </div>
        ${original.id ? '' : '<div class="wide agenda-exceptions" data-exceptions hidden></div>'}
      </div>
      <div class="agenda-estimate"><span data-estimate-label>Valor previsto por aula</span><strong data-estimate>${brl(0)}</strong><small data-tariff></small></div>
      <p class="notice agenda-form-warning" data-conflict hidden role="status"></p>
      <p class="notice agenda-form-warning" data-error hidden role="alert" tabindex="-1"></p>
      <div class="actions agenda-form-actions">
        <button type="button" class="btn subtle" data-close>Voltar</button>
        <button type="submit" class="btn primary">${original.id ? 'Salvar alterações' : 'Salvar na agenda'}</button>
      </div>
    </form>`)
  const form = dialog.querySelector('form')
  const selectedSubject = connectSubjectField(form)
  const field = name => form.elements.namedItem(name)
  const recurrence = field('recurrence')
  const fixedUntil = form.querySelector('[data-fixed-until]')
  const exceptionBox = form.querySelector('[data-exceptions]')
  const warning = form.querySelector('[data-conflict]')
  const address = field('address')
  const addressField = form.querySelector('[data-location-field]')
  const addressHint = form.querySelector('#lesson-address-hint')
  const chosenStudent = () => options.find(student => student.id === field('studentId').value)
  const semesterEnd = date => date ? `${date.slice(0, 4)}-${Number(date.slice(5, 7)) <= 6 ? '06-30' : '12-31'}` : ''
  const countWeeks = () => {
    if (recurrence?.value !== 'fixed' || !field('date').value || !field('fixedUntil').value) return 1
    return Math.max(0, Math.min(104, Math.floor((Date.parse(field('fixedUntil').value + 'T00:00:00Z') - Date.parse(field('date').value + 'T00:00:00Z')) / 604800000) + 1))
  }
  const syncAddressHint = student => {
    addressHint.hidden = !student || Boolean(student.address || address.value.trim())
  }
  const syncEstimate = () => {
    const date = field('date').value
    const time = field('time').value
    const duration = Number(field('duration').value)
    const repeating = recurrence?.value === 'fixed'
    const dates = date ? [date] : []
    if (repeating && date) {
      const skip = new Set(Array.from(form.querySelectorAll('[name="exception"]:checked'), input => input.value))
      dates.length = 0
      for (let i = 0; i < countWeeks(); i++) {
        const occurrence = addDays(date, i * 7)
        if (!skip.has(occurrence)) dates.push(occurrence)
      }
    }
    const sameSchedule = original.id && date === original.date && time === original.time
    const rate = valueCents(field('rate').value)
    const tariff = sameSchedule
      ? { name: original.tariffName, percent: original.adjustmentPercent, amountCents: original.adjustmentCentsPerHour, type: original.adjustmentType }
      : selectTariff(state.settings, dates[0], time, rate)
    const estimate = calculateLessonCharge(rate, duration, tariff?.percent ?? 0, tariff?.amountCents ?? 0)
    const validDuration = isLessonDuration(duration) || duration === original.duration
    form.querySelector('[data-estimate-label]').textContent = repeating ? 'Valor previsto da primeira aula' : 'Valor previsto por aula'
    form.querySelector('[data-estimate]').textContent = dates.length && validDuration && Number.isFinite(estimate) ? brl(estimate) : '—'
    form.querySelector('[data-tariff]').textContent = tariff?.name ? `${tariff.name} (${tariffLabel(tariff.percent, tariff.amountCents, tariff.type)})` : ''
    const start = time ? minutes(time) : 0
    const collisions = time && validDuration ? dates.flatMap(day => {
      const busy = busyIntervals(day, ctx.state, original.id).find(({ from, to }) => start < to && start + duration > from)
      return busy ? [{ day, busy }] : []
    }) : []
    warning.hidden = !collisions.length
    if (!collisions.length) {
      warning.textContent = ''
      return
    }
    const [{ day, busy }] = collisions
    const others = collisions.length - 1
    const more = others ? ` A série tem conflito em mais ${others} ${others === 1 ? 'data' : 'datas'}.` : ''
    const labelOptions = recurrence?.value === 'fixed' ? { day: '2-digit', month: '2-digit', year: 'numeric' } : shortDate
    const guidance = repeating ? `Escolha outro horário ou pule a ocorrência de ${dateLabel(day, labelOptions)}.` : 'Escolha outro horário.'
    warning.textContent = `${busyDescription(busy, ctx.state)}${more} ${guidance}`
  }
  const syncExceptions = changed => {
    if (!recurrence) return
    const enabled = recurrence.value === 'fixed'
    const date = field('date').value
    const fixed = recurrence.value === 'fixed'
    form.querySelector('[data-date-label]').textContent = fixed ? 'Primeira aula' : 'Data'
    const weekdayHint = form.querySelector('[data-fixed-weekday]')
    weekdayHint.hidden = !fixed || !validDate(date)
    weekdayHint.textContent = weekdayHint.hidden ? '' : `Dia da semana: ${dateLabel(date, { weekday: 'long' })}`
    fixedUntil.hidden = !fixed
    field('fixedUntil').disabled = !fixed
    field('fixedUntil').required = fixed
    if (fixed && date) {
      const end = semesterEnd(date)
      field('fixedUntil').min = date
      field('fixedUntil').max = addDays(date, 727)
      const chosen = field('fixedUntil').value
      if (changed !== 'fixedUntil' && (!chosen || ((changed === 'date' || changed === 'recurrence') && (chosen < date || chosen > field('fixedUntil').max)))) field('fixedUntil').value = end
    }
    const count = countWeeks()
    exceptionBox.hidden = !enabled || !date || count < 1
    const skip = new Set(Array.from(form.querySelectorAll('[name="exception"]:checked'), input => input.value))
    exceptionBox.innerHTML = exceptionBox.hidden ? '' : `
      <details><summary>Pular datas da série</summary><div class="agenda-check-grid">${Array.from({ length: count }, (_, i) => {
        const day = addDays(date, i * 7)
        const dateOptions = fixed ? { day: '2-digit', month: '2-digit', year: 'numeric' } : shortDate
        return `<label><input type="checkbox" name="exception" value="${day}" ${skip.has(day) ? 'checked' : ''}> ${e(dateLabel(day, dateOptions))}</label>`
      }).join('')}</div></details>`
  }
  field('studentId').onchange = () => {
    const student = chosenStudent()
    address.value = addressFor(student)
    syncAddressHint(student)
    if (!student) return
    field('rate').value = moneyInput(student.rateCents)
    field('duration').value = isLessonDuration(student.duration) ? student.duration : defaultLessonDuration
    syncEstimate()
  }
  field('location').onchange = () => {
    const online = field('location').value === 'online'
    addressField.hidden = online
    address.disabled = online
  }
  address.oninput = () => syncAddressHint(chosenStudent())
  form.addEventListener('input', event => {
    errors(form)
    if (['date', 'recurrence', 'fixedUntil'].includes(event.target.name)) syncExceptions(event.target.name)
    syncEstimate()
  })
  syncAddressHint(selected)
  syncExceptions()
  syncEstimate()
  form.querySelector('[data-close]').onclick = () => dialog.close()
  form.onsubmit = async event => {
    event.preventDefault()
    const formData = new FormData(form)
    const submit = form.querySelector('[type="submit"]')
    submit.disabled = true
    try {
      const rateCents = valueCents(formData.get('rate'))
      if (!Number.isFinite(rateCents)) throw new Error('Informe o valor por hora, como 95,50.')
      const record = {
        studentId: formData.get('studentId'), date: formData.get('date'), time: formData.get('time'),
        duration: Number(formData.get('duration')), rateCents,
        location: formData.get('location'), subject: selectedSubject(),
        address: formData.get('location') === 'online' ? '' : formData.get('address')
      }
      if (original.id) record.id = original.id
      if (formData.get('recurrence') === 'fixed') {
        record.fixedUntil = formData.get('fixedUntil')
        record.exceptions = formData.getAll('exception')
        const dates = Array.from({ length: countWeeks() }, (_, i) => addDays(record.date, i * 7)).filter(day => !record.exceptions.includes(day))
        if (!dates.length) throw new Error('Mantenha pelo menos uma data na agenda.')
        const conflict = warning.hidden ? '' : warning.textContent
        const semesters = new Set(dates.map(day => `${day.slice(0, 4)}-${Number(day.slice(5, 7)) <= 6 ? '1' : '2'}`))
        const dateOptions = { day: '2-digit', month: '2-digit', year: 'numeric' }
        const confirmation = ctx.dialog('Confirmar aulas fixas', `
          <form class="stack"><p>Serão criadas <strong>${dates.length} ${dates.length === 1 ? 'aula' : 'aulas'}</strong> até ${e(dateLabel(record.fixedUntil, dateOptions))}. O horário aparecerá na escala semanal.</p>
            ${semesters.size > 1 ? `<p class="muted">A escala será organizada em ${semesters.size} semestres. Alterações e encerramentos são feitos em cada semestre separadamente.</p>` : ''}
            <details><summary>Ver datas</summary><p>${dates.map(day => e(dateLabel(day, dateOptions))).join(' · ')}</p></details>
            ${conflict ? `<p class="notice">${e(conflict)}</p>` : ''}
            <p class="notice" data-error hidden role="alert"></p>
            <div class="actions"><button type="button" class="btn subtle" data-back>Voltar</button><button type="submit" class="btn primary" ${conflict ? 'disabled' : ''}>Criar aulas fixas</button></div>
          </form>`)
        const confirmForm = confirmation.querySelector('form')
        confirmForm.querySelector('[data-back]').onclick = () => confirmation.close()
        confirmForm.onsubmit = async confirmEvent => {
          confirmEvent.preventDefault()
          const button = confirmForm.querySelector('[type="submit"]')
          button.disabled = true
          try {
            const result = await ctx.write('lesson.create', record)
            selectedDate = result.lessons[0].date
            if (ctx.params?.date) delete ctx.params.date
            confirmation.close(); dialog.close(); ctx.redraw(); ctx.toast('Aulas fixas adicionadas à agenda.')
          } catch (error) {
            if (error.code === 'OUTDATED') {
              confirmation.close(); dialog.close(); ctx.redraw(); ctx.toast('A agenda mudou. Revise as aulas fixas novamente.')
            } else errors(confirmForm, error)
          } finally { button.disabled = false }
        }
        return
      }
      const result = await ctx.write(original.id ? 'lesson.edit' : 'lesson.create', record)
      selectedDate = result?.lessons?.[0]?.date || record.date
      if (ctx.params?.date) delete ctx.params.date
      dialog.close()
      ctx.redraw()
      ctx.toast(original.id ? 'Aula atualizada.' : 'Aula adicionada à agenda.')
    } catch (error) {
      errors(form, error)
      if (error.status === 409) warning.hidden = true
      form.querySelector('[data-error]').focus()
    } finally {
      submit.disabled = false
    }
  }
}

function openBlock(ctx, block) {
  const allDay = isAllDayBlock(block)
  const start = !allDay && block.start ? block.start : proposeTime(ctx, block.date)
  const end = !allDay && block.end ? block.end : clock(Math.min(minutes(start) + 60, 1440))
  const dialog = ctx.dialog(block.id ? 'Editar bloqueio' : 'Bloquear horário', `
    <form class="agenda-form stack">
      <div class="field-grid">
        <label class="field wide">Data<input type="date" name="date" value="${e(block.date)}" required></label>
        <label class="checkbox-label wide"><input type="checkbox" name="allDay" ${allDay ? 'checked' : ''}> Bloquear o dia todo</label>
        <fieldset class="form-fields field-grid wide" data-block-hours ${allDay ? 'hidden disabled' : ''}>
          <label class="field">Início<input type="time" name="start" value="${e(start)}" required></label>
          <label class="field">Fim<input type="time" name="end" value="${e(end === '24:00' ? '00:00' : end)}" required></label>
        </fieldset>
        <label class="field wide">Motivo<input name="reason" maxlength="120" value="${e(block.reason || '')}" placeholder="Ex. compromisso"></label>
      </div>
      <p class="notice agenda-form-warning" data-error hidden role="alert"></p>
      <div class="actions agenda-form-actions">
        ${block.id ? '<button type="button" class="btn danger" data-remove>Remover bloqueio</button>' : '<button type="button" class="btn subtle" data-close>Voltar</button>'}
        <button type="submit" class="btn primary">Salvar bloqueio</button>
      </div>
    </form>`)
  const form = dialog.querySelector('form')
  const submit = form.querySelector('[type="submit"]')
  const fullDay = form.elements.namedItem('allDay')
  const hours = form.querySelector('[data-block-hours]')
  fullDay.onchange = () => {
    hours.hidden = fullDay.checked
    hours.disabled = fullDay.checked
  }
  function done(message) {
    dialog.close()
    ctx.redraw()
    ctx.toast(message)
  }
  form.querySelector('[data-close]')?.addEventListener('click', () => dialog.close())
  form.querySelector('[data-remove]')?.addEventListener('click', async event => {
    const button = event.currentTarget
    button.disabled = true
    submit.disabled = true
    try {
      await ctx.write('block.delete', { id: block.id })
      done('Bloqueio removido.')
    } catch (error) {
      errors(form, error)
    } finally {
      button.disabled = false
      submit.disabled = false
    }
  })
  form.onsubmit = async event => {
    event.preventDefault()
    const formData = new FormData(form)
    const start = fullDay.checked ? '00:00' : formData.get('start')
    const end = formData.get('end')
    const record = {
      date: formData.get('date'), start,
      end: fullDay.checked || (end === '00:00' && start !== '00:00') ? '24:00' : end,
      reason: formData.get('reason')
    }
    if (block.id) record.id = block.id
    submit.disabled = true
    try {
      await ctx.write('block.save', record)
      selectedDate = record.date
      if (ctx.params?.date) delete ctx.params.date
      done('Bloqueio salvo.')
    } catch (error) {
      errors(form, error)
    } finally {
      submit.disabled = false
    }
  }
  return dialog
}
