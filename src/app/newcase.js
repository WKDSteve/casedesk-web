// What the page writes into cases, packed apart (LAZY_VIEWS): the new case (:Case new -form) and a link into the open
// case (:Case links add): a form, what would be written, then the writing. What is written comes from casedesk.nvim (NEWCASE_SOURCES, run by NEWCASE_LUA behind the door
// `plugin`); this part only asks, shows and writes, and never over anything that is there.
/* global NEWCASE_CSS, NEWCASE_LUA, NEWCASE_SOURCES, h, st, say, door, list, errText, dialog, dialogClean, requestClose, busy, grantAccess, childFolder, childFile, writeWhole, fieldErrors, clearFieldError, loadCases, openCase, searchCases, readFolderAgain */

const newCall = (params) => {
  const enc = new TextEncoder();
  return door('plugin', { name: 'casedesk_newcase', code: 1, sources: 2, ...params }, [enc.encode(NEWCASE_LUA), enc.encode(NEWCASE_SOURCES)]);
};

/** The folder at `parts` below `dir`, null when one of them is not there. */
async function below(dir, parts) {
  let at = dir;
  for (const part of parts) {
    at = await childFolder(at, part);
    if (!at) return null;
  }
  return at;
}

/** What a plan reads of the work repo: the WorkNote template and the wordings the checklist names. */
async function templatesOf(root, info) {
  const files = {};
  const add = async (path) => {
    const parts = path.split('/');
    const dir = await below(root, parts.slice(0, -1));
    const f = dir && (await childFile(dir, parts.at(-1)));
    if (f) files[path] = await (await f.getFile()).text();
  };
  await add(info.worknote);
  for (const rel of list(info.wording_dirs)) {
    const dir = await below(root, rel.split('/'));
    if (!dir) continue;
    for await (const entry of dir.values()) if (entry.kind === 'file' && /\.md$/i.test(entry.name)) await add(`${rel}/${entry.name}`);
  }
  return files;
}

/** Why the case cannot be made, null when it can: the area's folder must be there and the number free in every state. */
async function taken(root, plan) {
  const area = await below(root, plan.area_dir.split('/'));
  if (!area) return `Den Ordner ${plan.area_dir} gibt es im Arbeits-Repo nicht.`;
  for (const state of list(plan.states)) {
    const dir = await childFolder(area, state);
    if (dir && (await childFolder(dir, plan.short))) return `Fall ${plan.short} gibt es in ${plan.area} schon (${plan.area_dir}/${state}).`;
  }
  return null;
}

/** Write the plan, every file only where none is; the sidecar last. A write that stops midway says what stays. */
async function writeCase(root, plan) {
  const gone = await taken(root, plan);
  if (gone) throw new Error(gone);
  let dir = root;
  for (const part of plan.dir.split('/')) dir = await dir.getDirectoryHandle(part, { create: true });
  try {
    await fill(dir, plan);
  } catch (e) {
    throw new Error(`${errText(e)} Was schon geschrieben ist, bleibt in ${plan.dir}/; vor einem neuen Versuch den Ordner prüfen und entfernen.`);
  }
}

/** The folders and files of the plan below the new case folder. */
async function fill(dir, plan) {
  const into = async (path) => {
    let at = dir;
    for (const part of path.split('/').slice(0, -1)) at = await at.getDirectoryHandle(part, { create: true });
    return [at, path.split('/').at(-1)];
  };
  for (const folder of list(plan.folders)) {
    let at = dir;
    for (const part of folder.split('/')) at = await at.getDirectoryHandle(part, { create: true });
  }
  for (const f of [...list(plan.files), { path: plan.meta, text: plan.sidecar }]) {
    const [at, name] = await into(f.path);
    if (await childFile(at, name)) throw new Error(`${f.path} ist schon da: nicht überschrieben.`);
    await writeWhole(at, name, f.text);
  }
}

const FIELDS = [
  ['title', 'Titel'],
  ['company', 'Firma'],
  ['name', 'Name'],
  ['snow_link', 'SNOW-Link'],
  ['resolve_link', 'SAP-Resolve-Link'],
];

