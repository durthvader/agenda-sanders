import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState } from '../src/domain.mjs';
import { presentState } from '../src/presentation.mjs';
import { agendaWorkbook } from '../public/modules/agenda-export-data.js';

test('status apresentado e exportado depende das séries e não altera dados legados', () => {
  const state = initialState();
  state.students = [
    { id: 'legacy', name: 'Antigo', active: true, isFixed: true },
    { id: 'future', name: 'Futuro', active: true, isFixed: false },
    { id: 'ending', name: 'Encerrando', active: true, isFixed: false },
  ];
  state.fixedSeries = [
    { id: 'f', studentId: 'future', startDate: '2027-02-01', endDate: '2027-06-30', segments: [] },
    { id: 'e', studentId: 'ending', startDate: '2026-07-01', endDate: '2026-12-31', segments: [] },
  ];
  const original = structuredClone(state);
  const beforeMidnight = new Date('2027-01-01T02:59:00Z');
  const afterMidnight = new Date('2027-01-01T03:01:00Z');
  assert.deepEqual(presentState(state, beforeMidnight).students.map(student => student.isFixed), [false, true, true]);
  assert.deepEqual(presentState(state, afterMidnight).students.map(student => student.isFixed), [false, true, false]);
  assert.deepEqual(state, original);

  const students = agendaWorkbook(state, afterMidnight).find(sheet => sheet.name === 'Alunos');
  const fixedColumn = students.columns.findIndex(column => column.label === 'Aluno fixo');
  assert.deepEqual(Object.fromEntries(students.rows.map(row => [row[0], row[fixedColumn]])), {
    Antigo: 'Não', Encerrando: 'Não', Futuro: 'Sim',
  });
  assert.deepEqual(state, original);
});
