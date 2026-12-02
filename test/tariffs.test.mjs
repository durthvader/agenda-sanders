import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAction, initialState } from '../src/domain.mjs'
import { selectTariff, calculateLessonCharge } from '../public/modules/tariffs.js'

test('acréscimos em reais por hora respeitam dias, duração e o histórico da aula', () => {
  const state = initialState()
  const run = (action, data, now = '2026-12-02T12:00:00Z') => applyAction(state, action, data, new Date(now))
  const student = run('student.save', { name: 'Aluna', duration: 90, rateCents: 6000 })
  run('settings.save', { ...state.settings, holidays: [{ date: '2026-12-07', name: 'Feriado' }], tariffs: [
    { kind: 'saturday', name: 'Sábado', type: 'fixed', amountCents: 1000 },
    { kind: 'sunday', name: 'Domingo', type: 'fixed', amountCents: 2000 },
    { kind: 'holiday', name: 'Feriado', type: 'fixed', amountCents: 2000 },
    { kind: 'time', name: 'Noturno', type: 'fixed', amountCents: 500, start: '20:00', end: '06:00' },
  ] })
  const create = (date, time) => run('lesson.create', { studentId: student.id, date, time, subject: 'Matemática' }).lessons[0]
  const saturday = create('2026-12-05', '20:00')
  const sunday = create('2026-12-06', '10:00')
  const holiday = create('2026-12-07', '10:00')
  const night = create('2026-12-08', '21:00')
  assert.deepEqual([saturday.tariffName, sunday.tariffName, holiday.tariffName, night.tariffName], ['Sábado', 'Domingo', 'Feriado', 'Noturno'])
  assert.deepEqual([saturday.estimateCents, sunday.estimateCents, holiday.estimateCents, night.estimateCents], [10500, 12000, 12000, 9750])
  assert.equal(saturday.adjustmentCentsPerHour, 1000)
  run('settings.save', { ...state.settings, tariffs: [] })
  run('lesson.edit', { id: saturday.id, subject: 'Português' })
  assert.equal(saturday.estimateCents, 10500)
  run('lesson.resolve', { id: saturday.id, status: 'completed', actualDuration: 120 }, '2026-12-09T12:00:00Z')
  assert.equal(saturday.chargeCents, 14000)
  assert.equal(saturday.adjustmentCentsPerHour, 1000)
})

test('compara reais e percentual pelo efeito sobre o preço por hora, sem somar', () => {
  const settings = { holidays: [], tariffs: [
    { kind: 'saturday', name: 'Fixo', type: 'fixed', amountCents: 2000 },
    { kind: 'time', name: 'Percentual', percent: 25, start: '18:00', end: '06:00' },
  ] }
  assert.equal(selectTariff(settings, '2026-12-05', '20:00', 6000).name, 'Fixo')
  assert.equal(selectTariff(settings, '2026-12-05', '20:00', 10000).name, 'Percentual')
  assert.equal(calculateLessonCharge(6000, 90, 0, 2000), 12000)
  assert.equal(calculateLessonCharge(10000, 90, 25), 18750)
})

test('validação rejeita acréscimo inválido e mantém ajustes percentuais antigos', () => {
  const state = initialState()
  const run = data => applyAction(state, 'settings.save', { ...state.settings, tariffs: [data] })
  run({ name: 'Antigo', kind: 'weekend', percent: 20 })
  assert.equal(state.settings.tariffs[0].percent, 20)
  for (const amountCents of [-1, 1.5, null, 10_000_001]) {
    assert.throws(() => run({ name: 'Inválido', kind: 'saturday', type: 'fixed', amountCents }), { status: 400 })
  }
})
