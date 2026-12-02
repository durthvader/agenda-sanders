import { phoneLinks } from './phone.js';

export const DEFAULT_PIX_CITY = 'Fortaleza';

const pixEmail = /^[a-z0-9.!#$'*+\/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const pixRandomKey = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const pixPhone = /^\+[1-9]\d{1,14}$/;
const pixCnpj = /^[A-Z0-9]{12}\d{2}$/;
const formattedCnpj = /^[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-\d{2}$/;
const compactCpf = /^\d{11}$/;
const formattedCpf = /^\d{3}\.\d{3}\.\d{3}-\d{2}$/;
const localMobile = /^(?:55)?\d{2}9\d{8}$/;

function validCpf(digits) {
  if (/^(\d)\1{10}$/.test(digits)) return false;
  return [9, 10].every(length => {
    const sum = [...digits.slice(0, length)].reduce((total, digit, index) =>
      total + Number(digit) * (length + 1 - index), 0);
    return sum * 10 % 11 % 10 === Number(digits[length]);
  });
}

function normalizeKey(key) {
  const lower = key.toLowerCase();
  if (pixEmail.test(lower) || pixRandomKey.test(lower)) return lower;

  const upper = key.toUpperCase();
  if (pixCnpj.test(upper)) return upper;
  if (formattedCnpj.test(upper)) return upper.replace(/[.\/-]/g, '');

  const digits = key.replace(/\D/g, '');
  if (formattedCpf.test(key)) {
    if (validCpf(digits)) return digits;
    throw new Error('Confira os dígitos do CPF cadastrado como chave Pix.');
  }
  if (compactCpf.test(key) && validCpf(key)) return key;

  if (!key.startsWith('+') && localMobile.test(digits)) {
    const { tel } = phoneLinks(key);
    if (tel.startsWith('tel:+55')) return tel.slice(4);
  }

  if (/^\+[\d(). -]+$/.test(key)) {
    const number = '+' + digits;
    if (pixPhone.test(number)) return number;
  }

  throw new Error('Confira a chave Pix. Para celular, informe o número com DDD.');
}

function receiverField(value, label, maxLength) {
  const normalized = typeof value === 'string'
    ? value.normalize('NFD').replace(/\p{M}/gu, '').trim().replace(/\s+/g, ' ').toUpperCase()
    : '';
  if (!normalized) throw new Error(`Informe ${label} do recebedor.`);
  if (normalized.length > maxLength) throw new Error(`Use até ${maxLength} caracteres para ${label} do recebedor.`);
  if (!/[A-Z0-9]/.test(normalized) || /[^\x20-\x7E]/.test(normalized)) {
    throw new Error(`Confira ${label} do recebedor. Use letras, números e pontuação comum.`);
  }
  return normalized;
}

export function normalizePixSettings(config) {
  if (config == null) return null;
  if (typeof config !== 'object' || Array.isArray(config)) throw new Error('Confira os dados do Pix.');
  const rawKey = config.key;
  if (rawKey == null) return null;
  if (typeof rawKey !== 'string') throw new Error('Informe uma chave Pix válida.');
  const key = rawKey.trim();
  if (!key) return null;
  if (key.length > 77) throw new Error('Use até 77 caracteres para a chave Pix.');
  if (/[^\x20-\x7E]/.test(key)) throw new Error('Confira a chave Pix cadastrada no banco.');

  const city = typeof config.city === 'string' ? config.city.trim() || DEFAULT_PIX_CITY : config.city ?? DEFAULT_PIX_CITY;
  return {
    key: normalizeKey(key),
    name: receiverField(config.name, 'o nome', 25),
    city: receiverField(city, 'a cidade', 15)
  };
}

function field(id, value) {
  return id + String(value.length).padStart(2, '0') + value;
}

// BR Code CRC-16 uses polynomial 0x1021, initial value 0xFFFF and includes 6304.
function checksum(payload) {
  let crc = 0xffff;
  for (const character of payload) {
    crc ^= character.charCodeAt(0) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function buildPixPayload(config, openCents) {
  if (!Number.isSafeInteger(openCents) || openCents <= 0 || openCents > 999_999_999_999) return '';
  const pix = normalizePixSettings(config);
  if (!pix) return '';

  const amount = `${Math.floor(openCents / 100)}.${String(openCents % 100).padStart(2, '0')}`;
  const account = field('00', 'br.gov.bcb.pix') + field('01', pix.key);
  const payload = [
    field('00', '01'),
    field('26', account),
    field('52', '0000'),
    field('53', '986'),
    field('54', amount),
    field('58', 'BR'),
    field('59', pix.name),
    field('60', pix.city),
    field('62', field('05', '***')),
    '6304'
  ].join('');
  return payload + checksum(payload);
}
