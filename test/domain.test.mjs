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

test('a lista de colégios aceita nomes únicos e permite corrigir o nome cadastrado', () => {
  const { state, run } = setup()
  assert.deepEqual(state.schools, [])
  assert.throws(() => run('school.save', { name: ' ' }), { status: 400 })
  const school = run('school.save', { name: '  Colégio São José  ' })
  assert.equal(school.name, 'Colégio São José')
  assert.throws(() => run('school.save', { name: 'COLEGIO SAO JOSE' }), { status: 409 })
  assert.throws(() => run('school.save', { id: 'ausente', name: 'Colégio Novo' }), { status: 404 })
  const id = school.id
  assert.deepEqual(run('school.save', { id, name: 'Colégio São José de Fortaleza' }), {
    id, name: 'Colégio São José de Fortaleza',
  })
  assert.deepEqual(state.schools, [school])
})

test('os ajustes salvam a chave Pix e preservam os dados ao omitir a configuração', () => {
  const { state, run, settings } = setup()
  assert.equal(state.settings.pix, null)
  const pix = { key: '  85912340000  ', name: '  Mel Sá  ', city: '  Caucaia  ' }
  const saved = { key: '+5585912340000', name: 'Mel Sá', city: 'Caucaia' }
  settings({ pix })
  assert.deepEqual(state.settings.pix, saved)

  const { availability, tariffs, holidays } = state.settings
  run('settings.save', { availability, tariffs, holidays })
  assert.deepEqual(state.settings.pix, saved)

  assert.throws(() => settings({ pix: { ...pix, key: 'chave inválida' } }), { status: 400 })
  assert.deepEqual(state.settings.pix, saved)
  settings({ pix: { ...pix, city: '' } })
  assert.deepEqual(state.settings.pix, { ...saved, city: 'Fortaleza' })

  settings({ pix: { key: '', name: '', city: 'Fortaleza' } })
  assert.equal(state.settings.pix, null)
})

test('o colégio da ficha é opcional e aponta para um cadastro da lista', () => {
  const { state, run, student } = setup()
  assert.equal(student.schoolId, null)
  delete student.schoolId
  const school = run('school.save', { name: 'Colégio Horizonte' })
  run('student.save', { ...student, schoolId: school.id })
  run('student.save', { id: student.id, name: 'Ficha atualizada' })
  assert.equal(student.schoolId, school.id)
  assert.throws(() => run('student.save', {
    ...student, schoolId: 'ausente', contacts: [{ name: 'Contato novo' }],
  }), { status: 404 })
  assert.equal(student.schoolId, school.id)
  assert.equal(state.contacts.length, 0)
  run('student.save', { ...student, schoolId: '' })
  assert.equal(student.schoolId, null)
  const sibling = run('student.save', { name: 'Outro aluno', schoolId: school.id })
  assert.equal(sibling.schoolId, school.id)
  run('student.save', { ...sibling, schoolId: null })
  assert.equal(sibling.schoolId, null)
})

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

test('uma nova aula usa o endereço da ficha e aceita outro endereço ou aula online', () => {
  const { run, student, create } = setup()
  const [withoutAddress] = create('2026-12-10', '08:00')
  assert.equal(withoutAddress.location, 'presencial')
  assert.equal(withoutAddress.address, '')

  run('student.save', { ...student, address: 'Rua da Ficha, 10', location: 'online' })
  run('student.save', { id: student.id, name: student.name, address: student.address, rateCents: student.rateCents })
  assert.equal(student.location, 'online')
  const series = create('2026-12-10', '09:00', { repeatWeeks: 2 })
  assert.equal(series.length, 2)
  for (const lesson of series) {
    assert.equal(lesson.location, 'presencial')
    assert.equal(lesson.address, 'Rua da Ficha, 10')
  }
  const [custom] = create('2026-12-10', '10:00', { address: 'Rua Alternativa, 20' })
  const [blank] = create('2026-12-10', '11:00', { address: '' })
  const [online] = create('2026-12-10', '12:00', { location: 'online', address: 'Rua da Ficha, 10' })
  assert.equal(custom.address, 'Rua Alternativa, 20')
  assert.equal(blank.address, '')
  assert.equal(online.location, 'online')
  assert.equal(online.address, '')
})

