// The legacy scan as a gate on NEW findings: `modern-web-guidance legacy-scan <dir> --json` writes a report, this
// compares it with lint/legacy-scan.baseline.json. A report it cannot read is a failure, never "nothing found".
//
//   node build/legacy-gate.mjs <report.json>
//
// A finding that is kept on purpose (the guide's keepWhen) is raised in the baseline: `totalFindings` plus one entry in
// `kept` ({ guide, file, reason }) per finding. A new version of the scanner asks for a new baseline.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function judge(reportText, baseline, scanner) {
  if (baseline.scanner !== scanner)
    return [`the baseline is for scanner ${baseline.scanner}, installed is ${scanner}: scan again and renew it`];
  if (!Array.isArray(baseline.kept) || baseline.kept.length !== baseline.totalFindings)
    return ['the baseline needs one entry in "kept" per finding it allows'];
  if (baseline.kept.some((k) => !k.guide || !k.file || !k.reason))
    return ['every entry in "kept" needs guide, file and reason'];
  let report;
  try {
    report = JSON.parse(reportText);
  } catch {
    return ['the report of the scan is not JSON'];
  }
  if (!Number.isInteger(report?.totalFindings) || !(report.activeRuleCount > 0))
    return ['the report of the scan has no count, or no rule was active'];
  if (report.totalFindings > baseline.totalFindings)
    return [
      `${report.totalFindings} legacy findings, the baseline allows ${baseline.totalFindings}:`,
      JSON.stringify(report.guides, null, 2),
    ];
  return [];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const problems = judge(
    readFileSync(process.argv[2], 'utf8'),
    JSON.parse(read('../lint/legacy-scan.baseline.json')),
    JSON.parse(read('../package.json')).devDependencies['modern-web-guidance'],
  );
  for (const problem of problems) console.error(`legacy-gate: ${problem}`);
  process.exit(problems.length ? 1 : 0);
}
