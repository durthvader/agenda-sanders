import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAction, initialState } from '../src/domain.mjs'
import { readState } from '../src/storage.mjs'

function setup(now = '2026-12-01T20:00:00Z') {
  const state = initialState()
  const run = (action, data) => applyAction(state, action, data, new Date(now))
  const student = run('student.save', {
    name: 'Aluno de Teste', duration: 60, rateCents: 10_000,
  })
  const create = (date, time, options = {}) => run('lesson.create', {
    studentId: student.id, date, time, subject: 'Matemática', ...options,
  }).lessons
  const settings = (changes) => run('settings.save', { ...state.settings, ...changes })
  return { state, run, student, create, settings }
}

test('o aluno pode ter aulas com matérias diferentes ou com a matéria em branco', () => {
  const { run, create, student } = setup()
  assert.equal(Object.hasOwn(student, 'subject'), false)
  student.subject = 'Matéria gravada na ficha antiga'
  const [withoutSubject] = create('2026-12-10', '11:00', { subject: undefined })
  assert.equal(withoutSubject.subject, '')
  const [one] = create('2026-12-10', '14:00', { subject: 'Matemática' })
  const [two] = create('2026-12-10', '16:00', { subject: 'Português' })
  run('lesson.edit', { id: one.id, time: '13:00' })
  assert.equal(one.subject, 'Matemática')
  assert.equal(two.subject, 'Português')
})

test('o resultado da aula registra a matéria quando informada e preserva o conteúdo anterior quando omitida', () => {
  const { run, state, create } = setup()
  const [blank] = create('2026-11-30', '08:00', { subject: '' })
  const [quick] = create('2026-11-30', '09:00')
  const [clear] = create('2026-11-30', '10:00')
  const [cancel] = create('2026-11-30', '11:00')
  const [rescheduled] = create('2026-12-10', '10:00', { subject: '' })

  run('lesson.resolve', { id: blank.id, status: 'completed', subject: ' Geometria ' })
  run('lesson.resolve', { id: quick.id, status: 'completed' })
  run('lesson.resolve', { id: clear.id, status: 'completed', subject: '' })
  run('lesson.resolve', { id: cancel.id, status: 'cancelled', subject: 'Física' })
  run('lesson.resolve', { id: rescheduled.id, status: 'rescheduled', replacement: { date: '2026-12-11', time: '11:00' } })
  const replacement = state.lessons.find(lesson => lesson.id === rescheduled.replacementId)

  assert.equal(blank.subject, 'Geometria')
  assert.equal(quick.subject, 'Matemática')
  assert.equal(clear.subject, '')
  assert.equal(cancel.subject, 'Matemática')
  assert.equal(rescheduled.subject, '')
  assert.equal(replacement.subject, '')
})

test('os ajustes permitem editar e esvaziar a lista de matérias', () => {
  const { run, state, settings } = setup()
  assert.ok(state.settings.subjects.includes('Matemática'))
  assert.ok(state.settings.subjects.includes('Redação'))
  settings({ subjects: [' Inglês ', 'Oficina de escrita'] })
  assert.deepEqual(state.settings.subjects, ['Inglês', 'Oficina de escrita'])
  assert.throws(() => settings({ subjects: ['Química', 'QUI\u0301MICA'] }), { status: 400 })
  assert.throws(() => settings({ subjects: ['  '] }), { status: 400 })
  assert.throws(() => settings({ subjects: [null] }), { status: 400 })
  assert.throws(() => settings({ subjects: ['a'.repeat(121)] }), { status: 400 })
  assert.throws(() => settings({ subjects: 'Matemática' }), { status: 400 })
  assert.deepEqual(state.settings.subjects, ['Inglês', 'Oficina de escrita'])
  settings({ subjects: [] })
  const { timezone, availability, tariffs, holidays } = state.settings
  run('settings.save', { timezone, availability, tariffs, holidays })
  assert.deepEqual(state.settings.subjects, [])
})

