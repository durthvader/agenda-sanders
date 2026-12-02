import test from 'node:test'
import assert from 'node:assert/strict'
import { applyAction, initialState } from '../src/domain.mjs'
import { agendaWorkbook } from '../public/modules/agenda-export-data.js'
import { activeOrFutureFixedSeries, studentHasFixedSchedule } from '../public/modules/fixed-status.js'

function setup() {
  const state = initialState()
  const now = new Date('2026-12-02T12:00:00Z')
  const run = (action, data) => applyAction(state, action, data, now)
  const student = run('student.save', { name: 'Nicole', duration: 60, rateCents: 6000 })
  const create = (extra = {}) => run('lesson.create', { studentId: student.id, date: '2026-12-04', time: '10:00', subject: 'Matemática', fixedUntil: '2026-12-31', ...extra })
  const edit = (series, extra = {}) => run('fixed.update', { id: series.id, from: '2026-12-05', weekday: 1, time: '14:00', duration: 90, rateCents: 6000, subject: 'Matemática', location: 'presencial', address: '', ...extra })
  return { state, run, student, create, edit }
}

test('aula fixa cria ocorrências vinculadas e torna o aluno fixo', () => {
  const { state, student, create, run } = setup()
  const { lessons } = create({ exceptions: ['2026-12-18'] })
  assert.deepEqual(lessons.map(l => l.date), ['2026-12-04', '2026-12-11', '2026-12-25'])
  assert.ok(lessons.every(l => l.fixedSeriesId === state.fixedSeries[0].id))
  assert.equal(Object.hasOwn(student, 'isFixed'), false)
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), true)
  run('student.save', { ...student, isFixed: false })
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), true)
  const before = structuredClone(state)
  assert.throws(() => create({ fixedUntil: '2029-01-01' }), { status: 400 })
  assert.deepEqual(state, before)
})

test('o status fixo depende de séries vigentes ou futuras, não da marcação legada', () => {
  const { state, student, create, run } = setup()
  run('student.save', { ...student, isFixed: true })
  assert.equal(Object.hasOwn(student, 'isFixed'), false)
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), false)

  create()
  const series = state.fixedSeries[0]
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), true) // futura
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-31'), true) // último dia incluso
  assert.equal(studentHasFixedSchedule(state, student.id, '2027-01-01'), false)
  assert.equal(Object.hasOwn(student, 'isFixed'), false)

  series.endedOn = '2026-12-19'
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-18'), true)
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-19'), false) // fim exclusivo
  series.endedOn = series.startDate
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), false)
})

test('atualizar cadastro não altera os horários', () => {
  const { state, student, create, run } = setup()
  create()
  const schedules = structuredClone(state.fixedSeries)
  const lessons = structuredClone(state.lessons)
  run('student.save', { ...student, name: 'Nicole Atualizada' })
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), true)
  assert.deepEqual(state.fixedSeries, schedules)
  assert.deepEqual(state.lessons, lessons)
})

test('múltiplos horários continuam fixos enquanto um deles estiver vigente ou programado', () => {
  const { state, student } = setup()
  const series = (id, startDate, endDate, endedOn) => ({ id, studentId: student.id, startDate, endDate, endedOn })
  state.fixedSeries = [
    series('futura', '2027-07-01', '2027-12-31'),
    series('anterior', '2026-01-01', '2026-06-30'),
    series('vigente', '2026-07-01', '2026-12-31'),
    series('outra-futura', '2027-01-01', '2027-06-30'),
    series('sem-vigência', '2027-01-01', '2027-06-30', '2027-01-01'),
  ]
  assert.deepEqual(activeOrFutureFixedSeries(state, student.id, '2026-12-02').map(item => item.id), ['vigente', 'outra-futura', 'futura'])
  state.fixedSeries.find(item => item.id === 'vigente').endedOn = '2026-12-02'
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), true)
  assert.deepEqual(activeOrFutureFixedSeries(state, student.id, '2026-12-02').map(item => item.id), ['outra-futura', 'futura'])
  assert.equal(studentHasFixedSchedule(state, student.id, '2028-01-01'), false)
})

test('excluir ou cancelar uma aula não encerra o horário semanal nem desmarca o aluno fixo', () => {
  const { state, student, create, run } = setup()
  const { lessons } = create()
  const seriesBefore = structuredClone(state.fixedSeries[0])
  run('lesson.delete', { id: lessons[0].id })
  run('lesson.resolve', { id: lessons[1].id, status: 'cancelled', cancelledBy: 'student' })
  assert.deepEqual(state.fixedSeries[0], seriesBefore)
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), true)
  assert.equal(state.lessons.some(lesson => lesson.id === lessons[0].id), false)
  assert.equal(state.lessons.find(lesson => lesson.id === lessons[1].id).status, 'cancelled')
  assert.equal(state.lessons.filter(lesson => lesson.fixedSeriesId === seriesBefore.id && lesson.status === 'scheduled').length, 2)
})

