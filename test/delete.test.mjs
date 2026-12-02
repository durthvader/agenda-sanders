import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAction, initialState } from '../src/domain.mjs'

test('exclusão exige desfazer a cadeia e não afeta outras aulas ou alunos', () => {
  const state = initialState()
  let now = new Date('2026-12-02T18:00:00Z')
  const run = (action, data) => applyAction(state, action, data, now)
  const student = run('student.save', { name: 'Alice', contacts: [{ name: 'Responsável', financial: true }] })
  const other = run('student.save', { name: 'Bruno' })
  const create = (studentId, date) => run('lesson.create', { studentId, date, time: '09:00', subject: 'Matemática' }).lessons[0]
  const lesson = create(student.id, '2026-12-10')
  const untouched = create(other.id, '2026-12-11')
  assert.throws(() => run('student.delete', { id: student.id }), { status: 409 })
  run('lesson.resolve', { id: lesson.id, status: 'rescheduled', replacement: { date: '2026-12-12', time: '09:00' }, chargeCents: 0, reason: 'Mudança' })
  const replacement = state.lessons.find(item => item.id === lesson.replacementId)
  assert.throws(() => run('lesson.delete', { id: lesson.id }), { status: 409 })
  assert.throws(() => run('lesson.delete', { id: replacement.id }), { status: 409 })
  run('lesson.undoReschedule', { id: lesson.id })
  now = new Date('2026-12-13T18:00:00Z')
  run('lesson.resolve', { id: lesson.id, status: 'completed', actualDuration: 60, chargeCents: 10000 })
  assert.throws(() => run('lesson.delete', { id: lesson.id }), { status: 409 })
  const charge = run('billingCharge.send', { studentId: student.id, lessonIds: [lesson.id], amountCents: 10000 })
  assert.throws(() => run('lesson.delete', { id: lesson.id }), { status: 409 })
  run('billingCharge.undo', { id: charge.id })
  run('lesson.revise', { id: lesson.id, status: 'scheduled' })
  run('lesson.delete', { id: lesson.id })
  run('student.delete', { id: student.id })
  assert.deepEqual(state.lessons.map(item => item.id), [untouched.id])
  assert.deepEqual(state.students.map(item => item.id), [other.id])
  assert.equal(state.contacts.some(item => item.studentId === student.id), false)
  assert.ok(state.billingCharges.find(item => item.id === charge.id).cancelledAt)
})

