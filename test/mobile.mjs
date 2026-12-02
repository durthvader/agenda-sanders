import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices } from 'playwright-core';
import { addDays, localDateTime } from '../public/modules/ui.js';

const browserKey = 'fixture-agenda-sanders-chrome-2026-only';
const persist = await mkdtemp(join(tmpdir(), 'agenda-mobile-'));
const envFile = join(persist, 'test.vars');
await writeFile(envFile, 'AGENDA_KEY_HASH=' + createHash('sha256').update(browserKey).digest('hex') + '\n');
const report = resolve('test-results');
await mkdir(report, { recursive: true });

function wrangler(args, log) {
  const child = spawn(process.execPath, [resolve('node_modules/wrangler/bin/wrangler.js'), ...args], {
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  child.stdout.on('data', log);
  child.stderr.on('data', log);
  return child;
}

const runner = createServer();
await new Promise((ok) => runner.listen(0, '127.0.0.1', ok));
const port = runner.address().port;
await new Promise((ok) => runner.close(ok));
const origin = 'http://127.0.0.1:' + port;
let browser;
let worker;
let log = '';

try {
  const migrate = wrangler(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', persist], (chunk) => { log += chunk; });
  const code = await new Promise((ok, fail) => { migrate.on('close', ok); migrate.on('error', fail); });
  assert.equal(code, 0, log);
  worker = wrangler(['dev', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', persist, '--env-file', envFile], (chunk) => { log += chunk; });
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    ready = (await fetch(origin + '/api/state').catch(() => undefined))?.status === 401;
    if (!ready) await delay(250);
  }
  assert.ok(ready, log);
  assert.equal((await fetch(origin + '/api/export')).status, 401);
  assert.equal((await fetch(origin + '/api/login', { method: 'POST', headers: { Origin: 'https://example.invalid' } })).status, 403);

  browser = await chromium.launch({ channel: process.env.AGENDA_BROWSER_CHANNEL || 'chrome', headless: true });
  const context = await browser.newContext({ ...devices['iPhone 13'], baseURL: origin, locale: 'pt-BR', acceptDownloads: true });
  const page = await context.newPage();
  const failures = [];
  page.on('pageerror', (error) => failures.push(error.message));
  const main = page.locator('#view');
  const nav = (name) => page.getByRole('link', { name, exact: true });
  const dialog = page.locator('dialog[open]');
  const submit = async () => {
    await dialog.locator('button[type="submit"]').click();
    try {
      await dialog.waitFor({ state: 'hidden', timeout: 3500 });
    } catch (error) {
      throw new Error(await dialog.locator('[data-error]').first().textContent().catch(() => '') || error.message);
    }
  };
  const fill = (name, value) => dialog.locator('[name="' + name + '"]').fill(value);
  const apiState = async () => (await (await context.request.get('/api/state')).json());

  await page.goto(origin);
  await page.getByRole('heading', { name: 'Entre na sua agenda' }).waitFor();
  await page.locator('#login input').fill('invalid-fixture-agenda-sanders-chrome');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByText('Confira a chave de acesso e tente de novo.').waitFor();
  await page.locator('#login input').fill(browserKey);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await main.getByRole('heading', { name: 'Agenda', exact: true }).waitFor();

  await nav('Alunos').click();
  await main.getByRole('button', { name: 'Novo aluno', exact: true }).click();
  await fill('name', 'Ana Exemplo');
  await fill('phone', '00000000000');
  await fill('address', 'Rua do Teste, 100');
  await fill('subject', 'Matemática');
  await fill('rate', '120,00');
  await dialog.getByText('Cadastrar contato', { exact: true }).click();
  await fill('newContactName', 'João Exemplo');
  await fill('newContactPhone', '00000000000');
  await dialog.getByRole('button', { name: 'Salvar contato', exact: true }).click();
  await dialog.locator('[name="financialContactId"] option').filter({ hasText: 'João Exemplo' }).waitFor({ state: 'attached' });
  const payerOption = dialog.locator('[name="financialContactId"] option').filter({ hasText: 'João Exemplo' });
  const payerId = await payerOption.getAttribute('value');
  await dialog.locator('[name="financialContactId"]').selectOption(payerId);
  assert.ok(payerId);
  await submit();
  await main.getByText('Ana Exemplo', { exact: true }).waitFor();
  const studentId = (await apiState()).state.students[0].id;
  assert.equal((await apiState()).state.students[0].financialContactId, payerId);
  assert.deepEqual((await apiState()).state.students[0].contactIds, [payerId]);

  const { date: today } = localDateTime('America/Fortaleza');
  const past = addDays(today, -3);
  const future = addDays(today, 2);
  await main.getByRole('button', { name: 'Agendar aula', exact: true }).click();
  const openNewLesson = async () => {
    await main.getByRole('button', { name: 'Nova aula', exact: true }).click();
    await dialog.locator('[name="studentId"]').selectOption(studentId);
  };
  assert.equal(await dialog.locator('[name="studentId"]').inputValue(), studentId);
  assert.equal(await dialog.locator('[name="subject"]').inputValue(), 'Matemática');
  await fill('date', past);
  await fill('time', '09:00');
  await submit();
  await openNewLesson();
  await fill('date', past);
  await fill('time', '11:00');
  await submit();
  await openNewLesson();
  await fill('date', past);
  await fill('time', '13:00');
  await submit();
  const scheduled = (await apiState()).state.lessons;
  assert.equal(scheduled.length, 3);
  const lesson = (time) => scheduled.find((entry) => entry.time === time);

  await page.locator('.nav [data-view="pending"]').click();
  await main.getByRole('heading', { name: 'Aulas pendentes' }).waitFor();
  await main.locator('[data-review="' + lesson('09:00').id + '"]').click();
  await fill('actualDuration', '45');
  assert.match(await dialog.locator('[name="chargeCents"]').inputValue(), /90[,.]00/);
  await submit();
  await main.locator('[data-review="' + lesson('11:00').id + '"]').click();
  await dialog.locator('[name="status"]').selectOption('cancelled');
  await fill('reason', 'Cancelamento de teste');
  await dialog.locator('[data-planned-charge]').click();
  await submit();
  await main.locator('[data-review="' + lesson('13:00').id + '"]').click();
  await dialog.locator('[name="status"]').selectOption('rescheduled');
  await fill('replacementDate', future);
  await fill('replacementTime', '13:30');
  await dialog.locator('[data-no-charge]').click();
  await submit();
  const resolved = (await apiState()).state.lessons;
  assert.equal(resolved.find((entry) => entry.time === '09:00').chargeCents, 9000);
  assert.equal(resolved.find((entry) => entry.time === '11:00').chargeCents, 12000);
  const original = resolved.find((entry) => entry.time === '13:00');
  const replacement = resolved.find((entry) => entry.time === '13:30');
  assert.equal(original.chargeCents, 0);
  assert.equal(original.replacementId, replacement.id);
  assert.equal(replacement.originalId, original.id);

  await nav('Cobranças').click();
  await main.getByRole('heading', { name: 'Cobranças' }).waitFor();
  await main.locator('[data-payment="' + lesson('09:00').id + '"]').click();
  await fill('amount', '30,00');
  await submit();
  assert.equal((await apiState()).state.payments[0].amountCents, 3000);
  await main.locator('[data-select-all]').check();
  await main.locator('[data-statement]').click();
  await dialog.locator('[data-download]').waitFor();
  assert.match((await dialog.locator('.statement-total').innerText()).replace(/\s+/g, ' '), /R\$ 180,00/);
  assert.match(await dialog.innerText(), /João Exemplo/);
  const downloaded = page.waitForEvent('download');
  await dialog.locator('[data-download]').click();
  await (await downloaded).saveAs(join(report, 'cobranca-ficticia.pdf'));
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();

  await nav('Indicadores').click();
  await main.getByRole('heading', { name: 'Indicadores' }).waitFor();
  assert.ok(await main.getByText('Recebido', { exact: false }).count());
  await nav('Alunos').click();
  await main.getByRole('button', { name: 'Editar ficha' }).click();
  await dialog.locator('[name="active"]').selectOption('false');
  await submit();
  await main.getByRole('button', { name: 'Ver histórico' }).click();
  assert.match(await dialog.innerText(), /Matemática/);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  assert.equal(await main.getByRole('button', { name: 'Agendar aula', exact: true }).count(), 0);

  await page.locator('.mobile-actions [data-view="settings"]').click();
  await main.getByRole('heading', { name: 'Ajustes', exact: true }).waitFor();
  const backup = await context.request.get('/api/export');
  assert.equal(backup.status(), 200);
  assert.match(backup.headers()['content-disposition'], /attachment/);
  assert.equal((await backup.json()).state.students[0].active, false);

  const base = await apiState();
  const headers = { Origin: origin };
  const one = {
    action: 'contact.save', data: { name: 'Contato de concorrência' },
    requestId: randomUUID(), revision: base.revision
  };
  const two = { ...one, requestId: randomUUID(), data: { name: 'Outro contato de concorrência' } };
  const concurrent = await Promise.all([one, two].map((data) => context.request.post('/api/actions', { data, headers })));
  assert.deepEqual(concurrent.map((response) => response.status()).sort(), [200, 409]);
  const winner = concurrent[0].status() === 200 ? one : two;
  const retry = await context.request.post('/api/actions', { data: winner, headers });
  assert.equal(retry.status(), 200);
  assert.equal((await apiState()).state.contacts.length, 2);

  await nav('Agenda').click();
  await main.getByRole('heading', { name: 'Agenda', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: join(report, 'agenda-celular.png'), fullPage: true });
  await page.locator('.mobile-actions [data-logout]').click();
  await page.getByRole('heading', { name: 'Entre na sua agenda' }).waitFor();
  assert.equal((await context.request.get('/api/state')).status(), 401);
  assert.deepEqual(failures, []);
  console.log('Fluxo no celular aprovado. PDF com saldo de R$ 180,00, login e gravações concorrentes verificados.');
} catch (error) {
  console.error(log.split('\n').slice(-22).join('\n'));
  throw error;
} finally {
  await browser?.close();
  if (worker && worker.exitCode === null) {
    worker.kill();
    await Promise.race([new Promise((ok) => worker.once('close', ok)), delay(1000)]);
  }
  await rm(persist, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }).catch(() => {});
}