test('editar ou remarcar preserva o endereço da aula e usa a ficha quando muda o aluno ou o formato', () => {
  const { run, state, student, create } = setup()
  run('student.save', { ...student, address: 'Rua Antiga, 10' })
  const [lesson] = create('2026-12-10', '09:00')
  run('student.save', { ...student, address: 'Rua Nova, 20' })
  run('lesson.edit', { id: lesson.id, time: '10:00' })
  assert.equal(lesson.address, 'Rua Antiga, 10')

  run('lesson.resolve', { id: lesson.id, status: 'rescheduled', replacement: { date: '2026-12-11', time: '10:00' } })
  const replacement = state.lessons.find(item => item.id === lesson.replacementId)
  assert.equal(replacement.location, 'presencial')
  assert.equal(replacement.address, 'Rua Antiga, 10')

  const nextStudent = run('student.save', { name: 'Outro aluno', address: 'Rua Outra, 30' })
  run('lesson.edit', { id: replacement.id, studentId: nextStudent.id })
  assert.equal(replacement.address, 'Rua Outra, 30')
  run('lesson.edit', { id: replacement.id, location: 'online' })
  assert.equal(replacement.address, '')
  run('lesson.edit', { id: replacement.id, location: 'presencial' })
  assert.equal(replacement.address, 'Rua Outra, 30')
  run('lesson.edit', { id: replacement.id, address: '' })
  run('lesson.edit', { id: replacement.id, time: '11:00' })
  assert.equal(replacement.address, '')
})

test('a aula realizada exige uma matéria e a confirmação rápida reaproveita a matéria agendada', () => {
  const { run, state, create } = setup()
  const [blank] = create('2026-11-30', '08:00', { subject: '' })
  const [quick] = create('2026-11-30', '09:00')
  const missingSubject = { status: 400, message: 'Selecione a matéria.' }
  const blankResult = { id: blank.id, status: 'completed' }

  assert.throws(() => run('lesson.resolve', blankResult), missingSubject)
  assert.throws(() => run('lesson.resolve', { ...blankResult, subject: '   ' }), missingSubject)
  assert.equal(blank.status, 'scheduled')
  run('lesson.resolve', { ...blankResult, subject: ' Geometria ' })
  assert.equal(blank.subject, 'Geometria')
  assert.ok(state.settings.subjects.includes('Geometria'))

  run('lesson.resolve', { id: quick.id, status: 'completed' })
  assert.equal(quick.subject, 'Matemática')
  const revision = { id: quick.id, status: 'completed' }
  assert.throws(() => run('lesson.revise', { ...revision, subject: '' }), missingSubject)
  assert.equal(quick.subject, 'Matemática')
  run('lesson.revise', { ...revision, subject: 'Robótica' })
  assert.equal(quick.subject, 'Robótica')
})

