import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPixPayload, normalizePixSettings } from '../public/modules/pix.js';

const receiver = { name: 'Mél Sanders', city: '  Fortaleza  ' };

test('prepara as chaves Pix nos formatos previstos pelo DICT', () => {
  const keys = [
    ['  Receber+Pix@Example.Test  ', 'receber+pix@example.test'],
    ['A0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000'],
    ['529.982.247-25', '52998224725'],
    ['85900000010', '85900000010'],
    ['12.345.678/0001-90', '12345678000190'],
    ['12.ABC.345/01de-35', '12ABC34501DE35'],
    ['+55 (85) 91234-0000', '+5585912340000'],
    ['85912340000', '+5585912340000'],
    ['(85) 91234-0000', '+5585912340000'],
    ['5585912340000', '+5585912340000'],
  ];
  for (const [input, output] of keys) {
    assert.deepEqual(normalizePixSettings({ key: input, ...receiver }), {
      key: output, name: 'MEL SANDERS', city: 'FORTALEZA'
    });
  }
});

test('pede os dados mínimos e verifica os limites do BR Code', () => {
  const key = 'receber@example.test';
  assert.throws(() => normalizePixSettings({ ...receiver, key: '+00' }), /chave Pix/);
  assert.throws(() => normalizePixSettings({ ...receiver, key: 'pK@example.test' }), /chave Pix/);
  assert.throws(() => normalizePixSettings({ ...receiver, key: 'a'.repeat(65) + '@example.test' }), /77 caracteres/);
  assert.throws(() => normalizePixSettings({ ...receiver, key: '859.000.000-11' }), /dígitos do CPF/);
  assert.throws(() => normalizePixSettings({ ...receiver, key: '00912340000' }), /chave Pix/);
  assert.equal(normalizePixSettings({ ...receiver, key, city: '' }).city, 'FORTALEZA');
  assert.equal(normalizePixSettings({ ...receiver, key, city: 'Caucaia' }).city, 'CAUCAIA');
  assert.equal(normalizePixSettings({ ...receiver, key: ' ', name: '', city: 'Fortaleza' }), null);
  assert.throws(() => normalizePixSettings({ ...receiver, key, name: 'A'.repeat(26) }), /25 caracteres/);
  assert.throws(() => normalizePixSettings({ ...receiver, key, city: 'A'.repeat(16) }), /15 caracteres/);
  assert.equal(normalizePixSettings({ ...receiver, key: '  ' }), null);
  assert.equal(normalizePixSettings(undefined), null);
});

test('gera um Pix estático com valor, campos BR Code e CRC calculado com a chave e o saldo', () => {
  const config = { ...receiver, key: 'receber+pix@example.test' };
  assert.equal(
    buildPixPayload(config, 12345),
    '00020126460014br.gov.bcb.pix0124receber+pix@example.test5204000053039865406123.455802BR5911MEL SANDERS6009FORTALEZA62070503***630493C7'
  );
  assert.match(buildPixPayload(config, 1), /54040\.01/);
  assert.match(buildPixPayload({ key: '85912340000', name: 'Mel Sanders' }, 12345), /0114\+5585912340000.+6009FORTALEZA/);
  assert.match(buildPixPayload(config, 999_999_999_999), /54139999999999\.99/);
  assert.equal(buildPixPayload(config, 999_999_999_999 + 1), '');
  assert.equal(buildPixPayload(config, 12.345), '');
  assert.equal(buildPixPayload(config, 0), '');
  assert.equal(buildPixPayload(config, -300), '');
  assert.equal(buildPixPayload(null, 12345), '');
});
