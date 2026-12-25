// The size of each built page, checked after the build (the CI has no Python, so this is Node): a page is one HTML file
// that Chrome reads from disk, and growth is a decision, not an accident. The budget of a page is the size measured on
// 2026-11-24 plus 10 % (what a build gave, not a guess), rounded up; a change that outgrows it raises the number here
// on purpose and says why in its commit, or cuts something.
//
//   node build/check-size.mjs            checks the pages of the repository (exit 1 over the budget, 2 a page missing)
//   node build/check-size.mjs --measure  prints the sizes, to set a new budget

import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './bundle.mjs';

/**
 * Measured 2026-11-24: casedesk.html 400,678 B, engine-check.html 321,165 B, probe.html 544,031 B (it carries a filler
 * the size of the Lua VM on purpose). Plus 10 %, rounded up to the next thousand.
 * casedesk.html measured again 2026-11-30 at 526,091 B, after the cases of the work repo on the start page, the
 * Activity Stream, the Office and Markdown preview, and writing into a case (zoom, marking, files, a trash,
 * whiteboards), plus 10 %.
 * casedesk.html measured again 2026-12-01 at 579,212 B, after the tasks of a case (tasks-web), the log viewer from the
 * preview, and Back and Forward through the views (the browser's history), plus 10 %.
 * casedesk.html measured again 2026-12-06 at 647,693 B, after the catalog from the page, marking like tasks-desktop and
 * the search across the cases, plus 10 %.
 * engine-check.html measured again 2026-11-30 at 357,392 B: it carries the whole pure core, which gained the rules of a
 * case task and the requests to tasks-web (casedesk.task_rules, casedesk.web.tasklink); plus 10 %.
 * sla.html measured 2026-12-05 at 400,061 B, the SLA dashboard (the engine of the reading copy, its own script and
 * style); plus 10 %.
 * engine-check.html measured again 2026-12-06 at 396,362 B, after the search across the cases (casedesk.web.search);
 * plus 10 %.
 * sla.html measured again 2026-12-07 at 441,686 B: it carries the engine of the reading copy, which gained the search
 * across the cases, the overview of a case and the fingerprints across the cases; plus 10 %.
 * sla.html: 500,000 B since 2026-12-24: the core leaves the folders of a case that is being moved out of the cases
 * (casedesk.web.cases, 495,034 B measured); the page was at its budget but for 58 B before.
 * engine-check.html: 450,000 B since 2026-12-25: the core reads compose logs (lib.lua.logview.formats.docker) and names
 * the own lines of an entry (own_lines), 444,641 B measured; the page was at its budget but for 25 B before.
 * casedesk.html: 840,000 B since 2026-12-21 (decided by the maintainer): the new case (`:Case new`) carries the blueprint,
 * templates and checklist of casedesk.nvim in its own part (822,503 B measured); the case upkeep (State, SWAT stand, tags, route, SLA log) came on top.
 * casedesk.html: 922,000 B since 2026-12-21 (decided by the maintainer): 837,278 B measured after the case upkeep,
 * plus 10 %, rounded up. What can be split off or trimmed is a task of its own.
 * casedesk.html measured again 2026-12-07 at 712,179 B, after the knowledge of the work repo, the overview of a case,
 * the fingerprints and the similar cases with their solutions (casedesk.web.similar), plus 10 %.
 * @type {Record<string, number>}
 */
export const BUDGET = {
  'casedesk.html': 922_000,
  'sla.html': 500_000,
  'engine-check.html': 450_000,
  'probe.html': 599_000,
};

/**
 * The pages that are over their budget, or missing a size.
 * @param {Record<string, number | null>} sizes bytes by page, null for a missing file
 * @param {Record<string, number>} [budget]
 * @returns {string[]} one line per problem
 */
export function judge(sizes, budget = BUDGET) {
  const problems = [];
  for (const [page, max] of Object.entries(budget)) {
    const size = sizes[page];
    if (size === null || size === undefined) problems.push(`${page}: missing (build first: pnpm build)`);
    else if (size > max) problems.push(`${page}: ${size} B is over the budget of ${max} B`);
  }
  return problems;
}

/** The sizes of the pages in `dir`, null for one that is not there. */
export function measure(dir = root, pages = Object.keys(BUDGET)) {
  return Object.fromEntries(pages.map((p) => [p, existsSync(join(dir, p)) ? statSync(join(dir, p)).size : null]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sizes = measure();
  for (const [page, size] of Object.entries(sizes)) console.log(`${page.padEnd(20)} ${String(size ?? 'missing').padStart(8)} B   budget ${BUDGET[page]} B`);
  if (!process.argv.includes('--measure')) {
    const problems = judge(sizes);
    if (problems.length) {
      for (const p of problems) console.error(p);
      console.error('cut something, or raise BUDGET in build/check-size.mjs and say why in the commit');
      process.exit(Object.values(sizes).includes(null) ? 2 : 1);
    }
  }
}
