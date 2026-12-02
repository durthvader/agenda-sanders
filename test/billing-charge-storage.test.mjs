import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { getPlatformProxy } from 'wrangler'
import { commitState, readState } from '../src/storage.mjs'

test('D1 grava a cobrança e a baixa na mesma revisão e rejeita gravações concorrentes', async t => {
  const platform = await getPlatformProxy({ persist: false, remoteBindings: false, envFiles: [] })
  t.after(() => platform.dispose())
  const db = platform.env.DB
  const migration = await readFile(new URL('../migrations/0001_state.sql', import.meta.url), 'utf8')
  await db.batch(migration.split(';').map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)))

  const oldPayment = { id: 'antigo', lessonId: 'aula', date: '2026-11-20', amountCents: 2000 }
  await db.prepare('INSERT INTO agenda_records (collection, id, body) VALUES (?, ?, ?)')
    .bind('payments', oldPayment.id, JSON.stringify(oldPayment)).run()

  const before = await readState(db)
  const stale = await readState(db)
  assert.deepEqual(before.state.billingCharges, [])
  assert.deepEqual(before.state.payments, [oldPayment])

  const bill = {
    id: 'cobranca',
    studentId: 'ana',
    studentName: 'Ana',
    payerContactId: null,
    payerName: 'Ana',
    sentDate: '2026-12-02',
    sentAt: '2026-12-02T15:00:00.000Z',
    amountCents: 6000,
    items: [{ id: 'aula', chargeCents: 8000, paidCents: 2000, balanceCents: 6000 }],
  }
  const payment = { id: 'baixa', chargeId: bill.id, lessonId: 'aula', date: '2026-12-02', amountCents: 6000 }
  before.state.billingCharges.push(bill)
  before.state.payments.push(payment)
  const fixed = { id: 'fixo', studentId: 'ana', startDate: '2026-12-04', endDate: '2026-12-31', segments: [{ from: '2026-12-04', weekday: 5, time: '10:00', duration: 60 }] }
  before.state.fixedSeries.push(fixed)
  assert.equal(await commitState(db, before, 'confirmacao'), true)

  stale.state.billingCharges.push({ ...bill, id: 'duplicada' })
  stale.state.payments.length = 0
  assert.equal(await commitState(db, stale, 'concorrente'), false)

  const confirmed = await readState(db)
  assert.equal(confirmed.revision, before.revision + 1)
  assert.equal(confirmed.token, 'confirmacao')
  assert.deepEqual(confirmed.state.billingCharges, [bill])
  assert.deepEqual(confirmed.state.payments, [oldPayment, payment])
  assert.deepEqual(confirmed.state.fixedSeries, [fixed])

  confirmed.state.billingCharges[0].cancelledAt = '2026-12-02T16:00:00.000Z'
  confirmed.state.payments = [oldPayment]
  confirmed.state.fixedSeries = []
  assert.equal(await commitState(db, confirmed, 'correcao'), true)

  const corrected = await readState(db)
  assert.equal(corrected.state.billingCharges[0].cancelledAt, '2026-12-02T16:00:00.000Z')
  assert.deepEqual(corrected.state.payments, [oldPayment])
  assert.deepEqual(corrected.state.fixedSeries, [])
})
