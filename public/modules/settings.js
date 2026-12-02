import { dateLabel, e, errors } from "./ui.js";

const days = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];

function timeField(name, title, value, { end = false } = {}) {
  return `<label class="field">${title}
    <input name="${name}" type="time" value="${value === "24:00" ? "" : e(value)}" ${end && value === "24:00" ? "disabled" : "required"}>
  </label>`;
}

function removeButton(kind, title) {
  return `<button class="btn subtle settings-remove" type="button" data-remove="${kind}" aria-label="${title}">Remover</button>`;
}

function midnightOption(end) {
  return `<label class="checkbox-label midnight-option">
    <input type="checkbox" data-midnight ${end === "24:00" ? "checked" : ""}> Fim à meia-noite
  </label>`;
}

function availabilityRow(slot) {
  return `
    <div class="slot-row" data-setting-row>
      <select data-key="day" aria-label="Dia da semana">
        ${days.map((day, index) => `<option value="${index}" ${index === slot.day ? "selected" : ""}>${day.replace("-feira", "")}</option>`).join("")}
      </select>
      <input name="start" type="time" value="${e(slot.start)}" aria-label="Início" required>
      ${slot.end === "24:00"
        ? '<input name="end" type="text" value="24:00" maxlength="5" pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00" aria-label="Fim" required>'
        : `<input name="end" type="time" value="${e(slot.end)}" aria-label="Fim" required>`}
      <button class="icon-btn slot-remove" type="button" data-remove="availability" aria-label="Remover faixa" title="Remover faixa"><span aria-hidden="true">×</span></button>
    </div>`;
}

function tariffRow(tariff) {
  return `
    <div class="settings-row tariff-row" data-setting-row data-id="${e(tariff.id ?? "")}">
      <label class="field">Nome do ajuste
        <input data-key="name" value="${e(tariff.name ?? "")}" maxlength="120" placeholder="Ex. Horário noturno" required>
      </label>
      <label class="field">Quando aplicar
        <select data-key="kind" data-tariff-kind>
          <option value="holiday" ${tariff.kind === "holiday" ? "selected" : ""}>Feriado cadastrado</option>
          <option value="weekend" ${tariff.kind === "weekend" ? "selected" : ""}>Fim de semana</option>
          <option value="time" ${tariff.kind === "time" ? "selected" : ""}>Faixa de horário</option>
        </select>
      </label>
      <label class="field">Ajuste em %
        <input data-key="percent" type="number" min="-100" max="500" step="any" value="${e(tariff.percent ?? 0)}" required>
      </label>
      ${removeButton("tariffs", "Remover ajuste")}
      <fieldset class="field-grid tariff-window" data-time-window ${tariff.kind === "time" ? "" : "hidden disabled"}>
        ${timeField("start", "A partir de", tariff.start ?? "18:00")}
        ${timeField("end", "Antes de", tariff.end ?? "06:00", { end: true })}
        ${midnightOption(tariff.end)}
      </fieldset>
    </div>`;
}

function holidayGroups(holidays, openYears = new Set()) {
  if (!holidays.length) return '<p class="muted">Nenhum feriado cadastrado.</p>';
  const years = new Map();
  for (const holiday of [...holidays].sort((a, b) => a.date.localeCompare(b.date))) {
    const year = holiday.date.slice(0, 4);
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(holiday);
  }
  return [...years].reverse().map(([year, dates]) => `
    <details class="settings-list-group" data-year="${year}" ${openYears.has(year) ? "open" : ""}>
      <summary><strong>${year}</strong><span class="muted">${dates.length} ${dates.length === 1 ? "feriado" : "feriados"}</span></summary>
      <ul class="settings-compact-list">
        ${dates.map((holiday) => `
          <li>
            <time datetime="${e(holiday.date)}">${e(dateLabel(holiday.date, { day: "2-digit", month: "2-digit" }))}</time>
            <span>${e(holiday.name)}</span>
            <button class="btn subtle settings-list-edit" type="button" data-holiday-edit="${e(holiday.date)}"
              aria-label="Editar ${e(holiday.name)}">Editar</button>
          </li>`).join("")}
      </ul>
    </details>`).join("");
}

