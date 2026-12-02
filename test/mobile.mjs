import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices, webkit } from 'playwright-core';
import readExcelFile from 'read-excel-file/node';
import { addDays, localDateTime, moneyInput, valueCents } from '../public/modules/ui.js';

const browserKey = 'ChaveTeste!26';
const browserChannel = process.env.AGENDA_BROWSER_CHANNEL || 'chrome';
const iphoneProfile = process.env.AGENDA_IPHONE_PROFILE || 'iPhone 13';
assert(Object.hasOwn(devices, iphoneProfile), 'Perfil do Playwright desconhecido: ' + iphoneProfile);
const persist = await mkdtemp(join(tmpdir(), 'agenda-mobile-'));
const envFile = join(persist, 'test.vars');
await writeFile(envFile, 'AGENDA_KEY_HASH=' + createHash('sha256').update(browserKey).digest('hex') + '\n');
const report = resolve('test-results');
await mkdir(report, { recursive: true });

async function seedLegacyPayments(payments) {
  const folder = join(persist, 'v3', 'd1', 'miniflare-D1DatabaseObject');
  const files = (await readdir(folder)).filter(name => /^[a-f0-9]{64}\.sqlite$/.test(name));
  assert.equal(files.length, 1);
  const db = new DatabaseSync(join(folder, files[0]));
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    const insert = db.prepare("INSERT INTO agenda_records (collection, id, body) VALUES ('payments', ?, ?)");
    for (const details of payments) {
      const id = randomUUID();
      insert.run(id, JSON.stringify({ id, ...details }));
    }
    db.prepare("UPDATE agenda_metadata SET revision=revision+1, write_token=?, request_id='' WHERE id=1").run(randomUUID());
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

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
  const manifestResponse = await fetch(origin + '/manifest.webmanifest');
  assert.equal(manifestResponse.status, 200);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/#agenda');
  for (const [size, path] of [[192, '/icons/icon-192.png'], [512, '/icons/icon-512.png'], [180, '/icons/apple-touch-icon.png']]) {
    const icon = await fetch(origin + path);
    assert.equal(icon.status, 200);
    const png = Buffer.from(await icon.arrayBuffer());
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }

  browser = browserChannel === 'webkit'
    ? await webkit.launch({ headless: true })
    : await chromium.launch({ channel: browserChannel, headless: true });
  const context = await browser.newContext({ ...devices[iphoneProfile], baseURL: origin, locale: 'pt-BR', acceptDownloads: true });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(number) {
          window.copiedPhoneForTest = number;
        }
      }
    });
  });
  const page = await context.newPage();
  const failures = [];
  page.on('pageerror', (error) => failures.push(error.message));
  const main = page.locator('#view');
  const viewTitle = page.locator('#view-title');
  const waitForView = (name) => page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
  const nav = (name) => page.getByRole('navigation', { name: 'Menu principal', exact: true }).getByRole('link', { name, exact: true });
  const settingsNav = page.locator('.mobile-actions [data-view="settings"]');
  const schools = main.locator('[data-compact-list="schools"]');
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
  const headers = { Origin: origin };
  const writeAction = async (action, data) => {
    const { revision } = await apiState();
    const response = await context.request.post('/api/actions', { headers, data: { action, data, revision, requestId: randomUUID() } });
    assert.equal(response.status(), 200);
    return (await response.json()).result;
  };
  const phoneActions = page.locator('[data-phone-actions]:popover-open');
  const verifyPhoneActions = async (button, internationalNumber) => {
    await button.click();
    await phoneActions.waitFor();
    assert.equal(await phoneActions.getByRole('link', { name: 'Ligar', exact: true }).getAttribute('href'), 'tel:+' + internationalNumber);
    assert.equal(await phoneActions.getByRole('link', { name: 'Abrir WhatsApp', exact: true }).getAttribute('href'), 'https://wa.me/' + internationalNumber);
  };
  const dismissPhoneActions = async () => {
    await page.keyboard.press('Escape');
    await phoneActions.waitFor({ state: 'hidden' });
  };

  await page.route('**/api/state', route => route.abort(), { times: 1 });
  await page.goto(origin);
  await page.getByRole('heading', { name: 'Agenda indisponível', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await page.getByRole('heading', { name: 'Entre na sua agenda' }).waitFor();
  await page.locator('#login input').fill('invalid-fixture-agenda-sanders-chrome');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByText('Confira a chave de acesso e tente de novo.').waitFor();
  await page.locator('#login input').fill(browserKey);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await waitForView('Agenda');
  assert.equal(await viewTitle.innerText(), 'Agenda');
  assert.equal(await main.locator('h1').count(), 0);
  assert.equal(await page.getByRole('navigation', { name: 'Menu principal' }).getByRole('link').count(), 6);
  const initialHash = new URL(page.url()).hash;
  await page.locator('[data-skip-content]').press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'view');
  assert.equal(new URL(page.url()).hash, initialHash);

  // Cada item do menu abre a lista principal, inclusive sem pendências.
  const searchGeometry = async selector => main.locator(selector).evaluate(input => {
    const box = input.getBoundingClientRect();
    const tabs = document.querySelector('.section-tabs').getBoundingClientRect();
    return { left: box.left - tabs.left, width: box.width, height: box.height, gap: box.top - tabs.bottom };
  });
  let financeSearchGeometry;
  await nav('Aulas').click();
  assert.equal(await main.locator('[data-lessons-tab="review"]').getAttribute('aria-current'), 'page');
  await main.locator('[data-lessons-tab="history"]').click();
  assert.equal(await main.locator('[data-lessons-tab="history"]').getAttribute('aria-current'), 'page');
  await nav('Aulas').click();
  assert.equal(await main.locator('[data-lessons-tab="review"]').getAttribute('aria-current'), 'page');
  for (const name of ['Cobrar', 'Receber']) {
    await nav(name).click();
    assert.equal(await main.locator('[data-finance-tab="queue"]').getAttribute('aria-current'), 'page');
    const queueSearchGeometry = await searchGeometry('[data-finance-search]');
    if (financeSearchGeometry) assert.deepEqual(queueSearchGeometry, financeSearchGeometry);
    else financeSearchGeometry = queueSearchGeometry;
    await main.locator('[data-finance-tab="history"]').click();
    assert.equal(await main.locator('[data-finance-tab="history"]').getAttribute('aria-current'), 'page');
    assert.deepEqual(await searchGeometry('[data-finance-search]'), queueSearchGeometry);
    await nav(name).click();
    assert.equal(await main.locator('[data-finance-tab="queue"]').getAttribute('aria-current'), 'page');
  }
  await nav('Alunos').click();
  await main.locator('[data-filter="inactive"]').click();
  await main.locator('[data-find-student]').fill('Busca anterior');
  await nav('Alunos').click();
  assert.equal(await main.locator('[data-filter="active"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await main.locator('[data-find-student]').inputValue(), '');
  await main.locator('[data-filter="all"]').click();
  await nav('Agenda').click();
  await nav('Alunos').click();
  assert.equal(await main.locator('[data-filter="active"]').getAttribute('aria-pressed'), 'true');
  await nav('Agenda').click();

  const toolbar = main.locator('.agenda-calendar .agenda-toolbar');
  const createActions = main.locator('.page-actions.page-create-actions');
  const newLesson = createActions.getByRole('button', { name: 'Nova aula', exact: true });
  const createBlock = createActions.getByRole('button', { name: 'Bloquear horário', exact: true });
  const monthGrid = main.locator('.agenda-month-grid');
  const monthDay = (date) => monthGrid.locator('[data-day="' + date + '"]');
  const monthDayCount = (date) => monthDay(date).locator('.agenda-month-count-number');
  await monthGrid.waitFor();
  for (const previousView of ['day', 'week']) {
    await page.evaluate((view) => localStorage.setItem('agenda-sanders.agenda-view', view), previousView);
    await page.reload();
    await monthGrid.waitFor();
    assert.equal(await toolbar.locator('[data-mode]').count(), 0);
    assert.equal(await main.locator('.agenda-week-strip').count(), 0);
  }
  const lessonActionBox = await newLesson.boundingBox();
  const blockActionBox = await createBlock.boundingBox();
  const scaleActionBox = await createActions.locator('[data-fixed-schedule]').boundingBox();
  const agendaActionsBox = await createActions.boundingBox();
  assert(scaleActionBox && agendaActionsBox);
  assert.equal(scaleActionBox.x, agendaActionsBox.x);
  assert(lessonActionBox && blockActionBox);
  assert.equal(await main.locator('.agenda-calendar :is([data-new-lesson], [data-create-block])').count(), 0);
  assert(blockActionBox.x + blockActionBox.width <= lessonActionBox.x);

  assert.equal(await nav('Colégios').count(), 0);
  await settingsNav.click();
  await waitForView('Ajustes');
  await main.getByRole('heading', { name: 'Colégios', exact: true }).waitFor();
  const draftPix = main.locator('[name="pixKey"]');
  await draftPix.fill('rascunho@example.invalid');
  await main.getByRole('button', { name: 'Adicionar colégio', exact: true }).click();
  await fill('name', 'Colégio Horizonte');
  await submit();
  await schools.getByText('Colégio Horizonte', { exact: true }).waitFor();
  assert.equal(await draftPix.inputValue(), 'rascunho@example.invalid');
  await draftPix.clear();
  const [school] = (await apiState()).state.schools;
  assert.equal(school.name, 'Colégio Horizonte');

  await nav('Alunos').click();
  await waitForView('Alunos');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'view-title');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Alunos');
  assert.equal(await main.getByRole('button', { name: 'Contatos', exact: true }).count(), 0);
  const newStudent = createActions.getByRole('button', { name: 'Novo aluno', exact: true });
  const studentActionBox = await newStudent.boundingBox();
  assert(studentActionBox);
  assert.deepEqual(studentActionBox, lessonActionBox);
  const studentStatus = main.locator('.section-tabs.student-status-tabs');
  const statusBox = await studentStatus.boundingBox();
  assert(statusBox && statusBox.y >= studentActionBox.y + studentActionBox.height);
  const studentSearch = main.locator('[data-find-student]');
  const studentSearchBox = await studentSearch.boundingBox();
  assert(studentSearchBox && Math.abs((studentSearchBox.y + studentSearchBox.height / 2) - (studentActionBox.y + studentActionBox.height / 2)) < 1);
  assert(studentSearchBox.x + studentSearchBox.width <= studentActionBox.x);
  assert((await studentSearch.getAttribute('placeholder'))?.trim());
  assert.equal(await main.getByText('Buscar aluno', { exact: true }).first().isVisible(), false);
  const beforeStudentDraft = (await apiState()).revision;
  await newStudent.click();
  assert.equal(await dialog.locator('[name="subject"]').count(), 0);
  assert.equal(await dialog.locator('[name="isFixed"]').count(), 0);
  assert.equal(await dialog.locator('[name="duration"]').inputValue(), '90');
  assert.equal(valueCents(moneyInput(9999)), 9999);
  await fill('name', 'Ana Rascunho');
  await page.touchscreen.tap(4, 4);
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await apiState()).revision, beforeStudentDraft);
  await newStudent.click();
  assert.equal(await dialog.locator('[name="name"]').inputValue(), '');
  await fill('name', 'Ana Exemplo');
  const studentPhone = '(85) 91234-0000';
  const payerPhone = '85912340001';
  const updatedContactPhone = '85912340002';
  await fill('phone', studentPhone);
  const studentPhoneButton = dialog.getByRole('button', { name: 'Ações para o telefone ' + studentPhone, exact: true });
  await verifyPhoneActions(studentPhoneButton, '5585912340000');
  await dismissPhoneActions();
  assert.equal(await dialog.locator('[name="phone"]').inputValue(), studentPhone);
  const studentAddress = 'Rua do Teste, 100';
  await fill('address', studentAddress);
  await dialog.getByLabel('Colégio', { exact: true }).selectOption({ label: school.name });
  await dialog.getByLabel('Valor padrão por hora em R$', { exact: true }).fill('120,00');
  const addContact = async (name, type) => {
    await dialog.getByText('Cadastrar contato', { exact: true }).click();
    await fill('newContactName', name);
    await fill('newContactPhone', payerPhone);
    await dialog.locator('[name="newContactPhone"]').press('Enter');
    const card = dialog.locator('[data-linked-contact]').filter({ hasText: name });
    await card.locator('[data-contact-type]').selectOption(type);
    return card;
  };
  const payer = await addContact('João Exemplo', 'pai');
  const other = await addContact('Luiza Exemplo', 'mae');
  const draftOtherId = await other.getAttribute('data-linked-contact');
  await other.locator('[name="financialContactId"]').check();
  await payer.locator('[name="financialContactId"]').check();
  assert.equal(await other.locator('[name="financialContactId"]').isChecked(), false);
  await other.locator('[data-edit-contact]').click();
  const contactEditor = page.getByRole('dialog', { name: 'Editar contato' });
  await contactEditor.locator('[name="name"]').fill('Maria Exemplo');
  await contactEditor.locator('[name="phone"]').fill(updatedContactPhone);
  await verifyPhoneActions(contactEditor.getByRole('button', { name: 'Ações para o telefone ' + updatedContactPhone, exact: true }), '5585912340002');
  await dismissPhoneActions();
  assert.equal(await contactEditor.locator('[name="phone"]').inputValue(), updatedContactPhone);
  await contactEditor.getByRole('button', { name: 'Atualizar na ficha', exact: true }).click();
  await contactEditor.waitFor({ state: 'hidden' });
  const updatedContact = dialog.locator('[data-linked-contact="' + draftOtherId + '"]');
  assert.match(await updatedContact.innerText(), /Maria Exemplo/);
  await updatedContact.getByText(updatedContactPhone, { exact: true }).waitFor();
  assert.equal(await updatedContact.locator('[data-contact-type]').inputValue(), 'mae');
  assert.equal(await payer.locator('[name="financialContactId"]').isChecked(), true);
  assert.equal((await apiState()).state.contacts.length, 0);
  await submit();
  await main.getByText('Ana Exemplo', { exact: true }).waitFor();
  const { students: [ana], contacts: firstContacts } = (await apiState()).state;
  const studentId = ana.id;
  const payerId = ana.financialContactId;
  const otherId = firstContacts.find(contact => contact.name === 'Maria Exemplo').id;
  assert.ok(payerId);
  assert.equal(ana.schoolId, school.id);
  assert(firstContacts.every(contact => contact.studentId === studentId));
  assert.deepEqual(ana.contactIds, [payerId, otherId]);
  assert.deepEqual(ana.contactTypes, { [payerId]: 'pai', [otherId]: 'mae' });
  const anaRow = main.locator('.student-row').filter({ has: page.getByRole('button', { name: 'Ana Exemplo', exact: true }) });
  await anaRow.click({ position: { x: 5, y: 5 } });
  assert.match(await dialog.innerText(), /Maria Exemplo · Mãe/);
  assert.match(await dialog.innerText(), /Responsável financeiro\s+João Exemplo/);
  await dialog.getByText(school.name, { exact: true }).waitFor();
  const savedPhoneNumber = dialog.locator('[data-phone-number]').filter({ hasText: studentPhone });
  await verifyPhoneActions(savedPhoneNumber, '5585912340000');
  await phoneActions.getByRole('button', { name: 'Copiar número', exact: true }).click();
  await page.waitForFunction(number => window.copiedPhoneForTest === number, studentPhone);
  if (await phoneActions.count()) await dismissPhoneActions();
  await verifyPhoneActions(dialog.locator('[data-phone-number]').filter({ hasText: updatedContactPhone }), '5585912340002');
  await dialog.getByRole('heading', { name: 'Ana Exemplo', exact: true }).tap();
  await phoneActions.waitFor({ state: 'hidden' });
  assert.equal(await dialog.count(), 1);
  await verifyPhoneActions(savedPhoneNumber, '5585912340000');
  await page.touchscreen.tap(4, 4);
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(new URL(page.url()).hash, '#students');

  await settingsNav.click();
  await schools.locator('summary').click();
  await schools.locator('li').filter({ has: page.getByRole('button', { name: 'Editar Colégio Horizonte', exact: true }) }).click({ position: { x: 5, y: 5 } });
  await fill('name', 'Colégio Horizonte de Fortaleza');
  await submit();
  await page.reload();
  await schools.locator('summary').click();
  await schools.getByText('Colégio Horizonte de Fortaleza', { exact: true }).waitFor();
  await nav('Alunos').click();
  await main.getByRole('button', { name: 'Ana Exemplo', exact: true }).click();
  await dialog.getByText('Colégio Horizonte de Fortaleza', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();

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
  const lessonLocation = dialog.locator('[name="location"]');
  const lessonAddress = dialog.locator('[name="address"]');
  assert.equal(await lessonLocation.inputValue(), 'presencial');
  assert.equal(await lessonAddress.inputValue(), studentAddress);
  const alternateAddress = 'Rua da Aula Avulsa, 32';
  await fill('address', alternateAddress);
  await lessonLocation.selectOption('online');
  assert.equal(await lessonAddress.isVisible(), false);
  await lessonLocation.selectOption('presencial');
  assert.equal(await lessonAddress.inputValue(), alternateAddress);
  await fill('date', past);
  await fill('time', '09:00');
  await submit();
  await openNewLesson();
  assert.equal(await lessonAddress.inputValue(), studentAddress);
  await dialog.locator('[name="subject"]').selectOption('Português');
  await lessonLocation.selectOption('online');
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
  assert.equal(lesson('09:00').address, alternateAddress);
  assert.equal(lesson('11:00').location, 'online');
  assert.equal(lesson('11:00').address, '');
  assert.equal(lesson('13:00').address, studentAddress);
  assert.equal((await apiState()).state.students[0].address, studentAddress);
  const dateTrigger = toolbar.locator('[data-date-trigger]');
  const datePicker = main.locator('#agenda-jump-panel');
  const pickerYear = datePicker.locator('[data-jump-year-label]');
  const pickerYearArrow = (direction) => datePicker.locator('[data-jump-year="' + direction + '"]');
  const pickerMonth = (value) => datePicker.locator('[data-jump-month="' + value + '"]');
  const selectedDate = () => monthGrid.locator('[data-day][aria-pressed="true"]').getAttribute('data-day');
  const jumpToDate = async (value) => {
    await dateTrigger.click();
    await datePicker.waitFor();
    const targetYear = Number(value.slice(0, 4));
    let shownYear = Number(await pickerYear.innerText());
    while (shownYear !== targetYear) {
      const direction = Math.sign(targetYear - shownYear);
      await pickerYearArrow(direction).click();
      const previousYear = shownYear;
      shownYear = Number(await pickerYear.innerText());
      assert.equal(shownYear, previousYear + direction);
    }
    await pickerMonth(value.slice(0, 7)).click();
    await datePicker.waitFor({ state: 'hidden' });
    if (await selectedDate() !== value) await monthDay(value).click();
  };
  const month = past.slice(0, 7);
  const [monthYear, monthNumber] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(monthYear, monthNumber, 0)).getUTCDate();
  const monthDates = Array.from({ length: lastDay }, (_, index) => month + '-' + String(index + 1).padStart(2, '0'));
  const nextMonth = addDays(monthDates.at(-1), 1).slice(0, 7);
  assert.equal(await monthGrid.locator('.agenda-month-weekday').count(), 7);
  const visibleDates = await monthGrid.locator('.agenda-month-day').evaluateAll((days) => days.map(({ dataset }) => dataset.day));
  assert.equal(visibleDates.length % 7, 0);
  assert.equal(new Date(visibleDates[0] + 'T12:00:00Z').getUTCDay(), 1);
  assert.deepEqual(visibleDates.filter((date) => date.startsWith(month + '-')), monthDates);
  assert.match(await monthDay(past).getAttribute('aria-label'), /, 3 aulas$/);
  assert.equal(await monthDayCount(past).innerText(), '3');

  await main.locator('[data-shift="1"]').click();
  assert.equal((await selectedDate()).slice(0, 7), nextMonth);
  await main.locator('[data-shift="-1"]').click();
  assert.equal((await selectedDate()).slice(0, 7), month);
  await monthDay(monthDates.find((date) => date !== past)).click();
  await main.locator('.agenda-day-panel .agenda-day-empty').waitFor();
  await monthDay(past).click();
  assert.equal(await monthDay(past).getAttribute('aria-pressed'), 'true');
  assert.equal(await monthGrid.locator('[data-day][tabindex="0"]').count(), 1);
  const followingDay = addDays(past, 1);
  await monthDay(past).press('ArrowRight');
  assert.equal(await monthDay(followingDay).getAttribute('aria-pressed'), 'true');
  await monthDay(followingDay).press('ArrowLeft');
  assert.equal(await monthDay(past).getAttribute('aria-pressed'), 'true');
  assert.equal(await main.locator('.agenda-day-panel [data-lesson]').count(), 3);

  await dateTrigger.tap();
  await datePicker.waitFor();
  assert.equal(await pickerMonth(month).getAttribute('aria-pressed'), 'true');
  await pickerMonth(month).tap();
  await datePicker.waitFor({ state: 'hidden' });
  assert.equal(await selectedDate(), past);
  assert.equal(await dateTrigger.evaluate(trigger => trigger === document.activeElement), true);

  const boundaryDecember = monthYear + '-12-18';
  const boundaryJanuary = (monthYear + 1) + '-01';
  await jumpToDate(boundaryDecember);
  await dateTrigger.tap();
  await datePicker.waitFor();
  assert.equal(await datePicker.locator('[data-jump-month]:visible').count(), 12);
  assert.equal(await pickerYear.innerText(), String(monthYear));
  await pickerYearArrow(1).tap();
  assert.equal(await pickerYear.innerText(), String(monthYear + 1));
  assert.equal(await selectedDate(), boundaryDecember);
  await pickerMonth(boundaryJanuary).tap();
  await datePicker.waitFor({ state: 'hidden' });
  assert.equal(await selectedDate(), today.startsWith(boundaryJanuary + '-') ? today : boundaryJanuary + '-01');
  assert.equal(await dateTrigger.evaluate(trigger => trigger === document.activeElement), true);
  await jumpToDate(past);

  const firstLessonCard = main.locator('.agenda-day-panel .agenda-event')
    .filter({ has: page.locator('[data-lesson="' + lesson('09:00').id + '"]') });
  const firstLessonButton = firstLessonCard.locator('[data-lesson]');
  const lessonTime = firstLessonCard.locator('.agenda-event-time strong');
  const lessonDetails = page.getByRole('dialog', { name: 'Ana Exemplo', exact: true });
  await lessonTime.scrollIntoViewIfNeeded();
  const timeBounds = await lessonTime.boundingBox();
  await page.touchscreen.tap(timeBounds.x + timeBounds.width / 2, timeBounds.y + timeBounds.height / 2);
  await lessonDetails.waitFor();
  await lessonDetails.getByRole('heading', { name: 'Ana Exemplo', exact: true }).tap();
  assert.equal(await lessonDetails.isVisible(), true);
  await page.touchscreen.tap(4, 4);
  await lessonDetails.waitFor({ state: 'hidden' });

  await firstLessonButton.press('Enter');
  await lessonDetails.waitFor();
  await page.keyboard.press('Escape');
  await lessonDetails.waitFor({ state: 'hidden' });
  assert.equal(await firstLessonButton.evaluate(button => button === document.activeElement), true);

  const tapMapLink = async (mapLink) => {
    await mapLink.evaluate(link => {
      link.addEventListener('click', event => {
        event.preventDefault();
        link.dataset.testMapTapped = 'true';
      }, { once: true });
    });
    await mapLink.tap();
    assert.equal(await mapLink.getAttribute('data-test-map-tapped'), 'true');
  };
  const mapLink = firstLessonCard.getByRole('link', { name: 'Abrir no Waze', exact: true });
  const mapHref = await mapLink.getAttribute('href');
  assert.equal(new URL(mapHref).origin + new URL(mapHref).pathname, 'https://waze.com/ul');
  assert.equal(new URL(mapHref).searchParams.get('q'), alternateAddress);
  assert.equal(new URL(mapHref).searchParams.get('navigate'), 'yes');
  await tapMapLink(mapLink);
  assert.equal(await lessonDetails.count(), 0);

  await firstLessonButton.tap();
  const addressLink = lessonDetails.locator('a.agenda-address');
  assert.equal((await addressLink.innerText()).trim(), alternateAddress);
  assert.equal(await addressLink.getAttribute('href'), mapHref);
  await tapMapLink(addressLink);
  assert.equal(await lessonDetails.isVisible(), true);
  await page.keyboard.press('Escape');
  await lessonDetails.waitFor({ state: 'hidden' });

  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.equal(await main.getByRole('button', { name: /^(Nova aula|Adicionar aula)$/ }).count(), 1);
  await newLesson.click();
  assert.equal(await dialog.locator('[name="date"]').inputValue(), past);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();

  await dateTrigger.press('Enter');
  await datePicker.waitFor();
  await pickerMonth(month).focus();
  await page.keyboard.press('Escape');
  await datePicker.waitFor({ state: 'hidden' });
  assert.equal(await dateTrigger.evaluate(trigger => trigger === document.activeElement), true);

  await dateTrigger.tap();
  await datePicker.waitFor();
  await page.touchscreen.tap(4, 4);
  await datePicker.waitFor({ state: 'hidden' });
  assert.equal(await selectedDate(), past);

  await createBlock.press('Enter');
  await dialog.getByRole('heading', { name: 'Bloquear horário', exact: true }).waitFor();
  assert.equal(await dialog.locator('[name="date"]').inputValue(), past);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  assert.equal(await createBlock.evaluate(trigger => trigger === document.activeElement), true);

  const weekday = new Date(today + 'T12:00:00Z').getUTCDay();
  const blockedDay = addDays(today, 8 - (weekday || 7));
  await createBlock.click();
  await fill('date', blockedDay);
  await fill('start', '08:30');
  await fill('end', '09:45');
  const allDay = dialog.getByRole('checkbox', { name: 'Bloquear o dia todo', exact: true });
  const blockStart = dialog.locator('[name="start"]');
  const blockEnd = dialog.locator('[name="end"]');
  await allDay.check();
  assert.equal(await blockStart.isVisible(), false);
  assert.equal(await blockEnd.isVisible(), false);
  assert.equal(await blockStart.isDisabled(), true);
  assert.equal(await blockEnd.isDisabled(), true);
  await allDay.uncheck();
  assert.equal(await blockStart.inputValue(), '08:30');
  assert.equal(await blockEnd.inputValue(), '09:45');
  await allDay.check();
  await submit();
  const blockedDate = (await apiState()).state.blocks.find((entry) => entry.date === blockedDay);
  assert.equal(blockedDate.start, '00:00');
  assert.equal(blockedDate.end, '24:00');
  const allDayCard = main.locator('.agenda-block').filter({
    has: page.locator('[data-block="' + blockedDate.id + '"]'),
  });
  await allDayCard.getByText('Dia todo', { exact: true }).waitFor();
  assert.equal(await main.locator('.agenda-slot').count(), 0);
  const assertBlockedDay = async (cell, selected) => {
    await cell.locator('.agenda-day-blocked-mark').waitFor();
    assert.match(await cell.getAttribute('class'), /\bis-blocked\b/);
    assert.match(await cell.getAttribute('aria-label'), /dia todo bloqueado/);
    assert.equal(await cell.getAttribute('aria-pressed'), String(selected));
  };
  await assertBlockedDay(monthDay(blockedDay), true);
  await monthDay(addDays(blockedDay, 1)).click();
  await assertBlockedDay(monthDay(blockedDay), false);
  await monthDay(blockedDay).click();
  await assertBlockedDay(monthDay(blockedDay), true);
  await allDayCard.locator('[data-block]').click();
  assert.equal(await allDay.isChecked(), true);
  assert.equal(await blockStart.isVisible(), false);
  assert.equal(await blockEnd.isVisible(), false);
  await allDay.uncheck();
  await fill('start', '08:30');
  await fill('end', '09:45');
  await submit();
  const assertPartialDay = async (cell) => {
    assert.doesNotMatch(await cell.getAttribute('class'), /\bis-blocked\b/);
    assert.doesNotMatch(await cell.getAttribute('aria-label'), /dia todo bloqueado/);
    assert.equal(await cell.locator('.agenda-day-blocked-mark').count(), 0);
  };
  await assertPartialDay(monthDay(blockedDay));
  await allDayCard.locator('[data-block]').click();
  await dialog.getByRole('button', { name: 'Remover bloqueio', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await jumpToDate(past);

  const dayHeading = main.locator('.agenda-day-heading time');
  assert.equal(await dayHeading.getAttribute('datetime'), past);
  await toolbar.locator('[data-today]').click();
  assert.equal(await dayHeading.getAttribute('datetime'), today);
  assert.equal(await monthDay(today).getAttribute('aria-current'), 'date');
  assert.equal(await monthDay(today).getAttribute('aria-pressed'), 'true');
  await jumpToDate(past);
  assert.equal(await dayHeading.getAttribute('datetime'), past);
  assert.equal(await monthDay(past).getAttribute('aria-pressed'), 'true');

  const lessonId = lesson('09:00').id;
  const reviewTab = main.locator('[data-lessons-tab="review"]');
  const historyTab = main.locator('[data-lessons-tab="history"]');
  const confirmFirstLesson = main.locator('[data-confirm="' + lessonId + '"]');
  const editFirstResult = main.locator('[data-review="' + lessonId + '"]');
  const waitForFirstLessonFocus = () => page.waitForFunction(
    id => [document.activeElement?.dataset.confirm, document.activeElement?.dataset.review].includes(id), lessonId
  );

  await firstLessonButton.click();
  await lessonDetails.getByRole('button', { name: 'A confirmar', exact: true }).click();
  await waitForView('Aulas');
  await confirmFirstLesson.waitFor();
  await waitForFirstLessonFocus();
  const [, lessonQuery] = new URL(page.url()).hash.split('?');
  assert.equal(new URLSearchParams(lessonQuery).get('lessonId'), lessonId);

  await page.goto(origin + '/#pending?lessonId=' + encodeURIComponent(lessonId));
  await page.waitForURL(url => url.hash.startsWith('#lessons?') && new URLSearchParams(url.hash.split('?')[1]).get('tab') === 'review');
  await waitForView('Aulas');
  assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('lessonId'), lessonId);
  await waitForFirstLessonFocus();
  assert.match(await reviewTab.innerText(), /3/);
  await historyTab.click();
  assert.equal(await confirmFirstLesson.isVisible(), false);
  await reviewTab.click();
  const beforeResultDraft = (await apiState()).revision;
  const resultDialog = page.getByRole('dialog', { name: 'Registrar resultado da aula', exact: true });
  await main.locator('[data-lesson-row="' + lesson('11:00').id + '"]').click({ position: { x: 5, y: 5 } });
  await resultDialog.waitFor();
  assert.equal((await apiState()).revision, beforeResultDraft);
  await resultDialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await resultDialog.waitFor({ state: 'hidden' });
  await confirmFirstLesson.click();
  await resultDialog.getByRole('heading', { name: 'Registrar resultado da aula', exact: true }).tap();
  assert.equal(await resultDialog.isVisible(), true);
  await fill('actualDuration', '90');
  await page.touchscreen.tap(4, 4);
  await resultDialog.waitFor({ state: 'hidden' });
  assert.equal((await apiState()).revision, beforeResultDraft);
  await confirmFirstLesson.click();
  const resultSubject = resultDialog.locator('[name="subject"]');
  const saveResult = resultDialog.getByRole('button', { name: 'Salvar resultado', exact: true });
  assert.equal(await resultSubject.locator('option:checked').innerText(), 'Selecione a matéria');
  await saveResult.click();
  await resultDialog.getByText('Selecione a matéria.', { exact: true }).waitFor();
  assert.equal(await resultSubject.evaluate((element) => element === document.activeElement), true);
  assert.equal((await apiState()).revision, beforeResultDraft);
  await resultSubject.selectOption('__other_subject__');
  await saveResult.click();
  await resultDialog.getByText('Informe o nome da matéria.', { exact: true }).waitFor();
  await fill('customSubject', 'Matemática');
  await fill('actualDuration', '45');
  assert.equal(await dialog.locator('[name="actualDuration"]').evaluate((input) => input.validity.stepMismatch), true);
  await fill('actualDuration', '60');
  assert.match(await dialog.locator('[name="chargeCents"]').inputValue(), /120[,.]00/);
  await submit();
  assert.match(await reviewTab.innerText(), /2/);
  assert.equal(await editFirstResult.isVisible(), false);
  await historyTab.click();
  assert.equal(await main.locator('[data-confirm]').first().isVisible(), false);
  const historyStudent = main.locator('[data-history-student]');
  assert.deepEqual(await searchGeometry('[data-history-student]'), financeSearchGeometry);
  await historyStudent.fill('Aluno inexistente');
  assert.equal(await editFirstResult.isVisible(), false);
  assert.equal(await historyStudent.evaluate(input => input === document.activeElement), true);
  await historyStudent.fill('Aná');
  await editFirstResult.waitFor();
  await historyStudent.fill('Ana');
  await editFirstResult.waitFor();
  await main.locator('[data-lesson-row="' + lessonId + '"]').click({ position: { x: 5, y: 5 } });
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await historyStudent.inputValue(), 'Ana');
  await editFirstResult.click();
  assert.equal(await dialog.locator('[name="subject"]').inputValue(), 'Matemática');
  assert.equal(await dialog.locator('[name="actualDuration"]').inputValue(), '60');
  await fill('actualDuration', '90');
  await submit();
  assert.equal(await historyStudent.inputValue(), 'Ana');
  assert.equal((await apiState()).state.lessons.find((entry) => entry.id === lesson('09:00').id).chargeCents, 18000);
  await editFirstResult.click();
  await dialog.getByRole('button', { name: 'Desfazer confirmação', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await confirmFirstLesson.waitFor();
  await waitForFirstLessonFocus();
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
  await historyTab.click();
  assert.equal(await main.locator('[data-confirm="' + replacement.id + '"]').isVisible(), false);
  for (const label of ['Realizada', 'Cancelada', 'Remarcada']) {
    await main.getByText(label, { exact: true }).waitFor();
  }

  await nav('Agenda').click();
  assert.equal(await monthDayCount(past).innerText(), '1');
  assert.match(await monthDay(past).getAttribute('aria-label'), /, 1 aula$/);
  const adjacent = addDays(past, new Date(past + 'T12:00:00Z').getUTCDay() === 0 ? -1 : 1);
  await monthDay(adjacent).waitFor();
  assert.equal(await monthDayCount(adjacent).count(), 0);

  await nav('Cobrar').click();
  await waitForView('Cobranças');
  const billingCard = main.locator('.billing-group[data-billing-student]');
  const billingMonths = main.locator('section.billing-month[data-billing-month]');
  const billingStudent = (id, month) => (month ? billingMonths.and(main.locator(`[data-billing-month="${month}"]`)) : main)
    .locator('.billing-group[data-billing-student="' + id + '"]');
  const billingBalances = async (rows) => (await rows.locator('.billing-balance').allTextContents()).map(valueCents);
  const financeSearch = main.locator('[data-finance-search]');
  const financeQueue = main.locator('[data-finance-tab="queue"]');
  const financeHistory = main.locator('[data-finance-tab="history"]');
  const financeTotal = async () => (await main.locator('[data-finance-total]').innerText()).replace(/\s+/g, ' ');
  const reportBuilder = page.getByRole('dialog', { name: 'Preparar cobrança', exact: true });
  const reportPreview = page.getByRole('dialog', { name: /^Cobrança de / });
  const receiptPreview = page.getByRole('dialog', { name: /^Pagamento de / });
  const reportPayer = reportBuilder.locator('[name="payer"]');
  const reportPayerName = reportBuilder.locator('[data-report-payer-name]');
  const reportMonth = reportBuilder.locator('[name="month"]');
  const reportLessons = reportBuilder.locator('[data-report-lesson]');
  const reportMeta = reportPreview.locator('.statement-meta dd');
  const statementLessons = reportPreview.locator('.statement-detail');
  const reviewReport = reportBuilder.getByRole('button', { name: 'Revisar cobrança', exact: true });
  const paymentDialog = page.getByRole('dialog', { name: 'Registrar pagamento', exact: true });
  const confirmPayment = paymentDialog.getByRole('button', { name: 'Confirmar pagamento', exact: true });
  const closeDialog = (target) => target.getByRole('button', { name: 'Fechar', exact: true }).click();
  const openReport = async (id = studentId, month) => {
    await billingStudent(id, month).locator('[data-charge-student]').click();
    await reportBuilder.waitFor();
  };
  const backToReport = async () => {
    await reportPreview.getByRole('button', { name: /Voltar/ }).click();
    await reportBuilder.waitFor();
  };
  const closeReport = () => closeDialog(reportBuilder);
  await billingCard.getByRole('heading', { name: 'Ana Exemplo', exact: true }).waitFor();
  assert.match(await billingCard.innerText(), /2 aulas/);
  assert.equal(await billingCard.locator('table, [data-payment]').count(), 0);
  assert.equal(await main.locator('[data-charge-pay]').count(), 0);
  assert.match(await financeQueue.innerText(), /A cobrar/);
  const legacyReceipt = { lessonId: lesson('09:00').id, date: today, amountCents: 3000 };
  const beforeLegacy = await apiState();
  const legacyWrite = await context.request.post('/api/actions', { headers, data: {
    action: 'payment.add', data: legacyReceipt, revision: beforeLegacy.revision, requestId: randomUUID()
  } });
  assert.equal(legacyWrite.status(), 409);
  assert.equal((await apiState()).revision, beforeLegacy.revision);
  await seedLegacyPayments([legacyReceipt]);
  await page.reload();
  const [partialReceipt] = (await apiState()).state.payments;
  assert.equal(partialReceipt.amountCents, 3000);
  assert.equal(partialReceipt.lessonId, lesson('09:00').id);
  await billingStudent(studentId).click({ position: { x: 5, y: 5 } });
  await reportBuilder.waitFor();
  await reportBuilder.getByText('Ana Exemplo', { exact: true }).waitFor();
  assert.equal(await reportBuilder.locator('[name="student"]').count(), 0);
  assert.equal(await reportPayerName.innerText(), 'João Exemplo');
  assert.equal(await reportPayer.isVisible(), false);
  assert.equal(await reportLessons.count(), 2);
  assert.equal(await reportBuilder.locator('[data-report-lesson]:checked').count(), 2);
  await reportBuilder.locator('[data-report-all]').uncheck();
  assert.equal(await reviewReport.isDisabled(), true);
  await reportBuilder.locator('[data-report-all]').check();
  assert.match(await reportBuilder.locator('.report-lesson small').first().innerText(), /^\d{2}\/\d{2} às \d{2}:\d{2}/);
  await reviewReport.click();
  await reportPreview.locator('[data-download]').waitFor();
  assert.equal(await reportPreview.getByText('Ajustes → Pix nos relatórios', { exact: true }).count(), 0);
  assert.equal(await statementLessons.evaluate(element => element.open), false);
  assert.equal(await statementLessons.locator('ul').isVisible(), false);
  assert.match(await reportMeta.nth(2).innerText(), /^\d{2}\/\d{2}(?: a \d{2}\/\d{2})?$/);
  await statementLessons.locator('summary').click();
  assert.match(await statementLessons.locator('li p').first().innerText(), /^\d{2}\/\d{2} às \d{2}:\d{2}/);
  await backToReport();
  await closeReport();

  await settingsNav.click();
  const pix = { key: '+5585912340000', name: 'Mel Exemplo', city: 'Fortaleza' };
  await main.getByRole('heading', { name: 'Pix nos relatórios' }).waitFor();
  const pixCity = main.getByLabel('Cidade do titular', { exact: true });
  assert.equal(await pixCity.inputValue(), 'Fortaleza');
  await main.locator('[name="pixKey"]').fill('123');
  await main.locator('[name="pixName"]').fill(pix.name);
  await pixCity.clear();
  const savePix = main.getByRole('button', { name: 'Salvar ajustes', exact: true });
  await savePix.click();
  await main.locator('[data-error]').getByText('Confira a chave Pix. Para celular, informe o número com DDD.').waitFor();
  await main.locator('[name="pixKey"]').fill('85912340000');
  await savePix.click();
  await page.locator('#toast').getByText('Ajustes salvos.').waitFor();
  assert.deepEqual((await apiState()).state.settings.pix, pix);

  await nav('Cobrar').click();
  const beforePreview = await apiState();
  await page.evaluate(() => {
    window.previousShareDescriptors = {
      share: Object.getOwnPropertyDescriptor(navigator, 'share'),
      canShare: Object.getOwnPropertyDescriptor(navigator, 'canShare'),
    };
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: ({ files }) => files?.length === 1 });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files, text }) => {
      window.sharedBillingReport = { name: files[0].name, header: await files[0].slice(0, 5).text(), text };
    } });
  });
  await openReport();
  await reviewReport.click();
  await reportPreview.locator('[data-download]').waitFor();
  assert.equal(await reportPreview.getByText('O PDF inclui Pix com o valor a pagar.', { exact: true }).count(), 0);
  assert.equal(await reportPreview.getByText('Visualizar PDF', { exact: true }).count(), 0);
  assert.equal(await statementLessons.evaluate(element => element.open), false);
  assert.match((await reportPreview.locator('.statement-total').innerText()).replace(/\s+/g, ' '), /R\$ 270,00/);
  assert.equal(await reportMeta.nth(0).innerText(), 'Ana Exemplo');
  assert.equal(await reportMeta.nth(1).innerText(), 'João Exemplo');
  assert.doesNotMatch(await reportPreview.innerText(), /Maria Exemplo/);
  const whatsapp = reportPreview.getByRole('link', { name: 'Baixar e abrir WhatsApp', exact: true });
  const chatUrl = new URL(await whatsapp.getAttribute('href'));
  assert.equal(chatUrl.origin + chatUrl.pathname, 'https://wa.me/5585912340001');
  const message = chatUrl.searchParams.get('text');
  assert.match(message, /^Olá, João Exemplo! Tudo bem\?/);
  assert.match(message, /aulas de Ana Exemplo/);
  assert.match(message, /R\$ 270,00/);
  assert.match(message, /\d{2}\/\d{2}\/\d{4}/);
  assert.match(message, /Obrigada!\nMelissa$/);
  await reportPreview.getByRole('button', { name: 'Compartilhar mensagem e PDF', exact: true }).click();
  await page.waitForFunction(() => window.sharedBillingReport);
  assert.deepEqual(await page.evaluate(() => window.sharedBillingReport), {
    name: 'agenda-sanders-relatorio-de-aulas-' + today + '.pdf', header: '%PDF-', text: message,
  });
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: async () => { throw new DOMException('Cancelado', 'AbortError'); } }));
  await reportPreview.getByRole('button', { name: 'Compartilhar mensagem e PDF', exact: true }).click();
  assert.equal(await reportPreview.locator('[data-pdf-status]').innerText(), '');
  assert.equal((await apiState()).revision, beforePreview.revision);
  await context.route('https://wa.me/**', route => route.fulfill({ body: 'Conversa de teste' }));
  const [reportDownload, chatPage] = await Promise.all([
    page.waitForEvent('download'), context.waitForEvent('page'), whatsapp.click()
  ]);
  await chatPage.waitForURL(chatUrl.href);
  await chatPage.close();
  assert.match(reportDownload.suggestedFilename(), /^agenda-sanders-relatorio-de-aulas-\d{4}-\d{2}-\d{2}\.pdf$/);
  await reportDownload.saveAs(join(report, 'relatorio-ficticio.pdf'));
  assert.equal((await apiState()).revision, beforePreview.revision);
  await backToReport();
  await closeReport();
  await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false }));
  await openReport();
  await reviewReport.click();
  await reportPreview.locator('[data-download]').waitFor();
  assert.equal(await reportPreview.getByRole('button', { name: 'Compartilhar mensagem e PDF', exact: true }).count(), 0);
  assert.equal(await reportPreview.getByRole('link', { name: 'Baixar e abrir WhatsApp', exact: true }).isVisible(), true);
  await backToReport();
  await closeReport();
  await page.evaluate(() => {
    for (const name of ['share', 'canShare']) {
      const descriptor = window.previousShareDescriptors[name];
      if (descriptor) Object.defineProperty(navigator, name, descriptor);
      else delete navigator[name];
    }
    delete window.previousShareDescriptors;
  });

  await nav('Alunos').click();
  await main.getByRole('button', { name: 'Editar ficha' }).click();
  await dialog.locator('[name="active"]').selectOption('false');
  await submit();
  await main.getByRole('button', { name: 'Ver histórico' }).click();
  const studentHistory = dialog.locator('.student-history[open]');
  await studentHistory.waitFor();
  const historyMonth = studentHistory.locator('[data-student-history-month]');
  if (await historyMonth.isVisible()) await historyMonth.selectOption(past.slice(0, 7));
  assert.match(await dialog.innerText(), /Matemática/);
  assert.match(await dialog.innerText(), /Português/);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  assert.equal(await main.getByRole('button', { name: 'Agendar aula', exact: true }).count(), 0);

  await page.locator('.mobile-actions [data-view="settings"]').click();
  await waitForView('Ajustes');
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
  const currentStudent = base.state.students.find(student => student.id === studentId);
  const one = {
    action: 'student.save', data: { ...currentStudent, phone: '00000000011' },
    requestId: randomUUID(), revision: base.revision
  };
  const two = { ...one, requestId: randomUUID(), data: { ...currentStudent, phone: '00000000012' } };
  const concurrent = await Promise.all([one, two].map((data) => context.request.post('/api/actions', { data, headers })));
  assert.deepEqual(concurrent.map((response) => response.status()).sort(), [200, 409]);
  const winner = concurrent[0].status() === 200 ? one : two;
  const retry = await context.request.post('/api/actions', { data: winner, headers });
  assert.equal(retry.status(), 200);
  const afterRetry = await apiState();
  assert.equal(afterRetry.revision, base.revision + 1);
  assert.equal(afterRetry.state.students.find(student => student.id === studentId).phone, winner.data.phone);

  await page.reload();
  await nav('Alunos').click();
  await main.getByRole('button', { name: 'Novo aluno', exact: true }).click();
  await fill('name', 'Bruno Exemplo');
  await fill('duration', '60');
  await fill('rate', '60,00');
  assert.equal(await dialog.getByText('Vincular contato existente', { exact: true }).count(), 0);
  const siblingPayer = await addContact('João Exemplo', 'pai');
  await siblingPayer.locator('[name="financialContactId"]').check();
  await submit();
  const siblingState = (await apiState()).state;
  const sibling = siblingState.students.find((student) => student.name === 'Bruno Exemplo');
  const siblingPayerId = sibling.financialContactId;
  assert.ok(siblingPayerId);
  assert.notEqual(siblingPayerId, payerId);
  assert.equal(siblingState.contacts.find(contact => contact.id === siblingPayerId).studentId, sibling.id);
  const siblingLesson = await writeAction('lesson.create', {
    studentId: sibling.id, date: past, time: '15:00', subject: 'Ciências',
  });
  await writeAction('lesson.resolve', { id: siblingLesson.lessons[0].id, status: 'completed' });
  await page.reload();
  await nav('Cobrar').click();
  assert.equal(await billingCard.count(), 2);
  await main.getByRole('heading', { name: 'Bruno Exemplo', exact: true }).waitFor();
  await main.getByRole('heading', { name: 'Ana Exemplo', exact: true }).waitFor();
  await openReport(studentId);
  assert.equal(await reportPayerName.innerText(), 'João Exemplo');
  assert.equal(await reportPayer.isVisible(), false);
  assert.equal(await reportLessons.count(), 2);
  await reportLessons.first().uncheck();
  await reviewReport.click();
  await statementLessons.locator('summary').click();
  assert.match(await reportPreview.innerText(), /João Exemplo/);
  assert.equal(await reportPreview.locator('.statement-list li').count(), 1);
  assert.doesNotMatch(await reportPreview.innerText(), /Bruno Exemplo|Ciências/);
  await page.touchscreen.tap(4, 4);
  await reportPreview.waitFor({ state: 'hidden' });
  assert.equal(await dialog.count(), 1);
  await reportBuilder.getByText('Ana Exemplo', { exact: true }).waitFor();
  assert.equal(await reportLessons.first().isChecked(), false);
  await closeReport();

  await writeAction('student.save', { ...sibling, financialContactId: null });
  const lastMonthEnd = addDays(today.slice(0, 8) + '01', -1);
  const selfPaidLesson = await writeAction('lesson.create', {
    studentId: sibling.id, date: addDays(lastMonthEnd, -7), time: '10:00', subject: 'Biologia',
  });
  await writeAction('lesson.resolve', { id: selfPaidLesson.lessons[0].id, status: 'completed' });
  await page.reload();
  await waitForView('Cobranças');
  const siblingCard = billingStudent(sibling.id);
  const siblingLessonMonth = past.slice(0, 7);
  const selfPaidMonth = lastMonthEnd.slice(0, 7);
  const siblingRowCount = siblingLessonMonth === selfPaidMonth ? 1 : 2;
  assert.equal(await siblingCard.count(), siblingRowCount);
  assert.equal(await billingCard.count(), siblingRowCount + 1);
  assert.deepEqual(await billingBalances(siblingCard), siblingRowCount === 1 ? [12000] : [6000, 6000]);
  assert.equal(await main.getByRole('button', { name: 'Montar relatório', exact: true }).count(), 0);
  await financeSearch.fill('Ninguém');
  assert.equal(await billingCard.count(), 0);
  assert.equal(await billingMonths.count(), 0);
  assert.equal(await financeSearch.evaluate((input) => document.activeElement === input), true);
  await financeSearch.fill('Brúno');
  assert.deepEqual(await billingCard.getByRole('heading').allTextContents(), Array(siblingRowCount).fill('Bruno Exemplo'));
  await openReport(sibling.id, selfPaidMonth);
  await reportBuilder.getByText('Bruno Exemplo', { exact: true }).waitFor();
  assert.equal(await reportMonth.inputValue(), selfPaidMonth);
  assert.equal(await reportPayer.isVisible(), true);
  assert.equal(await reportPayer.inputValue(), '');
  assert.equal(await reviewReport.isDisabled(), true);
  await reportPayer.selectOption('s:' + sibling.id);
  assert.equal(await reportLessons.count(), 1);
  await reviewReport.click();
  await reportPreview.locator('[data-download]').waitFor();
  assert.equal(await reportMeta.nth(0).innerText(), 'Bruno Exemplo');
  assert.equal(await reportMeta.nth(1).innerText(), 'Bruno Exemplo');
  assert.equal(await reportPreview.locator('[data-whatsapp-report]').count(), 0);
  await statementLessons.locator('summary').click();
  assert.match(await reportPreview.innerText(), /Biologia/);
  assert.doesNotMatch(await reportPreview.innerText(), /Ciências|Ana Exemplo/);
  await backToReport();
  await reportBuilder.getByText('Bruno Exemplo', { exact: true }).waitFor();
  assert.equal(await reportPayer.inputValue(), 's:' + sibling.id);
  await reportPayer.selectOption({ label: 'João Exemplo' });
  assert.equal(await reportPayer.inputValue(), 'c:' + siblingPayerId);
  assert.equal(await reportMonth.inputValue(), selfPaidMonth);
  if (siblingLessonMonth !== selfPaidMonth) {
    assert.equal(await reportLessons.count(), 0);
    assert.equal(await reviewReport.isDisabled(), true);
    await reportMonth.selectOption(siblingLessonMonth);
  }
  assert.equal(await reportLessons.count(), 1);
  await reviewReport.click();
  await reportPreview.locator('[data-download]').waitFor();
  assert.equal(await reportMeta.nth(0).innerText(), 'Bruno Exemplo');
  assert.equal(await reportMeta.nth(1).innerText(), 'João Exemplo');
  await statementLessons.locator('summary').click();
  const historyReport = await reportPreview.innerText();
  assert.match(historyReport, /Ciências/);
  assert.match(historyReport, /Bruno Exemplo/);
  assert.doesNotMatch(historyReport, /Ana Exemplo|Biologia/);
  await backToReport();
  assert.equal(await reportPayer.inputValue(), 'c:' + siblingPayerId);
  await closeReport();
  assert.equal(await financeSearch.inputValue(), 'Brúno');
  await financeSearch.clear();
  assert.equal(await billingCard.count(), siblingRowCount + 1);

  const oldLessonId = selfPaidLesson.lessons[0].id;
  await seedLegacyPayments([
    { lessonId: oldLessonId, date: lastMonthEnd, amountCents: 2000 },
    { lessonId: oldLessonId, date: today, amountCents: 1000 },
  ]);
  await page.reload();
  assert.match(await financeTotal(), /R\$\s*360,00/);
  await financeSearch.fill('Ana');
  assert.match(await financeTotal(), /R\$\s*270,00/);
  await financeSearch.fill('Bruno');
  assert.match(await financeTotal(), /R\$\s*90,00/);

  await nav('Receber').click();
  await waitForView('Recebimentos');
  assert.match(await financeQueue.innerText(), /A receber/);
  assert.equal(await main.locator('[data-charge-pay], [data-charge-student], [data-payment-history]').count(), 0);
  await financeHistory.click();
  await financeSearch.fill('Ana');
  assert.equal(await billingStudent(sibling.id).count(), 0);
  await billingStudent(studentId).locator('[data-payment-history="' + partialReceipt.id + '"]').click();
  await receiptPreview.getByRole('heading', { name: 'Pagamento de Ana Exemplo', exact: true }).waitFor();
  assert.match(await receiptPreview.innerText(), /R\$\s*30,00/);
  assert.equal(await receiptPreview.locator('[data-payment-undo]').count(), 1);
  await closeDialog(receiptPreview);

  await nav('Resumo').click();
  await waitForView('Indicadores');
  const insightPeriod = main.locator('.insight-period');
  const periodTrigger = insightPeriod.locator('summary');
  const periodLabel = insightPeriod.locator('[data-insight-period-label]');
  const monthOption = (month) => insightPeriod.locator(`[data-insight-month="${month}"]`);
  const isPeriodOpen = () => insightPeriod.evaluate((details) => details.open);
  const metricCards = main.locator('.insight-metrics .metric');
  const metricCard = (label) => metricCards.filter({ has: page.getByText(label, { exact: true }) });
  const metricValue = async (label) => metricCard(label).locator('strong').innerText();
  const { state: insightState } = await apiState();
  const assertMetrics = async (start, end) => {
    const lessons = insightState.lessons.filter((item) => item.status !== 'scheduled' && item.date >= start && item.date <= end);
    const ids = new Set(lessons.map((item) => item.id));
    const totalCents = lessons.reduce((sum, item) => sum + (item.chargeCents ?? 0), 0);
    const receivedCents = insightState.payments.reduce((sum, payment) => ids.has(payment.lessonId) ? sum + payment.amountCents : sum, 0);
    const rescheduled = lessons.filter((item) => item.status === 'rescheduled').length;
    assert.equal(await metricCards.count(), 8);
    assert.equal(valueCents(await metricValue('Total do período')), totalCents);
    assert.equal(valueCents(await metricValue('Recebido')), receivedCents);
    assert.equal(valueCents(await metricValue('Em aberto')), totalCents - receivedCents);
    assert.equal(await metricValue('Remarcações'), String(rescheduled));
    if (lessons.length) {
      const rate = (rescheduled / lessons.length).toLocaleString('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
      assert((await metricCard('Remarcações').innerText()).includes(rate));
    }
    return receivedCents;
  };
  const assertRange = async (start, end) => {
    const formatted = (date) => date.split('-').reverse().join('/');
    assert.equal(await main.locator('[data-insight-range]').textContent(), formatted(start) + ' a ' + formatted(end));
  };
  const monthTitle = (month) => new Intl.DateTimeFormat('pt-BR', {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(month + '-01T12:00:00Z'));
  const currentMonth = today.slice(0, 7);
  const [currentYearNumber, currentMonthNumber] = currentMonth.split('-').map(Number);
  const currentMonthEnd = new Date(Date.UTC(currentYearNumber, currentMonthNumber, 0)).toISOString().slice(0, 10);
  assert.equal(await isPeriodOpen(), false);
  assert.equal((await periodLabel.innerText()).toLocaleLowerCase('pt-BR'), monthTitle(currentMonth));
  const currentMonthStart = currentMonth + '-01';
  await assertRange(currentMonthStart, currentMonthEnd);
  const currentReceived = await assertMetrics(currentMonthStart, currentMonthEnd);
  const trend = main.locator('[data-insight-trend]');
  const lessonTrend = trend.locator('[data-insight-trend-mode="lessons"]');
  const receivedTrend = trend.locator('[data-insight-trend-mode="received"]');
  const trendPoints = trend.locator('[data-insight-trend-point]');
  const assertReceivedTrend = async (expectedCents) => {
    const values = await trendPoints.evaluateAll((buttons) => buttons.map((button) => button.dataset.value));
    assert.equal(values.reduce((sum, value) => sum + valueCents(value), 0), expectedCents);
    return values;
  };
  assert.equal(await lessonTrend.getAttribute('aria-pressed'), 'true');
  await receivedTrend.click();
  assert.equal(await receivedTrend.getAttribute('aria-pressed'), 'true');
  assert.equal(await receivedTrend.evaluate((button) => button === document.activeElement), true);
  await assertReceivedTrend(currentReceived);

  const lastMonth = lastMonthEnd.slice(0, 7);
  await periodTrigger.click();
  assert.equal(await monthOption(currentMonth).getAttribute('aria-pressed'), 'true');
  await insightPeriod.locator('[data-insight-year="-1"]').click();
  assert(await monthOption(`${currentYearNumber - 1}-${currentMonth.slice(5)}`).isVisible());
  assert.equal(valueCents(await metricValue('Recebido')), currentReceived);
  if (lastMonth.slice(0, 4) === currentMonth.slice(0, 4)) {
    await insightPeriod.locator('[data-insight-year="1"]').click();
  }
  await monthOption(lastMonth).click();
  assert.equal(await isPeriodOpen(), false);
  assert.equal((await periodLabel.innerText()).toLocaleLowerCase('pt-BR'), monthTitle(lastMonth));
  const lastMonthStart = lastMonth + '-01';
  await assertRange(lastMonthStart, lastMonthEnd);
  const previousReceived = await assertMetrics(lastMonthStart, lastMonthEnd);
  assert.equal(await receivedTrend.getAttribute('aria-pressed'), 'true');
  await assertReceivedTrend(previousReceived);

  await periodTrigger.click();
  await insightPeriod.locator('[data-insight-custom]').click();
  const rangeStart = insightPeriod.locator('[name="start"]');
  const rangeEnd = insightPeriod.locator('[name="end"]');
  await rangeStart.fill(today);
  await rangeStart.press('Tab');
  assert(await insightPeriod.locator('[data-error]').isVisible());
  await assertRange(lastMonthStart, lastMonthEnd);
  assert.equal(valueCents(await metricValue('Recebido')), previousReceived);

  const customStart = addDays(lastMonthEnd, -7);
  await rangeStart.fill(customStart);
  await rangeEnd.fill(today);
  await rangeEnd.press('Tab');
  assert.equal(await isPeriodOpen(), true);
  await assertRange(customStart, today);
  const customReceived = await assertMetrics(customStart, today);
  assert.equal(customReceived, 6000);
  assert.equal(await main.getByRole('button', { name: 'Aplicar período', exact: true, includeHidden: true }).count(), 0);
  const chartValues = await assertReceivedTrend(customReceived);
  const paidPointIndex = chartValues.findIndex((value) => valueCents(value) > 0);
  assert(paidPointIndex >= 0);
  await trendPoints.nth(paidPointIndex).click();
  assert.equal(valueCents(await trend.locator('[data-insight-trend-value]').innerText()), valueCents(chartValues[paidPointIndex]));
  await periodTrigger.click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  const monthlyStudent = await writeAction('student.save', { name: 'Carla Exemplo', duration: 60, rateCents: 5000 });
  const earlierMonth = addDays(lastMonthEnd.slice(0, 8) + '01', -1).slice(0, 7);
  const addCharge = async (date) => {
    const { lessons: [entry] } = await writeAction('lesson.create', { studentId: monthlyStudent.id, date, time: '07:00', subject: 'Matemática' });
    await writeAction('lesson.resolve', { id: entry.id, status: 'completed', chargeCents: 5000 });
    return entry.id;
  };
  const monthlyIds = [];
  for (let day = 1; day <= 20; day += 1) {
    monthlyIds.push(await addCharge(earlierMonth + '-' + String(day).padStart(2, '0')));
  }
  const otherMonthId = await addCharge(addDays(lastMonthEnd, -10));
  await page.reload();
  await nav('Cobrar').click();
  const monthCard = billingStudent(monthlyStudent.id);
  const monthlyCharge = (state) => state.billingCharges.find((charge) => charge.studentId === monthlyStudent.id && !charge.cancelledAt);
  const assertFinanceBadge = async (menu, expected) => {
    const badge = nav(menu).locator('.nav-count');
    assert.equal(await badge.count(), 1);
    assert.equal(await badge.isVisible(), expected > 0);
    if (expected) assert.equal(await badge.innerText(), String(expected));
  };
  const reviewMonthCharge = async (month) => {
    await openReport(monthlyStudent.id, month);
    assert.equal(await reportMonth.inputValue(), month);
    await reviewReport.click();
    await reportPreview.locator('[data-download]').waitFor();
  };
  const markSent = async () => {
    await reportPreview.locator('[data-mark-sent]').click();
    await reportPreview.waitFor({ state: 'hidden' });
    await reportBuilder.waitFor({ state: 'hidden' });
  };
  const openCharge = (id) => monthCard.locator('[data-charge-details="' + id + '"]').click();
  const payCharge = (id) => monthCard.locator('[data-charge-pay="' + id + '"]').click();
  const downloadChargePdf = async () => {
    const link = reportPreview.getByRole('link', { name: 'Baixar PDF', exact: true });
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    const pdf = (await readFile(await download.path())).toString('latin1');
    assert.match(pdf, /^%PDF-/);
    // jsPDF assigns fresh metadata to each generated file.
    const content = pdf.replace(/^\/(?:CreationDate|ID) .+$/gm, '');
    return { filename: download.suggestedFilename(), hash: createHash('sha256').update(content, 'latin1').digest('hex') };
  };
  const undo = async (detail, selector, label) => {
    await detail.locator(selector).click();
    const confirmation = page.getByRole('dialog', { name: label, exact: true });
    await confirmation.getByRole('button', { name: label, exact: true }).click();
    await confirmation.waitFor({ state: 'hidden' });
    await detail.waitFor({ state: 'hidden' });
  };

  const listedMonths = await billingMonths.evaluateAll(groups => groups.map(group => group.dataset.billingMonth));
  assert.deepEqual(listedMonths, [...listedMonths].sort());
  assert.deepEqual(await billingBalances(monthCard), [100_000, 5000]);
  const previousMonthCount = await billingMonths.and(main.locator(`[data-billing-month="${lastMonth}"]`)).locator('.billing-group').count();
  await assertFinanceBadge('Cobrar', previousMonthCount);
  await openReport(monthlyStudent.id, lastMonth);
  assert.equal(await reportMonth.inputValue(), lastMonth);
  assert.equal(await reportLessons.count(), 1);
  assert.equal(await reportLessons.first().inputValue(), otherMonthId);
  await reportMonth.selectOption('all');
  assert.equal(await reportLessons.count(), 21);
  await closeReport();

  await openReport(monthlyStudent.id, earlierMonth);
  assert.equal(await reportPayerName.innerText(), 'O próprio aluno');
  assert.equal(await reportPayer.isVisible(), false);
  assert.equal(await reportMonth.inputValue(), earlierMonth);
  assert.equal(await reportLessons.count(), 20);
  const beforeMonthCharge = await apiState();
  await reviewReport.click();
  await reportPreview.locator('[data-download]').waitFor();
  const originalMonthPdf = await downloadChargePdf();
  assert.equal((await apiState()).revision, beforeMonthCharge.revision);
  assert.equal(monthlyCharge(beforeMonthCharge.state), undefined);
  await markSent();
  const afterMonthCharge = await apiState();
  assert.equal(afterMonthCharge.revision, beforeMonthCharge.revision + 1);
  const sent = monthlyCharge(afterMonthCharge.state);
  assert.ok(sent);
  assert.equal(sent.sentDate, today);
  assert.deepEqual(sent.pix, pix);
  assert.equal(sent.amountCents, 100_000);
  assert.deepEqual(new Set(sent.items.map((item) => item.id)), new Set(monthlyIds));
  assert.equal(afterMonthCharge.state.payments.length, beforeMonthCharge.state.payments.length);
  assert.equal(await billingStudent(monthlyStudent.id, earlierMonth).count(), 0);
  assert.deepEqual(await billingBalances(monthCard), [5000]);
  await assertFinanceBadge('Cobrar', previousMonthCount);
  await financeHistory.click();
  await monthCard.locator('[data-charge-details="' + sent.id + '"]').waitFor();
  assert.equal(await main.locator('[data-charge-pay], [data-payment-history]').count(), 0);
  await monthCard.locator('[data-charge-details="' + sent.id + '"]').locator('xpath=ancestor::li').click({ position: { x: 5, y: 5 } });
  await reportPreview.waitFor();
  await closeDialog(reportPreview);

  await nav('Receber').click();
  await waitForView('Recebimentos');
  assert.equal(await main.locator('[data-charge-student]').count(), 0);
  assert.match(await financeTotal(), /R\$\s*1\.000,00/);
  const openReceiptsCount = await main.locator('[data-charge-pay]').count();
  await assertFinanceBadge('Receber', openReceiptsCount);
  await monthCard.locator('[data-charge-pay="' + sent.id + '"]').locator('xpath=ancestor::li').click({ position: { x: 5, y: 5 } });
  assert.match(await paymentDialog.locator('[data-batch-summary]').innerText(), /20 aulas.*1\.000,00/);
  await paymentDialog.getByRole('heading', { name: 'Registrar pagamento', exact: true }).tap();
  assert.equal(await paymentDialog.isVisible(), true);
  await fill('amount', '900,00');
  await page.touchscreen.tap(4, 4);
  await paymentDialog.waitFor({ state: 'hidden' });
  assert.equal((await apiState()).revision, afterMonthCharge.revision);
  await payCharge(sent.id);
  assert.equal(valueCents(await paymentDialog.locator('[name="amount"]').inputValue()), 100000);
  await confirmPayment.click();
  await paymentDialog.waitFor({ state: 'hidden' });
  const afterMonthReceipt = await apiState();
  assert.equal(afterMonthReceipt.revision, afterMonthCharge.revision + 1);
  const allocations = afterMonthReceipt.state.payments.filter((payment) => monthlyIds.includes(payment.lessonId));
  assert.deepEqual(new Set(allocations.map((payment) => payment.lessonId)), new Set(monthlyIds));
  assert.equal(new Set(allocations.map((payment) => payment.batchId)).size, 1);
  assert.deepEqual(new Set(allocations.map((payment) => payment.chargeId)), new Set([sent.id]));
  assert.equal(allocations.reduce((sum, payment) => sum + payment.amountCents, 0), 100_000);
  assert.equal(afterMonthReceipt.state.payments.some((payment) => payment.lessonId === otherMonthId), false);
  assert.equal(afterMonthReceipt.state.payments.length, afterMonthCharge.state.payments.length + 20);
  await assertFinanceBadge('Receber', openReceiptsCount - 1);

  await writeAction('settings.save', { ...afterMonthReceipt.state.settings, pix: { ...pix, key: 'pix-novo@example.test' } });
  const beforeHistoricalPdf = await apiState();
  assert.notEqual(beforeHistoricalPdf.state.settings.pix.key, sent.pix.key);
  await page.reload();
  assert.equal(await monthCard.locator('[data-charge-pay="' + sent.id + '"]').count(), 0);
  await nav('Cobrar').click();
  await financeHistory.click();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { value: ({ files }) => files?.[0]?.type === 'application/pdf' });
    Object.defineProperty(navigator, 'share', { value: async ({ files }) => {
      const [file] = files;
      window.sharedChargePdf = { name: file.name, header: await file.slice(0, 5).text() };
    } });
  });
  await openCharge(sent.id);
  const viewHistoricalPdf = reportPreview.getByRole('link', { name: 'Ver PDF', exact: true });
  await viewHistoricalPdf.waitFor();
  assert.equal(await viewHistoricalPdf.getAttribute('target'), '_blank');
  assert.equal(await viewHistoricalPdf.getAttribute('href'), await reportPreview.getByRole('link', { name: 'Baixar PDF', exact: true }).getAttribute('href'));
  assert.deepEqual(await downloadChargePdf(), originalMonthPdf);
  await reportPreview.getByRole('button', { name: 'Compartilhar PDF', exact: true }).click();
  await page.waitForFunction(() => window.sharedChargePdf);
  assert.deepEqual(await page.evaluate(() => window.sharedChargePdf), { name: originalMonthPdf.filename, header: '%PDF-' });
  assert.equal((await apiState()).revision, beforeHistoricalPdf.revision);
  assert.equal(await reportPreview.locator('[data-charge-undo]').count(), 0);
  await reportPreview.locator('[data-charge-payments]').click();
  await waitForView('Recebimentos');
  assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('charge'), sent.id);
  assert.equal(await main.locator('[data-charge-details], [data-charge-pay]').count(), 0);
  await monthCard.locator('[data-payment-history="' + allocations[0].batchId + '"]').click();
  await receiptPreview.getByRole('heading', { name: 'Pagamento de Carla Exemplo', exact: true }).waitFor();
  assert.match(await receiptPreview.innerText(), /R\$\s*1\.000,00/);
  const receiptLessons = receiptPreview.locator('[data-receive-lessons]');
  assert.equal(await receiptLessons.evaluate(element => element.open), false);
  await receiptLessons.locator('summary').click();
  assert.equal(await receiptLessons.locator('[data-receive-lesson]').count(), 20);
  assert.equal(await receiptPreview.locator('[data-payment-undo]').count(), 1);
  await undo(receiptPreview, '[data-payment-undo]', 'Desfazer pagamento');
  const afterPaymentUndo = await apiState();
  assert.equal(afterPaymentUndo.revision, beforeHistoricalPdf.revision + 1);
  assert.equal(monthlyCharge(afterPaymentUndo.state).id, sent.id);
  assert.deepEqual(afterPaymentUndo.state.payments, afterMonthCharge.state.payments);

  await financeQueue.click();
  await monthCard.locator('[data-charge-pay="' + sent.id + '"]').waitFor();
  await assertFinanceBadge('Receber', openReceiptsCount);
  await nav('Cobrar').click();
  await waitForView('Cobranças');
  await financeHistory.click();
  await openCharge(sent.id);
  assert.equal(await reportPreview.locator('[data-payment-undo]').count(), 0);
  await undo(reportPreview, '[data-charge-undo]', 'Desfazer envio');
  const undoneChargeRow = main.locator('[data-charge-details="' + sent.id + '"]');
  assert.equal(await undoneChargeRow.count(), 0);
  await page.reload();
  await financeHistory.and(main.locator('[aria-current="page"]')).waitFor();
  assert.equal(await undoneChargeRow.count(), 0);
  const afterChargeUndo = await apiState();
  assert.ok(afterChargeUndo.state.billingCharges.find((charge) => charge.id === sent.id).cancelledAt);
  assert.equal(monthlyCharge(afterChargeUndo.state), undefined);
  assert.deepEqual(afterChargeUndo.state.payments, afterMonthCharge.state.payments);
  await nav('Receber').click();
  assert.equal(await monthCard.locator('[data-charge-pay="' + sent.id + '"]').count(), 0);
  await nav('Cobrar').click();
  await financeQueue.click();

  await reviewMonthCharge(lastMonth);
  await markSent();
  await assertFinanceBadge('Cobrar', previousMonthCount - 1);
  await assertFinanceBadge('Receber', openReceiptsCount);
  const secondCharge = monthlyCharge((await apiState()).state);
  assert.deepEqual(secondCharge.items.map((item) => item.id), [otherMonthId]);
  await nav('Receber').click();
  await waitForView('Recebimentos');
  await payCharge(secondCharge.id);
  await paymentDialog.locator('[data-receive-lessons] summary').click();
  await paymentDialog.locator(`[data-receive-lesson="${otherMonthId}"]`).locator('xpath=ancestor::li').click({ position: { x: 5, y: 5 } });
  await waitForView('Aulas');
  await paymentDialog.waitFor({ state: 'hidden' });
  const chargedLesson = main.locator(`[data-review="${otherMonthId}"]`);
  assert.equal(await chargedLesson.evaluate(element => element === document.activeElement), true);
  await chargedLesson.click();
  assert.equal(await dialog.locator('[data-reopen]').count(), 0);
  await dialog.locator('[data-lesson-billing]').click();
  await waitForView('Cobranças');
  assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('charge'), secondCharge.id);
  await nav('Receber').click();
  await payCharge(secondCharge.id);
  const partialBatch = await writeAction('billingCharge.pay', { id: secondCharge.id, date: today, amountCents: 1000 });
  await confirmPayment.click();
  await paymentDialog.locator('[data-error]:not([hidden])').waitFor();
  assert.equal(await confirmPayment.isDisabled(), true);
  assert.equal((await apiState()).state.payments.filter((payment) => payment.lessonId === otherMonthId).length, 1);
  await closeDialog(paymentDialog);
  await payCharge(secondCharge.id);
  assert.equal(valueCents(await paymentDialog.locator('[name="amount"]').inputValue()), 4000);
  await assertFinanceBadge('Receber', openReceiptsCount);
  await closeDialog(paymentDialog);

  await nav('Cobrar').click();
  await financeHistory.click();
  await openCharge(secondCharge.id);
  assert.equal(await reportPreview.locator('[data-charge-undo]').count(), 0);
  await reportPreview.locator('[data-charge-payments]').click();
  await waitForView('Recebimentos');
  await monthCard.locator('[data-payment-history="' + partialBatch.batchId + '"]').click();
  assert.match(await receiptPreview.innerText(), /R\$\s*10,00/);
  await receiptLessons.locator('summary').click();
  assert.equal(await receiptLessons.locator('[data-receive-lesson]').count(), 1);
  assert.equal(await receiptLessons.locator('[data-receive-lesson]').getAttribute('data-receive-lesson'), otherMonthId);
  await undo(receiptPreview, '[data-payment-undo]', 'Desfazer pagamento');
  assert.equal(await main.locator('[data-payment-history="' + partialBatch.batchId + '"]').count(), 0);
  await nav('Cobrar').click();
  await financeHistory.click();
  await openCharge(secondCharge.id);
  await undo(reportPreview, '[data-charge-undo]', 'Desfazer envio');
  assert.equal(await main.locator('[data-charge-details="' + secondCharge.id + '"]').count(), 0);
  await financeQueue.click();
  assert.deepEqual(await billingBalances(monthCard), [100_000, 5000]);
  await assertFinanceBadge('Cobrar', previousMonthCount);
  await assertFinanceBadge('Receber', openReceiptsCount - 1);
  await nav('Receber').click();
  assert.equal(await monthCard.locator('[data-charge-pay="' + secondCharge.id + '"]').count(), 0);

  await nav('Agenda').click();
  await waitForView('Agenda');
  await main.getByRole('button', { name: 'Nova aula', exact: true }).click();
  const newLessonSubjects = dialog.locator('[name="subject"] option');
  assert.equal(await newLessonSubjects.filter({ hasText: 'Artes visuais' }).count(), 1);
  assert.equal(await newLessonSubjects.filter({ hasText: 'História da arte' }).count(), 0);
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await jumpToDate(past);
  assert.equal(await monthDayCount(past).innerText(), '2');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: join(report, 'agenda-celular.png'), fullPage: true });

  const movedDay = addDays(today, 7);
  const { lessons: [oldSlot] } = await writeAction('lesson.create', {
    studentId: monthlyStudent.id, subject: 'Matemática', date: movedDay, time: '14:00', duration: 120,
  });
  await writeAction('lesson.resolve', {
    id: oldSlot.id, status: 'rescheduled', replacement: { date: movedDay, time: '15:00' },
  });
  await page.reload();
  await jumpToDate(movedDay);
  const dayPanel = main.locator('.agenda-day-panel');
  const dayHistory = dayPanel.locator('[data-day-history]');
  assert.equal(await monthDayCount(movedDay).innerText(), '1');
  assert.equal(await dayPanel.locator(':scope > .agenda-events .agenda-event').count(), 1);
  assert.match(await dayPanel.locator(':scope > .agenda-events').innerText(), /15:00\s+17:00.*Marcada/s);
  const oldRow = dayHistory.locator('.agenda-event');
  assert.equal(await oldRow.isVisible(), false);
  await dayHistory.locator('summary').click();
  assert.match(await oldRow.innerText(), /14:00\s+16:00.*Remarcada/s);

  await main.getByRole('button', { name: 'Nova aula', exact: true }).click();
  await dialog.locator('[name="studentId"]').selectOption(monthlyStudent.id);
  await fill('time', '16:30');
  const [movedYear, movedMonth, movedDayNumber] = movedDay.split('-');
  const conflict = `Em ${movedDayNumber}/${movedMonth}/${movedYear}, Carla Exemplo tem aula das 15:00 às 17:00. Escolha outro horário.`;
  const liveConflict = dialog.locator('[data-conflict]');
  const saveError = dialog.locator('[data-error]');
  await liveConflict.getByText(conflict, { exact: true }).waitFor();
  const beforeConflict = await apiState();
  await dialog.getByRole('button', { name: 'Salvar na agenda', exact: true }).click();
  await saveError.getByText(conflict, { exact: true }).waitFor();
  assert.equal(await liveConflict.isVisible(), false);
  assert.equal((await apiState()).revision, beforeConflict.revision);
  await fill('time', '17:00');
  assert.equal(await liveConflict.isVisible(), false);
  assert.equal(await saveError.isVisible(), false);
  await submit();
  assert.equal(await dayPanel.locator(':scope > .agenda-events .agenda-event').count(), 2);

  await page.locator('.nav [data-view="lessons"]').click();
  await waitForView('Aulas');
  await historyTab.click();
  await historyStudent.fill('Carla');
  const historyCount = (await apiState()).state.lessons
    .filter((entry) => entry.studentId === monthlyStudent.id && entry.status !== 'scheduled').length;
  assert.equal(await main.locator('[data-review]').count(), historyCount);
  assert.equal(await main.locator('[data-review="' + lessonId + '"]').isVisible(), false);

  await historyStudent.fill('Ana');
  await main.locator('[data-review="' + original.id + '"]').click();
  const openUndoReschedule = () => dialog.getByRole('button', { name: 'Desfazer remarcação', exact: true }).click();
  const undoRescheduleDialog = page.getByRole('dialog', { name: 'Desfazer remarcação', exact: true });
  const beforeUndoReschedule = await apiState();
  await openUndoReschedule();
  assert.match(await undoRescheduleDialog.innerText(), /(?:aula|horário) original/i);
  assert.match(await undoRescheduleDialog.innerText(), /(?:nova aula|aula substituta|novo horário)/i);
  await undoRescheduleDialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await undoRescheduleDialog.waitFor({ state: 'hidden' });
  assert.equal((await apiState()).revision, beforeUndoReschedule.revision);
  await openUndoReschedule();
  await undoRescheduleDialog.getByRole('button', { name: 'Desfazer remarcação', exact: true }).click();
  await undoRescheduleDialog.waitFor({ state: 'hidden' });
  await main.locator('[data-confirm="' + original.id + '"]').waitFor();
  assert.equal(await main.locator('[data-confirm="' + replacement.id + '"]').isVisible(), false);
  const afterUndoReschedule = await apiState();
  assert.equal(afterUndoReschedule.revision, beforeUndoReschedule.revision + 1);
  const restoredLesson = afterUndoReschedule.state.lessons.find((entry) => entry.id === original.id);
  assert.equal(restoredLesson.status, 'scheduled');
  assert.equal(restoredLesson.date, original.date);
  assert.equal(restoredLesson.time, original.time);
  assert.equal(restoredLesson.replacementId, undefined);
  assert.equal(afterUndoReschedule.state.lessons.some((entry) => entry.id === replacement.id), false);

  // A escala usa dados isolados do próximo semestre e protege edições individuais.
  const fixedStudent = await writeAction('student.save', { name: 'Aluno Fixo Teste', duration: 60, rateCents: 6000, isFixed: true });
  assert.equal(fixedStudent.isFixed, false);
  assert.equal((await (await context.request.get('/api/export')).json()).state.students.find(student => student.id === fixedStudent.id).isFixed, false);
  await page.reload();
  await nav('Agenda').click();
  await main.locator('[data-fixed-schedule]').click();
  const backToAgendaBox = await main.locator('[data-back-agenda]').boundingBox();
  const fixedActionsBox = await main.locator('.fixed-actions').boundingBox();
  assert(backToAgendaBox && fixedActionsBox);
  assert.equal(backToAgendaBox.x, fixedActionsBox.x);
  assert.equal(backToAgendaBox.width, scaleActionBox.width);
  assert.equal(backToAgendaBox.height, scaleActionBox.height);
  const fixedCreateBox = await main.locator('[data-add-fixed]').boundingBox();
  assert.deepEqual(fixedCreateBox, lessonActionBox);
  assert.equal(await main.locator('.fixed-week').count(), 1);
  assert.equal(await main.locator('.fixed-day-heading').count(), 7);
  assert.equal(await main.locator('.fixed-slot').count(), 0);
  assert.equal(await main.locator('.fixed-scroll').evaluate(element => element.scrollWidth <= element.clientWidth), true);
  const actionGeometry = await main.locator('.fixed-actions button').evaluateAll(buttons => buttons.map(button => {
    const box = button.getBoundingClientRect();
    return { top: box.top, left: box.left, right: box.right, fits: button.scrollWidth <= button.clientWidth };
  }));
  assert.equal(new Set(actionGeometry.map(button => button.top)).size, 1);
  assert.ok(actionGeometry.every(button => button.left >= 0 && button.right <= page.viewportSize().width && button.fits));
  assert.doesNotMatch(await main.innerText(), /Nenhuma aula fixa|Horários livres|Como ler a escala/);
  await main.getByRole('button', { name: 'Tela cheia', exact: true }).click();
  assert.equal(await main.locator('.fixed-day-heading').count(), 7);
  await main.getByRole('button', { name: 'Sair da tela cheia', exact: true }).click();
  await main.locator('[data-add-fixed]').click();
  const fixedYear = Number(today.slice(0, 4));
  const nextSemesterStart = Number(today.slice(5, 7)) <= 6 ? `${fixedYear}-07-01` : `${fixedYear + 1}-01-01`;
  const fixedStart = addDays(nextSemesterStart, 3);
  const fixedEnd = addDays(fixedStart, 14);
  const fixedForm = page.getByRole('dialog', { name: 'Nova aula', exact: true });
  await fixedForm.locator('[name="studentId"]').selectOption(fixedStudent.id);
  await fixedForm.locator('[name="date"]').fill(fixedStart);
  await fixedForm.locator('[name="time"]').fill('22:00');
  assert.equal(await fixedForm.locator('[name="recurrence"]').inputValue(), 'fixed');
  await fixedForm.locator('[name="fixedUntil"]').fill(fixedEnd);
  await fixedForm.locator('button[type="submit"]').click();
  const fixedConfirmation = page.getByRole('dialog', { name: 'Confirmar aulas fixas', exact: true });
  assert.match(await fixedConfirmation.innerText(), /3 aulas/);
  await fixedConfirmation.getByRole('button', { name: 'Criar aulas fixas', exact: true }).click();
  await fixedConfirmation.waitFor({ state: 'hidden' });
  let fixedState = (await apiState()).state;
  const fixedSeries = fixedState.fixedSeries.find(series => series.studentId === fixedStudent.id);
  const fixedLessons = fixedState.lessons.filter(lesson => lesson.fixedSeriesId === fixedSeries.id);
  assert.equal(fixedLessons.length, 3);
  assert.equal(fixedState.students.find(student => student.id === fixedStudent.id).isFixed, true);
  assert.equal((await (await context.request.get('/api/export')).json()).state.students.find(student => student.id === fixedStudent.id).isFixed, true);
  await nav('Alunos').click();
  const fixedStudentRow = main.locator('.student-row').filter({ has: page.locator('[data-student="' + fixedStudent.id + '"]') });
  await fixedStudentRow.getByText('Fixo', { exact: true }).waitFor();
  await fixedStudentRow.locator('[data-student="' + fixedStudent.id + '"]').click();
  await page.getByRole('dialog', { name: fixedStudent.name, exact: true }).locator('[data-fixed-schedule]').click();
  const futureSemesterKey = `${fixedStart.slice(0, 4)}-${Number(fixedStart.slice(5, 7)) <= 6 ? '1' : '2'}`;
  assert.equal(await main.locator('[data-semester]').inputValue(), futureSemesterKey);
  const currentSemesterKey = `${today.slice(0, 4)}-${Number(today.slice(5, 7)) <= 6 ? '1' : '2'}`;
  await main.locator('[data-semester]').selectOption(currentSemesterKey);
  assert.equal(await main.locator('[data-semester]').inputValue(), currentSemesterKey);
  await nav('Agenda').click();
  // Uma alteração feita em outro aparelho deve aparecer ao abrir a escala.
  const updatedStudent = await writeAction('student.save', { id: fixedStudent.id, name: 'Aluno Fixo Sincronizado', duration: 60, rateCents: 6000 });
  fixedStudent.name = updatedStudent.name;
  const slowState = async route => { await delay(300); await route.continue(); };
  await page.route('**/api/state', slowState);
  await main.locator('[data-fixed-schedule]').click();
  const syncSemesterKey = `${fixedStart.slice(0, 4)}-${Number(fixedStart.slice(5, 7)) <= 6 ? '1' : '2'}`;
  await main.locator('[data-semester]').selectOption(syncSemesterKey);
  await page.waitForFunction(({ id, name }) => {
    const slot = document.querySelector('[data-series="' + CSS.escape(id) + '"]');
    return slot?.getAttribute('aria-label')?.includes(name);
  }, { id: fixedSeries.id, name: fixedStudent.name });
  await page.unroute('**/api/state', slowState);
  // Pela Agenda, uma ocorrência e o horário semanal têm alcances distintos.
  await page.goto(origin + '/#agenda?date=' + fixedStart);
  const fixedLessonButton = main.locator('[data-lesson="' + fixedLessons[0].id + '"]');
  await fixedLessonButton.click();
  let fixedLessonDialog = page.getByRole('dialog', { name: fixedStudent.name, exact: true });
  assert.match(await fixedLessonDialog.innerText(), /não altera o horário fixo/);
  await fixedLessonDialog.locator('[data-edit]').click();
  const fixedChoice = page.getByRole('dialog', { name: 'Editar aula fixa', exact: true });
  await fixedChoice.locator('[data-edit-one]').click();
  const singleEditor = page.getByRole('dialog', { name: 'Editar aula', exact: true });
  await singleEditor.waitFor();
  await singleEditor.getByRole('button', { name: 'Fechar', exact: true }).click();
  await fixedLessonButton.click();
  fixedLessonDialog = page.getByRole('dialog', { name: fixedStudent.name, exact: true });
  await fixedLessonDialog.locator('[data-edit]').click();
  await fixedChoice.locator('[data-edit-fixed]').click();
  const agendaFixedEditor = page.getByRole('dialog', { name: 'Editar horário fixo', exact: true });
  assert.equal(await agendaFixedEditor.locator('[name="from"]').inputValue(), fixedStart);
  assert.equal(await agendaFixedEditor.locator('[name="updateLessons"]').inputValue(), 'false');
  await agendaFixedEditor.locator('[name="time"]').fill('21:30');
  await agendaFixedEditor.getByRole('button', { name: 'Revisar alteração', exact: true }).click();
  const agendaFixedReview = page.getByRole('dialog', { name: 'Confirmar alteração', exact: true });
  assert.match(await agendaFixedReview.innerText(), /aulas já agendadas permanecerão como estão/i);
  await agendaFixedReview.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await agendaFixedReview.waitFor({ state: 'hidden' });
  const afterScaleOnly = (await apiState()).state;
  assert.deepEqual(afterScaleOnly.lessons.filter(lesson => lesson.fixedSeriesId === fixedSeries.id), fixedLessons);
  assert.equal(afterScaleOnly.fixedSeries.find(series => series.id === fixedSeries.id).segments.at(-1).time, '21:30');
  await writeAction('lesson.edit', { id: fixedLessons[1].id, time: '21:00' });
  await page.reload();
  await main.locator('[data-fixed-schedule]').click();
  const semesterKey = `${fixedStart.slice(0, 4)}-${Number(fixedStart.slice(5, 7)) <= 6 ? '1' : '2'}`;
  await main.locator('[data-semester]').selectOption(semesterKey);
  const fixedSlot = main.locator('[data-series="' + fixedSeries.id + '"]');
  const timelineGeometry = await fixedSlot.evaluate(element => {
    const block = element.getBoundingClientRect();
    const column = element.closest('.fixed-day-column').getBoundingClientRect();
    return { height: block.height, top: block.top - column.top, expectedTop: Number(element.dataset.topPx) };
  });
  assert.equal(timelineGeometry.height, 48);
  assert.equal(timelineGeometry.top, timelineGeometry.expectedTop);
  assert.equal(await main.locator('.fixed-scroll').evaluate(element => element.scrollWidth <= element.clientWidth), true);
  assert.equal(await main.locator('.fixed-day-heading').count(), 7);
  assert.equal(await main.locator('.fixed-free').count(), 0);
  await page.evaluate(() => window.scrollTo(0, document.querySelector('.fixed-week').getBoundingClientRect().top + window.scrollY + 30));
  assert.equal(await page.locator('.sidebar').evaluate(element => {
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.left + 20, box.top + 10));
  }), true);
  // A alternativa sem Fullscreen API mantém a escala utilizável no iPhone.
  await page.evaluate(() => {
    window.previousFullscreenDescriptor = Object.getOwnPropertyDescriptor(document.documentElement, 'requestFullscreen');
    Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: undefined });
  });
  await main.getByRole('button', { name: 'Tela cheia', exact: true }).click();
  assert.equal(await page.locator('body').evaluate(element => element.classList.contains('fixed-expanded')), true);
  assert.equal(await page.locator('.sidebar').isVisible(), false);
  await main.locator('[data-semester]').selectOption(semesterKey);
  assert.equal(await main.getByRole('button', { name: 'Sair da tela cheia', exact: true }).getAttribute('aria-pressed'), 'true');
  const compactWeek = await main.locator('.fixed-week').evaluate(element => {
    const box = element.getBoundingClientRect();
    const headings = [...element.querySelectorAll('.fixed-day-heading')].map(day => day.getBoundingClientRect());
    return { left: box.left, right: box.right, bottom: box.bottom, width: innerWidth, height: innerHeight,
      headingsVisible: headings.filter(day => day.left >= 0 && day.right <= innerWidth).length };
  });
  assert.equal(compactWeek.headingsVisible, 7);
  assert.ok(compactWeek.left >= 0 && compactWeek.right <= compactWeek.width);
  assert.ok(compactWeek.bottom <= compactWeek.height);
  assert.equal(await fixedSlot.locator('.fixed-compact-name').isVisible(), true);
  await fixedSlot.click();
  await page.getByRole('dialog', { name: fixedStudent.name, exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: fixedStudent.name, exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await page.locator('body').evaluate(element => element.classList.contains('fixed-expanded')), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('body').evaluate(element => element.classList.contains('fixed-expanded')), false);
  assert.equal(await main.getByRole('button', { name: 'Tela cheia', exact: true }).evaluate(element => element === document.activeElement), true);
  await page.evaluate(() => {
    if (window.previousFullscreenDescriptor) Object.defineProperty(document.documentElement, 'requestFullscreen', window.previousFullscreenDescriptor);
    else delete document.documentElement.requestFullscreen;
    delete window.previousFullscreenDescriptor;
  });
  await fixedSlot.click();
  await page.getByRole('dialog', { name: fixedStudent.name, exact: true }).locator('[data-edit]').click();
  const fixedEditor = page.getByRole('dialog', { name: 'Editar horário fixo', exact: true });
  await fixedEditor.locator('[name="time"]').fill('20:00');
  await fixedEditor.locator('[name="updateLessons"]').selectOption('true');
  await fixedEditor.getByRole('button', { name: 'Revisar alteração', exact: true }).click();
  const fixedReview = page.getByRole('dialog', { name: 'Confirmar alteração', exact: true });
  assert.match(await fixedReview.innerText(), /2 aulas serão alteradas/);
  assert.match(await fixedReview.innerText(), /1 aula será preservada/);
  await fixedReview.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await fixedReview.waitFor({ state: 'hidden' });
  fixedState = (await apiState()).state;
  assert.equal(fixedState.lessons.find(lesson => lesson.id === fixedLessons[1].id).time, '21:00');
  assert.equal(fixedState.lessons.filter(lesson => lesson.fixedSeriesId === fixedSeries.id && lesson.time === '20:00').length, 2);
  await main.locator('[data-series="' + fixedSeries.id + '"]').click();
  await page.getByRole('dialog', { name: fixedStudent.name, exact: true }).locator('[data-stop]').click();
  const fixedStop = page.getByRole('dialog', { name: 'Encerrar horário fixo', exact: true });
  await fixedStop.locator('[name="removeFuture"]').selectOption('true');
  await fixedStop.getByRole('button', { name: 'Revisar encerramento', exact: true }).click();
  const stopReview = page.getByRole('dialog', { name: 'Confirmar encerramento', exact: true });
  assert.match(await stopReview.innerText(), /2 aulas futuras serão excluídas/);
  await stopReview.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await stopReview.waitFor({ state: 'hidden' });
  fixedState = (await apiState()).state;
  assert.deepEqual(fixedState.lessons.filter(lesson => lesson.fixedSeriesId === fixedSeries.id).map(lesson => lesson.id), [fixedLessons[1].id]);
  assert.equal(fixedState.students.find(student => student.id === fixedStudent.id).isFixed, false);
  await nav('Alunos').click();
  assert.equal(await main.locator('.student-row').filter({ has: page.locator('[data-student="' + fixedStudent.id + '"]') }).getByText('Fixo', { exact: true }).count(), 0);
  await nav('Agenda').click();
  await main.locator('[data-fixed-schedule]').click();

  // Um período pode atravessar semestres e anos sem truncar as aulas.
  await main.locator('[data-add-fixed]').click();
  assert.deepEqual(await fixedForm.locator('[name="recurrence"] option').evaluateAll(options => options.map(option => option.value)), ['one', 'fixed']);
  assert.equal(await fixedForm.locator('[data-date-label]').innerText(), 'Primeira aula');
  await fixedForm.locator('[name="studentId"]').selectOption(fixedStudent.id);
  const nextBoundary = nextSemesterStart.endsWith('01-01')
    ? nextSemesterStart.slice(0, 4) + '-07-01'
    : String(Number(nextSemesterStart.slice(0, 4)) + 1) + '-01-01';
  const crossStart = addDays(nextBoundary, -14);
  const crossEnd = addDays(nextBoundary, 14);
  await fixedForm.locator('[name="date"]').fill(crossStart);
  await fixedForm.locator('[name="time"]').fill('22:00');
  await fixedForm.locator('[name="fixedUntil"]').fill(crossEnd);
  assert.equal(await fixedForm.locator('[name="fixedUntil"]').inputValue(), crossEnd);
  assert.match(await fixedForm.locator('[data-fixed-weekday]').innerText(), /Dia da semana:/);
  await fixedForm.locator('button[type="submit"]').click();
  assert.match(await fixedConfirmation.innerText(), /5 aulas/);
  assert.match(await fixedConfirmation.innerText(), /2 semestres/);
  await fixedConfirmation.locator('summary').click();
  assert.match(await fixedConfirmation.innerText(), /\d{2}\/\d{2}\/\d{4}/);
  await fixedConfirmation.getByRole('button', { name: 'Criar aulas fixas', exact: true }).click();
  await fixedConfirmation.waitFor({ state: 'hidden' });
  fixedState = (await apiState()).state;
  const crossLessons = fixedState.lessons.filter(lesson => lesson.studentId === fixedStudent.id && lesson.date >= crossStart && lesson.date <= crossEnd);
  assert.equal(crossLessons.length, 5);
  assert.equal(new Set(crossLessons.map(lesson => lesson.fixedSeriesId)).size, 2);

  await settingsNav.click();
  await waitForView('Ajustes');
  assert.equal(await main.getByRole('link', { name: 'Baixar JSON', exact: true }).getAttribute('href'), '/api/export');
  const beforeExcel = await apiState();
  const excelDownloadEvent = page.waitForEvent('download');
  await main.getByRole('button', { name: 'Baixar Excel', exact: true }).click();
  const excelDownload = await excelDownloadEvent;
  assert.match(excelDownload.suggestedFilename(), /^agenda-sanders-\d{4}-\d{2}-\d{2}\.xlsx$/);

  const excel = await readExcelFile(await excelDownload.path());
  const sheets = new Map(excel.map(({ sheet, data }) => [sheet, data]));
  const tables = [
    ['Alunos', beforeExcel.state.students],
    ['Contatos', beforeExcel.state.contacts],
    ['Colégios', beforeExcel.state.schools],
    ['Aulas', beforeExcel.state.lessons],
    ['Bloqueios', beforeExcel.state.blocks],
    ['Cobranças', beforeExcel.state.billingCharges],
    ['Itens da cobrança', beforeExcel.state.billingCharges.flatMap(charge => charge.items)],
    ['Recebimentos', beforeExcel.state.payments],
  ];
  for (const [name, records] of tables) {
    const sheet = sheets.get(name);
    assert.ok(sheet, `A aba ${name} deve estar no Excel`);
    assert.equal(sheet.length, records.length + 1);
  }
  assert.ok(sheets.has('Ajustes'));
  const anaExported = beforeExcel.state.students.find(student => student.id === studentId);
  const studentRows = sheets.get('Alunos').slice(1);
  assert.ok(studentRows.some(row => row.includes(anaExported.name) && row.includes(anaExported.phone)));
  const [paymentHeaders, ...paymentRows] = sheets.get('Recebimentos');
  const receivedColumn = paymentHeaders.indexOf('Valor aplicado na aula (R$)');
  const paymentDateColumn = paymentHeaders.indexOf('Data do recebimento');
  assert.ok(receivedColumn >= 0 && paymentDateColumn >= 0);
  assert.ok(paymentRows.some(row => row[receivedColumn] === 10 && row[paymentDateColumn] instanceof Date));
  assert.ok(excel.every(({ data }) => data.every(row =>
    row.every(cell => typeof cell !== 'string' || !cell.includes(beforeExcel.state.settings.pix.key)))));
  assert.equal((await apiState()).revision, beforeExcel.revision);

  await page.locator('.mobile-actions [data-logout]').click();
  await page.getByRole('heading', { name: 'Entre na sua agenda' }).waitFor();
  assert.equal((await context.request.get('/api/state')).status(), 401);
  assert.deepEqual(failures, []);
  console.log(`Fluxo no celular aprovado no perfil ${iphoneProfile} com ${browserChannel}. Agenda, colégios, contatos, cobranças, recebimentos e Excel verificados.`);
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
