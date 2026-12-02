import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAction, initialState } from '../src/domain.mjs'

function setup() {
  const state = initialState()
  const now = new Date('2026-12-01T01:30:00Z')
  const date = '2026-11-30'
  const run = (action, data) => applyAction(state, action, data, now)
  const student = run('student.save', {
    name: 'Aluna Exemplo', rateCents: 10_000, duration: 60,
    contacts: [{ name: 'Responsável Exemplo', type: 'mae', financial: true }],
  })
  function lesson(date, time = '09:00', options = {}) {
    const [created] = run('lesson.create', { studentId: student.id, date, time, subject: 'Matemática', ...options }).lessons
    return run('lesson.resolve', { id: created.id, status: 'completed' })
  }
  function send(lessons, amountCents) {
    return run('billingCharge.send', { studentId: student.id, lessonIds: lessons.map(item => item.id), amountCents })
  }
  function pay(charge, amountCents, changes = {}) {
    return run('billingCharge.pay', { id: charge.id, amountCents, date, ...changes })
  }
  return { state, now, date, run, student, lesson, send, pay }
}

test('confirma o envio com a data local, o responsável e os valores do PDF', () => {
  const { state, run, now, date, student, lesson, send } = setup()
  const first = lesson('2026-11-24')
  const second = lesson('2026-11-26')
  const samePayer = lesson('2026-11-27')
  const payerContactId = student.financialContactId
  run('payment.add', { lessonId: first.id, date, amountCents: 2_000 })
  const pix = { key: 'pix@example.invalid', name: 'Mel Sanders', city: 'Fortaleza' }
  run('settings.save', { ...state.settings, pix })
  run('student.save', { ...student, contacts: [] })
  const otherPayer = lesson('2026-11-28')

  assert.throws(() => send([first, second], 20_000), /saldo da cobrança mudou/)
  assert.equal(state.billingCharges.length, 0)
  const charge = send([second, first], 18_000)
  assert.deepEqual(state.billingCharges, [charge])
  assert.equal(charge.sentDate, date)
  assert.equal(charge.sentAt, now.toISOString())
  assert.equal(charge.studentName, student.name)
  assert.equal(charge.payerContactId, payerContactId)
  assert.equal(charge.payerName, 'Responsável Exemplo')
  assert.deepEqual(charge.pix, pix)
  assert.notEqual(charge.pix, state.settings.pix)
  assert.deepEqual(charge.items.map(({ id, chargeCents, paidCents, balanceCents }) => [id, chargeCents, paidCents, balanceCents]), [
    [first.id, 10_000, 2_000, 8_000],
    [second.id, 10_000, 0, 10_000],
  ])
  assert.throws(() => run('lesson.revise', { id: first.id, status: 'completed', subject: 'História' }), /desfaça o envio/i)
  assert.equal(charge.items[0].subject, 'Matemática')
  assert.throws(() => send([samePayer, otherPayer], 20_000), /mesmo responsável financeiro/)
  assert.throws(() => send([first, samePayer], 18_000), /outra cobrança/)
  assert.equal(state.billingCharges.length, 1)
})

