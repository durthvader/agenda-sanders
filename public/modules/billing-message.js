import { brl, dateLabel } from './ui.js'

export function billingMessage({ recipient, student, periodStart, periodEnd, balanceCents }) {
  const options = { day: '2-digit', month: '2-digit', year: 'numeric' }
  const start = dateLabel(periodStart, options)
  const period = periodStart === periodEnd ? start : `${start} a ${dateLabel(periodEnd, options)}`
  const amount = brl(balanceCents).replace(/[\u00a0\u202f]/g, ' ')
  return `Olá, ${recipient}! Tudo bem? 😊\n\nSegue o relatório das aulas de ${student}, referente ao período de ${period}.\n\nO valor a pagar é de ${amount}. Os detalhes estão no PDF.\n\nSe tiver alguma dúvida, fico à disposição.\n\nObrigada!\nMelissa`
}
