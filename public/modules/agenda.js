import { e, brl, dateLabel, addDays, connectSubjectField, defaultLessonDuration, durationInputRules,
  errors, isLessonDuration, moneyInput, subjectField, valueCents } from './ui.js'
import { openLessonResolution } from './operations.js'

let selectedDate
let view = 'week'

const shortDate = { day: 'numeric', month: 'short' }
const longDate = { weekday: 'long', day: 'numeric', month: 'long' }
const statusLabels = {
  scheduled: 'Marcada',
  completed: 'Realizada',
  cancelled: 'Cancelada',
  'no-show': 'Falta',
  rescheduled: 'Remarcada'
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false
  const date = new Date(value + 'T12:00:00Z')
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function dayIndex(date) {
  return new Date(date + 'T12:00:00Z').getUTCDay()
}

function startOfWeek(date) {
  return addDays(date, -((dayIndex(date) + 6) % 7))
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
  if (lesson.status !== 'scheduled') return false
  if (lesson.endsAt) return Date.parse(lesson.endsAt) > Date.now()
  return (
    lesson.date > ctx.today ||
    (lesson.date === ctx.today && minutes(lesson.time) + lesson.duration > minutes(ctx.localTime))
  )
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
  return [
    ...lessons.map(lesson => lessonInterval(lesson).map(point => point + offsets.get(lesson.date))),
    ...blocks.map(block => [minutes(block.start), minutes(block.end)].map(point => point + offsets.get(block.date)))
  ].sort((a, b) => a[0] - b[0])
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
    for (const [busyStart, busyEnd] of busy) {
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
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address)
}

function statusBadge(lesson, ctx) {
  const pending = lesson.status === 'scheduled' && !isUpcoming(lesson, ctx)
  const css = pending ? 'is-pending' : 'is-' + lesson.status
  return `<span class="badge agenda-status ${e(css)}">${pending ? 'Pendente' : statusLabels[lesson.status]}</span>`
}

function appearsOnDate(lesson, date) {
  if (lesson.date === date) return true
  return ['scheduled', 'completed'].includes(lesson.status) &&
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
        ${lesson.address && lesson.location !== 'online' ? `<a class="agenda-map" href="${e(mapsLink(lesson.address))}" target="_blank" rel="noopener noreferrer">Abrir mapa</a>` : ''}
      </div>
    </li>`
}

function blockRow(block) {
  return `
    <li class="agenda-event agenda-block">
      <div class="agenda-event-time"><strong>${e(block.start)}</strong><span>${e(block.end)}</span></div>
      <div class="agenda-event-main">
        <button type="button" class="agenda-text-btn" data-block="${e(block.id)}">${e(block.reason || 'Horário bloqueado')}</button>
      </div>
      <div class="agenda-event-actions"><span class="badge agenda-status">Bloqueio</span></div>
    </li>`
}

function eventList(date, ctx) {
  const lessons = ctx.state.lessons.filter(lesson => appearsOnDate(lesson, date))
  const blocks = ctx.state.blocks.filter(block => block.date === date)
  const rows = [
    ...lessons.map(lesson => [lesson.date === date ? lesson.time : '00:00', lessonRow(lesson, ctx, date)]),
    ...blocks.map(block => [block.start, blockRow(block)])
  ].sort((a, b) => a[0].localeCompare(b[0]))
  return rows.length
    ? `<ul class="agenda-events">${rows.map(([, html]) => html).join('')}</ul>`
    : '<p class="empty agenda-day-empty">Nenhuma aula ou bloqueio para este dia.</p>'
}

function weekStrip(date, ctx) {
  const start = startOfWeek(date)
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i))
  const lessons = ctx.state.lessons.filter(lesson => lesson.status === 'scheduled' || lesson.status === 'completed')
  return `<div class="agenda-week-strip">${days.map(day => {
    const count = lessons.filter(lesson => appearsOnDate(lesson, day)).length
    const wording = count === 1 ? '1 aula' : `${count} aulas`
    return `<button type="button" class="agenda-day" data-day="${day}" aria-pressed="${day === date}" title="${wording}" aria-label="${e(dateLabel(day, longDate))}, ${wording}${day === ctx.today ? ', hoje' : ''}">
      <span>${e(dateLabel(day, { weekday: 'short' }).replace('.', ''))}</span>
      <strong>${Number(day.slice(-2))}</strong>
      <small class="agenda-week-count" aria-hidden="true">${count || ''}</small>
    </button>`
  }).join('')}</div>`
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
  const start = startOfWeek(date)
  const canSchedule = ctx.state.students.some(student => student.active)
  root.innerHTML = `
    <header class="page-head">
      <div><h1>Agenda</h1><p class="muted">Organize as aulas e veja os horários livres.</p></div>
      <div class="actions agenda-head-actions">
        <button type="button" class="btn subtle" data-create-block>Bloquear horário</button>
        <button type="button" class="btn primary" data-new-lesson>Nova aula</button>
      </div>
    </header>
    <div class="agenda-layout">
      <section class="card agenda-calendar" aria-label="Calendário">
        <div class="agenda-cal-header">
          <div class="agenda-cal-date">
            <h2>${e(dateLabel(date, { month: 'long', year: 'numeric' }))}</h2>
            <span>${view === 'week' ? `${e(dateLabel(start, shortDate))} a ${e(dateLabel(addDays(start, 6), shortDate))}` : e(dateLabel(date, longDate))}</span>
          </div>
          <div class="agenda-nav">
            <button type="button" class="icon-btn agenda-arrow" data-shift="-1" aria-label="${view === 'week' ? 'Semana anterior' : 'Dia anterior'}">&lsaquo;</button>
            <button type="button" class="btn subtle agenda-today" data-today>Hoje</button>
            <button type="button" class="icon-btn agenda-arrow" data-shift="1" aria-label="${view === 'week' ? 'Próxima semana' : 'Próximo dia'}">&rsaquo;</button>
          </div>
        </div>
        <div class="agenda-cal-controls">
          <label class="agenda-date-picker"><span>Ir para data</span><input type="date" data-jump value="${e(date)}" aria-label="Ir para data"></label>
          <div class="agenda-segment" aria-label="Visualização da agenda">
            <button data-mode="day" type="button" aria-pressed="${view === 'day'}">Dia</button>
            <button data-mode="week" type="button" aria-pressed="${view === 'week'}">Semana</button>
          </div>
        </div>
        ${view === 'week' ? weekStrip(date, ctx) : ''}
        <div class="agenda-day-panel">
          <div class="agenda-day-heading">
            <div><h3>${e(dateLabel(date, longDate))}</h3>${date === ctx.today ? '<span class="badge">Hoje</span>' : ''}</div>
            <button type="button" class="btn subtle agenda-day-add" data-new-lesson>Adicionar aula</button>
          </div>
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

  const chooseDate = day => {
    selectedDate = day
    if (ctx.params?.date) delete ctx.params.date
    renderAgenda(root, ctx)
  }
  root.querySelectorAll('[data-day]').forEach(button => button.onclick = () => chooseDate(button.dataset.day))
  root.querySelectorAll('[data-shift]').forEach(button => {
    button.onclick = () => chooseDate(addDays(date, Number(button.dataset.shift) * (view === 'week' ? 7 : 1)))
  })
  root.querySelector('[data-today]').onclick = () => chooseDate(ctx.today)
  root.querySelector('[data-jump]').onchange = event => {
    if (validDate(event.target.value)) chooseDate(event.target.value)
  }
  root.querySelectorAll('[data-mode]').forEach(button => {
    button.onclick = () => { view = button.dataset.mode; renderAgenda(root, ctx) }
  })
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
  root.querySelectorAll('[data-new-lesson]').forEach(button => button.onclick = () => showCreate())
  root.querySelectorAll('[data-free]').forEach(button => button.onclick = () => showCreate(undefined, button.dataset.free))
  root.querySelector('[data-create-block]').onclick = () => openBlock(ctx, { date })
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
  const edit = isUpcoming(lesson, ctx)
  const pending = lesson.status === 'scheduled' && !edit
  const action = edit
    ? '<button type="button" class="btn primary" data-edit>Editar aula</button><button type="button" class="btn subtle" data-change>Cancelar ou remarcar</button>'
    : pending
      ? '<button type="button" class="btn primary" data-confirm>Ir para Pendências</button>'
      : '<button type="button" class="btn primary" data-change>Editar resultado</button>'
  const dialog = ctx.dialog(student?.name || 'Aula', `
    <div class="agenda-lesson-detail">
      ${statusBadge(lesson, ctx)}
      <div><strong>${e(lesson.subject || 'Matéria a definir')}</strong><p>${e(dateLabel(lesson.date, longDate))} às ${e(lesson.time)} · ${e(lesson.duration)} min</p></div>
      <div><span>Local</span><p>${e(location)}</p></div>
      <div><span>${lesson.chargeCents == null ? 'Valor previsto' : 'Valor da aula'}</span><p>${e(brl(lesson.chargeCents ?? lesson.estimateCents))}</p></div>
      ${lesson.actualDuration != null && lesson.actualDuration !== lesson.duration ? `<div><span>Duração real</span><p>${e(lesson.actualDuration)} min</p></div>` : ''}
      ${lesson.tariffName ? `<div><span>Ajuste de preço</span><p>${e(lesson.tariffName)} (${lesson.adjustmentPercent > 0 ? '+' : ''}${e(lesson.adjustmentPercent)}%)</p></div>` : ''}
      ${lesson.reason ? `<div><span>Motivo</span><p>${e(lesson.reason)}</p></div>` : ''}
      ${lesson.address && lesson.location !== 'online' ? `<a href="${e(mapsLink(lesson.address))}" target="_blank" rel="noopener noreferrer">Abrir mapa</a>` : ''}
    </div>
    <div class="actions agenda-detail-actions">${action}</div>`)
  dialog.querySelector('[data-edit]')?.addEventListener('click', () => {
    dialog.close()
    openLesson(ctx, lesson)
  })
  dialog.querySelector('[data-change]')?.addEventListener('click', () => {
    dialog.close()
    openLessonResolution(lesson, ctx, { future: Date.parse(lesson.endsAt) > Date.now() })
  })
  dialog.querySelector('[data-confirm]')?.addEventListener('click', () => {
    dialog.close()
    ctx.navigate('pending', { lessonId: lesson.id })
  })
}

function tariffFor(settings, date, time) {
  if (!date || !time) return undefined
  const timeMinutes = minutes(time)
  const applicable = settings.tariffs.filter(tariff => {
    if (tariff.kind === 'holiday') return settings.holidays.some(holiday => holiday.date === date)
    if (tariff.kind === 'weekend') return [0, 6].includes(dayIndex(date))
    if (tariff.kind !== 'time' || !tariff.start || !tariff.end) return false
    const start = minutes(tariff.start)
    const end = minutes(tariff.end)
    return start < end ? timeMinutes >= start && timeMinutes < end : timeMinutes >= start || timeMinutes < end
  })
  return applicable.sort((a, b) => b.percent - a.percent)[0]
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
  const location = original.location || selected?.location || 'presencial'
  const dialog = ctx.dialog(original.id ? 'Editar aula' : 'Nova aula', `
    <form class="agenda-form stack">
      <div class="field-grid">
        <label class="field wide">Aluno<select name="studentId" required>
          <option value="">Selecione um aluno</option>
          ${options.map(student => `<option value="${e(student.id)}" ${student.id === selected?.id ? 'selected' : ''}>${e(student.name)}</option>`).join('')}
        </select></label>
        ${subjectField(state.settings.subjects, original.subject)}
        <label class="field">Data<input type="date" name="date" value="${e(date)}" required></label>
        <label class="field">Início<input type="time" name="time" value="${e(time)}" required></label>
        <label class="field">Duração em minutos<input type="number" name="duration" ${durationInputRules(original.duration)} value="${e(duration)}" required></label>
        <label class="field">Valor por hora em R$<input name="rate" inputmode="decimal" value="${e(moneyInput(original.rateCents ?? selected?.rateCents))}" required></label>
        <label class="field wide">Local<select name="location">
          <option value="presencial" ${location === 'online' ? '' : 'selected'}>Presencial</option>
          <option value="online" ${location === 'online' ? 'selected' : ''}>Online</option>
        </select></label>
        <label class="field wide" data-location-field ${location === 'online' ? 'hidden' : ''}>Endereço<input name="address" value="${e(original.address || selected?.address || '')}" maxlength="300" autocomplete="off"></label>
        ${original.id ? '' : `<label class="field wide">Repetição<select name="recurrence"><option value="one">Aula avulsa</option><option value="weekly">Aula semanal</option></select></label>
          <label class="field wide" data-weekly hidden>Quantidade de semanas<input type="number" name="repeatWeeks" min="2" max="104" value="4"></label>
          <div class="wide agenda-exceptions" data-exceptions hidden></div>`}
      </div>
      <div class="agenda-estimate"><span data-estimate-label>Valor previsto por aula</span><strong data-estimate>${brl(0)}</strong><small data-tariff></small></div>
      <p class="notice agenda-form-warning" data-conflict hidden></p>
      <p class="notice agenda-form-warning" data-error hidden role="alert"></p>
      <div class="actions agenda-form-actions">
        <button type="button" class="btn subtle" data-close>Voltar</button>
        <button type="submit" class="btn primary">${original.id ? 'Salvar alterações' : 'Salvar na agenda'}</button>
      </div>
    </form>`)
  const form = dialog.querySelector('form')
  const selectedSubject = connectSubjectField(form)
  const field = name => form.elements.namedItem(name)
  const recurrence = field('recurrence')
  const weekly = form.querySelector('[data-weekly]')
  const exceptionBox = form.querySelector('[data-exceptions]')
  const syncEstimate = () => {
    const date = field('date').value
    const time = field('time').value
    const duration = Number(field('duration').value)
    const repeating = recurrence?.value === 'weekly'
    const dates = date ? [date] : []
    if (repeating && date) {
      const skip = new Set(Array.from(form.querySelectorAll('[name="exception"]:checked'), input => input.value))
      dates.length = 0
      for (let i = 0; i < Math.min(104, Number(field('repeatWeeks').value)); i++) {
        const occurrence = addDays(date, i * 7)
        if (!skip.has(occurrence)) dates.push(occurrence)
      }
    }
    const sameSchedule = original.id && date === original.date && time === original.time
    const tariff = sameSchedule
      ? { name: original.tariffName, percent: original.adjustmentPercent }
      : tariffFor(state.settings, dates[0], time)
    const rate = valueCents(field('rate').value)
    const estimate = Math.round(rate * duration * (100 + (tariff?.percent ?? 0)) / 6000)
    const validDuration = isLessonDuration(duration) || duration === original.duration
    form.querySelector('[data-estimate-label]').textContent = repeating ? 'Valor previsto da primeira aula' : 'Valor previsto por aula'
    form.querySelector('[data-estimate]').textContent = dates.length && validDuration && Number.isFinite(estimate) ? brl(estimate) : '—'
    form.querySelector('[data-tariff]').textContent = tariff?.name ? `${tariff.name} (${tariff.percent > 0 ? '+' : ''}${tariff.percent}%)` : ''
    const start = time ? minutes(time) : 0
    const collisions = time && duration ? dates.filter(day =>
      busyIntervals(day, state, original.id).some(([from, to]) => start < to && start + duration > from)) : []
    const warning = form.querySelector('[data-conflict]')
    warning.hidden = !collisions.length
    const guidance = repeating ? 'Escolha outro horário ou pule a data da série.' : 'Escolha outro horário.'
    warning.textContent = collisions.length ? `Horário ocupado em ${collisions.map(day => dateLabel(day, shortDate)).join(', ')}. ${guidance}` : ''
  }
  const syncExceptions = () => {
    if (!recurrence) return
    const enabled = recurrence.value === 'weekly'
    const count = Math.min(104, Number(field('repeatWeeks').value))
    const date = field('date').value
    weekly.hidden = !enabled
    field('repeatWeeks').disabled = !enabled
    exceptionBox.hidden = !enabled || !date || count < 2
    const skip = new Set(Array.from(form.querySelectorAll('[name="exception"]:checked'), input => input.value))
    exceptionBox.innerHTML = exceptionBox.hidden ? '' : `
      <details><summary>Pular datas da série</summary><div class="agenda-check-grid">${Array.from({ length: count }, (_, i) => {
        const day = addDays(date, i * 7)
        return `<label><input type="checkbox" name="exception" value="${day}" ${skip.has(day) ? 'checked' : ''}> ${e(dateLabel(day, shortDate))}</label>`
      }).join('')}</div></details>`
  }
  field('studentId').onchange = () => {
    const student = options.find(item => item.id === field('studentId').value)
    if (!student) return
    field('rate').value = moneyInput(student.rateCents)
    field('duration').value = isLessonDuration(student.duration) ? student.duration : defaultLessonDuration
    field('address').value = student.address || ''
    field('location').value = student.location === 'online' ? 'online' : 'presencial'
    field('location').dispatchEvent(new Event('change', { bubbles: true }))
    syncEstimate()
  }
  field('location').onchange = () => {
    form.querySelector('[data-location-field]').hidden = field('location').value === 'online'
  }
  form.addEventListener('input', event => {
    if (['repeatWeeks', 'date', 'recurrence'].includes(event.target.name)) syncExceptions()
    syncEstimate()
  })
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
      if (formData.get('recurrence') === 'weekly') {
        record.repeatWeeks = Number(formData.get('repeatWeeks'))
        record.exceptions = formData.getAll('exception')
      }
      const result = await ctx.write(original.id ? 'lesson.edit' : 'lesson.create', record)
      selectedDate = result?.lessons?.[0]?.date || record.date
      if (ctx.params?.date) delete ctx.params.date
      dialog.close()
      ctx.redraw()
      ctx.toast(original.id ? 'Aula atualizada.' : record.repeatWeeks ? 'Aulas adicionadas à agenda.' : 'Aula adicionada à agenda.')
    } catch (error) {
      errors(form, error)
    } finally {
      submit.disabled = false
    }
  }
}

function openBlock(ctx, block) {
  const start = block.start || proposeTime(ctx, block.date)
  const end = block.end || clock(Math.min(minutes(start) + 60, 1440))
  const midnight = end === '24:00'
  const dialog = ctx.dialog(block.id ? 'Editar bloqueio' : 'Bloquear horário', `
    <form class="agenda-form stack">
      <div class="field-grid">
        <label class="field wide">Data<input type="date" name="date" value="${e(block.date)}" required></label>
        <label class="field">Início<input type="time" name="start" value="${e(start)}" required></label>
        <label class="field">Fim<input type="time" name="end" value="${midnight ? '' : e(end)}" ${midnight ? 'disabled' : ''} required></label>
        <label class="agenda-midnight wide"><input type="checkbox" name="midnight" ${midnight ? 'checked' : ''}> Bloquear até a meia-noite</label>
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
  const endsAtMidnight = form.elements.namedItem('midnight')
  endsAtMidnight.onchange = () => { form.elements.namedItem('end').disabled = endsAtMidnight.checked }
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
    const record = {
      date: formData.get('date'), start: formData.get('start'),
      end: endsAtMidnight.checked ? '24:00' : formData.get('end'), reason: formData.get('reason')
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
}
