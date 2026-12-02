import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAction, initialState } from '../src/domain.mjs'

function setup() {
  const state = initialState()
  const now = new Date('2026-12-02T18:00:00Z')
  const run = (action, data) => applyAction(state, action, data, now)
  const student = run('student.save', { name: 'Alice Exemplo', duration: 60, rateCents: 8000 })
  const create = (date, time, options = {}) => run('lesson.create', {
    studentId: student.id, date, time, subject: 'Matemática', ...options,
  }).lessons
  const reschedule = (lesson, date, time, chargeCents = 0) => {
    run('lesson.resolve', {
      id: lesson.id, status: 'rescheduled', replacement: { date, time },
      chargeCents, reason: 'Mudança de horário',
    })
    return state.lessons.find(item => item.id === lesson.replacementId)
  }
  const undo = (lesson) => run('lesson.undoReschedule', { id: lesson.id })
  return { state, run, student, create, reschedule, undo }
}

test('desfazer a remarcação restaura a ocorrência original e retira só a substituta', () => {
  const { state, run, student, create, reschedule, undo } = setup()
  const [lesson, laterLesson] = create('2026-11-30', '08:30', { repeatWeeks: 2 })
  const original = { ...lesson }
  const replacement = reschedule(lesson, '2026-11-30', '09:00')

  assert.throws(() => run('billingCharge.send', {
    studentId: student.id, lessonIds: [lesson.id], amountCents: 0,
  }), { status: 409, message: /saldo em aberto/ })
  assert.deepEqual(state.billingCharges, [])
  assert.deepEqual(undo(lesson), original)
  assert.deepEqual(state.lessons, [original, laterLesson])
  assert.equal(state.lessons.some(item => item.id === replacement.id), false)
  assert.throws(() => undo(lesson), { status: 409 })
})

test('um horário ocupado impede desfazer a remarcação sem alterar os registros', () => {
  const { state, run, create, reschedule, undo } = setup()
  const [original] = create('2026-11-30', '08:30')
  reschedule(original, '2026-12-01', '08:30')
  const [overlap] = create(original.date, '09:00')
  const before = structuredClone(state)
  assert.throws(() => undo(original), {
    status: 409,
    message: /Alice Exemplo tem aula das 09:00 às 10:00.*Libere o horário original/,
  })
  assert.deepEqual(state, before)

  run('lesson.resolve', { id: overlap.id, status: 'cancelled' })
  run('block.save', { date: original.date, start: '08:00', end: '09:00', reason: 'Compromisso' })
  const withBlock = structuredClone(state)
  assert.throws(() => undo(original), { status: 409, message: /Compromisso.*Libere o horário original/ })
  assert.deepEqual(state, withBlock)
})

test('desfazer preserva cobrança enviada e pagamento da aula original', () => {
  const { state, run, student, create, reschedule, undo } = setup()
  const [original] = create('2026-11-30', '08:30')
  reschedule(original, '2026-12-01', '08:30', 3000)
  const charge = run('billingCharge.send', { studentId: student.id, lessonIds: [original.id], amountCents: 3000 })
  const billed = structuredClone(state)
  assert.throws(() => undo(original), { status: 409, message: /envio da cobrança da aula original/ })
  assert.deepEqual(state, billed)

  const receipt = run('billingCharge.pay', { id: charge.id, date: '2026-12-02', amountCents: 500 })
  const received = structuredClone(state)
  assert.throws(() => undo(original), { status: 409, message: /Receber → Histórico.*pagamentos da cobrança da aula original/ })
  assert.deepEqual(state, received)
  run('payment.undo', { id: receipt.batchId })
  run('billingCharge.undo', { id: charge.id })
  const payment = run('payment.add', { lessonId: original.id, date: '2026-12-02', amountCents: 500 })
  const paid = structuredClone(state)
  assert.throws(() => undo(original), { status: 409, message: /pagamento da aula original/ })
  assert.deepEqual(state, paid)

  run('payment.undo', { id: payment.id })
  assert.equal(undo(original).status, 'scheduled')
  assert.equal(state.billingCharges[0].items[0].id, original.id)
})

