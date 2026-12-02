import { e, errors } from './ui.js';

export function schoolList(schools, expanded = false) {
  if (!schools.length) return '<p class="muted">Nenhum colégio cadastrado.</p>';
  return `<details class="settings-list-group" ${expanded ? 'open' : ''}>
    <summary><strong>${schools.length} ${schools.length === 1 ? 'colégio cadastrado' : 'colégios cadastrados'}</strong></summary>
    <ul class="settings-compact-list">
      ${[...schools].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).map((school) => `
        <li><span>${e(school.name)}</span>
          <button class="btn subtle settings-list-edit" type="button" data-school-edit="${e(school.id)}"
            aria-label="Editar ${e(school.name)}">Editar</button>
        </li>`).join('')}
    </ul>
  </details>`;
}

export function openSchoolEditor(ctx, school, onSaved) {
  const dialog = ctx.dialog(school ? 'Editar colégio' : 'Adicionar colégio', `
    <form class="stack">
      <label class="field">Nome do colégio
        <input name="name" value="${e(school?.name)}" maxlength="120" autocomplete="off" required autofocus>
      </label>
      <p class="form-error" data-error role="alert" hidden></p>
      <div class="actions">
        <button class="btn subtle" type="button" data-close-editor>Voltar</button>
        <button class="btn primary" type="submit">Salvar colégio</button>
      </div>
    </form>`);
  const form = dialog.querySelector('form');
  const submit = form.querySelector('[type="submit"]');
  form.querySelector('[data-close-editor]').onclick = () => dialog.close();
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    errors(form);
    const input = form.elements.namedItem('name');
    const name = input.value.trim();
    if (!name) {
      errors(form, 'Informe o nome do colégio.');
      input.focus();
      return;
    }
    const record = school ? { id: school.id, name } : { name };
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
    try {
      const saved = await ctx.write('school.save', record);
      const restoreFocus = dialog.open;
      dialog.close();
      const id = saved?.id ?? school?.id ?? ctx.state?.schools?.find((item) => item.name === name)?.id;
      const next = onSaved(id);
      if (restoreFocus) next?.focus({ preventScroll: true });
      ctx.toast(school ? 'Colégio atualizado.' : 'Colégio cadastrado.');
    } catch (error) {
      errors(form, error);
      input.focus();
    } finally {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
    }
  };
}
