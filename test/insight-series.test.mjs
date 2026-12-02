import assert from 'node:assert/strict';
import test from 'node:test';
import { insightSeries } from '../public/modules/insight-series.js';
import { addDays } from '../public/modules/ui.js';

test('a série diária agrupa valores por data da aula e inclui as duas pontas do período', () => {
  const completed = [
    { id: 'anterior', date: '2026-11-29' },
    { id: 'início', date: '2026-11-30' },
    { id: 'fim', date: '2026-12-02' },
    { id: 'seguinte', date: '2026-12-03' },
  ];
  const entries = [
    { date: '2026-11-29', paidCents: 4300 },
    { date: '2026-11-30', paidCents: 6000 },
    { date: '2026-12-02', paidCents: 1500 },
  ];
  assert.deepEqual(insightSeries('2026-11-30', '2026-12-02', completed, entries), [
    { start: '2026-11-30', end: '2026-11-30', lessons: 1, receivedCents: 6000 },
    { start: '2026-12-01', end: '2026-12-01', lessons: 0, receivedCents: 0 },
    { start: '2026-12-02', end: '2026-12-02', lessons: 1, receivedCents: 1500 },
  ]);
});

test('um mês vazio fica representado com faixas contínuas e valores zero', () => {
  const buckets = insightSeries('2026-12-01', '2026-12-31', [], []);
  assert.equal(buckets[0].start, '2026-12-01');
  assert.equal(buckets.at(-1).end, '2026-12-31');
  assert.ok(buckets.length > 1 && buckets.length <= 10);
  for (const [index, bucket] of buckets.entries()) {
    assert.equal(bucket.lessons, 0);
    assert.equal(bucket.receivedCents, 0);
    assert.ok(bucket.end <= addDays(bucket.start, 6));
    if (index > 0) assert.equal(bucket.start, addDays(buckets[index - 1].end, 1));
  }
});

test('agrupa períodos longos sem perder contagens nem arredondar centavos', () => {
  const completed = [{ date: '2025-01-01' }, { date: '2026-02-28' }, { date: '2026-12-31' }];
  const entries = [
    { date: '2026-02-28', paidCents: 1205 },
    { date: '2026-02-28', paidCents: 309 },
  ];
  const buckets = insightSeries('2025-01-01', '2026-12-31', completed, entries, 4);
  assert.equal(buckets.length, 4);
  assert.equal(buckets[0].start, '2025-01-01');
  assert.equal(buckets.at(-1).end, '2026-12-31');
  assert.equal(buckets.reduce((total, bucket) => total + bucket.lessons, 0), 3);
  assert.equal(buckets.filter((bucket) => bucket.receivedCents > 0).length, 1);
  assert.equal(buckets.reduce((total, bucket) => total + bucket.receivedCents, 0), 1514);
});

test('a série aceita um dia e trata intervalos inválidos como vazios', () => {
  assert.deepEqual(insightSeries('2026-12-02', '2026-12-02', [], []), [
    { start: '2026-12-02', end: '2026-12-02', lessons: 0, receivedCents: 0 },
  ]);
  assert.deepEqual(insightSeries('2026-12-03', '2026-12-02', [], []), []);
  assert.deepEqual(insightSeries('2026-11-31', '2026-12-02', [], []), []);
});
