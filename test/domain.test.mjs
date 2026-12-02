import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAction, initialState } from '../src/domain.mjs'

function setup(now = '2026-12-01T20:00:00Z') {
  const state = initialState()
  const run = (action, data) => applyAction(state, action, data, new Date(now))
  const student = run('student.save', {
    name: 'Aluno de Teste', subject: 'Matemática', duration: 60, rateCents: 10_000,
  })
  const create = (date, time, options = {}) => run('lesson.create', { studentId: student.id, date, time, ...options }).lessons
  const settings = (changes) => run('settings.save', { ...state.settings, ...changes })
  return { state, run, student, create, settings }
}

test('um contato pode representar o aluno e responder pelo pagamento', () => {
  const { state, run, create, student } = setup()
  const contact = run('contact.save', { name: 'Contato de Teste', phone: '85900000000' })
  run('student.save', { ...student, contactIds: [contact.id, contact.id], financialContactId: contact.id })
  assert.deepEqual(student.contactIds, [contact.id])
  assert.equal(student.financialContactId, contact.id)
  const [lesson] = create('2026-12-10', '14:00')
  assert.equal(lesson.payerContactId, contact.id)

  run('student.save', { ...student, active: false, financialContactId: null, contactIds: [] })
  assert.equal(state.students[0].createdAt, '2026-12-01T20:00:00.000Z')
  assert.throws(() => create('2026-12-11', '14:00'), { status: 409 })
  assert.equal(state.lessons[0].id, lesson.id)
  assert.equal(state.lessons[0].payerContactId, contact.id)
})

test('o maior ajuste aplicável define a estimativa e permanece no cálculo da duração real', () => {
  const { run, create, student, settings } = setup()
  settings({
    holidays: [{ date: '2026-11-29', name: 'Feriado de Teste' }],
    tariffs: [
      { kind: 'holiday', name: 'Feriado', percent: 50 },
      { kind: 'weekend', name: 'Fim de semana', percent: 25 },
      { kind: 'time', name: 'Noturno', percent: 10, start: '20:00', end: '06:00' },
    ],
  })
  const [lesson] = create('2026-11-29', '20:30')
  assert.equal(lesson.tariffName, 'Feriado')
  assert.equal(lesson.estimateCents, 15_000)
  assert.equal(lesson.startsAt, '2026-11-29T23:30:00.000Z')
  const [nightLesson] = create('2026-11-30', '01:00')
  assert.equal(nightLesson.estimateCents, 11_000)

  settings({ tariffs: [] })
  run('student.save', { ...student, rateCents: 12_000 })
  run('lesson.edit', { id: lesson.id, subject: 'Geometria' })
  const completed = run('lesson.resolve', { id: lesson.id, status: 'completed', actualDuration: 45 })
  assert.equal(completed.adjustmentPercent, 50)
  assert.equal(completed.rateCents, 10_000)
  assert.equal(completed.estimateCents, 15_000)
  assert.equal(completed.chargeCents, 11_250)
  assert.throws(() => run('lesson.resolve', { id: lesson.id, status: 'completed' }), { status: 409 })
})

test('cancelamento com cobrança e remarcação sem taxa preservam o histórico', () => {
  const { run, state, create } = setup()
  const [cancelled] = create('2026-12-02', '08:00')
  run('lesson.resolve', {
    id: cancelled.id, status: 'cancelled', chargeCents: 5000, reason: 'Imprevisto', cancelledBy: 'student',
  })
  assert.equal(cancelled.chargeCents, 5000)
  assert.equal(cancelled.actualDuration, 0)
  assert.equal(cancelled.reason, 'Imprevisto')

  const [original] = create('2026-12-03', '08:00')
  const [occupied] = create('2026-12-04', '10:00')
  assert.throws(() => run('lesson.resolve', {
    id: original.id, status: 'rescheduled', replacement: { date: occupied.date, time: occupied.time },
  }), { status: 409 })
  assert.equal(original.status, 'scheduled')
  assert.equal(state.lessons.length, 3)
  run('lesson.resolve', { id: original.id, status: 'rescheduled', replacement: { date: '2026-12-04', time: '08:00' } })
  const replacement = state.lessons.find(lesson => lesson.id === original.replacementId)
  assert.equal(original.status, 'rescheduled')
  assert.equal(original.chargeCents, 0)
  assert.equal(replacement.originalId, original.id)
  assert.equal(replacement.status, 'scheduled')
  assert.equal(replacement.estimateCents, original.estimateCents)
  assert.throws(() => run('payment.add', { lessonId: original.id, date: '2026-12-01', amountCents: 1 }), { status: 409 })
})