test('matérias novas entram na lista após salvar uma aula ou mudar sua matéria', () => {
  const { run, state, create, settings } = setup()
  settings({ subjects: [] })
  const [first] = create('2026-11-30', '08:00', { subject: ' Canto ' })
  const [second] = create('2026-11-30', '09:00', { subject: 'canto' })
  assert.deepEqual(state.settings.subjects, ['Canto'])
  assert.throws(() => create('2026-11-30', '08:30', { subject: 'Violão' }), { status: 409 })
  assert.throws(() => run('lesson.edit', { id: second.id, time: '08:30', subject: 'Bateria' }), { status: 409 })
  assert.deepEqual(state.settings.subjects, ['Canto'])
  run('lesson.edit', { id: first.id, subject: 'Música' })
  run('lesson.resolve', { id: second.id, status: 'completed', subject: 'Teoria musical' })
  assert.deepEqual(state.settings.subjects, ['Canto', 'Música', 'Teoria musical'])
})

test('retirar uma matéria da lista preserva as aulas marcadas e o histórico', () => {
  const { run, state, create, settings } = setup()
  const [past] = create('2026-11-30', '09:00', { subject: 'Literatura' })
  const [upcoming] = create('2026-12-10', '08:00', { subject: 'Literatura' })
  settings({ subjects: [] })
  run('lesson.edit', { id: upcoming.id, time: '09:00', subject: 'LITERATURA' })
  run('lesson.resolve', { id: past.id, status: 'completed', subject: 'Literatura' })
  run('lesson.resolve', { id: upcoming.id, status: 'rescheduled', replacement: { date: '2026-12-11', time: '11:00' } })
  const replacement = state.lessons.find(lesson => lesson.id === upcoming.replacementId)
  assert.equal(past.subject, 'Literatura')
  assert.equal(upcoming.subject, 'LITERATURA')
  assert.equal(replacement.subject, 'LITERATURA')
  assert.deepEqual(state.settings.subjects, [])
})

test('registros antigos recuperam matérias das aulas e uma lista gravada tem prioridade', async () => {
  const state = initialState()
  const { subjects: initialSubjects, ...legacySettings } = state.settings
  const lessons = ['ciências', ' Teatro ', 'TEATRO', '', 'Viola']
  const rows = lessons.map((subject, index) => ({ collection: 'lessons', body: JSON.stringify({ id: String(index), subject }) }))
  function database(settings) {
    const records = settings ? [...rows, { collection: 'settings', body: JSON.stringify(settings) }] : rows
    return { prepare: () => ({ all: async () => ({ results: records }) }) }
  }
  for (const previous of [null, legacySettings]) {
    const loaded = await readState(database(previous))
    assert.deepEqual(loaded.state.settings.subjects, [...initialSubjects, 'Teatro', 'Viola'])
    assert.deepEqual(loaded.state.lessons.map(lesson => lesson.subject), lessons)
  }
  for (const saved of [[], ['Filosofia']]) {
    const loaded = await readState(database({ ...legacySettings, subjects: saved }))
    assert.deepEqual(loaded.state.settings.subjects, saved)
  }
})

test('a duração inicial é de 90 minutos e a agenda aproveita a duração cadastrada', () => {
  const { run } = setup()
  const student = run('student.save', { name: 'Novo aluno' })
  assert.equal(student.duration, 90)
  const lesson = { studentId: student.id, date: '2026-12-10', time: '14:00', subject: 'Matemática' }
  assert.equal(run('lesson.create', lesson).lessons[0].duration, 90)
  run('student.save', { id: student.id, name: student.name, duration: 120 })
  run('student.save', { id: student.id, name: 'Ficha atualizada' })
  assert.equal(run('lesson.create', { ...lesson, time: '16:00' }).lessons[0].duration, 120)
})