test('edição preserva histórico e exceções individuais e só muda aulas futuras elegíveis', () => {
  const { state, run, create, edit } = setup()
  const { lessons } = create()
  run('lesson.edit', { id: lessons[1].id, time: '11:00' })
  run('lesson.resolve', { id: lessons[2].id, status: 'cancelled', cancelledBy: 'student' })
  const result = edit(state.fixedSeries[0], { expectedIds: [lessons[3].id] })
  assert.equal(result.changed, 1)
  assert.equal(lessons[0].date, '2026-12-04')
  assert.equal(lessons[1].time, '11:00')
  assert.equal(lessons[2].status, 'cancelled')
  assert.equal(lessons[3].date, '2026-12-21')
  assert.equal(lessons[3].time, '14:00')
  assert.equal(state.fixedSeries[0].segments.length, 2)
})

test('alterar só a escala preserva integralmente as aulas e permite escolhê-las em uma alteração futura', () => {
  const { state, create, edit } = setup()
  const { lessons } = create()
  const beforeLessons = structuredClone(state.lessons)
  const result = edit(state.fixedSeries[0], { updateLessons: false })
  assert.equal(result.changed, 0)
  assert.equal(result.preserved, 3)
  assert.deepEqual(state.lessons, beforeLessons)
  assert.equal(state.fixedSeries[0].segments.at(-1).time, '14:00')

  const next = edit(state.fixedSeries[0], { updateLessons: true, time: '15:00', expectedIds: lessons.slice(1).map(lesson => lesson.id) })
  assert.equal(next.changed, 3)
  assert.equal(lessons[0].time, '10:00')
  assert.ok(lessons.slice(1).every(lesson => lesson.time === '15:00'))
})

test('atualização das aulas é explícita e protege a revisão das ocorrências', () => {
  const { state, create, edit } = setup()
  const { lessons } = create()
  const before = structuredClone(state)
  assert.throws(() => edit(state.fixedSeries[0], { updateLessons: 'false' }), { status: 400 })
  assert.deepEqual(state, before)
  assert.throws(() => edit(state.fixedSeries[0], { updateLessons: true, expectedIds: [lessons[1].id] }), { status: 409 })
  assert.deepEqual(state, before)
})

test('conflitos impedem toda a atualização sem mudar horários ou histórico', () => {
  const { state, run, student, create, edit } = setup()
  const { lessons } = create()
  run('lesson.create', { studentId: student.id, date: '2026-12-14', time: '14:00' })
  const before = structuredClone(state)
  assert.throws(() => edit(state.fixedSeries[0], { expectedIds: lessons.slice(1).map(l => l.id) }), { status: 409 })
  assert.deepEqual(state, before)
})

test('encerrar pode preservar ou remover só ocorrências futuras elegíveis', () => {
  const { state, run, student, create } = setup()
  const { lessons } = create()
  run('lesson.edit', { id: lessons[2].id, time: '11:00' })
  run('fixed.stop', { id: state.fixedSeries[0].id, from: '2026-12-05', removeFuture: true, expectedIds: [lessons[1].id, lessons[3].id] })
  assert.deepEqual(state.lessons.map(l => l.id), [lessons[0].id, lessons[2].id])
  assert.equal(state.fixedSeries[0].endedOn, '2026-12-05')
  run('student.save', { ...student, isFixed: false })
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), true)
})

test('não altera aulas com cobrança, pagamento ou vínculo de remarcação', () => {
  const { state, create, edit } = setup()
  const { lessons } = create()
  state.billingCharges.push({ id: 'charge', items: [{ id: lessons[1].id }] })
  state.payments.push({ id: 'payment', lessonId: lessons[2].id, amountCents: 100 })
  const result = edit(state.fixedSeries[0], { expectedIds: [lessons[3].id] })
  assert.equal(result.changed, 1)
  assert.equal(lessons[1].time, '10:00')
  assert.equal(lessons[2].time, '10:00')
  assert.equal(lessons[3].time, '14:00')
})

test('se as aulas revisadas mudarem, a operação é rejeitada sem alterações', () => {
  const { state, create, edit } = setup()
  const { lessons } = create()
  const before = structuredClone(state)
  assert.throws(() => edit(state.fixedSeries[0], { expectedIds: [lessons[1].id] }), { status: 409, message: /mudaram/ })
  assert.deepEqual(state, before)
})

test('encerrar sem excluir mantém todas as aulas e o histórico da escala', () => {
  const { state, create, run, edit } = setup()
  const { lessons } = create()
  run('fixed.stop', { id: state.fixedSeries[0].id, from: '2026-12-19', removeFuture: false })
  assert.deepEqual(state.lessons.map(lesson => lesson.id), lessons.map(lesson => lesson.id))
  assert.equal(state.fixedSeries[0].endedOn, '2026-12-19')
  assert.equal(state.fixedSeries[0].segments[0].time, '10:00')
  edit(state.fixedSeries[0], { expectedIds: [lessons[1].id, lessons[2].id] })
  assert.equal(lessons[3].date, '2026-12-25')
  assert.equal(lessons[3].time, '10:00')
})

