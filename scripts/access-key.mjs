import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const key = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(key).digest('hex');

try {
  await writeFile(new URL('../.dev.vars', import.meta.url), 'AGENDA_KEY_HASH=' + hash + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Chave de acesso local: ' + key);
  console.log('Guarde a chave em um gerenciador de senhas.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.error('A configuração local já tem uma chave. Para trocar, mova o .dev.vars antigo e rode este comando de novo.');
  process.exitCode = 1;
}
