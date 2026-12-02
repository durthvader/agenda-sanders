import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAction, initialState } from '../src/domain.mjs'

test('atualizar o responsável altera somente aulas sem cobrança ativa ou pagamento', () => {
  const state = initialState()
  const run = (action, data) => applyAction(state, action, data, new Date('2026-12-02T18:00:00Z'))
  const student = run('student.save', { name: 'Aluna' })
  const other = run('student.save', { name: 'Outro aluno' })
  const create = (studentId, date) => run('lesson.create', { studentId, date, time: '09:00' }).lessons[0]
  const open = create(student.id, '2026-12-03')
  const charged = create(student.id, '2026-12-04')
  const paid = create(student.id, '2026-12-05')
  const cancelledCharge = create(student.id, '2026-12-06')
  const unrelated = create(other.id, '2026-12-07')
  state.billingCharges.push({ id: 'charge', items: [{ id: charged.id }] })
  state.billingCharges.push({ id: 'cancelled', cancelledAt: '2026-12-02', items: [{ id: cancelledCharge.id }] })
  state.payments.push({ id: 'payment', lessonId: paid.id, amountCents: 100 })
  run('student.save', { id: student.id, name: student.name, contacts: [{ name: 'Responsável', financial: true }] })
  const payer = student.financialContactId
  assert.equal(open.payerContactId, null)
  run('student.save', { ...student, updateUnbilledLessons: true })
  assert.equal(open.payerContactId, payer)
  assert.equal(cancelledCharge.payerContactId, payer)
  assert.equal(charged.payerContactId, null)
  assert.equal(paid.payerContactId, null)
  assert.equal(unrelated.payerContactId, null)
  run('student.save', { ...student, financialContactId: null, updateUnbilledLessons: true })
  assert.equal(open.payerContactId, null)
  assert.equal(cancelledCharge.payerContactId, null)
  assert.throws(() => run('student.save', { ...student, updateUnbilledLessons: 'true' }), { status: 400 })
})
