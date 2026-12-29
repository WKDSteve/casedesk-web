// What the page writes into cases, packed apart (LAZY_VIEWS): the new case (:Case new -form) and a link into the open
// case (:Case links add), its upkeep and its solution (:Case solution): a form, what would be written, then the writing. What is written comes from casedesk.nvim (NEWCASE_SOURCES, run by NEWCASE_LUA behind the door
// `plugin`); this part only asks, shows and writes, and never over anything that is there.
/* global NEWCASE_CSS, NEWCASE_LUA, NEWCASE_SOURCES, h, st, say, door, list, errText, dialog, dialogClean, requestClose, busy, grantAccess, childFolder, childFile, writeWhole, fieldErrors, clearFieldError, loadCases, openCase, searchCases, readFolderAgain, refreshOverview, openCaseFile */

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
  showWrite('Link hinzufügen', folder, {
    id: 'link',
    name: plan.name,
    before: links,
    text: plan.text,
    error: plan.error,
    intro: plan.created ? 'Neu angelegt wird ' : 'Geschrieben wird ',
    done: `Link in ${plan.name} unter „${plan.section}“ eingetragen.`,
    back: () => showLinkForm(given),
  });
}

/** The folder and name of `path` below the case folder; `create` makes the folders on the way. */
async function fileAt(dir, path, create) {
  const parts = path.split('/');
  let at = dir;
  for (const part of parts.slice(0, -1)) {
    at = create ? await at.getDirectoryHandle(part, { create: true }) : await childFolder(at, part);
    if (!at) return [null, parts.at(-1)];
  }
  return [at, parts.at(-1)];
}

async function caseText(dir, path) {
  const [at, name] = await fileAt(dir, path, false);
  return at ? textOf(at, name) : null;
}

/** What would be written, and the button that writes it, only over the file it was made from (`before`, null: none). */
function showWrite(title, folder, { id, name, before, text, error, intro, done, back }) {
  const dir = folder.handle;
  const make = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      id: `${id}-write`,
      disabled: Boolean(error),
      onclick: async () => {
        if ((await grantAccess(dir, 'readwrite')) !== 'granted') return say('Kein Schreibrecht für den Fallordner: Chrome hat es nicht erlaubt.');
        make.disabled = true;
        await busy(
          async () => {
            if ((await caseText(dir, name)) !== before) throw new Error(`${name} hat sich geändert: nichts geschrieben. Noch einmal prüfen.`);
            const [at, file] = await fileAt(dir, name, true);
            await writeWhole(at, file, text);
            dialogClean();
            document.getElementById('dialog').close();
            if (st.folder === folder) {
              st.folder = await readFolderAgain();
              refreshOverview();
            }
            say(done);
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
    title,
    h(
      'div',
      { id: `${id}-plan` },
      h('style', {}, NEWCASE_CSS),
      error
        ? h('p', { class: 'field-error', role: 'alert' }, error)
        : [h('p', {}, intro, h('span', { translate: 'no' }, name), ':'), h('pre', { translate: 'no' }, text)],
      h('div', { class: 'buttons' }, make, back && h('button', { type: 'button', id: `${id}-back`, onclick: () => busy(back) }, 'Zurück')),
    ),
    () => true,
  );
}

/** The number of the open case, as its sidecar says it, else its folder. */
function shortOf(folder, sidecar) {
  try {
    return String(JSON.parse(sidecar ?? '{}').case ?? folder.case?.short ?? '');
  } catch {
    return folder.case?.short ?? '';
  }
}

/** Every file below `assets/` with the second it last changed, as `State.md` lists them. */
async function assetsOf(dir) {
  const root = await childFolder(dir, 'assets');
  const out = [];
  const walk = async (at, rel, depth) => {
    for await (const entry of at.values()) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.kind === 'directory') {
        if (depth < 5) await walk(entry, path, depth + 1);
      } else out.push({ path, mtime: Math.floor((await entry.getFile()).lastModified / 1000) });
    }
  };
  if (root) await walk(root, '', 0);
  return out;
}

