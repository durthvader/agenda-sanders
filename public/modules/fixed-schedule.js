import { addDays, brl, connectSubjectField, dateLabel, durationInputRules, e, errors, moneyInput, subjectField, valueCents } from './ui.js'

const days = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado']
const shortDays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
let selectedSemester
let showEnded = false
let expanded = false
let ownsFullscreen = false

function fullscreenIcon(value) {
  return value
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>'
}

function fitCalendar() {
  const grid = document.querySelector('.fixed-week')
  const scroll = document.querySelector('.fixed-scroll')
  if (!grid || !scroll) return
  const height = Number(grid.dataset.calendarHeight)
  const hour = Number(grid.dataset.hourHeight)
  let scale = 1
  if (expanded && window.innerWidth <= 700) {
    const heading = grid.querySelector('.fixed-day-heading')?.getBoundingClientRect().height || 0
    const bottom = Math.max(16, parseFloat(getComputedStyle(document.querySelector('#view')).paddingBottom) + 4)
    const space = window.innerHeight - scroll.getBoundingClientRect().top - heading - bottom
    scale = Math.min(1, Math.max(20 / hour, space / height))
  }
  grid.style.setProperty('--fixed-height', `${height * scale}px`)
  grid.style.setProperty('--fixed-hour', `${hour * scale}px`)
  grid.querySelectorAll('[data-top-px]').forEach(element => { element.style.top = `${Number(element.dataset.topPx) * scale}px` })
  grid.querySelectorAll('[data-height-px]').forEach(element => { element.style.height = `${Number(element.dataset.heightPx) * scale}px` })
}

function setExpanded(value, focus = false) {
  expanded = value
  document.body.classList.toggle('fixed-expanded', value)
  const button = document.querySelector('[data-fixed-fullscreen]')
  if (button) {
    button.innerHTML = fullscreenIcon(value)
    button.setAttribute('aria-label', value ? 'Sair da tela cheia' : 'Tela cheia')
    button.title = value ? 'Sair da tela cheia' : 'Tela cheia'
    button.setAttribute('aria-pressed', String(value))
    if (focus && !document.querySelector('dialog[open]')) button.focus({ preventScroll: true })
  }
  requestAnimationFrame(fitCalendar)
}

window.addEventListener('resize', fitCalendar)

export function leaveFixedFullscreen({ focus = false } = {}) {
  const exitNative = ownsFullscreen && document.fullscreenElement === document.documentElement
  ownsFullscreen = false
  setExpanded(false, focus)
  if (exitNative && typeof document.exitFullscreen === 'function') {
    document.exitFullscreen().catch(() => {})
  }
}

async function toggleFixedFullscreen() {
  if (expanded) return leaveFixedFullscreen({ focus: true })
  setExpanded(true)
  if (document.fullscreenElement || !document.fullscreenEnabled || typeof document.documentElement.requestFullscreen !== 'function') return
  ownsFullscreen = true
  try {
    await document.documentElement.requestFullscreen()
    if (!expanded) {
      ownsFullscreen = false
      if (document.fullscreenElement === document.documentElement) await document.exitFullscreen()
    }
  } catch {
    ownsFullscreen = false
  }
}

document.addEventListener('fullscreenchange', () => {
  if (ownsFullscreen && document.fullscreenElement !== document.documentElement) {
    ownsFullscreen = false
    setExpanded(false, true)
  }
})

