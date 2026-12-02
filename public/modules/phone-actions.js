import { phoneLinks } from './phone.js'
import { e } from './ui.js'

export function phoneActions(value, label) {
  const { phone, tel, whatsapp } = phoneLinks(value)
  if (!phone) return ''
  const id = `phone-${crypto.randomUUID()}`
  return `<button type="button" class="phone-number" data-phone-number popovertarget="${id}"
      aria-label="Ações para o telefone ${e(phone)}">${e(label || phone)}</button>
    <span id="${id}" class="phone-actions" popover="auto" data-phone-actions role="group" aria-label="Telefone ${e(phone)}">
      <button type="button" data-copy-phone>Copiar número</button>
      ${tel ? `<a href="${e(tel)}">Ligar</a>` : ''}
      ${whatsapp ? `<a href="${e(whatsapp)}" target="_blank" rel="noopener noreferrer">Abrir WhatsApp</a>` : ''}
      <input type="text" data-copy-value aria-label="Número para copiar" value="${e(phone)}" readonly hidden>
      <span class="phone-copy-status" role="status"></span>
    </span>`
}

export function phoneField(label, name, value = '', wide = false) {
  const id = `phone-field-${crypto.randomUUID()}`
  return `<div class="field${wide ? ' wide' : ''}">
    <label for="${id}">${e(label)}</label>
    <div class="phone-field" data-phone-field>
      <input type="tel" id="${id}" name="${e(name)}" value="${e(value)}" maxlength="30" autocomplete="off">
      <div data-phone-field-actions>${phoneActions(value, 'Ações')}</div>
    </div>
  </div>`
}

export function updatePhoneField(input) {
  const actions = input.closest('[data-phone-field]')?.querySelector('[data-phone-field-actions]')
  if (actions) actions.innerHTML = phoneActions(input.value, 'Ações')
}

export async function copyPhone(event) {
  const button = event.target.closest('[data-copy-phone]')
  if (!button) return
  const actions = button.closest('[data-phone-actions]')
  const value = actions.querySelector('[data-copy-value]')
  const status = actions.querySelector('[role="status"]')
  try {
    await navigator.clipboard.writeText(value.value)
    value.hidden = true
    status.textContent = 'Número copiado.'
  } catch {
    if (!actions.matches(':popover-open')) return
    value.hidden = false
    value.focus()
    value.select()
    status.textContent = 'Use a opção Copiar do seu aparelho.'
  }
}