async function showState(folder) {
  const before = await textOf(folder.handle, 'State.md');
  const sidecar = await textOf(folder.handle, '.case.json');
  const plan = await newCall({ op: 'state_md', short: shortOf(folder, sidecar), text: before, assets: await assetsOf(folder.handle) });
  if (plan.unchanged && !plan.created) return say(`${plan.name} ist schon aktuell.`);
  showWrite('State.md aktualisieren', folder, {
    id: 'state',
    name: plan.name,
    before,
    text: plan.text,
    intro: plan.created ? 'Neu angelegt wird ' : 'Geschrieben wird ',
    done: `${plan.name} geschrieben${plan.open ? `, ${plan.open} angefordert und nicht geliefert` : ''}.`,
  });
}

/** A form dialog of the upkeep: `check` answers the fields that are wrong, else `next` shows what would be written. */
function upkeepForm(title, id, fields, check, next) {
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      id: `${id}-form`,
      onsubmit: (ev) => {
        ev.preventDefault();
        busy(async () => {
          const problems = check();
          if (problems.length) return fieldErrors(problems);
          await next();
        });
      },
    },
    fields.flatMap(([label, input, hint]) => [h('label', {}, `${label} `, input), ...(hint ? [hint] : [])]),
    h('div', { class: 'buttons' }, h('button', { type: 'submit', class: 'primary' }, 'Prüfen …'), h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog(title, h('div', {}, h('style', {}, NEWCASE_CSS), form), () => fields.some(([, input]) => ['INPUT', 'TEXTAREA'].includes(input.tagName) && input.value !== input.defaultValue));
  for (const [, input] of fields) input.addEventListener('input', () => clearFieldError(input));
  fields[0][1].focus();
}

const selectOf = (id, options, value) => {
  const el = h('select', { id }, options.map(([v, label]) => h('option', { value: v }, label)));
  if (value !== undefined) el.value = value;
  return el;
};
const textInput = (id, value, attrs = {}) => h('input', { id, type: 'text', autocomplete: 'off', size: '40', translate: 'no', value, ...attrs });

async function showSwat(folder, values = {}) {
  const info = await newCall({ op: 'swat_info', text: null });
  const before = await caseText(folder.handle, info.path);
  const known = before === null ? info : await newCall({ op: 'swat_info', text: before });
  const tickets = list(known.tickets);
  const NEW = '';
  const pick = selectOf('swat-pick', [...tickets.map((t) => [t.ticket, `${t.ticket} (${t.state}, ${t.date})`]), [NEW, 'Neues Ticket …']], values.pick);
  const ticket = textInput('swat-ticket', values.ticket ?? 'SWAT-');
  const state = selectOf('swat-state', list(info.states).map((s) => [s.state, s.label]), values.state);
  const sync = () => (ticket.disabled = pick.value !== NEW);
  pick.addEventListener('change', sync);
  sync();
  upkeepForm(
    'SWAT-Stand setzen',
    'swat',
    [...(tickets.length ? [['Ticket', pick]] : []), ['Ticketnummer', ticket], ['Stand', state]],
    () => (ticket.disabled || /^\s*[A-Za-z]+-\d+\s*$/.test(ticket.value) ? [] : [[ticket, 'Eine Ticketnummer wie SWAT-1234']]),
    async () => {
      const chosen = tickets.length && pick.value !== NEW ? pick.value : ticket.value;
      const given = { pick: pick.value, ticket: ticket.value, state: state.value };
      // the day of this computer, as `:Case swat state` dates it
      const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
      const text = await caseText(folder.handle, info.path);
      const plan = await newCall({ op: 'swat_set', text, ticket: chosen, state: state.value, today });
      showWrite('SWAT-Stand setzen', folder, {
        id: 'swat',
        name: info.path,
        before: text,
        text: plan.text,
        error: plan.error,
        intro: text === null ? 'Neu angelegt wird ' : 'Geschrieben wird ',
        done: `${plan.ticket}: Stand in ${info.path} gesetzt.`,
        back: () => showSwat(folder, given),
      });
    },
  );
}

/** The sidecar and number of the open case. */
async function sidecarOf(folder) {
  const sidecar = await textOf(folder.handle, '.case.json');
  return { sidecar, short: shortOf(folder, sidecar) };
}

function showSidecarWrite(title, folder, id, plan, before, done, back) {
  showWrite(title, folder, {
    id,
    name: plan.name ?? '.case.json',
    before,
    text: plan.text,
    error: plan.error,
    intro: before === null ? 'Neu angelegt wird ' : 'Geschrieben wird ',
    done,
    back,
  });
}