function showForm(values = {}) {
  const box = (id, attrs = {}) => h('input', { id: `new-${id}`, type: 'text', autocomplete: 'off', size: '40', translate: 'no', value: values[id] ?? '', ...attrs });
  const number = box('number', { required: true });
  const area = h('select', { id: 'new-area', required: true }, h('option', { value: '' }, '— wählen —'));
  const inputs = Object.fromEntries(FIELDS.map(([id]) => [id, box(id)]));
  let chosen = Boolean(values.area);
  let proposed = values.proposed ?? '';
  let asked = 0;
  const follow = async () => {
    const turn = ++asked;
    const info = await newCall({ op: 'info', number: number.value });
    if (turn !== asked) return info;
    if (area.options.length === 1) area.append(...list(info.areas).map((a) => h('option', { value: a }, a)));
    if (!chosen) area.value = info.area ?? '';
    else if (values.area && !area.value) area.value = values.area;
    // the Resolve link casedesk.nvim proposes, as long as the field holds nothing the person typed
    if (inputs.resolve_link.value === proposed) inputs.resolve_link.value = proposed = info.resolve ?? '';
    return info;
  };
  number.addEventListener('input', () => {
    clearFieldError(number);
    follow().catch((e) => say(errText(e)));
  });
  area.addEventListener('change', () => {
    chosen = area.value !== '';
    clearFieldError(area);
  });
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      id: 'new-case-form',
      onsubmit: (ev) => {
        ev.preventDefault();
        busy(async () => {
          const info = await follow();
          const problems = [];
          if (info.error) problems.push([number, info.error]);
          if (!area.value) problems.push([area, 'Area wählen']);
          if (problems.length) return fieldErrors(problems);
          const given = { number: number.value, area: area.value, ...Object.fromEntries(FIELDS.map(([id]) => [id, inputs[id].value])) };
          await showPlan(info, { ...given, proposed });
        });
      },
    },
    h('label', {}, 'Fallnummer ', number),
    h('label', {}, 'Area ', area),
    FIELDS.map(([id, label]) => h('label', {}, `${label} (optional) `, inputs[id])),
    h('div', { class: 'buttons' }, h('button', { type: 'submit', class: 'primary' }, 'Prüfen …'), h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog('Neuer Fall', h('div', {}, h('style', {}, NEWCASE_CSS), form), () => number.value !== '' || Object.values(inputs).some((i) => i.value !== ''));
  follow().catch((e) => say(errText(e)));
  number.focus();
}

/** What would be written, and the button that writes it. */
async function showPlan(info, given) {
  const root = st.work.handle;
  const plan = await newCall({ op: 'plan', ...given, files: await templatesOf(root, info) });
  if (plan.error) throw new Error(plan.error);
  const gone = await taken(root, plan);
  const make = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      id: 'new-create',
      disabled: Boolean(gone),
      onclick: async () => {
        // the permission first: Chrome grants it only inside a click
        if ((await grantAccess(root, 'readwrite')) !== 'granted') return say('Kein Schreibrecht für das Arbeits-Repo: Chrome hat es nicht erlaubt.');
        make.disabled = true;
        await busy(
          async () => {
            await writeCase(root, plan);
            dialogClean();
            document.getElementById('dialog').close();
            st.cases = null;
            await loadCases();
            const made = searchCases().find((c) => c.area === plan.area && c.short === plan.short);
            if (made) await openCase(made);
            say(`Fall ${plan.short} angelegt: ${plan.dir}`);
          },
          (e) => {
            say(`Nicht fertig geworden: ${errText(e)}`);
            make.disabled = false;
          },
        );
      },
    },
    'Anlegen',
  );
  const names = [...list(plan.folders).map((f) => `${f}/`), ...list(plan.files).map((f) => f.path), plan.meta];
  dialog(
    ['Neuer Fall ', h('span', { translate: 'no' }, plan.short)],
    h(
      'div',
      { id: 'new-plan' },
      h('style', {}, NEWCASE_CSS),
      gone ? h('p', { class: 'field-error', role: 'alert' }, gone) : h('p', {}, 'Angelegt wird ', h('span', { translate: 'no' }, `${plan.dir}/`), ':'),
      list(plan.notes).map((n) => h('p', { class: 'field-error' }, n)),
      h(
        'ul',
        { class: 'new-files', translate: 'no' },
        names.map((n) => {
          const f = list(plan.files).find((x) => x.path === n);
          return h('li', {}, f ? h('details', {}, h('summary', {}, n), h('pre', {}, f.text)) : n);
        }),
      ),
      h('div', { class: 'buttons' }, make, h('button', { type: 'button', id: 'new-back', onclick: () => showForm(given) }, 'Zurück')),
    ),
    () => true,
  );
}