test('baixas parciais e integrais são vinculadas à cobrança e podem ser desfeitas por lote', () => {
  const { state, run, date, student, lesson, send, pay } = setup()
  const first = lesson('2026-11-24')
  const second = lesson('2026-11-26')
  const charge = send([first, second], 20_000)

  const payment = { lessonId: first.id, date, amountCents: 12_000 }
  assert.throws(() => run('payment.add', payment), /pagamento na cobrança enviada/)
  assert.throws(() => run('payment.addBatch', { ...payment, lessonIds: [first.id, second.id], studentId: student.id }), /pagamento na cobrança enviada/)
  assert.throws(() => pay(charge, 20_001), { status: 409 })
  assert.throws(() => pay(charge, 15_000, { date: '2026-12-01' }), { status: 400 })
  assert.deepEqual(state.payments, [])

  const partial = pay(charge, 15_000, { note: 'Entrada' })
  assert.deepEqual(partial.payments.map(({ lessonId, amountCents }) => [lessonId, amountCents]), [[first.id, 10_000], [second.id, 5_000]])
  assert.ok(partial.payments.every(item => item.chargeId === charge.id && item.batchId === partial.batchId && item.note === 'Entrada'))
  const undoCharge = () => run('billingCharge.undo', { id: charge.id })
  const blockedUndo = { status: 409, message: /Receber → Histórico/ }
  assert.throws(undoCharge, blockedUndo)
  assert.equal(charge.cancelledAt, undefined)
  const remainder = pay(charge, 5_000)
  assert.throws(() => pay(charge, 1), /pagamentos desta cobrança já foram registrados/)
  assert.throws(undoCharge, blockedUndo)

  assert.throws(() => run('payment.undo', { id: partial.payments[0].id }), { status: 404 })
  run('payment.undo', { id: partial.batchId })
  assert.deepEqual(state.payments, remainder.payments)
  assert.throws(undoCharge, blockedUndo)
  const receivedAgain = pay(charge, 15_000)
  assert.equal(receivedAgain.amountCents, 15_000)
  assert.equal(state.payments.reduce((sum, item) => sum + item.amountCents, 0), charge.amountCents)
  run('payment.undo', { id: remainder.batchId })
  run('payment.undo', { id: receivedAgain.batchId })
  assert.ok(undoCharge().cancelledAt)
  assert.deepEqual(state.payments, [])
})

test('o envio protege os dados do PDF e permite atualizar motivo interno', () => {
  const { state, run, student, lesson, send, pay } = setup()
  const item = lesson('2026-11-26')
  const charge = send([item], 10_000)
  const revise = (changes) => run('lesson.revise', { id: item.id, status: 'completed', chargeCents: 10_000, ...changes })
  const before = structuredClone(state)
  for (const changes of [
    { subject: 'História' },
    { actualDuration: 90 },
    { chargeCents: 12_000 },
    { status: 'cancelled' },
    { status: 'rescheduled', replacement: { date: '2026-11-27', time: '10:00' } },
    { status: 'scheduled' },
  ]) {
    assert.throws(() => revise(changes), { status: 409, message: /Cobrar → Histórico/ })
    assert.deepEqual(state, before)
  }
  assert.throws(() => run('lesson.edit', { id: item.id, time: '10:00' }), { status: 409 })
  revise({})
  assert.deepEqual(state, before)
  const payment = pay(charge, 5_000)
  assert.throws(() => revise({ status: 'scheduled' }), { status: 409, message: /Receber → Histórico.*Cobrar → Histórico/ })
  run('payment.undo', { id: payment.batchId })
  run('billingCharge.undo', { id: charge.id })
  assert.equal(revise({ status: 'scheduled' }).status, 'scheduled')
  assert.equal(run('lesson.edit', { id: item.id, time: '10:00' }).time, '10:00')

  const [cancelled] = run('lesson.create', { studentId: student.id, date: '2026-11-27', time: '12:00' }).lessons
  run('lesson.resolve', { id: cancelled.id, status: 'cancelled', chargeCents: 4_000, reason: 'Motivo original' })
  send([cancelled], 4_000)
  assert.equal(run('lesson.revise', { id: cancelled.id, status: 'cancelled', reason: 'Motivo corrigido' }).reason, 'Motivo corrigido')
})

test('pagamentos antigos descontados da cobrança permitem desfazer o envio atual', () => {
  const { state, now, run, lesson, send, pay } = setup()
  const item = lesson('2026-11-26')
  const firstCharge = send([item], 10_000)
  const partial = pay(firstCharge, 4_000)

  // A versão anterior permitia desfazer um envio com pagamentos vinculados.
  firstCharge.cancelledAt = now.toISOString()
  assert.deepEqual(state.payments, partial.payments)
  assert.throws(() => pay(firstCharge, 1), /envio desta cobrança já foi desfeito/)
  run('lesson.revise', { id: item.id, status: 'completed', chargeCents: 12_000 })
  const newCharge = send([item], 8_000)
  assert.notEqual(newCharge.id, firstCharge.id)
  assert.equal(newCharge.items[0].paidCents, 4_000)
  assert.throws(() => run('payment.undo', { id: partial.batchId }), /envio da cobrança atual/)
  run('billingCharge.undo', { id: newCharge.id })
  run('payment.undo', { id: partial.batchId })
  assert.deepEqual(state.payments, [])
})
