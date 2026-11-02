// Shared age-group bucket parsing/canonicalization, used by every surface that
// groups runners into age brackets: /event/[id], /Result-Winners/[slug],
// /admin/age-group-ranking, and awards.ts.
//
// RaceTiger sometimes tags a handful of individual runners with a differently
// -shaped age-group string than the rest of the field for the same real bracket
// (e.g. "0-19" for 2 runners vs "U 19" for the other 44; "50-54" for 2 runners
// vs "50-59" for the other 68; "M 40-49" instead of "40-49"). Treating every
// literal string as its own bucket fragments filters/boards with near-duplicate
// one-off entries and silently drops those runners from the real bracket's
// ranking and awards. `buildCanonicalAgeGroups` folds minority label variants
// into whichever majority ("dominant") bucket they overlap the most.

export interface AgeGroupBucket {
    label: string;
    min: number;
    max: number;
    /**
     * Set on a bare-number label ("40") whose upper bound isn't in the label at
     * all. `buildCanonicalAgeGroups` stretches it up to the next bracket in the
     * same field; until then the bucket is just the point it opens at.
     */
    openEnded?: boolean;
}

/** Strip gender prefix ("M30-39") and Thai "ปี" suffix so labels group consistently. */
export function normalizeAgeGroupLabel(value?: string | null): string {
    return String(value || '')
        .replace(/^[MF]\s*/i, '')
        .replace(/^อายุ\s*/, '')
        .replace(/\s*ปี$/i, '')
        .trim();
}

/**
 * Numeric bracket bounds, with the unit suffixes RaceTiger appends when a race
 * brackets by something other than age. DOX RACE (dog trail) sends weight
 * classes in the same Category field — "1-4KG", "4-13KG", "13KG+" — so the
 * bracket parser has to survive a unit between the number and the -/+ and
 * decimal bounds like "4.01-13 kg".
 */
const BOUND = String.raw`\d{1,3}(?:\.\d+)?`;
const UNIT = String.raw`(?:\s*(?:kgs?|กก\.?|กิโลกรัม|กิโล))?`;

const RANGE_RE = new RegExp(`(${BOUND})${UNIT}\\s*-\\s*(${BOUND})${UNIT}`, 'i');
const PLUS_RE = new RegExp(`(${BOUND})${UNIT}\\s*\\+`, 'i');
// "ปี" (years) may sit between the number and the Thai word: "60 ปีขึ้นไป".
const YEAR = String.raw`(?:\s*ปี)?`;
const OVER_RE = new RegExp(`(${BOUND})${UNIT}${YEAR}\\s*(?:&|and\\b)?\\s*(?:over|up|ขึ้นไป)`, 'i');
// Thai upper-bound labels. "ไม่เกิน 17" (not over 17) and "17 ปีลงมา" include
// the number itself; "ต่ำกว่า 18" / "น้อยกว่า 18" (below 18) stop one short.
const TH_MAX_INCLUSIVE_RE = new RegExp(`(?:ไม่เกิน\\s*(${BOUND})|(${BOUND})${YEAR}\\s*ลงมา)`);
const TH_MAX_EXCLUSIVE_RE = new RegExp(`(?:ต่ำกว่า|น้อยกว่า)\\s*(${BOUND})`);
// "มากกว่า 60" (more than 60) starts one above the number.
const TH_MIN_EXCLUSIVE_RE = new RegExp(`มากกว่า\\s*(${BOUND})`);