test('cancelar ou remarcar preserva a matéria em branco', () => {
  const { run, state, create } = setup()
  const [cancel] = create('2026-11-30', '11:00', { subject: '' })
  const [rescheduled] = create('2026-12-10', '10:00', { subject: '' })

  run('lesson.resolve', { id: cancel.id, status: 'cancelled' })
  run('lesson.resolve', { id: rescheduled.id, status: 'rescheduled', replacement: { date: '2026-12-11', time: '11:00' } })
  const replacement = state.lessons.find(lesson => lesson.id === rescheduled.replacementId)

  assert.equal(cancel.subject, '')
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
  run('student.save', {
    ...student, contacts: [{ name: 'Contato de Teste', phone: '85900000000', financial: true }],
  })
  const [contact] = state.contacts
  assert.equal(contact.studentId, student.id)
  assert.equal(student.financialContactId, contact.id)
  run('student.save', { ...student, contactIds: [contact.id, contact.id], financialContactId: contact.id })
  assert.deepEqual(student.contactIds, [contact.id])
  const [lesson] = create('2026-12-10', '14:00')
  assert.equal(lesson.payerContactId, contact.id)

  run('student.save', { ...student, active: false, contacts: [] })
  assert.equal(state.students[0].createdAt, '2026-12-01T20:00:00.000Z')
  assert.deepEqual(student.contactIds, [])
  assert.equal(student.financialContactId, null)
  assert.throws(() => create('2026-12-11', '14:00'), { status: 409 })
  assert.equal(state.lessons[0].id, lesson.id)
  assert.equal(state.lessons[0].payerContactId, contact.id)
  assert.deepEqual(state.contacts, [contact])
})

test('irmãos usam contatos distintos e editar uma ficha preserva a outra', () => {
  const { state, run, create, student } = setup()
  const father = { name: 'Pai dos alunos', phone: '85900000000', type: 'pai', financial: true }
  run('student.save', { ...student, contacts: [father, { name: 'Outro contato', type: 'mae' }] })
  const [original, other] = state.contacts
  const second = run('student.save', { name: 'Irmão do aluno', contacts: [father] })
  const siblingContact = state.contacts[2]
  assert.equal(siblingContact.studentId, second.id)
  assert.notEqual(second.financialContactId, student.financialContactId)
  assert.equal(siblingContact.name, original.name)
  assert.equal(siblingContact.phone, original.phone)

  const { contactTypes: previousTypes, ...details } = student
  run('student.save', { ...details, name: 'Ficha atualizada' })
  assert.deepEqual(student.contactTypes, previousTypes)
  assert.throws(() => run('student.save', { ...student, contactTypes: { [original.id]: 'vizinho' } }), { status: 400 })

  const [lesson] = create('2026-12-10', '14:00')
  run('student.save', {
    ...student, contacts: [{ ...father, id: original.id, name: 'Nome corrigido', financial: false },
      { id: other.id, name: other.name, type: 'mae', financial: true }],
  })
  assert.equal(original.name, 'Nome corrigido')
  assert.equal(siblingContact.name, father.name)
  assert.equal(student.financialContactId, other.id)
  assert.deepEqual(student.contactTypes, { [original.id]: 'pai', [other.id]: 'mae' })
  run('lesson.edit', { id: lesson.id, subject: 'Física' })
  assert.equal(lesson.payerContactId, original.id)
})

