import assert from 'node:assert/strict'
import test from 'node:test'
import { commitState, readState } from '../src/storage.mjs'

function database(records) {
  const batches = []
  const db = {
    prepare(sql) {
      return {
        async all() {
          const results = [...records].map(([key, body]) => ({
            revision: 4, request_id: 'anterior', collection: key.split('/')[0], body,
          }))
          return { results }
        },
        bind(...params) { return { sql, params } },
      }
    },
    async batch(statements) {
      batches.push(statements)
      return [{ meta: { changes: 1 } }]
    },
  }
  return { db, batches }
}

test('um contato legado fica separado por aluno também nas cobranças anteriores', async () => {
  const raw = {
    students: [
      { id: 'ana', contactIds: ['responsavel'], financialContactId: 'responsavel', contactTypes: { responsavel: 'pai' } },
      { id: 'bia', contactIds: ['responsavel'], financialContactId: 'responsavel', contactTypes: { responsavel: 'pai' } },
      { id: 'caio', contactIds: [], financialContactId: null, contactTypes: {} },
    ],
    contacts: [
      { id: 'responsavel', name: 'Responsável de teste', phone: '00000000000' },
      { id: 'avulso', name: 'Contato sem ficha', phone: '' },
    ],
    lessons: [
      { id: 'aula-ana', studentId: 'ana', payerContactId: 'responsavel', chargeCents: 8000 },
      { id: 'aula-bia', studentId: 'bia', payerContactId: 'responsavel', chargeCents: 7200 },
      { id: 'aula-caio', studentId: 'caio', payerContactId: 'responsavel', chargeCents: 5400 },
    ],
    payments: [{ id: 'recebimento', lessonId: 'aula-bia', amountCents: 4000, date: '2026-12-01' }],
  }
  const records = new Map(Object.entries(raw).flatMap(([collection, values]) =>
    values.map(value => [collection + '/' + value.id, JSON.stringify(value)])))
  const { db, batches } = database(records)
  const snapshot = await readState(db)
  const { state } = snapshot
  const [ana, bia, caio] = state.students
  const [anaLesson, biaLesson, caioLesson] = state.lessons
  const caioContactId = caioLesson.payerContactId
  const byContactId = new Map(state.contacts.map(contact => [contact.id, contact]))

  assert.equal(ana.financialContactId, 'responsavel')
  assert.equal(anaLesson.payerContactId, ana.financialContactId)
  assert.deepEqual(ana.contactTypes, { responsavel: 'pai' })
  assert.notEqual(bia.financialContactId, ana.financialContactId)
  assert.deepEqual(bia.contactIds, [bia.financialContactId])
  assert.deepEqual(bia.contactTypes, { [bia.financialContactId]: 'pai' })
  assert.equal(biaLesson.payerContactId, bia.financialContactId)
  assert.deepEqual(caio, raw.students[2])
  assert.equal(new Set([ana.financialContactId, bia.financialContactId, caioContactId]).size, 3)
  for (const [studentId, id] of [['ana', ana.financialContactId], ['bia', bia.financialContactId], ['caio', caioContactId]]) {
    assert.ok(!id.includes('/'))
    assert.deepEqual(byContactId.get(id), { ...raw.contacts[0], id, studentId })
  }
  assert.deepEqual(byContactId.get('avulso'), raw.contacts[1])
  assert.deepEqual(state.lessons.map(lesson => lesson.chargeCents), [8000, 7200, 5400])
  assert.deepEqual(state.payments, raw.payments)
  assert.deepEqual(snapshot.records, records)
  assert.deepEqual((await readState(db)).state, state)

  assert.equal(await commitState(db, snapshot, 'nova-revisao'), true)
  const update = batches[0].find(({ sql }) => sql.startsWith('INSERT INTO agenda_records'))
  for (const [collection, id, body] of JSON.parse(update.params[0])) {
    records.set(collection + '/' + id, body)
  }
  assert.deepEqual((await readState(db)).state, state)
})