/** The text of the file `name` in `dir`, null when there is none. Not UTF-8: refused, what is written back is UTF-8. */
async function textOf(dir, name) {
  const f = await childFile(dir, name);
  if (!f) return null;
  const bytes = await (await f.getFile()).arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${name} ist kein UTF-8: nichts geschrieben. Bitte in Neovim ändern.`);
  }
}

async function showLinkForm(values = {}) {
  const folder = st.folder;
  const { sections } = await newCall({ op: 'sections' });
  const box = (id, attrs = {}) => h('input', { id: `link-${id}`, type: 'text', autocomplete: 'off', size: '48', translate: 'no', value: values[id] ?? '', ...attrs });
  const url = box('url', { required: true, inputmode: 'url' });
  const purpose = box('purpose', { required: true });
  const label = box('label');
  const section = h('select', { id: 'link-section' }, h('option', { value: '' }, 'nach Art des Links'), list(sections).map((s) => h('option', { value: s, translate: 'no' }, s)));
  section.value = values.section ?? '';
  for (const input of [url, purpose]) input.addEventListener('input', () => clearFieldError(input));
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      id: 'link-form',
      onsubmit: (ev) => {
        ev.preventDefault();
        busy(async () => {
          const problems = [];
          if (!url.value.trim()) problems.push([url, 'Link eingeben']);
          if (!purpose.value.trim()) problems.push([purpose, 'Wofür ist der Link?']);
          if (problems.length) return fieldErrors(problems);
          await showLinkPlan(folder, { url: url.value, purpose: purpose.value, label: label.value, section: section.value });
        });
      },
    },
    h('label', {}, 'Link ', url),
    h('label', {}, 'Wofür ', purpose),
    h('label', {}, 'Linktext (optional) ', label),
    h('label', {}, 'Gruppe ', section),
    h('div', { class: 'buttons' }, h('button', { type: 'submit', class: 'primary' }, 'Prüfen …'), h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog('Link hinzufügen', h('div', {}, h('style', {}, NEWCASE_CSS), form), () => url.value !== '' || purpose.value !== '');
  url.focus();
}

/** The Links.md as it would be, and the button that writes it, only over the file it was made from. */
async function showLinkPlan(folder, given) {
  const dir = folder.handle;
  const links = await textOf(dir, 'Links.md');
  const sidecar = await textOf(dir, '.case.json');
  let short = folder.case?.short ?? '';
  try {
    short = String(JSON.parse(sidecar ?? '{}').case ?? short);
  } catch {
    // a broken sidecar: the number of the folder stays
  }
  const plan = await newCall({ op: 'links_add', ...given, short, links, sidecar });
  const back = h('button', { type: 'button', id: 'link-back', onclick: () => busy(() => showLinkForm(given)) }, 'Zurück');
  const make = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      id: 'link-write',
      disabled: Boolean(plan.error),
      onclick: async () => {
        if ((await grantAccess(dir, 'readwrite')) !== 'granted') return say('Kein Schreibrecht für den Fallordner: Chrome hat es nicht erlaubt.');
        make.disabled = true;
        await busy(
          async () => {
            if ((await textOf(dir, plan.name)) !== links) throw new Error(`${plan.name} hat sich geändert: nichts geschrieben. Noch einmal prüfen.`);
            await writeWhole(dir, plan.name, plan.text);
            dialogClean();
            document.getElementById('dialog').close();
            if (st.folder === folder) st.folder = await readFolderAgain();
            say(`Link in ${plan.name} unter „${plan.section}“ eingetragen.`);
          },
          (e) => {
            say(errText(e));
            make.disabled = false;
          },
        );
      },
    },
    'Schreiben',
  );
  dialog(
    'Link hinzufügen',
    h(
      'div',
      { id: 'link-plan' },
      h('style', {}, NEWCASE_CSS),
      plan.error
        ? h('p', { class: 'field-error', role: 'alert' }, plan.error)
        : [h('p', {}, plan.created ? 'Neu angelegt wird ' : 'Geschrieben wird ', h('span', { translate: 'no' }, plan.name), ':'), h('pre', { translate: 'no' }, plan.text)],
      h('div', { class: 'buttons' }, make, back),
    ),
    () => true,
  );
}

const VIEW = {
  async addLink() {
    if (!st.folder?.handle) return say('Erst einen Fall öffnen.');
    await showLinkForm();
  },
  show() {
    if (!st.work) return say('Erst das Arbeits-Repo wählen (Startseite).');
    showForm();
  },
};
