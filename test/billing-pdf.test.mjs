import assert from 'node:assert/strict'
import test from 'node:test'
import { jsPDF } from 'jspdf'
import { billingReportSummary, createBillingPdf } from '../public/modules/billing-pdf.js'

function lesson(overrides = {}) {
  return {
    studentId: 'ana-1',
    student: 'Ana Silva',
    date: '2026-11-29',
    time: '14:00',
    subject: 'Matemática',
    status: 'completed',
    duration: 90,
    actualDuration: 60,
    chargeCents: 12_000,
    paidCents: 3000,
    balanceCents: 9000,
    ...overrides,
  }
}

test('o relatório usa as datas selecionadas, distingue homônimos e soma só a duração das aulas realizadas', () => {
  const items = [
    lesson(),
    lesson({
      studentId: 'ana-2', date: '2026-11-02', status: 'cancelled', duration: 120,
      chargeCents: 6000, paidCents: 1000, balanceCents: 5000,
    }),
    lesson({
      student: '  Ana   Silva ', date: '2026-11-18', actualDuration: undefined, duration: 120,
      chargeCents: 18_000, paidCents: 3000, balanceCents: 15_000,
    }),
  ]
  assert.deepEqual(billingReportSummary(items), {
    periodStart: '2026-11-02',
    periodEnd: '2026-11-29',
    students: ['Ana Silva', 'Ana Silva'],
    lessonCount: 3,
    completedCount: 2,
    minutes: 180,
    chargeCents: 36_000,
    paidCents: 7000,
    balanceCents: 29_000,
  })
})

test('o PDF de uma aula sem matéria registrada cabe em uma página', () => {
  const doc = createBillingPdf(jsPDF, {
    payer: 'João Silva', issuedOn: '2026-12-01', items: [lesson({ subject: '' })],
  })
  assert.equal(doc.getNumberOfPages(), 1)
  assert.match(Buffer.from(doc.output('arraybuffer')).subarray(0, 8).toString('ascii'), /^%PDF-/)
})

test('o PDF identifica a taxa de remarcação e a aula substituta em linhas distintas', () => {
  function UncompressedPdf(options) {
    return new jsPDF({ ...options, compress: false })
  }

  const items = [
    lesson({ status: 'rescheduled', actualDuration: 0, chargeCents: 3000, paidCents: 1000, balanceCents: 2000 }),
    lesson({ date: '2026-12-01', time: '09:30', chargeCents: 8000, paidCents: 0, balanceCents: 8000 }),
  ]
  const doc = createBillingPdf(UncompressedPdf, { payer: 'João Silva', issuedOn: '2026-12-02', items })
  const pdf = Buffer.from(doc.output('arraybuffer')).toString('latin1')

  assert.match(pdf, /29\/11\/2026 às 14:00[^\n]*Taxa de remarcação/)
  assert.match(pdf, /01\/12\/2026 às 09:30[^\n]*Realizada/)
  assert.match(pdf, /R\$ 100,00/)
})

test('o PDF de vários alunos e títulos longos é gerado em várias páginas', () => {
  const items = Array.from({ length: 40 }, (_, index) => lesson({
    studentId: 'aluno-' + (index % 2),
    student: ('Maria Vitória Gonçalves Santos de Oliveira e Albuquerque ' + (index % 2) + ' ').repeat(2).trim(),
    subject: 'Interpretação de textos literários, redação argumentativa e revisão de exercícios para a próxima avaliação',
    time: index % 2 ? '09:30' : '14:00',
    date: '2026-11-' + String(1 + index % 29).padStart(2, '0'),
  }))
  const doc = createBillingPdf(jsPDF, {
    payer: 'Nome Fictício de um Responsável com Nome Completo Longo de Oliveira e Albuquerque',
    issuedOn: '2026-12-01',
    items,
  })
  assert.ok(doc.getNumberOfPages() > 1)
  assert.match(Buffer.from(doc.output('arraybuffer')).subarray(0, 8).toString('ascii'), /^%PDF-/)
})