function subjectList(subjects, expanded = false) {
  if (!subjects.length) return '<p class="muted">Nenhuma matéria cadastrada.</p>';
  return `<details class="settings-list-group" ${expanded ? "open" : ""}>
    <summary><strong>${subjects.length} ${subjects.length === 1 ? "matéria cadastrada" : "matérias cadastradas"}</strong></summary>
    <ul class="settings-compact-list">
      ${subjects.map((name, index) => `
        <li><span>${e(name)}</span>
          <button class="btn subtle settings-list-edit" type="button" data-subject-edit="${index}"
            aria-label="Editar ${e(name)}">Editar</button>
        </li>`).join("")}
    </ul>
  </details>`;
}

function compactSection(key, title, action, content) {
  return `<section class="card settings-card">
    <div class="card-head settings-compact-head">
      <h2>${title}</h2>
      <button class="btn subtle" type="button" data-add-item="${key}">${action}</button>
    </div>
    <div class="settings-compact-groups" data-compact-list="${key}">${content}</div>
  </section>`;
}

function openListEditor(ctx, { title, fields, apply, remove }) {
  const dialog = ctx.dialog(title, `
    <form class="stack">${fields}
      <p class="form-error" role="alert" data-error hidden></p>
      <div class="actions">
        ${remove ? '<button class="btn danger" type="button" data-delete-item>Remover</button>' : ""}
        <button class="btn subtle" type="button" data-close-editor>Voltar</button>
        <button class="btn primary" type="submit">Aplicar</button>
      </div>
    </form>`);
  const form = dialog.querySelector("form");

  function finish(change) {
    try {
      const next = change();
      dialog.close();
      next?.focus({ preventScroll: true });
    } catch (error) {
      errors(form, error);
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    finish(() => apply(new FormData(form)));
  });
  form.querySelector("[data-delete-item]")?.addEventListener("click", () => finish(remove));
  form.querySelector("[data-close-editor]").addEventListener("click", () => dialog.close());
}

function settingRows(form, key) {
  return Array.from(form.querySelectorAll('[data-settings="' + key + '"] [data-setting-row]'));
}

function fieldValue(row, name) {
  return row.querySelector('[data-key="' + name + '"], [name="' + name + '"]').value;
}

function endTime(row) {
  return row.querySelector("[data-midnight]").checked ? "24:00" : fieldValue(row, "end");
}

function collectSettings(form, { holidays, subjects }) {
  const availability = settingRows(form, "availability").map((row) => {
    const day = Number(fieldValue(row, "day"));
    const start = fieldValue(row, "start");
    const end = fieldValue(row, "end");
    if (start >= end) throw new Error("Cada faixa de disponibilidade precisa terminar após o início.");
    return { day, start, end };
  }).sort((a, b) => a.day - b.day || a.start.localeCompare(b.start));

  for (let index = 1; index < availability.length; index += 1) {
    const previous = availability[index - 1];
    const current = availability[index];
    if (previous.day === current.day && previous.end > current.start) {
      throw new Error("Ajuste os horários sobrepostos de " + days[current.day].toLowerCase() + ".");
    }
  }

  const tariffs = settingRows(form, "tariffs").map((row) => {
    const tariff = { name: fieldValue(row, "name").trim(), kind: fieldValue(row, "kind"), percent: Number(fieldValue(row, "percent")) };
    if (row.dataset.id) tariff.id = row.dataset.id;
    if (!tariff.name) throw new Error("Dê um nome a cada ajuste de preço.");
    if (tariff.kind === "time") {
      tariff.start = fieldValue(row, "start");
      tariff.end = endTime(row);
      if (tariff.start === tariff.end) throw new Error("Escolha horários diferentes para início e fim de cada ajuste.");
    }
    return tariff;
  });

  return { availability, tariffs, holidays, subjects };
}

