import assert from 'node:assert/strict'
import test from 'node:test'
import { phoneLinks } from '../public/modules/phone.js'

test('forma links de ligação e WhatsApp com o DDD cadastrado', () => {
  for (const phone of ['(85) 91234-5678', '+55 (85) 91234-5678', '55 85 91234-5678', '0 85 91234-5678']) {
    assert.deepEqual(phoneLinks(' ' + phone + ' '), {
      phone, tel: 'tel:+5585912345678', whatsapp: 'https://wa.me/5585912345678',
    })
  }
  assert.equal(phoneLinks('(55) 3123-4567').whatsapp, 'https://wa.me/555531234567')
})

test('preserva o código de país explícito de números estrangeiros', () => {
  assert.deepEqual(phoneLinks('+44 20 7946 0123'), {
    phone: '+44 20 7946 0123', tel: 'tel:+442079460123', whatsapp: 'https://wa.me/442079460123',
  })
})

test('permite ligar para um número local sem presumir DDD no WhatsApp', () => {
  for (const [phone, tel] of [['3123-4567', 'tel:31234567'], ['91234-5678', 'tel:912345678'], ['0800 123 4567', 'tel:08001234567']]) {
    assert.deepEqual(phoneLinks(phone), { phone, tel, whatsapp: '' })
  }
})

test('mantém o texto disponível para cópia quando faltam dígitos para gerar links', () => {
  for (const phone of ['', '00000000000', '00000000001', '(20) 91234-5678', '+55 91234-5678', '91234-5678 ramal 10']) {
    assert.deepEqual(phoneLinks(phone), { phone, tel: '', whatsapp: '' })
  }
})