test('a duração usa intervalos de 30 minutos e o preço acompanha a quantidade de intervalos', () => {
  const { run, state, create, student } = setup()
  const invalidDuration = { status: 400, message: 'Escolha uma duração em múltiplos de 30 minutos.' }
  assert.throws(() => run('student.save', { name: 'Nova ficha', duration: 75 }), invalidDuration)
  assert.throws(() => create('2026-11-30', '14:00', { duration: 45 }), invalidDuration)
  const [lesson] = create('2026-11-30', '14:00', { duration: 90 })
  assert.equal(lesson.estimateCents, 15_000)
  assert.throws(() => run('lesson.edit', { id: lesson.id, duration: 75 }), invalidDuration)
  assert.throws(() => run('lesson.resolve', { id: lesson.id, status: 'completed', actualDuration: 45 }), invalidDuration)
  assert.equal(state.students.length, 1)
  assert.equal(student.duration, 60)
  assert.equal(lesson.status, 'scheduled')
  const resolved = run('lesson.resolve', { id: lesson.id, status: 'completed', actualDuration: 30 })
  assert.equal(resolved.chargeCents, 5_000)
})

test('as durações antigas são mantidas ao editar, confirmar ou remarcar uma aula', () => {
  const { run, state, create, student } = setup()
  const [earlier] = create('2026-11-30', '14:00')
  const [later] = create('2026-12-03', '08:00')
  Object.assign(earlier, { duration: 45, estimateCents: 7500, endsAt: '2026-11-30T17:45:00.000Z' })
  Object.assign(later, { duration: 75, estimateCents: 12_500, endsAt: '2026-12-03T12:15:00.000Z' })
  student.duration = 75

  const editedStudent = run('student.save', { ...student, name: 'Ficha atualizada' })
  assert.equal(editedStudent.duration, 75)
  assert.equal(editedStudent.rateCents, 10_000)
  const [newLesson] = create('2026-12-10', '14:00')
  assert.equal(newLesson.duration, 90)

  run('lesson.edit', { id: earlier.id, subject: 'Geometria', duration: 45 })
  assert.equal(earlier.duration, 45)
  const completed = run('lesson.resolve', { id: earlier.id, status: 'completed', actualDuration: 45 })
  assert.equal(completed.actualDuration, 45)
  assert.equal(completed.chargeCents, 7500)

  run('lesson.resolve', { id: later.id, status: 'rescheduled', replacement: { date: '2026-12-04', time: '08:00' } })
  const replacement = state.lessons.find(lesson => lesson.id === later.replacementId)
  assert.equal(replacement.duration, 75)
  assert.equal(replacement.rateCents, later.rateCents)
  assert.equal(replacement.estimateCents, 12_500)
})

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

test('cada aluno tem seus próprios vínculos e a aula conserva quem responde pelo pagamento', () => {
  const { run, create, student } = setup()
  const shared = run('contact.save', { name: 'Contato compartilhado' })
  const other = run('contact.save', { name: 'Outro contato' })
  run('student.save', {
    ...student, contactIds: [], financialContactId: shared.id,
    contactTypes: { [shared.id]: 'pai', [other.id]: 'outro' },
  })
  assert.deepEqual(student.contactIds, [shared.id])
  assert.deepEqual(student.contactTypes, { [shared.id]: 'pai' })

  const second = run('student.save', {
    name: 'Outro aluno', contactIds: [shared.id], contactTypes: { [shared.id]: 'tios' },
  })
  assert.deepEqual(second.contactTypes, { [shared.id]: 'tios' })
  assert.equal(second.financialContactId, null)
  assert.throws(() => run('student.save', { ...second, contactTypes: { [shared.id]: 'vizinho' } }), { status: 400 })

  const { contactTypes: previousTypes, ...details } = student
  run('student.save', { ...details, name: 'Ficha atualizada' })
  assert.deepEqual(student.contactTypes, previousTypes)
  const [lesson] = create('2026-12-10', '14:00')
  run('student.save', {
    ...details, contactIds: [], financialContactId: other.id,
    contactTypes: { [shared.id]: 'pai', [other.id]: 'mae' },
  })
  assert.deepEqual(student.contactIds, [other.id])
  assert.deepEqual(student.contactTypes, { [other.id]: 'mae' })
  run('lesson.edit', { id: lesson.id, subject: 'Física' })
  assert.equal(lesson.payerContactId, shared.id)

  run('student.save', { ...student, contactTypes: { [other.id]: '' } })
  assert.deepEqual(student.contactTypes, {})
  assert.equal(student.financialContactId, other.id)
  assert.deepEqual(second.contactTypes, { [shared.id]: 'tios' })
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
  const completed = run('lesson.resolve', { id: lesson.id, status: 'completed', actualDuration: 90 })
  assert.equal(completed.adjustmentPercent, 50)
  assert.equal(completed.rateCents, 10_000)
  assert.equal(completed.estimateCents, 15_000)
  assert.equal(completed.chargeCents, 22_500)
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
    id: original.id, status: 'rescheduled', replacement: { date: '2026-11-30', time: '08:00' },
  }), { status: 400 })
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