export function parseAgeGroupBucket(value?: string | null): AgeGroupBucket | null {
    const label = normalizeAgeGroupLabel(value);
    if (!label) return null;

    const rangeMatch = label.match(RANGE_RE);
    if (rangeMatch) {
        return { label, min: parseFloat(rangeMatch[1]), max: parseFloat(rangeMatch[2]) };
    }

    // Thai brackets: "ไม่เกิน 17 ปี", "ต่ำกว่า 18 ปี", "มากกว่า 60 ปี"
    const thMaxIncl = label.match(TH_MAX_INCLUSIVE_RE);
    if (thMaxIncl) {
        return { label, min: 0, max: parseFloat(thMaxIncl[1] ?? thMaxIncl[2]) };
    }
    const thMaxExcl = label.match(TH_MAX_EXCLUSIVE_RE);
    if (thMaxExcl) {
        const max = parseFloat(thMaxExcl[1]) - 1;
        return { label, min: 0, max: max >= 0 ? max : 0 };
    }
    const thMinExcl = label.match(TH_MIN_EXCLUSIVE_RE);
    if (thMinExcl) {
        return { label, min: parseFloat(thMinExcl[1]) + 1, max: 999 };
    }

    const underMatch = label.match(/(?:u|under)\s*(\d+)/i);
    if (underMatch) {
        const max = parseInt(underMatch[1]) - 1;
        return { label, min: 0, max: max >= 0 ? max : 0 };
    }

    // "70+", "13KG+"
    const plusMatch = label.match(PLUS_RE);
    if (plusMatch) {
        return { label, min: parseFloat(plusMatch[1]), max: 999 };
    }

    // "60&Over", "60 & Up", "60 and over", "60 ขึ้นไป", "60 ปีขึ้นไป", "13.01 kg ขึ้นไป", "Over 60"
    const overMatch = label.match(OVER_RE)
        || label.match(/\b(?:over|above)\s*(\d+)/i);
    if (overMatch) {
        return { label, min: parseFloat(overMatch[1]), max: 999 };
    }

    // "30", "40", "50" — some RaceTiger races name an age bracket by the age it
    // opens at and nothing else (its Age from/Age to columns stay 0), so the
    // label carries no upper bound to read. Treat it as a bracket opening at
    // that age and let `buildCanonicalAgeGroups` work out where it ends.
    const bareMatch = label.match(/^(\d{1,3})$/);
    if (bareMatch) {
        const min = parseInt(bareMatch[1], 10);
        if (min >= 1 && min <= 120) return { label, min, max: min, openEnded: true };
    }

    return null;
}

const overlapAmount = (a: AgeGroupBucket, b: AgeGroupBucket) => Math.min(a.max, b.max) - Math.max(a.min, b.min);

/**
 * Given every runner's raw ageGroup string for a category, returns the
 * canonical (majority) buckets and a lookup to map any raw label — including
 * minority variants — to its canonical label.
 */
export function buildCanonicalAgeGroups(rawLabels: Array<string | undefined | null>): {
    buckets: AgeGroupBucket[];
    canonicalLabelOf: Map<string, string>;
} {
    const stats = new Map<string, { bucket: AgeGroupBucket; count: number }>();
    for (const raw of rawLabels) {
        const bucket = parseAgeGroupBucket(raw);
        if (!bucket) continue;
        const key = bucket.label.toLowerCase();
        const existing = stats.get(key);
        if (existing) existing.count += 1;
        else stats.set(key, { bucket, count: 1 });
    }

    // A bare-number bracket ("40") ends where the next bracket begins, so its
    // width comes from the field it sits in rather than from its own label:
    // "30 / 40 / 50 / 60+" resolves to 30-39, 40-49, 50-59, 60-and-up. A bare
    // number with nothing above it runs to the top.
    const allMins = Array.from(stats.values()).map(s => s.bucket.min).sort((a, b) => a - b);
    for (const { bucket } of stats.values()) {
        if (!bucket.openEnded) continue;
        const next = allMins.find(min => min > bucket.min);
        bucket.max = next !== undefined ? next - 1 : 999;
    }

    const entries = Array.from(stats.values()).sort((a, b) => b.count - a.count);

    // A bucket is "dominant" if it doesn't overlap any bucket already accepted
    // as dominant (walking from most- to least-populated), i.e. it isn't just a
    // smaller/rarer variant of an already-established real bracket.
    const dominant: { bucket: AgeGroupBucket; count: number }[] = [];
    for (const entry of entries) {
        const overlapsExisting = dominant.some(d => overlapAmount(entry.bucket, d.bucket) > 0);
        if (!overlapsExisting) dominant.push(entry);
    }

    const canonicalLabelOf = new Map<string, string>();
    for (const entry of entries) {
        const key = entry.bucket.label.toLowerCase();
        if (dominant.includes(entry)) {
            canonicalLabelOf.set(key, entry.bucket.label);
            continue;
        }
        let best: AgeGroupBucket | null = null;
        let bestOverlap = -Infinity;
        for (const d of dominant) {
            const overlap = overlapAmount(entry.bucket, d.bucket);
            if (overlap > bestOverlap) { bestOverlap = overlap; best = d.bucket; }
        }
        canonicalLabelOf.set(key, best ? best.label : entry.bucket.label);
    }

    const buckets = dominant.map(d => d.bucket).sort((a, b) => a.min - b.min || a.max - b.max);
    return { buckets, canonicalLabelOf };
}