test('uma ocorrência fora do novo período fica preservada como exceção', () => {
  const { state, create, edit } = setup()
  const { lessons } = create()
  const result = edit(state.fixedSeries[0], { from: '2026-12-04', expectedIds: lessons.slice(1).map(l => l.id) })
  assert.equal(result.changed, 3)
  assert.equal(lessons[0].date, '2026-12-04')
  assert.equal(lessons[0].fixedDetached, true)
})

test('conflito na criação ou data inicial passada não cria aulas nem marca o aluno', () => {
  const { state, student, create, run } = setup()
  run('lesson.create', { studentId: student.id, date: '2026-12-18', time: '10:00' })
  const before = structuredClone(state)
  assert.throws(() => create(), { status: 409 })
  assert.deepEqual(state, before)
  assert.throws(() => create({ date: '2026-11-27' }), { status: 400 })
  assert.deepEqual(state, before)
  assert.equal(studentHasFixedSchedule(state, student.id, '2026-12-02'), false)
})

test('a cópia em Excel contém o horário fixo e o vínculo da aula', () => {
  const { state, student, create } = setup()
  const { lessons } = create()
  const sheets = new Map(agendaWorkbook(state).map(sheet => [sheet.name, sheet]))
  const fixed = sheets.get('Horários fixos')
  assert.equal(fixed.rows.length, 1)
  assert.ok(fixed.rows[0].includes(student.name))
  assert.ok(fixed.rows[0].includes(state.fixedSeries[0].id))
  const classes = sheets.get('Aulas')
  const fixedColumn = classes.columns.findIndex(column => column.label === 'ID do horário fixo')
  assert.ok(fixedColumn >= 0)
  assert.ok(classes.rows.some(row => row[fixedColumn] === lessons[0].fixedSeriesId))
})

test('período entre anos gera séries separadas por semestre e preserva datas puladas', () => {
  const { state, create, edit } = setup()
  const { lessons } = create({ fixedUntil: '2027-01-15', exceptions: ['2027-01-01'] })
  assert.equal(lessons.length, 6)
  assert.deepEqual(state.fixedSeries.map(series => [series.startDate, series.endDate]), [
    ['2026-12-04', '2026-12-31'], ['2027-01-01', '2027-01-15'],
  ])
  assert.ok(lessons.filter(lesson => lesson.date < '2027-01-01').every(lesson => lesson.fixedSeriesId === state.fixedSeries[0].id))
  assert.ok(lessons.filter(lesson => lesson.date >= '2027-01-01').every(lesson => lesson.fixedSeriesId === state.fixedSeries[1].id))
  const nextSemester = structuredClone(state.fixedSeries[1])
  const nextLessons = structuredClone(lessons.filter(lesson => lesson.date >= '2027-01-01'))
  edit(state.fixedSeries[0], { weekday: 5, expectedIds: lessons.filter(lesson => lesson.date > '2026-12-05' && lesson.date < '2027-01-01').map(lesson => lesson.id) })
  assert.deepEqual(state.fixedSeries[1], nextSemester)
  assert.deepEqual(state.lessons.filter(lesson => lesson.fixedSeriesId === nextSemester.id), nextLessons)
})

test('série até dezembro de 2027 inclui todas as 57 semanas sem truncar', () => {
  const { state, create } = setup()
  const { lessons } = create({ fixedUntil: '2027-12-31' })
  assert.equal(lessons.length, 57)
  assert.equal(lessons.at(-1).date, '2027-12-31')
  assert.deepEqual(state.fixedSeries.map(series => [series.startDate, series.endDate]), [
    ['2026-12-04', '2026-12-31'], ['2027-01-01', '2027-06-30'], ['2027-07-01', '2027-12-31'],
  ])
})

test('um semestre inteiro pulado não cria horário fixo fictício', () => {
  const { state, create } = setup()
  const first = Date.parse('2026-12-04T00:00:00Z')
  const exceptions = Array.from({ length: 31 }, (_, index) => new Date(first + index * 7 * 86400000).toISOString().slice(0, 10))
    .filter(date => date >= '2027-01-01' && date <= '2027-06-30')
  create({ fixedUntil: '2027-07-02', exceptions })
  assert.deepEqual(state.fixedSeries.map(series => series.startDate.slice(0, 7)), ['2026-12', '2027-07'])
})

test('conflito no último semestre não cria nenhuma parte da série', () => {
  const { state, student, create, run } = setup()
  run('lesson.create', { studentId: student.id, date: '2027-01-15', time: '10:00' })
  const before = structuredClone(state)
  assert.throws(() => create({ fixedUntil: '2027-01-15' }), { status: 409 })
  assert.deepEqual(state, before)
})

test('limite de 104 aulas é validado sem truncar o período', () => {
  const { state, create } = setup()
  const start = Date.parse('2026-12-04T00:00:00Z')
  const end = new Date(start + 727 * 86400000).toISOString().slice(0, 10)
  const tooLate = new Date(start + 728 * 86400000).toISOString().slice(0, 10)
  const before = structuredClone(state)
  assert.throws(() => create({ fixedUntil: tooLate }), { status: 400 })
  assert.deepEqual(state, before)
  const { lessons } = create({ fixedUntil: end })
  assert.equal(lessons.length, 104)
  assert.equal(state.fixedSeries.length, 5)
})