test('uma aula encerrada pode ser remarcada e confirmada com a data em que aconteceu', () => {
  const { run, state, create } = setup('2026-12-02T20:00:00Z')
  const [original] = create('2026-11-30', '16:30', { subject: 'História' })
  const [occupied] = create('2026-12-01', '16:30')
  assert.throws(() => run('lesson.resolve', {
    id: original.id, status: 'rescheduled', replacement: { date: occupied.date, time: occupied.time },
  }), { status: 409 })
  assert.equal(original.status, 'scheduled')
  assert.equal(state.lessons.length, 2)

  run('lesson.resolve', {
    id: original.id, status: 'rescheduled', replacement: { date: '2026-12-01', time: '15:00' },
  })
  const replacement = state.lessons.find(lesson => lesson.id === original.replacementId)
  assert.equal(original.date, '2026-11-30')
  assert.equal(original.status, 'rescheduled')
  assert.equal(original.chargeCents, 0)
  assert.equal(replacement.originalId, original.id)
  assert.equal(replacement.date, '2026-12-01')
  assert.equal(replacement.time, '15:00')
  assert.equal(replacement.status, 'scheduled')
  assert.equal(replacement.subject, 'História')

  const completed = run('lesson.resolve', { id: replacement.id, status: 'completed' })
  assert.equal(completed.date, '2026-12-01')
  assert.equal(completed.resolutionDate, '2026-12-02')
  assert.equal(completed.chargeCents, 10_000)
})

test('corrigir o resultado mantém os recebimentos e a data da primeira confirmação', () => {
  const { run, state, create } = setup()
  const [lesson] = create('2026-11-30', '08:00')
  run('lesson.resolve', { id: lesson.id, status: 'completed' })
  const { resolvedAt, resolutionDate } = lesson
  const payment = run('payment.add', { lessonId: lesson.id, date: '2026-12-01', amountCents: 3000 })
  assert.throws(() => run('lesson.revise', { id: lesson.id, status: 'completed', chargeCents: 2999 }), { status: 409 })
  assert.throws(() => run('lesson.revise', { id: lesson.id, status: 'scheduled' }), { status: 409 })
  const corrected = applyAction(state, 'lesson.revise', {
    id: lesson.id, status: 'cancelled', chargeCents: 3000, reason: 'Cancelamento registrado por engano', cancelledBy: 'student',
  }, new Date('2026-12-02T20:00:00Z'))
  assert.equal(corrected.status, 'cancelled')
  assert.equal(corrected.chargeCents, 3000)
  assert.equal(corrected.resolvedAt, resolvedAt)
  assert.equal(corrected.resolutionDate, resolutionDate)
  assert.deepEqual(state.payments, [payment])
})