test('o resultado da substituta precisa ser desfeito antes da remarcação', () => {
  const { state, run, create, reschedule, undo } = setup()
  const [original] = create('2026-11-30', '08:30')
  const replacement = reschedule(original, '2026-12-01', '08:30')
  run('lesson.resolve', { id: replacement.id, status: 'completed' })
  const completed = structuredClone(state)
  assert.throws(() => undo(original), { status: 409, message: /substituta já tem resultado.*Histórico/ })
  assert.deepEqual(state, completed)

  const payment = run('payment.add', { lessonId: replacement.id, date: '2026-12-02', amountCents: 500 })
  assert.throws(() => undo(original), { status: 409, message: /pagamento da aula substituta/ })
  run('payment.undo', { id: payment.id })
  run('lesson.revise', { id: replacement.id, status: 'scheduled' })
  assert.equal(undo(original).status, 'scheduled')
  assert.deepEqual(state.lessons, [original])
})

test('taxa e aula substituta têm cobranças próprias e seguem a ordem de desfazimento', () => {
  const { state, run, student, create, reschedule, undo } = setup()
  const [original] = create('2026-11-30', '08:30')
  const scheduled = { ...original }
  const replacement = reschedule(original, '2026-12-01', '08:30', 3000)
  const send = (lesson, amountCents) => run('billingCharge.send', {
    studentId: student.id, lessonIds: [lesson.id], amountCents,
  })
  const pay = (charge, amountCents) => run('billingCharge.pay', {
    id: charge.id, date: '2026-12-02', amountCents,
  })

  assert.equal(original.replacementId, replacement.id)
  assert.equal(replacement.originalId, original.id)
  const fee = send(original, 3000)
  assert.throws(() => send(replacement, 8000), { status: 409, message: /Confirme o resultado/ })
  run('lesson.resolve', { id: replacement.id, status: 'completed' })
  const classCharge = send(replacement, 8000)
  assert.deepEqual(state.billingCharges.map(charge => charge.items.map(({ id, status, chargeCents }) => [id, status, chargeCents])), [
    [[original.id, 'rescheduled', 3000]],
    [[replacement.id, 'completed', 8000]],
  ])
  const feePayment = pay(fee, 3000)
  const classPayment = pay(classCharge, 8000)

  assert.throws(() => undo(original), { status: 409, message: /pagamentos da cobrança da aula original/ })
  run('payment.undo', { id: feePayment.batchId })
  run('billingCharge.undo', { id: fee.id })
  assert.throws(() => undo(original), { status: 409, message: /pagamentos da cobrança da aula substituta/ })
  assert.deepEqual(state.payments, classPayment.payments)
  run('payment.undo', { id: classPayment.batchId })
  assert.throws(() => undo(original), { status: 409, message: /envio da cobrança da aula substituta/ })
  run('billingCharge.undo', { id: classCharge.id })
  assert.throws(() => undo(original), { status: 409, message: /substituta já tem resultado/ })
  run('lesson.revise', { id: replacement.id, status: 'scheduled' })
  assert.deepEqual(undo(original), scheduled)
  assert.deepEqual(state.lessons, [scheduled])
  assert.deepEqual(state.payments, [])
  assert.ok(state.billingCharges.every(charge => charge.cancelledAt))
})

test('uma sequência de remarcações pode ser desfeita a partir da última', () => {
  const { state, create, reschedule, undo } = setup()
  const [first] = create('2026-11-30', '08:30')
  const second = reschedule(first, '2026-12-01', '08:30')
  reschedule(second, '2026-12-02', '08:30')
  assert.throws(() => undo(first), { status: 409, message: /última remarcação/ })

  assert.equal(undo(second).originalId, first.id)
  assert.equal(first.replacementId, second.id)
  assert.deepEqual(state.lessons, [first, second])
  assert.equal(undo(first).status, 'scheduled')
  assert.deepEqual(state.lessons, [first])
})

test('desfazer aceita registros antigos com ou sem vínculo para uma aula substituta', () => {
  const { state, create, reschedule, undo } = setup()
  const [original, other] = create('2026-11-23', '08:30', { repeatWeeks: 2 })
  const replacement = reschedule(original, '2026-11-24', '08:30')
  delete original.replacementId
  assert.equal(undo(original).status, 'scheduled')
  assert.equal(state.lessons.includes(replacement), false)

  Object.assign(other, { status: 'rescheduled', reason: 'Remarcação antiga' })
  assert.equal(undo(other).status, 'scheduled')
  assert.deepEqual(state.lessons, [original, other])
})