async function showTags(folder, typed) {
  const { sidecar } = await sidecarOf(folder);
  const info = await newCall({ op: 'tags_info', sidecar, summary: await textOf(folder.handle, 'Summary.md') });
  if (info.error) throw new Error(info.error);
  const input = textInput('tags-input', typed ?? info.default);
  upkeepForm(
    'Tags setzen',
    'tags',
    [[`Ursachen, mit Komma (${list(info.vocabulary).join(', ')}; - löscht)`, input]],
    () => (input.value.trim() ? [] : [[input, 'Tags eingeben (- löscht sie)']]),
    async () => {
      const current = await sidecarOf(folder);
      const plan = await newCall({ op: 'tags_set', ...current, input: input.value });
      const tags = list(plan.tags);
      const done = tags.length ? `Tags: ${tags.join(', ')}` : 'Tags gelöscht.';
      showSidecarWrite('Tags setzen', folder, 'tags', plan, current.sidecar, done, () => showTags(folder, input.value));
    },
  );
}

async function showRoute(folder, chosen) {
  const { sidecar } = await sidecarOf(folder);
  const info = await newCall({ op: 'route_info', sidecar });
  if (info.error) throw new Error(info.error);
  const target = selectOf('route-target', list(info.targets).map((t) => [t, t]), chosen ?? (list(info.targets).includes(info.current) ? info.current : undefined));
  upkeepForm(
    'Route setzen',
    'route',
    [['Weitergegeben an', target]],
    () => [],
    async () => {
      const current = await sidecarOf(folder);
      const plan = await newCall({ op: 'route_set', ...current, target: target.value });
      showSidecarWrite('Route setzen', folder, 'route', plan, current.sidecar, `Weitergegeben an ${target.value}.`, () => showRoute(folder, target.value));
    },
  );
}

/**
 * Why a case has no solution, and to whom it went: what `:Case close` asks. From the menu the outcome of the open
 * case; `after` a move (`state` is where the case lies now) only what the core would ask there, else nothing.
 */
async function showOutcome(folder, { state, after = false } = {}) {
  const places = await newCall({ op: 'solution_places' });
  const current = await sidecarOf(folder);
  const info = await newCall({ op: 'closing_info', ...current, entries: await solutionFiles(folder.handle, places), state: state ?? folder.case?.state ?? null });
  if (info.error) {
    if (after) return;
    throw new Error(info.error);
  }
  const solution = after ? info.ask_solution : !info.solution;
  const route = after && info.ask_route;
  if (after && !solution && !route) return;
  if (!after && info.solution) return say(`Der Fall hat eine Lösung (${info.solution}): ein Ausgang ohne Lösung wird nicht festgehalten.`);
  const close = () => document.getElementById('dialog').close();
  const again = () => showOutcome(folder, { state, after });
  const pick = (outcome) =>
    busy(async () => {
      const now = await sidecarOf(folder);
      const plan = await newCall({ op: 'outcome_set', ...now, outcome });
      showSidecarWrite('Ausgang festhalten', folder, 'outcome', plan, now.sidecar, `${current.short}: ${outcome} festgehalten.`, again);
    });
  const where = state ?? folder.case?.state;
  dialog(
    after ? ['Fall ', h('span', { translate: 'no' }, current.short), ' ist ', h('span', { translate: 'no' }, where)] : 'Ausgang festhalten',
    h(
      'div',
      { id: 'outcome-ask' },
      h('style', {}, NEWCASE_CSS),
      solution
        ? [
            h('p', { id: 'outcome-why' }, after ? 'Der Fall hat keine dokumentierte Lösung. Jetzt schreiben, oder festhalten, warum es keine gibt:' : 'Warum der Fall keine Lösung hat:', info.outcome ? ` (bisher: ${info.outcome})` : ''),
            h(
              'div',
              { class: 'buttons', role: 'group', 'aria-labelledby': 'outcome-why' },
              h('button', { type: 'button', id: 'outcome-solution', class: after ? 'primary' : '', onclick: () => busy(() => showSolution(folder)) }, 'Lösung jetzt schreiben …'),
              list(info.outcomes).map((o, i) => h('button', { type: 'button', id: `outcome-${i}`, onclick: () => pick(o) }, o)),
            ),
          ]
        : null,
      route
        ? [
            h('p', { id: 'outcome-route-why' }, 'An welche Abteilung der Fall ging, steht noch nicht im Fall:'),
            h('div', { class: 'buttons' }, h('button', { type: 'button', id: 'outcome-route', 'aria-describedby': 'outcome-route-why', onclick: () => busy(() => showRoute(folder)) }, 'Route setzen …')),
          ]
        : null,
      solution && route ? h('p', { class: 'hint' }, 'Das andere bleibt im Menü Fall: Route setzen …, Ausgang festhalten …, Lösung festhalten ….') : null,
      h('div', { class: 'buttons' }, h('button', { type: 'button', id: 'outcome-later', autofocus: true, onclick: close }, after ? 'Später entscheiden' : 'Abbrechen')),
    ),
  );
}

