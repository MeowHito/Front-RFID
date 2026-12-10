/**
 * Team name shown on the bib-check screens (/scanning, /scanning-2, /scanning-custom).
 *
 * RaceTiger sync writes TeamName into both `team` and `teamName`; the applicants
 * import only fills `team`. Registration sheets use filler values like "N/A",
 * "ไม่มี" or "-" for runners without a team — those count as no team so the
 * screen hides the Team box instead of printing the filler.
 */
const NO_TEAM = new Set(['-', '--', 'n/a', 'na', 'none', 'no', 'no team', 'null', 'ไม่มี', 'ไม่มีทีม', 'ไม่ระบุ']);

export function teamNameOf(runner?: { team?: string | null; teamName?: string | null } | null): string {
    if (!runner) return '';
    for (const raw of [runner.team, runner.teamName]) {
        const v = String(raw ?? '').trim();
        if (v && !NO_TEAM.has(v.toLowerCase())) return v;
    }
    return '';
}