function availabilitySection(availability) {
  return `<section class="card settings-card availability-card">
    <div class="card-head">
      <div><h2>Disponibilidade semanal</h2><p class="muted">Para incluir uma pausa, divida o dia em duas faixas.</p></div>
      <button class="btn subtle" type="button" data-add="availability">Adicionar faixa</button>
    </div>
    <div>
      <div class="availability-columns" aria-hidden="true"><span>Dia</span><span>Início</span><span>Fim</span></div>
      <div data-settings="availability">${availability.map(availabilityRow).join("")}</div>
      <p class="muted availability-empty" data-empty="availability" ${availability.length ? "hidden" : ""}>Nenhuma faixa cadastrada.</p>
    </div>
  </section>`;
}

function dataSection(key, title, instructions, markup, empty, action) {
  return `
    <section class="card settings-card">
      <div class="card-head"><div><h2>${title}</h2><p class="muted">${instructions}</p></div></div>
      <div data-settings="${key}">${markup}</div>
      <p class="muted" data-empty="${key}" ${markup ? "hidden" : ""}>${empty}</p>
      <button class="btn subtle settings-add" type="button" data-add="${key}">${action}</button>
    </section>`;
}

export function renderSettings(root, ctx) {
  const { availability, tariffs } = ctx.state.settings;
  const savedSettings = JSON.stringify(ctx.state.settings);
  let holidays = [...ctx.state.settings.holidays];
  let subjects = [...(ctx.state.settings.subjects ?? [])].sort((a, b) => a.localeCompare(b, "pt-BR"));
  root.innerHTML = `
    <header class="page-head"><div><h1>Ajustes</h1><p class="muted">Defina os horários da agenda e os ajustes de preço.</p></div></header>
    <form class="stack settings-form">
      ${availabilitySection(availability)}
      ${dataSection(
        "tariffs",
        "Ajustes no preço da aula",
        "Quando mais de um ajuste se aplica, vale o maior percentual. A faixa de horário considera o início da aula.",
        tariffs.map(tariffRow).join(""),
        "Nenhum ajuste cadastrado.",
        "Adicionar ajuste",
      )}
      ${compactSection("holidays", "Feriados", "Adicionar feriado", holidayGroups(holidays))}
      ${compactSection("subjects", "Matérias", "Adicionar matéria", subjectList(subjects))}
      <div class="settings-save">
        <p class="muted" role="status" data-list-draft hidden>Salve os ajustes para gravar as alterações.</p>
        <p class="form-error" role="alert" tabindex="-1" data-error></p>
        <div class="actions"><button class="btn primary" type="submit">Salvar ajustes</button></div>
      </div>
    </form>
    <section class="card settings-card settings-backup">
      <div><h2>Cópia dos dados</h2><p class="muted">Exporte um arquivo JSON com os registros da agenda. Guarde a cópia em um local protegido.</p></div>
      <a class="btn subtle" href="/api/export" download="agenda-sanders-backup.json">Exportar dados</a>
    </section>
  `;

  const form = root.querySelector("form");
  const defaults = {
    availability: () => availabilityRow({ day: 1, start: "08:00", end: "18:00" }),
    tariffs: () => tariffRow({ kind: "holiday", name: "", percent: 0 }),
  };
  const holidayList = form.querySelector('[data-compact-list="holidays"]');
  const subjectsPanel = form.querySelector('[data-compact-list="subjects"]');
  const holidayAdd = form.querySelector('[data-add-item="holidays"]');
  const subjectAdd = form.querySelector('[data-add-item="subjects"]');
  const draftNotice = form.querySelector("[data-list-draft]");

  function updateHolidays(date) {
    const openYears = new Set([...holidayList.querySelectorAll("details[open]")].map((group) => group.dataset.year));
    if (date) openYears.add(date.slice(0, 4));
    holidayList.innerHTML = holidayGroups(holidays, openYears);
    draftNotice.hidden = false;
    return date ? holidayList.querySelector('[data-holiday-edit="' + date + '"]') : holidayAdd;
  }

  function editHoliday(holiday) {
    openListEditor(ctx, {
      title: holiday ? "Editar feriado" : "Adicionar feriado",
      fields: `
        <label class="field">Data
          <input name="date" type="date" min="1900-01-01" max="9999-12-31" value="${e(holiday?.date)}" required>
        </label>
        <label class="field">Nome do feriado
          <input name="name" value="${e(holiday?.name)}" maxlength="120" required>
        </label>`,
      apply(data) {
        const date = data.get("date");
        const name = data.get("name").trim();
        if (!name) throw new Error("Dê um nome ao feriado.");
        if (holidays.some((item) => item !== holiday && item.date === date)) {
          throw new Error("Já há um feriado cadastrado nessa data.");
        }
        holidays = [...holidays.filter((item) => item !== holiday), { date, name }];
        return updateHolidays(date);
      },
      remove: holiday ? () => {
        holidays = holidays.filter((item) => item !== holiday);
        return updateHolidays();
      } : undefined,
    });
  }

  function updateSubjects(name) {
    subjects.sort((a, b) => a.localeCompare(b, "pt-BR"));
    subjectsPanel.innerHTML = subjectList(subjects, true);
    draftNotice.hidden = false;
    return name ? subjectsPanel.querySelector('[data-subject-edit="' + subjects.indexOf(name) + '"]') : subjectAdd;
  }

  function editSubject(index) {
    const existing = subjects[index];
    openListEditor(ctx, {
      title: existing ? "Editar matéria" : "Adicionar matéria",
      fields: `<label class="field">Nome da matéria
        <input name="name" value="${e(existing)}" maxlength="120" required>
      </label>`,
      apply(data) {
        const name = data.get("name").trim().normalize("NFC");
        if (!name) throw new Error("Dê um nome à matéria.");
        if (subjects.some((item, position) => position !== index &&
          item.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) {
          throw new Error("Já há uma matéria com esse nome.");
        }
        if (existing) subjects[index] = name;
        else subjects.push(name);
        return updateSubjects(name);
      },
      remove: existing ? () => {
        subjects.splice(index, 1);
        return updateSubjects();
      } : undefined,
    });
  }

  holidayAdd.addEventListener("click", () => editHoliday());
  holidayList.addEventListener("click", (event) => {
    const edit = event.target.closest("[data-holiday-edit]");
    if (edit) editHoliday(holidays.find((holiday) => holiday.date === edit.dataset.holidayEdit));
  });
  subjectAdd.addEventListener("click", () => editSubject());
  subjectsPanel.addEventListener("click", (event) => {
    const edit = event.target.closest("[data-subject-edit]");
    if (edit) editSubject(Number(edit.dataset.subjectEdit));
  });

  function showEmpty(key) {
    form.querySelector('[data-empty="' + key + '"]').hidden = settingRows(form, key).length > 0;
  }

  form.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.add) {
      const key = button.dataset.add;
      const rows = form.querySelector('[data-settings="' + key + '"]');
      rows.insertAdjacentHTML("beforeend", defaults[key]());
      rows.lastElementChild.querySelector("input, select")?.focus();
      showEmpty(key);
    }
    if (button.dataset.remove) {
      const key = button.dataset.remove;
      button.closest("[data-setting-row]").remove();
      form.querySelector('[data-add="' + key + '"]').focus();
      showEmpty(key);
    }
  });

  form.addEventListener("change", (event) => {
    if (event.target.matches("[data-tariff-kind]")) {
      const window = event.target.closest("[data-setting-row]").querySelector("[data-time-window]");
      window.hidden = event.target.value !== "time";
      window.disabled = window.hidden;
    }
    if (event.target.matches("[data-midnight]")) {
      const end = event.target.closest("[data-setting-row]").querySelector('[name="end"]');
      end.disabled = event.target.checked;
      end.required = !end.disabled;
      if (!end.disabled && !end.value) end.value = "18:00";
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      if (JSON.stringify(ctx.state.settings) !== savedSettings) {
        throw new Error("Reabra Ajustes para carregar as mudanças feitas em outra aba.");
      }
      await ctx.write("settings.save", collectSettings(form, { holidays, subjects }));
      ctx.toast("Ajustes salvos.");
      ctx.redraw();
    } catch (error) {
      errors(form, error);
      form.querySelector("[data-error]").focus();
    } finally {
      button.disabled = false;
    }
  });
}