/**
 * The age-group labels a given race distance actually uses, most-used spelling
 * per bracket, ordered youngest first.
 *
 * The same real bracket is spelled differently per distance ("30 - 39" on 25K,
 * "30-39" on 15K), so /admin/participants offers the labels belonging to the
 * distance being edited — picking a foreign spelling would strand the runner in
 * a bracket of one. Input is the per-label usage counts from
 * `GET /runners/age-groups`. Labels that don't parse as a bracket are kept at
 * the end rather than dropped, so nothing in use becomes unselectable.
 */
export function buildAgeGroupOptions(raw: { label: string; count: number }[] | undefined): string[] {
    if (!raw || raw.length === 0) return [];
    // Reuse the results page's own bucketing so the offered labels are exactly the
    // brackets a runner can land in — this drops one-off variants that merely
    // overlap a real bracket ("20-29" alongside a dominant "Under 29"), which the
    // results page would fold away anyway, leaving the picker no dead choices.
    const labels = raw.flatMap(entry => Array(Math.max(1, entry.count)).fill(entry.label) as string[]);
    const { buckets } = buildCanonicalAgeGroups(labels);
    const dominant = buckets.map(b => b.label);

    // Labels that aren't brackets at all are invisible to the canonicalizer but are
    // still in use, so keep them selectable at the end rather than dropping them.
    const unparsed = raw
        .filter(entry => !parseAgeGroupBucket(entry.label))
        .sort((a, b) => b.count - a.count)
        .map(entry => entry.label);
    return [...dominant, ...unparsed];
}

/**
 * The option a runner of `age` belongs to, so a birth-date edit can auto-select one.
 *
 * Falls back to the highest bracket starting at or below `age` when nothing
 * contains it, because RaceTiger's own brackets leave gaps: "Under 29" parses as
 * 0-28 and the next bracket starts at 30, so a 29-year-old matches nothing
 * literally but plainly belongs in "Under 29". Ages below every bracket land in
 * the youngest one. Returns '' only when no option parses as a bracket at all.
 */
export function matchAgeGroupOption(age: number, options: string[]): string {
    const parsed = options
        .map(label => ({ label, bucket: parseAgeGroupBucket(label) }))
        .filter((entry): entry is { label: string; bucket: AgeGroupBucket } => entry.bucket !== null)
        .sort((a, b) => a.bucket.min - b.bucket.min);
    if (parsed.length === 0) return '';

    const contained = parsed.find(entry => age >= entry.bucket.min && age <= entry.bucket.max);
    if (contained) return contained.label;

    let fallback = '';
    for (const entry of parsed) {
        if (entry.bucket.min <= age) fallback = entry.label;
    }
    return fallback || parsed[0].label;
}

/**
 * Re-spell an age-group label into the equivalent label used by another distance,
 * matching on the real bracket rather than the string ("50 - 59" → "50-59").
 * Returns '' when that distance has no equivalent bracket, so the caller can fall
 * back to deriving one from the birth date instead of carrying a stale label over.
 */
export function remapAgeGroupToOptions(current: string, options: string[]): string {
    if (!current || options.length === 0) return current;
    if (options.includes(current)) return current;
    const bucket = parseAgeGroupBucket(current);
    if (!bucket) return current;
    const exact = options.find(o => {
        const b = parseAgeGroupBucket(o);
        return b && b.min === bucket.min && b.max === bucket.max;
    });
    return exact || '';
}

/** Maps one raw ageGroup string to its canonical label using a lookup built by `buildCanonicalAgeGroups`. */
export function canonicalizeAgeGroup(raw: string | undefined | null, canonicalLabelOf: Map<string, string>): string {
    const bucket = parseAgeGroupBucket(raw);
    if (!bucket) return normalizeAgeGroupLabel(raw);
    return canonicalLabelOf.get(bucket.label.toLowerCase()) ?? bucket.label;
}
