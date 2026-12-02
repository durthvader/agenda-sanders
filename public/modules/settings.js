import { e, errors } from "./ui.js";

const days = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];
const timezones = [
  "America/Fortaleza",
  "America/Sao_Paulo",
  "America/Recife",
  "America/Bahia",
  "America/Belem",
  "America/Manaus",
  "America/Cuiaba",
  "America/Rio_Branco",
  "Europe/Lisbon",
];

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
    <div class="settings-row slot-row" data-setting-row>
      <label class="field">Dia da semana
        <select data-key="day">
          ${days.map((day, index) => `<option value="${index}" ${index === slot.day ? "selected" : ""}>${day}</option>`).join("")}
        </select>
      </label>
      ${timeField("start", "Início", slot.start)}
      ${timeField("end", "Fim", slot.end, { end: true })}
      ${removeButton("availability", "Remover horário")}
      ${midnightOption(slot.end)}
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

function holidayRow(holiday) {
  return `
    <div class="settings-row holiday-row" data-setting-row>
      <label class="field">Data
        <input data-key="date" type="date" value="${e(holiday.date ?? "")}" required>
      </label>
      <label class="field">Nome do feriado
        <input data-key="name" value="${e(holiday.name ?? "")}" maxlength="120" placeholder="Ex. Ano Novo" required>
      </label>
      ${removeButton("holidays", "Remover feriado")}
    </div>`;
}

function settingRows(form, key) {
  return Array.from(form.querySelectorAll('[data-settings="' + key + '"] [data-setting-row]'));
}

function fieldValue(row, name) {
  return row.querySelector('[data-key="' + name + '"], [name="' + name + '"]').value;
}

function timeValid(timezone) {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function endTime(row) {
  return row.querySelector("[data-midnight]").checked ? "24:00" : fieldValue(row, "end");
}

function collectSettings(form) {
  const timezone = form.elements.timezone.value.trim();
  if (!timezone || !timeValid(timezone)) {
    throw new Error("Informe um fuso horário válido, como America/Fortaleza.");
  }

  const availability = settingRows(form, "availability").map((row) => {
    const day = Number(fieldValue(row, "day"));
    const start = fieldValue(row, "start");
    const end = endTime(row);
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

  const holidays = settingRows(form, "holidays").map((row) => {
    return { date: fieldValue(row, "date"), name: fieldValue(row, "name").trim() };
  });
  if (holidays.some((holiday) => !holiday.name)) throw new Error("Dê um nome a cada feriado.");
  if (new Set(holidays.map((holiday) => holiday.date)).size !== holidays.length) {
    throw new Error("Cada data pode ter um feriado cadastrado.");
  }

  return { timezone, availability, tariffs, holidays };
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
  const { timezone, availability, tariffs, holidays } = ctx.state.settings;
  root.innerHTML = `
    <header class="page-head"><div><h1>Ajustes</h1><p class="muted">Defina os horários da agenda e os ajustes de preço.</p></div></header>
    <form class="stack settings-form">
      <section class="card settings-card">
        <label class="field timezone-field">Fuso horário da agenda
          <input name="timezone" list="agenda-timezones" value="${e(timezone)}" spellcheck="false" required>
        </label>
        <datalist id="agenda-timezones">${timezones.map((zone) => `<option value="${zone}"></option>`).join("")}</datalist>
      </section>
      ${dataSection(
        "availability",
        "Disponibilidade semanal",
        "Cadastre as faixas em que você costuma dar aulas. Para fazer uma pausa, cadastre duas faixas no mesmo dia.",
        availability.map(availabilityRow).join(""),
        "Nenhum horário disponível cadastrado.",
        "Adicionar horário",
      )}
      ${dataSection(
        "tariffs",
        "Ajustes no preço da aula",
        "Quando mais de um ajuste se aplica, vale o maior percentual. A faixa de horário considera o início da aula.",
        tariffs.map(tariffRow).join(""),
        "Nenhum ajuste cadastrado.",
        "Adicionar ajuste",
      )}
      ${dataSection(
        "holidays",
        "Feriados",
        "Cadastre as datas para aplicar o ajuste de feriado.",
        holidays.map(holidayRow).join(""),
        "Nenhum feriado cadastrado.",
        "Adicionar feriado",
      )}
      <div class="settings-save">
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
    holidays: () => holidayRow({ date: "", name: "" }),
  };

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
      await ctx.write("settings.save", collectSettings(form));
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