async function showProduct(folder, typed) {
  const { sidecar } = await sidecarOf(folder);
  const info = await newCall({ op: 'product_info', sidecar });
  if (info.error) throw new Error(info.error);
  const input = textInput('product-input', typed ?? info.current ?? '');
  upkeepForm(
    'Produkt setzen',
    'product',
    [['Produkt (leer entfernt das Feld)', input]],
    () => [],
    async () => {
      const current = await sidecarOf(folder);
      const plan = await newCall({ op: 'product_set', ...current, input: input.value });
      if (plan.error) return fieldErrors([[input, plan.error]]);
      const value = input.value.trim();
      const done = value ? `Produkt: ${value}.` : 'Produkt entfernt.';
      showSidecarWrite('Produkt setzen', folder, 'product', plan, current.sidecar, done, () => showProduct(folder, input.value));
    },
  );
}

/** The Markdown files of the case a solution may be, in the places the core names (the names compare without case). */
async function solutionFiles(dir, places) {
  const dirs = list(places.dirs).map((d) => d.toLowerCase());
  const out = [];
  for await (const e of dir.values()) {
    const low = e.name.toLowerCase();
    if (e.kind === 'file' && low === String(places.file).toLowerCase()) out.push(e.name);
    if (e.kind !== 'directory' || !dirs.includes(low)) continue;
    for await (const f of e.values()) if (f.kind === 'file' && f.name.toLowerCase().endsWith('.md')) out.push(`${e.name}/${f.name}`);
  }
  return out;
}

/** Fall → Lösung festhalten …: `:Case solution` where the case has none yet; one that is there is shown, never written over. */
async function showSolution(folder, values = {}) {
  const places = await newCall({ op: 'solution_places' });
  const info = await newCall({ op: 'solution_info', ...(await sidecarOf(folder)), entries: await solutionFiles(folder.handle, places) });
  if (info.error) throw new Error(info.error);
  if (info.exists) {
    say(`Der Fall hat schon eine Lösung: ${info.exists}${info.unconfirmed ? ' (unbestätigt)' : ''}${info.canonical ? '' : `, nicht unter ${info.name}`}. Die Seite ändert sie nicht.`);
    return openCaseFile(info.exists);
  }
  const status = selectOf('solution-status', list(info.statuses).map((s) => [s, s]), values.status ?? info.status ?? undefined);
  const hints = { keywords: 'mit Komma getrennt; ein Treffer hier zählt in der Suche mehr', references: 'Links und Quellen, eine je Zeile' };
  const areas = list(info.sections).map((s) => {
    const hint = hints[s.key] ? h('p', { id: `solution-${s.key}-hint`, class: 'field-hint' }, hints[s.key]) : null;
    const area = h('textarea', { id: `solution-${s.key}`, rows: s.key === 'keywords' ? '2' : '4', ...(hint ? { 'aria-describedby': hint.id } : {}) });
    area.value = values[s.key] ?? '';
    return [s, area, hint];
  });
  const field = (key) => (key === 'status' ? status : areas.find(([s]) => s.key === key)?.[1]);
  upkeepForm(
    'Lösung festhalten',
    'solution',
    [[info.status_label, status], ...areas.map(([s, area, hint]) => [s.label, area, hint])],
    () => [],
    async () => {
      const sections = Object.fromEntries(areas.map(([s, area]) => [s.key, area.value]));
      const given = { status: status.value, ...sections };
      const plan = await newCall({ op: 'solution_plan', ...(await sidecarOf(folder)), entries: await solutionFiles(folder.handle, places), status: status.value, sections });
      if (plan.error && field(plan.at)) return fieldErrors([[field(plan.at), plan.error]]);
      const empty = list(plan.empty);
      showWrite('Lösung festhalten', folder, {
        id: 'solution',
        name: plan.name,
        before: null,
        text: plan.text,
        error: plan.error,
        intro: 'Neu angelegt wird ',
        done: `${plan.name} geschrieben, Status ${plan.status}${empty.length ? `; noch leer: ${empty.join(', ')}` : ''}.`,
        back: () => showSolution(folder, given),
      });
    },
  );
}

