import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices } from 'playwright-core';
import { addDays, localDateTime, moneyInput, valueCents } from '../public/modules/ui.js';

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
  assert.equal(await dialog.locator('[name="subject"]').count(), 0);
  assert.equal(await dialog.locator('[name="duration"]').inputValue(), '90');
  assert.equal(valueCents(moneyInput(9999)), 9999);
  await fill('name', 'Ana Exemplo');
  await fill('phone', '00000000000');
  await fill('address', 'Rua do Teste, 100');
  await dialog.getByLabel('Valor padrão por hora em R$', { exact: true }).fill('120,00');
  const addContact = async (name, type) => {
    await dialog.getByText('Cadastrar contato', { exact: true }).click();
    await fill('newContactName', name);
    await fill('newContactPhone', '00000000000');
    await dialog.locator('[data-save-contact]').click();
    const card = dialog.locator('[data-linked-contact]').filter({ hasText: name });
    await card.locator('[data-contact-type]').selectOption(type);
    return card;
  };
  const payer = await addContact('João Exemplo', 'pai');
  const other = await addContact('Luiza Exemplo', 'mae');
  const payerId = await payer.getAttribute('data-linked-contact');
  const otherId = await other.getAttribute('data-linked-contact');
  await other.locator('[name="financialContactId"]').check();
  await payer.locator('[name="financialContactId"]').check();
  assert.equal(await other.locator('[name="financialContactId"]').isChecked(), false);
  await other.locator('[data-edit-contact]').click();
  const contactEditor = page.getByRole('dialog', { name: 'Editar contato' });
  await contactEditor.locator('[name="name"]').fill('Maria Exemplo');
  await contactEditor.locator('[name="phone"]').fill('00000000001');
  await contactEditor.getByRole('button', { name: 'Salvar contato', exact: true }).click();
  await contactEditor.waitFor({ state: 'hidden' });
  const updatedContact = dialog.locator('[data-linked-contact="' + otherId + '"]');
  assert.match(await updatedContact.innerText(), /Maria Exemplo/);
  assert.match(await updatedContact.innerText(), /00000000001/);
  assert.equal(await updatedContact.locator('[data-contact-type]').inputValue(), 'mae');
  assert.equal(await payer.locator('[name="financialContactId"]').isChecked(), true);
  assert.ok(payerId);
  await submit();
  await main.getByText('Ana Exemplo', { exact: true }).waitFor();
  const studentId = (await apiState()).state.students[0].id;
  assert.equal((await apiState()).state.students[0].financialContactId, payerId);
  assert.deepEqual((await apiState()).state.students[0].contactIds, [payerId, otherId]);
  assert.deepEqual((await apiState()).state.students[0].contactTypes, { [payerId]: 'pai', [otherId]: 'mae' });

  const { date: today } = localDateTime('America/Fortaleza');
  const past = addDays(today, -3);
  const replacementDate = addDays(today, -1);
  await main.getByRole('button', { name: 'Agendar aula', exact: true }).click();
  const openNewLesson = async () => {
    await main.getByRole('button', { name: 'Nova aula', exact: true }).click();
    await dialog.locator('[name="studentId"]').selectOption(studentId);
  };
  assert.equal(await dialog.locator('[name="studentId"]').inputValue(), studentId);
  assert.equal(await dialog.locator('[name="subject"]').inputValue(), '');
  assert.equal(await dialog.locator('[name="duration"]').inputValue(), '90');
  assert.equal(await dialog.getByLabel('Valor por hora em R$', { exact: true }).inputValue(), '120,00');
  await fill('date', past);
  await fill('time', '09:00');
  await submit();
  await openNewLesson();
  await dialog.locator('[name="subject"]').selectOption('Português');
  await fill('date', past);
  await fill('time', '11:00');
  await submit();
  await openNewLesson();
  await dialog.locator('[name="subject"]').selectOption({ label: 'Outra matéria' });
  await fill('customSubject', 'História da arte');
  await fill('date', past);
  await fill('time', '13:00');
  await submit();
  const scheduled = (await apiState()).state.lessons;
  assert.equal(scheduled.length, 3);
  const lesson = (time) => scheduled.find((entry) => entry.time === time);
  assert.equal(lesson('09:00').subject, '');
  assert.equal(lesson('11:00').subject, 'Português');
  assert.equal(lesson('13:00').subject, 'História da arte');
  const weekDay = (date) => main.locator('[data-day="' + date + '"]');
  assert.equal(await weekDay(past).locator('.agenda-week-count').innerText(), '3');
  assert.match(await weekDay(past).getAttribute('aria-label'), /, 3 aulas$/);

  await page.locator('.nav [data-view="pending"]').click();
  await main.getByRole('heading', { name: 'Aulas pendentes' }).waitFor();
  await main.locator('[data-confirm="' + lesson('09:00').id + '"]').click();
  await dialog.locator('[name="subject"]').selectOption('Matemática');
  await fill('actualDuration', '45');
  assert.equal(await dialog.locator('[name="actualDuration"]').evaluate((input) => input.validity.stepMismatch), true);
  await fill('actualDuration', '60');
  assert.match(await dialog.locator('[name="chargeCents"]').inputValue(), /120[,.]00/);
  await submit();
  const editFirstResult = main.locator('[data-review="' + lesson('09:00').id + '"]');
  await main.getByText('Últimas aulas validadas', { exact: true }).click();
  await editFirstResult.click();
  assert.equal(await dialog.locator('[name="subject"]').inputValue(), 'Matemática');
  assert.equal(await dialog.locator('[name="actualDuration"]').inputValue(), '60');
  await fill('actualDuration', '90');
  await submit();
  assert.equal((await apiState()).state.lessons.find((entry) => entry.id === lesson('09:00').id).chargeCents, 18000);
  await editFirstResult.click();
  await dialog.getByRole('button', { name: 'Desfazer confirmação', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await editFirstResult.click();
  assert.equal(await dialog.locator('[name="subject"]').inputValue(), 'Matemática');
  await fill('actualDuration', '60');
  await submit();
  await main.locator('[data-review="' + lesson('11:00').id + '"]').click();
  await dialog.locator('[name="status"]').selectOption('cancelled');
  await fill('reason', 'Cancelamento de teste');
  await dialog.locator('[data-planned-charge]').click();
  await submit();
  await main.locator('[data-review="' + lesson('13:00').id + '"]').click();
  await dialog.locator('[name="status"]').selectOption('rescheduled');
  await fill('replacementDate', replacementDate);
  assert.equal(await dialog.locator('[name="replacementDate"]').evaluate((input) => input.validity.valid), true);
  await fill('replacementTime', '13:30');
  await dialog.locator('[data-no-charge]').click();
  await submit();
  const resolved = (await apiState()).state.lessons;
  assert.equal(resolved.find((entry) => entry.time === '09:00').chargeCents, 12000);
  assert.equal(resolved.find((entry) => entry.time === '11:00').chargeCents, 18000);
  const original = resolved.find((entry) => entry.time === '13:00');
  const replacement = resolved.find((entry) => entry.time === '13:30');
  assert.equal(original.chargeCents, 0);
  assert.equal(original.replacementId, replacement.id);
  assert.equal(replacement.originalId, original.id);
  assert.equal(replacement.date, replacementDate);
  assert.equal(replacement.subject, 'História da arte');
  await main.locator('[data-confirm="' + replacement.id + '"]').waitFor();

  await nav('Agenda').click();
  assert.equal(await weekDay(past).locator('.agenda-week-count').innerText(), '1');
  assert.match(await weekDay(past).getAttribute('aria-label'), /, 1 aula$/);
  const adjacent = addDays(past, new Date(past + 'T12:00:00Z').getUTCDay() === 0 ? -1 : 1);
  assert.equal(await weekDay(adjacent).locator('.agenda-week-count').innerText(), '');

  await nav('Cobranças').click();
  await main.getByRole('heading', { name: 'Cobranças' }).waitFor();
  const billingCard = main.locator('.billing-group');
  await billingCard.getByRole('heading', { name: 'Ana Exemplo', exact: true }).waitFor();
  assert.match(await billingCard.locator('.card-head').innerText(), /Responsável financeiro · João Exemplo/);
  await main.locator('[data-payment="' + lesson('09:00').id + '"]').click();
  await fill('amount', '30,00');
  await submit();
  assert.equal((await apiState()).state.payments[0].amountCents, 3000);
  await main.locator('[data-select-all]').check();
  await main.locator('[data-statement]').click();
  await dialog.getByRole('heading', { name: 'Revisar relatório de aulas' }).waitFor();
  await dialog.locator('[data-download]').waitFor();
  assert.match((await dialog.locator('.statement-total').innerText()).replace(/\s+/g, ' '), /R\$ 270,00/);
  assert.match(await dialog.innerText(), /João Exemplo/);
  assert.doesNotMatch(await dialog.innerText(), /Maria Exemplo/);
  const downloaded = page.waitForEvent('download');
  await dialog.locator('[data-download]').click();
  const reportDownload = await downloaded;
  assert.match(reportDownload.suggestedFilename(), /^agenda-sanders-relatorio-de-aulas-\d{4}-\d{2}-\d{2}\.pdf$/);
  await reportDownload.saveAs(join(report, 'relatorio-ficticio.pdf'));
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
  assert.match(await dialog.innerText(), /Português/);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  assert.equal(await main.getByRole('button', { name: 'Agendar aula', exact: true }).count(), 0);

  await page.locator('.mobile-actions [data-view="settings"]').click();
  await main.getByRole('heading', { name: 'Ajustes', exact: true }).waitFor();
  assert.equal(await main.locator('[name="timezone"]').count(), 0);
  const saveSettings = async () => {
    await main.getByRole('button', { name: 'Salvar ajustes', exact: true }).click();
    await main.locator('[data-list-draft]').waitFor({ state: 'hidden' });
    await page.getByText('Ajustes salvos.', { exact: true }).waitFor();
  };
  const year = Number(today.slice(0, 4));
  const holidayDates = [year + '-06-24', (year + 1) + '-06-24'];
  const holidayYear = (value) => main.locator('details[data-year="' + value + '"]');
  const isExpanded = (details) => details.evaluate((element) => element.open);
  const subjects = main.locator('[data-compact-list="subjects"] details');
  assert.equal(await isExpanded(subjects), false);
  for (const [index, date] of holidayDates.entries()) {
    await main.getByRole('button', { name: 'Adicionar feriado', exact: true }).click();
    await dialog.getByRole('heading', { name: 'Adicionar feriado', exact: true }).waitFor();
    await dialog.getByLabel('Data', { exact: true }).fill(date);
    await dialog.getByLabel('Nome do feriado', { exact: true }).fill('Feriado de teste ' + (index + 1));
    await submit();
  }
  await saveSettings();
  assert.equal(await isExpanded(holidayYear(year)), false);
  assert.equal(await isExpanded(holidayYear(year + 1)), false);
  await holidayYear(year).locator('summary').click();
  await holidayYear(year).locator('[data-holiday-edit="' + holidayDates[0] + '"]').click();
  assert.equal(await dialog.getByLabel('Data', { exact: true }).inputValue(), holidayDates[0]);
  await dialog.getByLabel('Nome do feriado', { exact: true }).fill('Feriado atualizado');
  await submit();
  assert.equal(await isExpanded(holidayYear(year)), true);
  assert.equal(await isExpanded(holidayYear(year + 1)), false);

  await main.getByRole('button', { name: 'Adicionar matéria', exact: true }).click();
  await dialog.getByLabel('Nome da matéria', { exact: true }).fill('Música de câmara');
  await submit();
  await subjects.getByRole('button', { name: 'Editar História da arte', exact: true }).click();
  await dialog.getByLabel('Nome da matéria', { exact: true }).fill('Artes visuais');
  await submit();
  await saveSettings();
  assert.equal(await isExpanded(holidayYear(year + 1)), false);
  assert.equal(await isExpanded(subjects), false);
  const saved = (await apiState()).state;
  assert.equal(saved.settings.timezone, 'America/Fortaleza');
  assert.deepEqual(saved.settings.holidays, [
    { date: holidayDates[0], name: 'Feriado atualizado' },
    { date: holidayDates[1], name: 'Feriado de teste 2' },
  ]);
  assert.ok(saved.settings.subjects.includes('Música de câmara'));
  assert.ok(saved.settings.subjects.includes('Artes visuais'));
  assert.ok(!saved.settings.subjects.includes('História da arte'));
  assert.equal(saved.lessons.find((entry) => entry.id === original.id).subject, 'História da arte');
  assert.equal(saved.lessons.find((entry) => entry.id === replacement.id).subject, 'História da arte');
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
  assert.equal((await apiState()).state.contacts.length, 3);

  const writeAction = async (action, data) => {
    const { revision } = await apiState();
    const response = await context.request.post('/api/actions', { headers, data: { action, data, revision, requestId: randomUUID() } });
    assert.equal(response.status(), 200);
    return (await response.json()).result;
  };
  const sibling = await writeAction('student.save', {
    name: 'Bruno Exemplo', financialContactId: payerId, rateCents: 6000, duration: 60,
  });
  const siblingLesson = await writeAction('lesson.create', {
    studentId: sibling.id, date: past, time: '15:00', subject: 'Ciências',
  });
  await writeAction('lesson.resolve', { id: siblingLesson.lessons[0].id, status: 'completed' });
  await page.reload();
  await nav('Cobranças').click();
  assert.equal(await main.locator('.billing-group h2').count(), 2);
  await main.getByRole('heading', { name: 'Bruno Exemplo', exact: true }).waitFor();
  await main.getByRole('heading', { name: 'Ana Exemplo', exact: true }).waitFor();
  await main.getByRole('button', { name: 'Revisar relatório (3)', exact: true }).click();
  assert.match(await dialog.innerText(), /João Exemplo/);
  assert.match(await dialog.innerText(), /Bruno Exemplo/);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();

  await writeAction('student.save', { ...sibling, financialContactId: null });
  const lastMonthEnd = addDays(today.slice(0, 8) + '01', -1);
  const selfPaidLesson = await writeAction('lesson.create', {
    studentId: sibling.id, date: addDays(lastMonthEnd, -7), time: '10:00', subject: 'Biologia',
  });
  await writeAction('lesson.resolve', { id: selfPaidLesson.lessons[0].id, status: 'completed' });
  await page.reload();
  await main.getByRole('heading', { name: 'Cobranças', exact: true }).waitFor();
  const siblingCard = billingCard.filter({ has: page.getByRole('heading', { name: 'Bruno Exemplo', exact: true }) });
  assert.equal(await siblingCard.count(), 1);
  assert.equal(await billingCard.count(), 2);
  assert.equal(await siblingCard.locator('tbody tr').count(), 2);
  assert.match(await siblingCard.locator('.card-head').innerText(), /Responsável financeiro · O próprio aluno/);
  assert.match(await siblingCard.locator('.card-head').innerText(), /R\$\s*120,00 em aberto/);
  const priorCharge = siblingCard.locator('tbody tr').filter({ hasText: 'Ciências' });
  assert.match(await priorCharge.innerText(), /Responsável na cobrança · João Exemplo/);
  assert.equal(await main.locator('[data-statement]').count(), 0);
  await siblingCard.getByRole('button', { name: 'Relatório · O próprio aluno', exact: true }).click();
  await main.getByRole('button', { name: 'Revisar relatório (1)', exact: true }).click();
  await dialog.locator('[data-download]').waitFor();
  assert.equal(await dialog.locator('.statement-meta dd').first().innerText(), 'Bruno Exemplo');
  assert.match(await dialog.innerText(), /Biologia/);
  assert.doesNotMatch(await dialog.innerText(), /Ciências|Ana Exemplo/);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await main.locator('[data-payer]').selectOption('c:' + payerId);
  await main.getByRole('button', { name: 'Revisar relatório (3)', exact: true }).click();
  await dialog.locator('[data-download]').waitFor();
  assert.equal(await dialog.locator('.statement-meta dd').first().innerText(), 'João Exemplo');
  assert.match(await dialog.innerText(), /Ciências/);
  assert.doesNotMatch(await dialog.innerText(), /Biologia/);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();

  const oldLessonId = selfPaidLesson.lessons[0].id;
  await writeAction('payment.add', { lessonId: oldLessonId, date: lastMonthEnd, amountCents: 2000 });
  await writeAction('payment.add', { lessonId: oldLessonId, date: today, amountCents: 1000 });
  await page.reload();
  const billingMetric = async (label) => (await main.locator('.billing-metrics .metric')
    .filter({ has: page.getByText(label, { exact: true }) }).locator('strong').innerText()).replace(/\s+/g, ' ');
  assert.equal(await billingMetric('Recebido neste mês'), 'R$ 40,00');
  assert.equal(await billingMetric('Em aberto'), 'R$ 360,00');
  await main.locator('[data-payer]').selectOption('c:' + payerId);
  assert.equal(await billingMetric('Recebido neste mês'), 'R$ 30,00');
  await main.locator('[data-payer]').selectOption('');
  await main.locator('[data-student]').selectOption(sibling.id);
  assert.equal(await billingMetric('Recebido neste mês'), 'R$ 10,00');
  assert.equal(await billingMetric('Em aberto'), 'R$ 90,00');

  await nav('Agenda').click();
  await main.getByRole('heading', { name: 'Agenda', exact: true }).waitFor();
  await main.getByRole('button', { name: 'Nova aula', exact: true }).click();
  const newLessonSubjects = dialog.locator('[name="subject"] option');
  assert.equal(await newLessonSubjects.filter({ hasText: 'Artes visuais' }).count(), 1);
  assert.equal(await newLessonSubjects.filter({ hasText: 'História da arte' }).count(), 0);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await main.locator('[data-jump]').fill(past);
  assert.equal(await weekDay(past).locator('.agenda-week-count').innerText(), '2');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: join(report, 'agenda-celular.png'), fullPage: true });
  await page.locator('.mobile-actions [data-logout]').click();
  await page.getByRole('heading', { name: 'Entre na sua agenda' }).waitFor();
  assert.equal((await context.request.get('/api/state')).status(), 401);
  assert.deepEqual(failures, []);
  console.log('Fluxo no celular aprovado. Feriados, matérias, histórico e cobranças por aluno com PDF por responsável verificados.');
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
