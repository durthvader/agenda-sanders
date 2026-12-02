const brazilianAreaCode = /^(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[13-5]|6[1-9]|7[134579]|[89][1-9])$/
const brazilianSubscriber = /^(?:[2-6]\d{7}|[789]\d{8})$/
const internationalNumber = /^[1-9]\d{6,14}$/

function isBrazilianNumber(digits) {
  return brazilianAreaCode.test(digits.slice(0, 2)) && brazilianSubscriber.test(digits.slice(2))
}

export function phoneLinks(value) {
  const phone = String(value ?? '').trim()
  const links = { phone, tel: '', whatsapp: '' }
  if (!/^\+?[\d().\p{Zs}-]+$/u.test(phone)) return links

  const digits = phone.replace(/\D/g, '')
  let international = ''
  if (phone.startsWith('+')) {
    if (digits.startsWith('55')) {
      if (isBrazilianNumber(digits.slice(2))) international = digits
    } else if (internationalNumber.test(digits)) {
      international = digits
    }
  } else if (isBrazilianNumber(digits)) {
    international = '55' + digits
  } else if (digits.startsWith('55') && isBrazilianNumber(digits.slice(2))) {
    international = digits
  } else if (digits.startsWith('0') && isBrazilianNumber(digits.slice(1))) {
    international = '55' + digits.slice(1)
  } else if (brazilianSubscriber.test(digits) || /^0[3589]00\d{7}$/.test(digits)) {
    links.tel = 'tel:' + digits
  }

  if (international) {
    links.tel = 'tel:+' + international
    links.whatsapp = 'https://wa.me/' + international
  }
  return links
}