/** The zone of this computer as `casedesk.sla.calendar.from_transitions` takes it, two years each way. */
function zoneOf(now) {
  const offset = (at) => -new Date(at * 1000).getTimezoneOffset() * 60;
  const year = 366 * 86400;
  const out = [{ at: now - 2 * year, offset: offset(now - 2 * year) }];
  for (let at = now - 2 * year; at < now + 2 * year; at += 86400) {
    if (offset(at + 86400) === out.at(-1).offset) continue;
    let lo = at;
    let hi = at + 86400;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (offset(mid) === out.at(-1).offset) lo = mid;
      else hi = mid;
    }
    out.push({ at: hi, offset: offset(hi) });
  }
  return out;
}

async function showSlaLog(folder, values = {}) {
  const { actions } = await newCall({ op: 'sla_info' });
  const action = selectOf('sla-action', list(actions).map((a) => [a.id, a.label]), values.action);
  const when = textInput('sla-when', values.when ?? '', { 'aria-describedby': 'sla-hint' });
  const hint = h('p', { id: 'sla-hint' });
  const needs = () => list(actions).find((a) => a.id === action.value)?.needs_until;
  const sync = () => {
    hint.textContent = needs() ? 'Bis wann stehen die Uhren? +3d, +1w, 2026-11-28' : 'leer: jetzt; -20m, -2h, 14:30, 2026-11-24 14:30';
  };
  action.addEventListener('change', sync);
  sync();
  upkeepForm(
    'SLA-Aktion eintragen',
    'sla',
    [['Was wurde in ServiceNow gemacht?', action], ['Wann', when, hint]],
    () => (needs() && !when.value.trim() ? [[when, 'Bis wann? (+3d, +1w, 2026-11-28)']] : []),
    async () => {
      const current = await sidecarOf(folder);
      const now = Math.floor(Date.now() / 1000);
      const plan = await newCall({ op: 'sla_log', ...current, action: action.value, when: when.value, now, zone: zoneOf(now) });
      if (plan.error && plan.at === 'when') return fieldErrors([[when, plan.error]]);
      showSidecarWrite('SLA-Aktion eintragen', folder, 'sla', plan, current.sidecar, `${plan.done} eingetragen.`, () => showSlaLog(folder, { action: action.value, when: when.value }));
    },
  );
}

/** The open case, for an action that writes into its folder. */
const inCase = (show) => async () => {
  if (!st.folder?.handle) return say('Erst einen Fall öffnen.');
  await show(st.folder);
};

const VIEW = {
  state: inCase(showState),
  swat: inCase((folder) => showSwat(folder)),
  tags: inCase((folder) => showTags(folder)),
  route: inCase((folder) => showRoute(folder)),
  outcome: inCase((folder) => showOutcome(folder)),
  /** After a move of the open case to `state`: silent where nothing is to ask. */
  async afterMove(state) {
    if (st.folder?.handle) await showOutcome(st.folder, { state, after: true });
  },
  product: inCase((folder) => showProduct(folder)),
  sla: inCase((folder) => showSlaLog(folder)),
  solution: inCase((folder) => showSolution(folder)),
  async addLink() {
    if (!st.folder?.handle) return say('Erst einen Fall öffnen.');
    await showLinkForm();
  },
  show() {
    if (!st.work) return say('Erst das Arbeits-Repo wählen (Startseite).');
    showForm();
  },
};