test('a ficha aceita apenas seus contatos e grava as mudanças juntas', () => {
  const { state, run, student } = setup()
  run('student.save', { ...student, contacts: [{ name: 'Contato próprio', financial: true }] })
  const [owned] = state.contacts
  const orphan = { id: 'contato-avulso-antigo', name: 'Contato avulso', phone: '' }
  state.contacts.push(orphan)
  const second = run('student.save', { name: 'Outro aluno' })
  const before = structuredClone(state)

  for (const foreign of [owned, orphan]) {
    assert.throws(() => run('student.save', { ...second, financialContactId: foreign.id }), { status: 409 })
    assert.throws(() => run('student.save', {
      ...second, contacts: [{ name: 'Contato novo' }, { id: foreign.id, name: 'Tentativa de editar' }],
    }), { status: 409 })
    assert.deepEqual(state, before)
  }

  assert.throws(() => run('student.save', {
    ...student, contacts: [{ id: owned.id, name: 'Nome alterado', financial: true }, { name: 'Outro', financial: true }],
  }), { status: 400 })
  assert.throws(() => run('student.save', {
    ...student, name: '', contacts: [{ id: owned.id, name: 'Nome alterado' }, { name: 'Contato novo' }],
  }), { status: 400 })
  assert.throws(() => run('student.save', {
    ...student, contacts: [{ id: owned.id, name: 'Um' }, { id: owned.id, name: 'Dois' }],
  }), { status: 400 })
  assert.deepEqual(state, before)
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

test('a remarcação libera o horário original e protege o intervalo da aula substituta', () => {
  const { run, state, create } = setup()
  const clara = run('student.save', { name: 'Clara Teste', duration: 120 })
  const [original] = create('2026-12-03', '14:00', { studentId: clara.id })
  run('lesson.resolve', {
    id: original.id, status: 'rescheduled', replacement: { date: original.date, time: '15:00' },
  })

  const replacement = state.lessons.find(lesson => lesson.id === original.replacementId)
  assert.equal(original.status, 'rescheduled')
  assert.equal(replacement.status, 'scheduled')
  assert.deepEqual(state.lessons.filter(lesson => lesson.status === 'scheduled'), [replacement])
  assert.throws(() => create(original.date, '16:30'), {
    status: 409, message: /03\/12\/2026, Clara Teste tem aula das 15:00 às 17:00\. Escolha outro horário\./,
  })

  const [adjacent] = create(original.date, '14:00')
  assert.equal(adjacent.endsAt, replacement.startsAt)
  assert.equal(create(original.date, '17:00')[0].startsAt, replacement.endsAt)
  assert.throws(() => run('lesson.edit', { id: adjacent.id, duration: 90 }), {
    status: 409, message: /Clara Teste tem aula das 15:00 às 17:00/,
  })
  assert.equal(adjacent.duration, 60)
})

test('aulas e bloqueios de registros antigos ocupam o horário mesmo sem timestamps válidos', () => {
  const { run, create } = setup()
  const [night] = create('2026-12-03', '23:30')
  delete night.startsAt
  delete night.endsAt
  const conflict = /03\/12\/2026, Aluno de Teste tem aula das 23:30 às 00:30 de 04\/12\/2026/
  assert.throws(() => create('2026-12-04', '00:00'), { status: 409, message: conflict })
  assert.throws(() => run('block.save', { date: '2026-12-04', start: '00:00', end: '00:30' }), {
    status: 409, message: conflict,
  })
  assert.throws(() => run('lesson.resolve', { id: night.id, status: 'completed' }), {
    status: 409, message: /depois que o horário da aula terminar/,
  })
  const block = run('block.save', { date: '2026-12-04', start: '00:30', end: '01:30', reason: 'Compromisso' })
  block.startsAt = 'incorreto'
  assert.throws(() => create('2026-12-04', '01:00'), {
    status: 409, message: /04\/12\/2026, há um bloqueio das 00:30 às 01:30 \(Compromisso\)/,
  })
  assert.throws(() => run('block.save', { date: block.date, start: '01:00', end: '02:00' }), {
    status: 409, message: /Compromisso\)\. Ajuste o intervalo do bloqueio\./,
  })
  assert.equal(create('2026-12-04', '01:30').length, 1)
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
  const [occupied] = create(lesson.date, '09:30')
  assert.throws(() => run('lesson.revise', { id: lesson.id, status: 'scheduled' }), {
    status: 409, message: /Aluno de Teste tem aula das 09:30 às 10:30/,
  })
  run('lesson.resolve', { id: occupied.id, status: 'cancelled' })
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
  assert.throws(() => create('2026-12-07', '08:00', { repeatWeeks: 3 }), {
    status: 409, message: /14\/12\/2026.*08:30 às 10:00.*pule a ocorrência de 14\/12\/2026/,
  })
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

test('um recebimento quita vinte aulas de um aluno e mantém a alocação por aula', () => {
  const { run, state, student, create } = setup()
  const lessons = Array.from({ length: 20 }, (_, index) => {
    const [lesson] = create('2026-11-' + String(index + 1).padStart(2, '0'), '09:00')
    const status = index === 5 ? 'no-show' : 'completed'
    return run('lesson.resolve', { id: lesson.id, status, chargeCents: 10_000 })
  })
  run('payment.add', { lessonId: lessons[0].id, date: '2026-11-01', amountCents: 2000 })
  const lessonIds = lessons.map(lesson => lesson.id)
  const result = run('payment.addBatch', {
    studentId: student.id, lessonIds: [...lessonIds].reverse(), date: '2026-12-01',
    amountCents: 198_000, note: '  Aulas de novembro  ',
  })
  assert.equal(result.amountCents, 198_000)
  assert.deepEqual(result.payments.map(payment => payment.lessonId), lessonIds)
  assert.equal(result.payments.every(payment => payment.batchId === result.batchId && payment.note === 'Aulas de novembro'), true)
  assert.equal(new Set(state.payments.map(payment => payment.id)).size, 21)
  for (const lesson of lessons) {
    const amount = state.payments.filter(payment => payment.lessonId === lesson.id)
      .reduce((sum, payment) => sum + payment.amountCents, 0)
    assert.equal(amount, lesson.chargeCents)
  }
})

test('recebimento parcial por aluno quita as aulas mais antigas da seleção primeiro', () => {
  const { run, state, student, create } = setup()
  const [oldest] = create('2026-11-09', '08:00')
  const [next] = create('2026-11-09', '10:00')
  const [latest] = create('2026-11-10', '08:00')
  const [notSelected] = create('2026-10-30', '08:00')
  for (const lesson of [oldest, next, latest, notSelected]) {
    run('lesson.resolve', { id: lesson.id, status: 'completed' })
  }
  run('payment.add', { lessonId: oldest.id, date: '2026-11-10', amountCents: 1000 })
  const result = run('payment.addBatch', {
    studentId: student.id, lessonIds: [latest.id, next.id, oldest.id], date: '2026-12-01', amountCents: 11_000,
  })
  assert.deepEqual(result.payments.map(({ lessonId, amountCents }) => [lessonId, amountCents]), [
    [oldest.id, 9000], [next.id, 2000],
  ])
  assert.equal(state.payments.some(payment => [latest.id, notSelected.id].includes(payment.lessonId)), false)
})

test('uma seleção inválida não registra nenhuma parte do recebimento', () => {
  const { run, state, student, create } = setup()
  const anotherStudent = run('student.save', { name: 'Outro aluno', rateCents: 10_000 })
  const [open] = create('2026-11-01', '08:00')
  const [paid] = create('2026-11-02', '08:00')
  const [scheduled] = create('2026-11-03', '08:00')
  const [other] = create('2026-11-04', '08:00', { studentId: anotherStudent.id })
  for (const lesson of [open, paid, other]) run('lesson.resolve', { id: lesson.id, status: 'completed' })
  run('payment.add', { lessonId: paid.id, date: '2026-11-02', amountCents: 10_000 })
  const input = { studentId: student.id, lessonIds: [open.id], date: '2026-12-01', amountCents: 1000 }
  const before = structuredClone(state.payments)
  const invalid = [
    [{ lessonIds: [] }, 400],
    [{ lessonIds: [open.id, open.id] }, 400],
    [{ lessonIds: [open.id, 'ausente'] }, 404],
    [{ lessonIds: [open.id, paid.id] }, 409],
    [{ lessonIds: [open.id, scheduled.id] }, 409],
    [{ lessonIds: [open.id, other.id] }, 409],
    [{ amountCents: 10_001 }, 409],
    [{ date: '2026-12-02' }, 400],
    [{ note: 'a'.repeat(301) }, 400],
  ]
  for (const [change, status] of invalid) {
    assert.throws(() => run('payment.addBatch', { ...input, ...change }), { status })
    assert.deepEqual(state.payments, before)
  }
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