test('corrigir uma duração realizada antiga e voltar para pendências mantém os dados da aula', () => {
  const { run, create } = setup()
  const [lesson] = create('2026-11-30', '09:00')
  assert.throws(() => run('lesson.revise', { id: lesson.id, status: 'scheduled' }), { status: 409 })
  run('lesson.resolve', { id: lesson.id, status: 'completed' })
  Object.assign(lesson, { actualDuration: 45, chargeCents: 7500 })
  const corrected = run('lesson.revise', { id: lesson.id, status: 'completed', actualDuration: 45, subject: 'Física' })
  assert.equal(corrected.actualDuration, 45)
  assert.equal(corrected.chargeCents, 7500)
  assert.throws(() => run('lesson.revise', { id: lesson.id, status: 'completed', actualDuration: 75 }), { status: 400 })

  const conflict = run('block.save', { date: lesson.date, start: lesson.time, end: '10:00' })
  assert.throws(() => run('lesson.revise', { id: lesson.id, status: 'scheduled' }), { status: 409 })
  run('block.delete', { id: conflict.id })
  const pending = run('lesson.revise', { id: lesson.id, status: 'scheduled' })
  assert.equal(pending.status, 'scheduled')
  assert.equal(pending.time, '09:00')
  assert.equal(pending.duration, 60)
  assert.equal(pending.subject, 'Física')
  for (const field of ['actualDuration', 'chargeCents', 'reason', 'cancelledBy', 'resolutionDate', 'resolvedAt']) {
    assert.equal(Object.hasOwn(pending, field), false)
  }
  assert.equal(run('lesson.resolve', { id: lesson.id, status: 'completed' }).chargeCents, 10_000)
})

test('corrigir uma aula remarcada mantém o vínculo com a aula substituta', () => {
  const { run, create, state } = setup()
  const [lesson] = create('2026-12-03', '08:00')
  const replacement = { date: '2026-12-04', time: '09:00' }
  run('lesson.resolve', { id: lesson.id, status: 'rescheduled', replacement })
  const replacementId = lesson.replacementId
  assert.throws(() => run('lesson.revise', { id: lesson.id, status: 'scheduled' }), { status: 409 })
  assert.throws(() => run('lesson.revise', { id: lesson.id, status: 'cancelled' }), { status: 409 })
  assert.throws(() => run('lesson.revise', { id: lesson.id, status: 'rescheduled', replacement }), { status: 409 })
  run('lesson.revise', { id: lesson.id, status: 'rescheduled', reason: 'Horário corrigido', chargeCents: 2000 })
  assert.equal(lesson.reason, 'Horário corrigido')
  assert.equal(lesson.chargeCents, 2000)
  assert.equal(lesson.replacementId, replacementId)
  assert.deepEqual(state.lessons.map(record => record.id), [lesson.id, replacementId])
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

test('os ajustes sempre salvam Fortaleza, mesmo quando uma versão antiga envia outro fuso', () => {
  const { settings, state, create, run } = setup()
  const { availability, tariffs, holidays } = state.settings
  assert.equal(run('settings.save', { availability, tariffs, holidays }).timezone, 'America/Fortaleza')
  assert.equal(settings({ timezone: 'America/New_York' }).timezone, 'America/Fortaleza')
  assert.equal(create('2026-03-08', '02:15')[0].startsAt, '2026-03-08T05:15:00.000Z')
  assert.throws(() => create('2026-02-30', '10:00'), { status: 400 })
})

test('ao gravar os ajustes de uma cópia antiga, preserva os horários locais das aulas e dos bloqueios', () => {
  const { settings, state, create, run } = setup()
  state.settings.timezone = 'America/New_York'
  const [lesson] = create('2026-12-07', '10:30')
  const block = run('block.save', { date: '2026-12-07', start: '11:30', end: '12:30' })
  assert.throws(() => create('2026-03-08', '02:15'), { status: 400 })
  settings({})
  assert.equal(state.settings.timezone, 'America/Fortaleza')
  assert.equal(state.lessons.find(record => record.id === lesson.id).startsAt, '2026-12-07T13:30:00.000Z')
  assert.equal(state.blocks.find(record => record.id === block.id).startsAt, '2026-12-07T14:30:00.000Z')
})

test('um conflito ao trazer os horários antigos para Fortaleza conserva as marcações originais', () => {
  const { state, create, settings } = setup()
  state.settings.timezone = 'America/New_York'
  create('2026-11-01', '01:30', { duration: 120 })
  create('2026-11-01', '02:30')
  assert.throws(() => settings({}), { status: 409 })
  assert.equal(state.settings.timezone, 'America/New_York')
  assert.equal(state.lessons[0].startsAt, '2026-11-01T05:30:00.000Z')
  assert.equal(state.lessons[0].endsAt, state.lessons[1].startsAt)
})