document.addEventListener('keydown', event => {
  if (!expanded || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
  if (ownsFullscreen && document.fullscreenElement === document.documentElement) return
  event.preventDefault()
  leaveFixedFullscreen({ focus: true })
})

function semester(date) {
  return `${date.slice(0, 4)}-${Number(date.slice(5, 7)) <= 6 ? '1' : '2'}`
}

function semesterEnd(key) {
  return `${key.slice(0, 4)}-${key.endsWith('1') ? '06-30' : '12-31'}`
}

function semesterName(key) {
  return `${key.endsWith('1') ? '1º' : '2º'} semestre de ${key.slice(0, 4)}`
}

function shortDate(date) {
  return dateLabel(date, { day: '2-digit', month: '2-digit', year: 'numeric' })
}

function minutes(value) {
  const [hour, minute] = value.split(':').map(Number)
  return hour * 60 + minute
}

function clock(value) {
  if (value === 1440) return '24:00'
  return `${String(Math.floor((value % 1440) / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}${value > 1440 ? ' (+1 dia)' : ''}`
}

function visibleSegment(series, reference) {
  return series.segments.filter(segment => segment.from <= reference && (!series.endedOn || segment.from < series.endedOn)).at(-1) || series.segments[0]
}

function eligible(state, series, from, today, localTime) {
  const billed = new Set(state.billingCharges.filter(charge => !charge.cancelledAt).flatMap(charge => charge.items.map(item => item.id)))
  const paid = new Set(state.payments.map(payment => payment.lessonId))
  return state.lessons.filter(lesson => lesson.fixedSeriesId === series.id && lesson.date >= from && lesson.date <= series.endDate &&
    (!series.endedOn || lesson.date < series.endedOn) &&
    lesson.status === 'scheduled' && !lesson.fixedDetached && !lesson.originalId && !lesson.replacementId &&
    !state.lessons.some(other => other.id !== lesson.id && (other.originalId === lesson.id || other.replacementId === lesson.id)) &&
    !billed.has(lesson.id) && !paid.has(lesson.id) && (lesson.date > today || (lesson.date === today && lesson.time > localTime)))
}

function proposedConflicts(state, selected, data) {
  const selectedIds = new Set(selected.map(lesson => lesson.id))
  const timestamp = (date, time) => Date.parse(date + 'T00:00:00Z') / 60000 + minutes(time)
  const busy = [
    ...state.lessons.filter(lesson => lesson.status === 'scheduled' && !selectedIds.has(lesson.id)).map(lesson => {
      const start = timestamp(lesson.date, lesson.time)
      return { start, end: start + lesson.duration }
    }),
    ...state.blocks.map(block => ({ start: timestamp(block.date, block.start), end: timestamp(block.date, block.end) })),
  ]
  return selected.map(lesson => {
    const date = addDays(lesson.date, data.weekday - new Date(lesson.date + 'T00:00:00Z').getUTCDay())
    const start = timestamp(date, data.time)
    return { date, conflict: busy.some(item => start < item.end && item.start < start + data.duration) }
  })
}

function dayEvents(entries, day) {
  const events = entries.flatMap(entry => {
    const start = minutes(entry.segment.time)
    const end = start + entry.segment.duration
    if (entry.segment.weekday === day) return [{ ...entry, start, end: Math.min(end, 1440), continued: false }]
    if ((entry.segment.weekday + 1) % 7 === day && end > 1440) return [{ ...entry, start: 0, end: end - 1440, continued: true }]
    return []
  }).sort((a, b) => a.start - b.start || a.end - b.end)
  let group = []
  let groupEnd = -1
  const assign = () => {
    const laneEnds = []
    for (const event of group) {
      let lane = laneEnds.findIndex(end => end <= event.start)
      if (lane < 0) lane = laneEnds.length
      laneEnds[lane] = event.end
      event.lane = lane
    }
    group.forEach(event => { event.lanes = laneEnds.length })
  }
  for (const event of events) {
    if (group.length && event.start >= groupEnd) { assign(); group = []; groupEnd = -1 }
    group.push(event)
    groupEnd = Math.max(groupEnd, event.end)
  }
  if (group.length) assign()
  return events
}

function weeklyCalendar(ctx, entries) {
  const events = days.map((_, day) => dayEvents(entries, day))
  const ranges = ctx.state.settings.availability.map(slot => [minutes(slot.start), minutes(slot.end)])
  for (const day of events) for (const event of day) ranges.push([event.start, event.end])
  const start = Math.max(0, Math.floor(Math.min(480, ...ranges.map(range => range[0])) / 60) * 60)
  const end = Math.min(1440, Math.ceil(Math.max(1080, ...ranges.map(range => range[1])) / 60) * 60)
  const hourHeight = 48
  const height = (end - start) / 60 * hourHeight
  const offset = value => (value - start) / 60 * hourHeight
  return `<div class="fixed-scroll" tabindex="0" role="region" aria-label="Escala semanal">
    <div class="fixed-week" data-calendar-height="${height}" data-hour-height="${hourHeight}">
      <div class="fixed-corner">Hora</div>
      ${days.map((day, index) => `<div class="fixed-day-heading" data-grid-column="${index + 2}"><abbr title="${e(day)}">${e(shortDays[index])}</abbr></div>`).join('')}
      <div class="fixed-hours">${Array.from({ length: (end - start) / 60 + 1 }, (_, index) => {
        const position = offset(start + index * 60)
        const hour = String((start + index * 60) / 60).padStart(2, '0') + 'h'
        return `<span data-top-px="${position}"${index === 0 ? ' class="first"' : index === (end - start) / 60 ? ' class="last"' : ''}>${e(hour)}</span>`
      }).join('')}</div>
      ${days.map((day, dayIndex) => {
        const slots = ctx.state.settings.availability.filter(slot => slot.day === dayIndex)
        return `<div class="fixed-day-column" data-grid-column="${dayIndex + 2}" aria-label="${e(day)}">
          ${slots.map(slot => `<div class="fixed-availability" data-top-px="${offset(minutes(slot.start))}" data-height-px="${offset(minutes(slot.end)) - offset(minutes(slot.start))}"></div>`).join('')}
          ${events[dayIndex].map(({ series, segment, student, ended, nextSegment, hasUpcoming, start: from, end: to, continued, lane, lanes }) => {
            const label = `${day} · ${clock(from)} às ${clock(to)} · ${student?.name || 'Aluno'}${segment.subject ? ` · ${segment.subject}` : ''}${continued ? ' · continuação' : ''}${ended ? ' · encerrado' : ''}${student?.active === false ? ' · aluno inativo' : ''}${!ended && !hasUpcoming ? ' · sem próximas aulas vinculadas' : ''}${nextSegment ? ' · mudança futura' : ''}`
            const location = segment.location === 'online' ? 'Online' : segment.address || 'Presencial'
            const detail = ended ? 'Encerrado' : student?.active === false ? 'Aluno inativo' : !hasUpcoming ? 'Sem aulas vinculadas' : nextSegment ? 'Mudança futura' : location
            return `<button type="button" class="fixed-slot${ended ? ' is-ended' : ''}${to - from <= 30 ? ' is-short' : ''}" data-series="${e(series.id)}" aria-label="${e(label)}"
              data-top-px="${offset(from)}" data-height-px="${offset(to) - offset(from)}" data-left-percent="${100 * lane / lanes}" data-width-percent="${100 / lanes}">
              <span class="fixed-compact-name">${e(student?.name?.trim().split(/\s+/)[0] || 'Aluno')}</span>
              ${to - from <= 30 ? `<span class="fixed-slot-detail">${e(clock(from))} · ${e(student?.name || 'Aluno')}</span>` : `<strong class="fixed-slot-detail">${e(clock(from))} – ${e(clock(to))}</strong><span class="fixed-slot-detail">${e(student?.name || 'Aluno')}</span><small class="fixed-slot-detail">${e(detail)}</small>`}</button>`
          }).join('')}
        </div>`
      }).join('')}
    </div>
  </div>`
}

export function renderFixedSchedule(root, ctx) {
  const all = ctx.state.fixedSeries || []
  const currentSemester = semester(ctx.today)
  const options = [...new Set([currentSemester, ...all.map(item => semester(item.startDate))])].sort().reverse()
  if (ctx.params?.semester) {
    if (options.includes(ctx.params.semester)) selectedSemester = ctx.params.semester
    delete ctx.params.semester
    const query = new URLSearchParams(ctx.params).toString()
    history.replaceState(history.state, '', '#fixed' + (query ? '?' + query : ''))
  }
  if (!options.includes(selectedSemester)) selectedSemester = currentSemester
  const reference = selectedSemester === currentSemester ? ctx.today : selectedSemester < currentSemester ? semesterEnd(selectedSemester) : `${selectedSemester.slice(0, 4)}-${selectedSemester.endsWith('1') ? '01-01' : '07-01'}`
  const records = all.filter(series => semester(series.startDate) === selectedSemester)
  const entries = records.map(series => {
    const segment = visibleSegment(series, reference)
    return { series, segment, student: ctx.state.students.find(student => student.id === series.studentId),
      nextSegment: series.segments.find(item => item.from > reference && item !== segment && (!series.endedOn || item.from < series.endedOn)),
      hasUpcoming: ctx.state.lessons.some(lesson => lesson.fixedSeriesId === series.id && lesson.status === 'scheduled' &&
        (lesson.date > ctx.today || (lesson.date === ctx.today && lesson.time > ctx.localTime))),
      ended: Boolean(series.endDate < reference || (series.endedOn && (series.endedOn <= reference || series.endedOn <= series.startDate))) }
  })
  const pastSemester = selectedSemester < currentSemester
  const visible = entries.filter(entry => !entry.ended || pastSemester || showEnded)
  root.innerHTML = `
    <div class="page-actions page-create-actions fixed-actions"><button class="btn subtle" type="button" data-back-agenda aria-label="Voltar à agenda">Agenda</button><button class="btn subtle" type="button" data-fixed-fullscreen aria-label="${expanded ? 'Sair da tela cheia' : 'Tela cheia'}" title="${expanded ? 'Sair da tela cheia' : 'Tela cheia'}" aria-pressed="${expanded}">${fullscreenIcon(expanded)}</button><button class="btn primary page-create" type="button" data-add-fixed>Nova aula fixa</button></div>
    <section class="card fixed-intro">
      <label class="field">Semestre<select data-semester>${options.map(key => `<option value="${e(key)}" ${key === selectedSemester ? 'selected' : ''}>${e(semesterName(key))}</option>`).join('')}</select></label>
    </section>
    ${!pastSemester && entries.some(entry => entry.ended) ? `<label class="checkbox-label fixed-show-ended"><input type="checkbox" data-show-ended ${showEnded ? 'checked' : ''}> Mostrar horários encerrados</label>` : ''}
    ${weeklyCalendar(ctx, visible)}`
  const grid = root.querySelector('.fixed-week')
  grid.style.setProperty('--fixed-height', grid.dataset.calendarHeight + 'px')
  grid.style.setProperty('--fixed-hour', grid.dataset.hourHeight + 'px')
  root.querySelectorAll('[data-grid-column]').forEach(element => { element.style.gridColumn = element.dataset.gridColumn })
  root.querySelectorAll('[data-top-px]').forEach(element => { element.style.top = element.dataset.topPx + 'px' })
  root.querySelectorAll('[data-height-px]').forEach(element => { element.style.height = element.dataset.heightPx + 'px' })
  root.querySelectorAll('[data-left-percent]').forEach(element => { element.style.left = element.dataset.leftPercent + '%' })
  root.querySelectorAll('[data-width-percent]').forEach(element => { element.style.width = element.dataset.widthPercent + '%' })
  requestAnimationFrame(fitCalendar)
  root.querySelector('[data-back-agenda]').onclick = () => ctx.navigate('agenda')
  root.querySelector('[data-fixed-fullscreen]').addEventListener('click', toggleFixedFullscreen)
  root.querySelector('[data-add-fixed]').onclick = () => ctx.navigate('agenda', { newFixed: '1' })
  root.querySelector('[data-semester]').onchange = event => { selectedSemester = event.target.value; ctx.redraw() }
  root.querySelector('[data-show-ended]')?.addEventListener('change', event => { showEnded = event.target.checked; ctx.redraw() })
  root.querySelectorAll('[data-series]').forEach(button => button.onclick = () => {
    const entry = entries.find(item => item.series.id === button.dataset.series)
    if (entry) openSeries(ctx, entry)
  })
}

function openSeries(ctx, { series, segment, student, ended, hasUpcoming }) {
  const firstEditableDate = ctx.today > series.startDate ? ctx.today : series.startDate
  const editable = series.endDate >= firstEditableDate && (!series.endedOn || series.endedOn > firstEditableDate)
  const history = series.segments.length > 1 ? `<details><summary>Ver alterações do horário</summary><ul>${series.segments.map(item => `<li>Desde ${e(shortDate(item.from))}: ${e(days[item.weekday])}, ${e(item.time)} · ${e(item.duration)} min${series.endedOn && item.from >= series.endedOn ? ' · não entrou em vigor' : ''}</li>`).join('')}</ul></details>` : ''
  const address = segment.location !== 'online' && segment.address
    ? `<a href="${e('https://waze.com/ul?q=' + encodeURIComponent(segment.address) + '&navigate=yes')}" target="_blank" rel="noopener noreferrer">${e(segment.address)} · Abrir no Waze</a>`
    : e(segment.location === 'online' ? 'Online' : 'Presencial')
  const dialog = ctx.dialog(student?.name || 'Horário fixo', `
    <div class="stack"><p><strong>${e(days[segment.weekday])} · ${e(segment.time)}</strong><br>${e(segment.duration)} min${segment.subject ? ` · ${e(segment.subject)}` : ''} · ${address}</p>
      <p class="muted">Período: ${e(shortDate(series.startDate))} a ${e(shortDate(series.endDate))}${series.endedOn ? ` · encerrado a partir de ${e(shortDate(series.endedOn))}` : ''}</p>
      ${student?.active === false ? '<p class="notice">Este aluno está inativo.</p>' : ''}
      ${!ended && series.endDate >= ctx.today && !hasUpcoming ? '<p class="notice">Não há próximas aulas vinculadas a este horário. Confira a agenda antes de reservar novamente.</p>' : ''}
      ${history}
      ${editable ? '<div class="actions"><button type="button" class="btn subtle" data-stop>Encerrar horário fixo</button><button type="button" class="btn primary" data-edit>Editar horário fixo</button></div>' : '<p class="muted">Este horário está disponível para consulta.</p>'}
    </div>`)
  dialog.querySelector('[data-edit]')?.addEventListener('click', () => editSeries(ctx, series, dialog))
  dialog.querySelector('[data-stop]')?.addEventListener('click', () => stopSeries(ctx, series, dialog))
}

export function openFixedSeriesEditor(ctx, series, fromDate) {
  editSeries(ctx, series, null, fromDate)
}

function editSeries(ctx, series, parent, fromDate) {
  const earliest = ctx.today > series.startDate ? ctx.today : series.startDate
  const latest = series.endedOn ? addDays(series.endedOn, -1) : series.endDate
  const from = fromDate && fromDate >= earliest && fromDate <= latest ? fromDate : earliest
  const segment = visibleSegment(series, from)
  const dialog = ctx.dialog('Editar horário fixo', `
    <form class="stack"><p class="muted">A mudança vale somente neste semestre, a partir da data escolhida.</p>
      <div class="field-grid">
        <label class="field">A partir de<input type="date" name="from" min="${e(earliest)}" max="${e(latest)}" value="${e(from)}" required></label>
        <label class="field">Dia da semana<select name="weekday">${days.map((day, index) => `<option value="${index}" ${segment.weekday === index ? 'selected' : ''}>${e(day)}</option>`).join('')}</select></label>
        <label class="field">Início<input type="time" name="time" value="${e(segment.time)}" required></label>
        <label class="field">Duração em minutos<input type="number" name="duration" ${durationInputRules(segment.duration)} value="${e(segment.duration)}" required></label>
        ${subjectField(ctx.state.settings.subjects, segment.subject)}
        <label class="field">Valor por hora em R$<input name="rate" inputmode="decimal" value="${e(moneyInput(segment.rateCents))}" required></label>
        <label class="field">Local<select name="location"><option value="presencial" ${segment.location !== 'online' ? 'selected' : ''}>Presencial</option><option value="online" ${segment.location === 'online' ? 'selected' : ''}>Online</option></select></label>
        <label class="field wide" data-address>Endereço<input name="address" maxlength="400" value="${e(segment.address || '')}"></label>
      </div>
      <label class="field">Próximas aulas<select name="updateLessons"><option value="false">Manter como estão</option><option value="true">Atualizar com o novo horário</option></select></label>
      <p class="muted">Aulas com resultado, cobrança, pagamento ou alteradas individualmente serão preservadas.</p>
      <p class="notice" data-error hidden role="alert"></p>
      <div class="actions"><button class="btn subtle" type="button" data-back>Voltar</button><button class="btn primary" type="submit">Revisar alteração</button></div>
    </form>`)
  const form = dialog.querySelector('form')
  const subject = connectSubjectField(form)
  const location = form.elements.namedItem('location')
  const syncLocation = () => { form.querySelector('[data-address]').hidden = location.value === 'online' }
  location.onchange = syncLocation; syncLocation()
  form.querySelector('[data-back]').onclick = () => dialog.close()
  form.onsubmit = event => {
    event.preventDefault()
    const values = new FormData(form)
    const rateCents = valueCents(values.get('rate'))
    if (!Number.isFinite(rateCents)) return errors(form, 'Informe o valor por hora, como 95,50.')
    const data = { id: series.id, from: values.get('from'), weekday: Number(values.get('weekday')), time: values.get('time'),
      duration: Number(values.get('duration')), rateCents, subject: subject(), location: values.get('location'),
      address: values.get('location') === 'online' ? '' : values.get('address'), updateLessons: values.get('updateLessons') === 'true' }
    const available = data.updateLessons ? eligible(ctx.state, series, data.from, ctx.today, ctx.localTime) : []
    const selected = available.filter(lesson => {
      const day = new Date(lesson.date + 'T00:00:00Z').getUTCDay()
      const date = addDays(lesson.date, data.weekday - day)
      return date >= data.from && date <= series.endDate && (!series.endedOn || date < series.endedOn)
    })
    data.expectedIds = selected.map(lesson => lesson.id)
    const preserved = ctx.state.lessons.filter(lesson => lesson.fixedSeriesId === series.id && lesson.date >= data.from && !selected.some(item => item.id === lesson.id))
    const remaining = preserved.length
    const proposed = proposedConflicts(ctx.state, selected, data)
    const conflicts = proposed.filter(item => item.conflict)
    const futureChanges = series.segments.slice(1).filter(item => item.from >= data.from && item.from > ctx.today).length
    const description = data.updateLessons
      ? `${selected.length} ${selected.length === 1 ? 'aula será alterada' : 'aulas serão alteradas'} a partir de ${shortDate(data.from)}. ${remaining} ${remaining === 1 ? 'aula será preservada' : 'aulas serão preservadas'} por ser uma exceção ou estar fora do novo período.${futureChanges ? ` ${futureChanges} ${futureChanges === 1 ? 'mudança futura da escala será substituída' : 'mudanças futuras da escala serão substituídas'}.` : ''} Se houver conflito, nenhuma aula será alterada.`
      : `O horário na escala mudará a partir de ${shortDate(data.from)}. As aulas já agendadas permanecerão como estão.${futureChanges ? ` ${futureChanges} ${futureChanges === 1 ? 'mudança futura da escala será substituída' : 'mudanças futuras da escala serão substituídas'}.` : ''}`
    confirmWrite(ctx, [dialog, parent].filter(Boolean), { title: 'Confirmar alteração', action: 'fixed.update', data,
      description,
      details: data.updateLessons ? [...proposed.map((item, index) => `${shortDate(selected[index].date)} → ${shortDate(item.date)} às ${data.time}${item.conflict ? ' · conflito na agenda' : ''}`),
        ...preserved.map(lesson => `${shortDate(lesson.date)} às ${lesson.time} · preservada`)] : [],
      blocked: conflicts.length > 0,
      message: result => `Horário atualizado. ${result.changed} ${result.changed === 1 ? 'aula alterada' : 'aulas alteradas'}.` })
  }
}

function stopSeries(ctx, series, parent) {
  const from = ctx.today > series.startDate ? ctx.today : series.startDate
  const dialog = ctx.dialog('Encerrar horário fixo', `
    <form class="stack"><p>O horário fixo será encerrado para todas as semanas a partir da data escolhida, até o fim deste semestre. Para alterar apenas uma aula, use a Agenda.</p>
      <label class="field">A partir de<input type="date" name="from" min="${e(from)}" max="${e(series.endedOn ? addDays(series.endedOn, -1) : series.endDate)}" value="${e(from)}" required></label>
      <label class="field">Próximas aulas<select name="removeFuture"><option value="false">Manter na agenda</option><option value="true">Excluir aulas futuras elegíveis</option></select></label>
      <p class="muted">Aulas com resultado, cobrança, pagamento ou alteradas individualmente serão preservadas.</p>
      <p class="notice" data-error hidden role="alert"></p>
      <div class="actions"><button class="btn subtle" type="button" data-back>Voltar</button><button class="btn danger" type="submit">Revisar encerramento</button></div>
    </form>`)
  const form = dialog.querySelector('form')
  form.querySelector('[data-back]').onclick = () => dialog.close()
  form.onsubmit = event => {
    event.preventDefault()
    const data = { id: series.id, from: form.elements.from.value, removeFuture: form.elements.removeFuture.value === 'true' }
    const candidates = eligible(ctx.state, series, data.from, ctx.today, ctx.localTime)
    const count = candidates.length
    if (data.removeFuture) data.expectedIds = candidates.map(lesson => lesson.id)
    confirmWrite(ctx, [dialog, parent], { title: 'Confirmar encerramento', action: 'fixed.stop', data,
      description: data.removeFuture ? `O horário fixo será encerrado a partir de ${shortDate(data.from)} até o fim do semestre. ${count} ${count === 1 ? 'aula futura será excluída' : 'aulas futuras serão excluídas'}. As exceções e o histórico serão preservados.` : `O horário fixo será encerrado a partir de ${shortDate(data.from)} até o fim do semestre. As próximas aulas permanecerão na agenda.`,
      details: data.removeFuture ? candidates.map(lesson => `${shortDate(lesson.date)} às ${lesson.time}`) : [],
      message: result => result.removed ? `Horário encerrado. ${result.removed} ${result.removed === 1 ? 'aula excluída' : 'aulas excluídas'}.` : 'Horário encerrado.' })
  }
}

function confirmWrite(ctx, parents, { title, action, data, description, details = [], blocked = false, message }) {
  const dialog = ctx.dialog(title, `<form class="stack"><p>${e(description)}</p>${details.length ? `<details ${blocked ? 'open' : ''}><summary>Ver datas${blocked ? ' e conflitos' : ''}</summary><ul>${details.map(item => `<li>${e(item)}</li>`).join('')}</ul></details>` : ''}${blocked ? '<p class="notice">Há conflito com uma aula ou bloqueio. Volte e escolha outro horário.</p>' : ''}<p class="notice" data-error hidden role="alert"></p><div class="actions"><button class="btn subtle" type="button" data-back>Voltar</button><button class="btn danger" type="submit" ${blocked ? 'disabled' : ''}>Confirmar</button></div></form>`)
  const form = dialog.querySelector('form')
  form.querySelector('[data-back]').onclick = () => dialog.close()
  form.onsubmit = async event => {
    event.preventDefault()
    const button = form.querySelector('[type="submit"]'); button.disabled = true
    try {
      const result = await ctx.write(action, data)
      dialog.close(); parents.forEach(parent => parent.close()); ctx.redraw(); ctx.toast(message(result))
    } catch (error) {
      if (error.code === 'OUTDATED') {
        dialog.close(); parents.forEach(parent => parent.close()); ctx.redraw(); ctx.toast('A agenda mudou. Reabra a escala e revise a operação.')
      } else errors(form, error)
    } finally { button.disabled = false }
  }
}
