import test from 'node:test'
import assert from 'node:assert/strict'
import { billingMessage } from '../public/modules/billing-message.js'

test('mensagem usa o responsável, aluno, datas e saldo selecionados', () => {
  const text = billingMessage({ recipient: 'Rafaella Holanda', student: 'Nicole Kleinberg', periodStart: '2026-11-29', periodEnd: '2026-12-02', balanceCents: 22500 })
  assert.match(text, /^Olá, Rafaella Holanda! Tudo bem\?/)
  assert.match(text, /aulas de Nicole Kleinberg/)
  assert.match(text, /29\/11\/2026 a 02\/12\/2026/)
  assert.match(text, /R\$ 225,00/)
  assert.match(text, /Obrigada!\nMelissa$/)
  assert.doesNotMatch(text, /vencimento|chave pix/i)
})

test('uma única data não é exibida como intervalo', () => {
  const text = billingMessage({ recipient: 'Nicole', student: 'Nicole', periodStart: '2026-12-02', periodEnd: '2026-12-02', balanceCents: 100 })
  assert.match(text, /período de 02\/12\/2026\./)
  assert.doesNotMatch(text, /02\/12\/2026 a 02\/12\/2026/)
})