test('a série semanal aceita exceções e só salva as ocorrências quando todos os horários estão livres', () => {
  const { run, state, create } = setup()
  const block = run('block.save', { date: '2026-12-14', start: '08:30', end: '10:00', reason: 'Compromisso' })
  assert.throws(() => create('2026-12-07', '08:00', { repeatWeeks: 3 }), { status: 409 })
  assert.equal(state.lessons.length, 0)
  assert.throws(() => create('2026-12-07', '08:00', { repeatWeeks: 3, exceptions: ['2026-12-15'] }), { status: 400 })
  const series = create('2026-12-07', '08:00', { repeatWeeks: 3, exceptions: ['2026-12-14'] })
  assert.deepEqual(series.map(lesson => lesson.date), ['2026-12-07', '2026-12-21'])
  assert.equal(series[0].seriesId, series[1].seriesId)
  assert.throws(() => create('2026-12-07', '08:30'), { status: 409 })
  assert.equal(create('2026-12-07', '09:00').length, 1)
  run('lesson.edit', { id: series[0].id, time: '11:00' })
  assert.equal(series[0].time, '11:00')
  assert.equal(series[1].time, '08:00')
  run('block.delete', { id: block.id })
  assert.equal(create('2026-12-14', '08:00').length, 1)
})

test('confirmação de realização ou falta abre no fim da aula', () => {
  const { run, create } = setup('2026-12-01T20:00:00Z')
  const [ending] = create('2026-12-01', '16:00')
  const [future] = create('2026-12-01', '17:00')
  assert.equal(ending.endsAt, '2026-12-01T20:00:00.000Z')
  assert.throws(() => run('lesson.resolve', { id: future.id, status: 'completed' }), { status: 409 })
  assert.throws(() => run('lesson.resolve', { id: future.id, status: 'no-show' }), { status: 409 })
  const absence = run('lesson.resolve', { id: ending.id, status: 'no-show' })
  assert.equal(absence.cancelledBy, 'student')
  assert.equal(absence.chargeCents, 0)
})

test('pagamentos parciais respeitam o saldo e a data local do recebimento', () => {
  const { run, state, create } = setup('2026-12-01T01:30:00Z')
  const [lesson] = create('2026-11-30', '19:00')
  const payment = { lessonId: lesson.id, date: '2026-11-30', amountCents: 3000 }
  assert.throws(() => run('payment.add', payment), { status: 409 })
  const completed = run('lesson.resolve', { id: lesson.id, status: 'completed', chargeCents: 11_250 })
  assert.equal(completed.resolutionDate, '2026-11-30')
  run('payment.add', payment)
  assert.throws(() => run('payment.add', { ...payment, amountCents: 8251 }), { status: 409 })
  assert.throws(() => run('payment.add', { ...payment, date: '2026-12-01' }), { status: 400 })
  run('payment.add', { ...payment, amountCents: 8250 })
  assert.equal(state.payments.reduce((total, record) => total + record.amountCents, 0), lesson.chargeCents)
  assert.throws(() => run('payment.add', { ...payment, amountCents: 1 }), { status: 409 })
})

test('datas locais em transições de horário de verão mantêm as regras da agenda', () => {
  const { settings, state, create, run } = setup()
  const [lesson] = create('2026-12-07', '10:30')
  const block = run('block.save', { date: '2026-12-07', start: '11:30', end: '12:30' })
  settings({ timezone: 'America/New_York' })
  assert.equal(state.lessons.find(record => record.id === lesson.id).startsAt, '2026-12-07T15:30:00.000Z')
  assert.equal(state.blocks.find(record => record.id === block.id).startsAt, '2026-12-07T16:30:00.000Z')
  assert.throws(() => create('2026-03-08', '02:15'), { status: 400 })
  assert.throws(() => create('2026-02-30', '10:00'), { status: 400 })
  const [repeatedHour] = create('2026-11-01', '01:30')
  assert.equal(repeatedHour.startsAt, '2026-11-01T05:30:00.000Z')
  assert.throws(() => run('block.save', { date: '2026-11-01', start: '01:45', end: '02:00' }), { status: 409 })
})

test('uma mudança de fuso que criaria conflito conserva as marcações originais', () => {
  const { state, create, settings } = setup()
  const [first] = create('2026-03-08', '01:30', { duration: 120 })
  create('2026-03-08', '03:30')
  assert.throws(() => settings({ timezone: 'America/New_York' }), { status: 409 })
  assert.equal(state.settings.timezone, 'America/Fortaleza')
  assert.equal(state.lessons[0].startsAt, first.startsAt)
  assert.equal(state.lessons[0].endsAt, state.lessons[1].startsAt)
})
