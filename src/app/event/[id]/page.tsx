'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useLanguage } from '@/lib/language-context';
import { useTheme } from '@/lib/theme-context';
import { useAuth } from '@/lib/auth-context';
import { authHeaders } from '@/lib/authHeaders';
import CutoffDateTimePicker from '@/components/CutoffDateTimePicker';
import { getFollowedRunnersForEvent, isRunnerFollowed, loadFollowedRunners, subscribeFollowedRunners, type FollowedRunner } from '@/lib/followed-runners';
import { isPlaceholderRunner } from '@/lib/placeholder-runners';
import { computeAwardsForCategory, type AwardResult } from '@/lib/awards';
import { ageGroupRankByFor, computeCustomAward, normalizeCustomAwards } from '@/lib/custom-awards';
import { stripHiddenAgeGroups } from '@/lib/age-group-award-toggle';
import { isNationalitySplitCategory } from '@/lib/nationality';
import { type AgeGroupBucket, buildCanonicalAgeGroups, canonicalizeAgeGroup, normalizeAgeGroupLabel } from '@/lib/age-groups';
import RankingMenuDropdown from '@/components/RankingMenuDropdown';
import CustomAwardMenu from '@/components/CustomAwardMenu';
import CourseProfileModal, { type CourseRunner } from '@/components/CourseProfileModal';
import CheckpointBarsModal from '@/components/CheckpointBarsModal';
import { ETA_SLOWDOWN, cutoffAtMs, estimatePaceEtaMs } from '@/lib/routeProgress';
import { countryName, countryToFlag } from '@/lib/country-flags';
import { buildColumnOrder } from '@/lib/display-columns';
import {
    compareRunnerAgeGroupOrder,
    computeLiveRanks,
    deriveEffectiveStatus,
    makeCompareRunnerRankOrder,
} from '@/lib/live-ranking';
import type { RankingMenuVisibility } from '@/lib/rankingMenu';

interface Campaign {
    _id: string;
    uuid: string;
    slug?: string;
    name: string;
    shortName?: string;
    description?: string;
    eventDate: string;
    eventEndDate?: string;
    location: string;
    pictureUrl?: string;
    status: string;
    categories: RaceCategory[];
    displayColumns?: string[];
    displayColumnsLab?: string[];
    displayMode?: string;
    raceFinished?: boolean;
    /** Clump window for the 2D course profile, in minutes (default 10). */
    profileClusterMinutes?: number;
    // Award config (shared with /admin/age-group-ranking + winner pages)
    overallDisplayCount?: number;
    /** `false` = this event gives no Overall award (admin/top-overall master switch). */
    overallEnabled?: boolean;
    overallDisabledCategories?: string[];
    ageGroupDisabledCategories?: string[];
    /** Per-distance overrides of the Overall rank count (admin/top-overall). */
    overallDisplayCountByCategory?: { category: string; count: number }[];
    /** Per-distance rank range of the Top Runners board (admin/top-overall). */
    topRunnersRangeByCategory?: { category: string; start: number; end: number }[];
    topRunnersExcludeOverallCategories?: string[];
    topRunnersNetCategories?: string[];
    topRunnersEnabled?: boolean;
    ageGroupDisplayCount?: number;
    /** `false` → results are not split by gender (see lib/gender-split). */
    genderSplitEnabled?: boolean;
    bestOfDisplayCount?: number;
    excludeOverallFromAgeGroup?: number;
    excludeOverallThaiFromAgeGroup?: number;
    excludeOverallForeignFromAgeGroup?: number;
    excludeAgeGroupTop?: number;
    separateOverallNationalityCategories?: string[];
    rankingMenuVisibility?: RankingMenuVisibility[];
    /** Awards built on /admin/award-builder (see lib/custom-awards). */
    customAwards?: unknown;
}

interface RaceCategory {
    name: string;
    distance: string;
    startTime: string;
    cutoff: string;
    elevation?: string;
    raceType?: string;
    badgeColor: string;
    status: string;
    /** `false` = this distance has no age groups at all (admin/categories switch). */
    ageGroupEnabled?: boolean;
}

/** How long a status/time edit saved here overrides the (cached) runners feed. */
const PENDING_EDIT_TTL_MS = 45_000;

interface Runner {
    _id: string;
    eventId?: string;
    bib: string;
    firstName: string;
    lastName: string;
    firstNameTh?: string;
    lastNameTh?: string;
    gender: string;
    category: string;
    ageGroup: string;
    age?: number;
    status: string;
    netTime?: number;
    elapsedTime?: number;
    gunTime?: number;
    netTimeStr?: string;
    gunTimeStr?: string;
    overallRank?: number;
    genderRank?: number;
    genderNetRank?: number;
    ageGroupRank?: number;
    ageGroupNetRank?: number;
    categoryRank?: number;
    categoryNetRank?: number;
    nationality?: string;
    team?: string;
    teamName?: string;
    latestCheckpoint?: string;
    passedCount?: number;
    /** Uppercased checkpoint names whose time was typed in by staff (shown in orange). */
    manualCheckpoints?: string[];
    lapCount?: number;
    bestLapTime?: number;
    avgLapTime?: number;
    lastLapTime?: number;
    lastPassTime?: string;
    isStarted?: boolean;
    gunPace?: string;
    netPace?: string;
    totalFinishers?: number;
    genderFinishers?: number;
    statusCheckpoint?: string;
    statusNote?: string;
    statusChangedBy?: string;
    statusChangedAt?: string;
    /** Why this runner is DNF: 'withdraw' = staff pulled them, 'cutoff' = the cut-off rule did. */
    dnfKind?: 'withdraw' | 'cutoff';
    /** Cut-off DNF only: they did reach `statusCheckpoint`, just after its cut-off. */
    statusCheckpointArrived?: boolean;
    /** ISO time of this runner's FINISH scan, if they have one (set even for DNF/DQ). */
    finishScanTime?: string;
    /** Admin-set flag: a DNF/DQ runner who is confirmed back at the finish area. */
    returnedHome?: boolean;
    returnedHomeNote?: string;
    scanTime?: string;
    distanceFromStart?: number;
    splitTime?: number;
    // RaceTiger pass-time fields
    chipCode?: string;
    printingCode?: string;
    splitNo?: number;
    splitDesc?: string;
    splitPace?: string;
    gunTimeMs?: number;
    netTimeMs?: number;
    totalGunTime?: number;
    totalNetTime?: number;
    totalGunTimeMs?: number;
    totalNetTimeMs?: number;
    supplement?: string;
    cutOff?: string;
    legTime?: number;
    legPace?: string;
    legDistance?: number;
    lagMs?: number;
}

interface TimingRecord {
    _id: string;
    runnerId: string;
    eventId: string;
    scanTime: string;
    splitTime?: number;
    elapsedTime?: number;
    distanceFromStart?: number;
    netTime?: number;
    // ... (rest of the properties remain the same)
}

interface CheckpointMapping {
    _id: string;
    eventId: string;
    orderNum?: number;
    distanceFromStart?: number;
    checkpointId?: {
        _id?: string;
        name?: string;
        type?: string;
        kmCumulative?: number;
        kmCumulativeByDistance?: Record<string, number>;
    } | string;
}

// Resolved checkpoint distance info per event
interface CheckpointDistanceLookup {
    [eventId: string]: {
        checkpoints: Record<string, number>;
        cpOrders: Record<string, number>;
        /** Lower-cased key → the checkpoint's name as stored. The timing API
         *  matches the name exactly, so the original casing has to survive. */
        cpLabels: Record<string, string>;
        totalDistance: number;
        totalCheckpoints: number;
    };
}

type RunnerFilterGender = 'ALL' | 'FOLLOWED' | 'M' | 'F';

function normalizeComparableText(value?: string | null): string {
    return String(value || '').trim().toLowerCase().replace(/[^a-z0-9ก-๙]+/g, '');
}

function parseDistanceValue(value: unknown): number | null {
    const raw = String(value || '').replace(/,/g, '');
    const match = raw.match(/-?\d+(?:\.\d+)?/);
    if (!match) return null;
    const parsed = Number(match[0]);
    return Number.isFinite(parsed) ? parsed : null;
}

function parseElapsedTimeToMs(value?: string | null): number {
    const trimmed = String(value || '').trim();
    if (!trimmed) return 0;
    const parts = trimmed.split(':').map(Number);
    if (parts.some((part) => Number.isNaN(part))) return 0;
    if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
    if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
    return 0;
}

type ColDef = { key: string; label: string; w: string; mw: string; align: 'left' | 'center' | 'right'; fixed?: boolean; desktopOnly?: boolean };

// Marathon column definitions
const COL_DEFS: ColDef[] = [
    { key: 'rank', label: 'Rank', w: '3%', mw: '4%', align: 'center', fixed: true },
    { key: 'genRank', label: 'Gen', w: '3%', mw: '4%', align: 'center' },
    { key: 'catRank', label: 'Age', w: '6%', mw: '9%', align: 'center' },
    { key: 'award', label: 'Award', w: '7%', mw: '12%', align: 'center' },
    // Placings of the /admin/award-builder awards whose trophy is on (Award above is
    // the older Top-Overall / age-group setup). Each is switched on in /admin/display.
    { key: 'awards', label: 'Awards', w: '8%', mw: '13%', align: 'center' },
    { key: 'runner', label: 'Runner', w: '15%', mw: '22%', align: 'left', fixed: true },
    { key: 'sex', label: 'Sex', w: '3%', mw: '5%', align: 'center' },
    { key: 'status', label: 'Status', w: '8%', mw: '10%', align: 'left', fixed: true },
    { key: 'gunTime', label: 'Gun Time', w: '6%', mw: '6%', align: 'left' },
    { key: 'netTime', label: 'Net Time', w: '7%', mw: '10%', align: 'center' },
    { key: 'genNet', label: 'Gen Net', w: '4%', mw: '5%', align: 'center' },
    { key: 'gunPace', label: 'Gun Pace', w: '5%', mw: '8%', align: 'center' },
    { key: 'netPace', label: 'Net Pace', w: '5%', mw: '8%', align: 'center' },
    { key: 'finish', label: 'Finish', w: '4%', mw: '5%', align: 'center' },
    { key: 'genFin', label: 'Gen Fin', w: '4%', mw: '5%', align: 'center' },
    // RaceTiger Pass Time columns
    { key: 'chipCode', label: 'Chip Code', w: '6%', mw: '8%', align: 'center' },
    { key: 'printingCode', label: 'Print Code', w: '5%', mw: '7%', align: 'center' },
    { key: 'splitNo', label: 'Split No', w: '4%', mw: '5%', align: 'center' },
    { key: 'splitName', label: 'Split Name', w: '6%', mw: '8%', align: 'center' },
    { key: 'splitTime', label: 'Split Time', w: '5%', mw: '7%', align: 'center' },
    { key: 'splitPace', label: 'Split Pace', w: '5%', mw: '7%', align: 'center' },
    { key: 'distFromStart', label: 'Distance', w: '5%', mw: '6%', align: 'center' },
    { key: 'gunTimeMs', label: 'Gun(ms)', w: '5%', mw: '7%', align: 'center' },
    { key: 'netTimeMs', label: 'Net(ms)', w: '5%', mw: '7%', align: 'center' },
    { key: 'totalGunTime', label: 'Total Gun', w: '5%', mw: '7%', align: 'center' },
    { key: 'totalNetTime', label: 'Total Net', w: '5%', mw: '7%', align: 'center' },
    { key: 'supplement', label: 'Supplement', w: '5%', mw: '6%', align: 'center' },
    { key: 'cutOff', label: 'Cut-off', w: '4%', mw: '5%', align: 'center' },
    { key: 'legTime', label: 'Leg Time', w: '5%', mw: '7%', align: 'center' },
    { key: 'legPace', label: 'Leg Pace', w: '5%', mw: '7%', align: 'center' },
    { key: 'legDistance', label: 'Leg Dist', w: '5%', mw: '6%', align: 'center' },
    { key: 'lagMs', label: 'Lag MS', w: '4%', mw: '5%', align: 'center' },
    { key: 'nextStation', label: 'Next / ETA', w: '9%', mw: '12%', align: 'center' },
    { key: 'progress', label: 'Progress', w: '8%', mw: '8%', align: 'right', fixed: true, desktopOnly: true },
];
const TOGGLEABLE_KEYS = COL_DEFS.filter(c => !c.fixed).map(c => c.key);
const MARATHON_PUBLIC_DEFAULT_KEYS = ['genRank', 'catRank', 'award', 'sex', 'gunTime', 'netTime', 'distFromStart', 'nextStation'];
// Columns a viewer without login may see (when /admin/display has them on). "awards"
// is public too. Campaigns created since 2026-12 are saved with "awards" instead of
// "award"; this fallback only applies to older campaigns that never saved columns.
const MARATHON_PUBLIC_KEYS = [...MARATHON_PUBLIC_DEFAULT_KEYS, 'awards'];
// Default visible toggleable columns (only columns that typically have data from RaceTiger)
const DEFAULT_VISIBLE_KEYS = MARATHON_PUBLIC_DEFAULT_KEYS;

// Lab (lap-based) column definitions
const LAB_COL_DEFS: ColDef[] = [
    { key: 'rank', label: 'Rank', w: '4%', mw: '8%', align: 'center', fixed: true },
    { key: 'runner', label: 'Runner', w: '16%', mw: '32%', align: 'left', fixed: true },
    { key: 'sex', label: 'Sex', w: '4%', mw: '6%', align: 'center' },
    { key: 'laps', label: 'Laps', w: '5%', mw: '8%', align: 'center', fixed: true },
    { key: 'bestLap', label: 'Best Lap', w: '8%', mw: '12%', align: 'center' },
    { key: 'avgLap', label: 'Avg Lap', w: '8%', mw: '12%', align: 'center' },
    { key: 'lastLap', label: 'Last Lap', w: '8%', mw: '12%', align: 'center' },
    { key: 'totalTime', label: 'Total Time', w: '8%', mw: '12%', align: 'center' },
    { key: 'lastPass', label: 'Last Pass', w: '10%', mw: '14%', align: 'center' },
    { key: 'lapPace', label: 'Lap Pace', w: '7%', mw: '10%', align: 'center' },
    { key: 'status', label: 'Status', w: '7%', mw: '9%', align: 'left' },
    { key: 'progress', label: 'Progress', w: '8%', mw: '8%', align: 'right', fixed: true, desktopOnly: true },
];
const LAB_TOGGLEABLE_KEYS = LAB_COL_DEFS.filter(c => !c.fixed).map(c => c.key);

function formatTime(ms: number | undefined | null): string {
    if (ms === undefined || ms === null || ms < 0) return '-';
    if (ms === 0) return '0:00:00';
    const hours = Math.floor(ms / 3600000);
    const minutes = Math.floor((ms % 3600000) / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}

// Parse "HH:MM:SS" or "MM:SS" into milliseconds. Returns null on bad input.
function parseTimeStrToMs(str: string): number | null {
    if (!str || !str.trim()) return null;
    const parts = str.trim().split(':');
    if (parts.length === 3) {
        const h = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10);
        const s = parseInt(parts[2], 10);
        if (!isNaN(h) && !isNaN(m) && !isNaN(s)) return (h * 3600 + m * 60 + s) * 1000;
    }
    if (parts.length === 2) {
        const m = parseInt(parts[0], 10);
        const s = parseInt(parts[1], 10);
        if (!isNaN(m) && !isNaN(s)) return (m * 60 + s) * 1000;
    }
    return null;
}

// "1:02:03.456", "02:03" or a pace like "5:12" → ms. null when it isn't a duration.
function parseDurationMs(value?: string | null): number | null {
    const match = String(value ?? '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?/);
    if (!match) return null;
    const [, h, m, s, frac] = match;
    const ms = frac ? parseInt(frac.padEnd(3, '0'), 10) : 0;
    return ((parseInt(h || '0', 10) * 60 + parseInt(m, 10)) * 60 + parseInt(s, 10)) * 1000 + ms;
}

function msToHHMMSS(ms?: number): string {
    if (!ms || ms <= 0) return '';
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function formatDisplayTimeString(value?: string | null, showMilliseconds = false): string {
    const trimmed = String(value || '').trim();
    if (!trimmed) return '';
    return showMilliseconds ? trimmed : trimmed.replace(/(\.\d{1,3})$/, '');
}

/** Elapsed-time strings only (gun/net), never wall-clock times.
 *  A manually edited time is stored zero-padded ("00:00:06" — msToHHMMSS pads the
 *  hour for the edit box) while synced rows render through formatTime() as
 *  "0:00:06". Drop the padding so an edited row matches the rest of the column. */
function formatDurationString(value?: string | null, showMilliseconds = false): string {
    return formatDisplayTimeString(value, showMilliseconds).replace(/^0(\d:\d{2}:\d{2}(?:\.\d+)?)$/, '$1');
}

function formatStatusScanTime(dateString: string | undefined, showMilliseconds = false): string {
    if (!dateString) return '';
    const d = new Date(dateString);
    if (Number.isNaN(d.getTime())) return '';
    const baseTime = `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}:${d.getSeconds().toString().padStart(2, '0')}`;
    return formatDisplayTimeString(`${baseTime}.${d.getMilliseconds().toString().padStart(3, '0')}`, showMilliseconds);
}

function formatDate(dateString: string, locale: string = 'en-US'): string {
    const date = new Date(dateString);
    return date.toLocaleDateString(locale, { day: '2-digit', month: 'short', year: 'numeric' });
}

function getStatusLabel(status: string): string {
    switch (status) {
        case 'finished': return 'FINISH';
        case 'in_progress': return 'Running';
        case 'dnf': return 'DNF';
        case 'dns': return 'DNS';
        case 'dq': return 'DQ';
        case 'not_started': return 'DNS';
        default: return status?.toUpperCase() || '-';
    }
}

/**
 * The reason behind a stopped status, as staff read it: "Auto DNF: missed the FINISH cut-off
 * (06/09/2026 14:30)" becomes "missed the FINISH cut-off (06/09/2026 14:30)" — the badge next
 * to it already says DNF, so repeating it just eats the column.
 */
function getStatusReason(note?: string): string {
    const text = String(note || '').trim();
    if (!text) return '';
    const stripped = text.replace(/^(auto\s+)?(dnf|dns|dq)\s*:\s*/i, '').trim();
    return stripped || text;
}

/**
 * The line under a DNF badge. The checkpoint it names is always the last one the runner
 * actually reached — where they are, not which cut-off caught them:
 *   "CP3 - Withdraw"        staff pulled them (or they retired) at CP3
 *   "CP4 - CUT-OFF"         cut at CP5 without ever getting there — last seen at CP4
 *   "CP5 - CUT-OFF ARRIVED" cut at CP5 and did reach it, just after the cut-off
 *
 * A withdrawal staff recorded without a checkpoint falls back to that same last-passed
 * checkpoint. A runner with no crossing at all has no position to name, so the line
 * reads as a bare "Withdraw" / "CUT-OFF".
 */
function getDnfDetailLabel(runner: Runner, lastPassedCheckpoint?: string): string {
    const stoppedAt = String(runner.statusCheckpoint || '').trim();
    const lastPassed = String(lastPassedCheckpoint || '').trim();
    const label = (checkpoint: string, reason: string) => (checkpoint ? `${checkpoint.toUpperCase()} - ${reason}` : reason);

    if (runner.dnfKind === 'cutoff') {
        // ARRIVED means the cut-off checkpoint IS the last one they reached.
        if (runner.statusCheckpointArrived) return label(stoppedAt || lastPassed, 'CUT-OFF ARRIVED');
        // Otherwise they are still out between the previous checkpoint and this one, so the
        // row names that previous one. `lastPassedCheckpoint` falls back to statusCheckpoint
        // for a runner with no crossings at all — a place they were never at, so drop it.
        const stillAt = normalizeComparableText(lastPassed) === normalizeComparableText(stoppedAt) ? '' : lastPassed;
        return label(stillAt, 'CUT-OFF');
    }

    return label(stoppedAt || lastPassed, 'Withdraw');
}

function FollowHeartIcon({ filled, size = 14, color }: { filled: boolean; size?: number; color: string }) {
    return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className="block" style={{ width: size, height: size }}>
            <path d="M12 21.35 10.55 20.03C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35Z" fill={filled ? color : 'none'} stroke={color} strokeWidth="2" strokeLinejoin="round" />
        </svg>
    );
}

export default function EventLivePage() {
    const { language } = useLanguage();
    const { theme } = useTheme();
    const { isAdmin, isAuthenticated } = useAuth();
    const params = useParams();
    const router = useRouter();
    const searchParams = useSearchParams();
    const eventKey = params.id as string;

    const catFromUrl = searchParams.get('cat') || '';

    const [campaign, setCampaign] = useState<Campaign | null>(null);
    // ... (rest of the code remains the same)
    const [rawRunners, setRunners] = useState<Runner[]>([]);
    // Distances with no age groups (admin/categories) show none on the table — the
    // AGE column, the age-group filter and the "(30-39)" suffix all key off
    // `runner.ageGroup`, so blanking it here covers every render site, including
    // rows refreshed over the socket.
    const runners = useMemo(() => stripHiddenAgeGroups(rawRunners, campaign), [rawRunners, campaign]);
    // How many people have saved/downloaded their e-slip (aggregated across all distances)
    const [eslipStats, setEslipStats] = useState<{ totalDownloads: number; uniqueRunners: number } | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [searchQuery, setSearchQuery] = useState('');
    const [filterGender, setFilterGender] = useState<RunnerFilterGender>('ALL');
    const [filterCategory, setFilterCategory] = useState(catFromUrl);
    const [filterStatus, setFilterStatus] = useState('ALL');
    const [filterAgeGroup, setFilterAgeGroup] = useState('');
    // Admin-only: when on, runners with an incomplete-checkpoint alert (⚠) are pulled to the top
    const [sortAlertsFirst, setSortAlertsFirst] = useState(false);
    // Admin-only: click a column header to sort the table by it (spotting odd times)
    const [columnSort, setColumnSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
    // Runner detail is now handled by /runner/[id] page

    const [showGenRank, setShowGenRank] = useState(true);
    const [showCatRank, setShowCatRank] = useState(true);
    const [showColDropdown, setShowColDropdown] = useState(false);
    const [showAllColumns, setShowAllColumns] = useState(false);
    const [isMobile, setIsMobile] = useState(false);

    // 2D course profile popup — the distances that have a GPX line uploaded, so
    // the button only appears where there is something to show.
    const [showCourseProfile, setShowCourseProfile] = useState(false);
    const [showCheckpointBars, setShowCheckpointBars] = useState(false);
    const [routeCategories, setRouteCategories] = useState<Set<string>>(new Set());

    const [currentTime, setCurrentTime] = useState(new Date());
    const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
    const [checkpointMappings, setCheckpointMappings] = useState<CheckpointMapping[]>([]);
    const [totalDistance, setTotalDistance] = useState<number>(0);
    const [cpDistanceLookup, setCpDistanceLookup] = useState<CheckpointDistanceLookup>({});
    const [followedRunners, setFollowedRunners] = useState<FollowedRunner[]>([]);

    // Admin status edit modal
    const [editingRunner, setEditingRunner] = useState<Runner | null>(null);
    const [editStatus, setEditStatus] = useState('');
    const [editCheckpoint, setEditCheckpoint] = useState('');
    const [editNote, setEditNote] = useState('');
    const [editGunTime, setEditGunTime] = useState('');
    const [editChipTime, setEditChipTime] = useState('');
    const [editSaving, setEditSaving] = useState(false);
    const [editSaveError, setEditSaveError] = useState<string | null>(null);

    // Status / time edits saved from this page, keyed by runner id. The write lands in
    // Mongo at once, but the polled runners feed is cached upstream (Next proxy 5s +
    // backend public-api 8s + nginx, each per worker), so a poll can still hand back the
    // pre-edit row and the table snaps back for a few seconds. Every incoming list gets
    // these laid over it until they expire — kept the whole window rather than dropped on
    // the first matching poll, because the next poll may hit another, staler worker.
    const pendingEditsRef = useRef<Map<string, { patch: Partial<Runner>; until: number }>>(new Map());
    const rememberRunnerEdit = useCallback((id: string, patch: Partial<Runner>) => {
        const now = Date.now();
        const prev = pendingEditsRef.current.get(id);
        pendingEditsRef.current.set(id, {
            patch: { ...(prev && prev.until > now ? prev.patch : {}), ...patch },
            until: now + PENDING_EDIT_TTL_MS,
        });
    }, []);
    const applyPendingEdits = useCallback((list: Runner[]): Runner[] => {
        const pending = pendingEditsRef.current;
        if (pending.size === 0) return list;
        const now = Date.now();
        for (const [id, entry] of pending) if (entry.until <= now) pending.delete(id);
        if (pending.size === 0) return list;
        return list.map(r => {
            const entry = pending.get(r._id);
            // Re-derived like every other feed row (a raw not_started with times → in_progress).
            return entry ? deriveEffectiveStatus({ ...r, ...entry.patch }) : r;
        });
    }, []);

    // "Back at the finish" ticks made from the table, keyed by runner id. The runners
    // feed is cached a few seconds upstream, so the toggle has to answer from local
    // state or the icon appears to snap back right after it is clicked.
    const [homeEdits, setHomeEdits] = useState<Record<string, boolean>>({});
    const [homeSavingId, setHomeSavingId] = useState<string | null>(null);

    // Checkpoint timing data for edit modal
    const [editCheckpoints, setEditCheckpoints] = useState<{name: string; orderNum: number; type: string}[]>([]);
    const [editTimingRecords, setEditTimingRecords] = useState<{_id?: string; checkpoint: string; scanTime: string; order?: number; isManualTime?: boolean}[]>([]);
    const [editTimingChanges, setEditTimingChanges] = useState<Record<string, string>>({});
    const [editTimingLoading, setEditTimingLoading] = useState(false);
    const [editTimingSaveMsg, setEditTimingSaveMsg] = useState<string | null>(null);
    const [cpTimingPickerOpen, setCpTimingPickerOpen] = useState<string | null>(null);
    const [clearingCheckpoint, setClearingCheckpoint] = useState<string | null>(null);

    // Manual Status bulk modal
    const [showManualStatusModal, setShowManualStatusModal] = useState(false);
    const [manualSelectedIds, setManualSelectedIds] = useState<Set<string>>(new Set());
    const [manualStatus, setManualStatus] = useState('dnf');
    const [manualCheckpoint, setManualCheckpoint] = useState('');
    const [manualNote, setManualNote] = useState('');
    const [manualSearch, setManualSearch] = useState('');
    const [manualSaving, setManualSaving] = useState(false);
    const [manualSaveError, setManualSaveError] = useState<string | null>(null);
    const [manualSaveSuccess, setManualSaveSuccess] = useState<string | null>(null);
    const [manualCheckpoints, setManualCheckpoints] = useState<{name: string; orderNum: number; type: string}[]>([]);
    const [manualCheckpointsLoading, setManualCheckpointsLoading] = useState(false);
    const [manualSort, setManualSort] = useState<'rank' | 'name' | 'bib'>('rank');
    const [manualShowSelectedOnly, setManualShowSelectedOnly] = useState(false);
    // Per-runner gun/net time edits inside the bulk Manual Status modal.
    const [manualTimeEdits, setManualTimeEdits] = useState<Record<string, { gun?: string; net?: string }>>({});

    const toApiData = (payload: any) => payload?.data ?? payload;

    // Ranking helpers live in @/lib/live-ranking so the public results table and
    // /admin/export produce identical RANK / GEN / AGE numbers. `useStoredRank` is
    // off whenever a category splits Overall by nationality (stored ranks are then
    // per-nationality and no longer a valid global sort key).
    const compareRunnerRankOrder = useMemo(
        () => makeCompareRunnerRankOrder(!(campaign?.separateOverallNationalityCategories?.length)),
        [campaign?.separateOverallNationalityCategories],
    );

    /**
     * Race clock at the last checkpoint, in ms — what the Next/ETA column divides
     * by the distance covered to price the leg ahead. The 2D course profile walks
     * its figures on the same number, so the two never disagree.
     */
    function getRunnerEtaElapsedMs(runner: Runner) {
        const direct = runner.gunTime || runner.elapsedTime || runner.netTime
            || runner.gunTimeMs || runner.totalGunTime || runner.netTimeMs || runner.totalNetTime || 0;
        if (direct) return direct;
        // Fallback: parse gunTimeStr like "01:32:17" → ms
        if (runner.gunTimeStr) {
            const parts = runner.gunTimeStr.split(':').map(Number);
            if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
            if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
        }
        return 0;
    }

    /**
     * Times an admin typed in by hand (a missed checkpoint filled in, or a corrected
     * scan) are rendered in orange so it's obvious at a glance which figures on the
     * table did not come off an RFID mat. The backend flags them per checkpoint on
     * `manualCheckpoints`.
     *
     * The orange is staff bookkeeping, not a result: to the public — and to any
     * signed-in role that is not an admin — a hand-entered time is just a time, so
     * both predicates below report "not manual" for them and the table keeps its
     * normal colours.
     */
    const MANUAL_TIME_COLOR = '#f97316';

    function isManualCheckpoint(runner: Runner, checkpointName?: string | null): boolean {
        if (!isAdmin) return false;
        const list = runner.manualCheckpoints;
        if (!list?.length) return false;
        const target = String(checkpointName || '').trim().toUpperCase();
        if (!target) return false;
        return list.some(cp => String(cp || '').trim().toUpperCase() === target);
    }

    /** The finish time (gun/net/total) is manual when the FINISH record itself was typed in. */
    function hasManualFinishTime(runner: Runner): boolean {
        if (!isAdmin) return false;
        return (runner.manualCheckpoints || []).some(cp => isFinishCheckpointName(cp));
    }

    /**
     * A DNF/DQ runner is accounted for once they are back at the finish area — either
     * because a FINISH mat picked them up on the way in, or because staff ticked the
     * flag by hand for someone who came back without a working chip. Anyone stopped on
     * course without either is still out there, which is the thing operations needs to
     * see at a glance.
     */
    function isStoppedRunner(runner: Runner): boolean {
        const status = String(runner.status || '').toLowerCase();
        return status === 'dnf' || status === 'dq';
    }

    /** The hand-set flag, with any tick made in this session layered on top. */
    function isMarkedHome(runner: Runner): boolean {
        const edit = homeEdits[runner._id];
        return edit !== undefined ? edit : runner.returnedHome === true;
    }

    function hasReturnedHome(runner: Runner): boolean {
        return isMarkedHome(runner) || !!runner.finishScanTime;
    }

    function returnedHomeTitle(runner: Runner): string {
        const manual = !runner.finishScanTime;
        const base = language === 'th'
            ? (manual ? 'กลับถึงเส้นชัยแล้ว (แอดมินระบุเอง)' : 'กลับถึงเส้นชัยแล้ว (มีสแกนที่จุด FINISH)')
            : (manual ? 'Back at the finish (marked by staff)' : 'Back at the finish (FINISH scan recorded)');
        const note = String(runner.returnedHomeNote || '').trim();
        return note ? `${base} · ${note}` : base;
    }

    /**
     * Toggle the flag straight from the table. Deliberately NOT tied to the finish
     * time: a runner who was swept back to the finish area has come home without
     * finishing, and inventing a FINISH time to say so would corrupt the results.
     */
    async function toggleReturnedHome(runner: Runner, event: React.MouseEvent) {
        event.stopPropagation();
        const id = runner._id;
        if (homeSavingId === id) return;
        const next = !isMarkedHome(runner);
        const prev = homeEdits[id];
        setHomeEdits(m => ({ ...m, [id]: next }));
        setHomeSavingId(id);
        try {
            const res = await fetch(`/api/runners/${id}`, {
                method: 'PUT',
                headers: authHeaders(),
                body: JSON.stringify({ returnedHome: next }),
            });
            if (!res.ok) throw new Error(String(res.status));
            setRunners(list => list.map(r => (r._id === id ? { ...r, returnedHome: next } : r)));
        } catch (err) {
            console.error('Failed to save returned-home flag', err);
            setHomeEdits(m => {
                const copy = { ...m };
                if (prev === undefined) delete copy[id]; else copy[id] = prev;
                return copy;
            });
            alert(language === 'th' ? 'บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง' : 'Could not save. Please try again.');
        } finally {
            setHomeSavingId(cur => (cur === id ? null : cur));
        }
    }

    function manualTimeTitle(): string {
        return language === 'th' ? 'เวลาที่แอดมินใส่เอง (แมนนวล)' : 'Time entered manually by an admin';
    }

    function isFinishCheckpointName(value?: string | null): boolean {
        const upper = String(value || '').trim().toUpperCase();
        return upper.includes('FINISH') || upper === 'FIN';
    }

    function resolveCheckpointMatch(eventId: string | undefined, checkpointName: string | undefined) {
        const evLookup = eventId ? cpDistanceLookup[eventId] : null;
        if (!evLookup || !checkpointName) return { key: '', order: 0 };
        const rawKey = checkpointName.trim().toLowerCase();
        if (evLookup.checkpoints[rawKey] !== undefined || evLookup.cpOrders[rawKey] !== undefined) {
            return { key: rawKey, order: evLookup.cpOrders[rawKey] ?? 0 };
        }
        const normalized = normalizeComparableText(checkpointName);
        if (!normalized) return { key: '', order: 0 };
        for (const key of Object.keys(evLookup.cpOrders)) {
            if (normalizeComparableText(key) === normalized) {
                return { key, order: evLookup.cpOrders[key] ?? 0 };
            }
        }
        return { key: '', order: 0 };
    }

    function getRunnerCheckpointMeta(runner: Runner) {
        const evLookup = runner.eventId ? cpDistanceLookup[runner.eventId] : null;
        const latestMatch = resolveCheckpointMatch(runner.eventId, runner.latestCheckpoint);
        const splitMatch = resolveCheckpointMatch(runner.eventId, runner.splitDesc);
        const latestOrder = latestMatch.order || 0;
        const splitOrder = Math.max(splitMatch.order || 0, runner.splitNo || 0);
        const useSplitCheckpoint = !!runner.splitDesc && splitOrder >= latestOrder;
        const checkpointName = useSplitCheckpoint
            ? (runner.splitDesc || runner.latestCheckpoint || runner.statusCheckpoint || '')
            : (runner.latestCheckpoint || runner.splitDesc || runner.statusCheckpoint || '');
        const checkpointKey = useSplitCheckpoint ? splitMatch.key : latestMatch.key;
        const checkpointOrder = useSplitCheckpoint ? splitOrder : latestOrder;
        const totalCheckpoints = evLookup?.totalCheckpoints || 0;
        const completedCpCountRaw = (runner.passedCount ?? 0) > 0 ? (runner.passedCount ?? 0) : checkpointOrder;
        const completedCpCount = totalCheckpoints > 0 ? Math.min(completedCpCountRaw, totalCheckpoints) : completedCpCountRaw;
        return {
            evLookup,
            checkpointName,
            checkpointKey,
            checkpointOrder,
            totalCheckpoints,
            completedCpCount,
            useSplitCheckpoint,
            isFinishLike: runner.status === 'finished' || isFinishCheckpointName(checkpointName) || (checkpointKey ? isFinishCheckpointName(checkpointKey) : false),
        };
    }

    // Mirrors the per-row `showProgressAlert` predicate (see the ⚠ marker): a runner
    // shown as finished/finish-like but whose passed-checkpoint count is still incomplete.
    function runnerHasProgressAlert(runner: Runner) {
        const meta = getRunnerCheckpointMeta(runner);
        const isStoppedStatus = ['dns', 'dnf', 'dq', 'not_started'].includes(runner.status);
        const isFinishLike = runner.status === 'finished' || (meta.isFinishLike && !isStoppedStatus);
        return isFinishLike && meta.totalCheckpoints > 0 && meta.completedCpCount > 0 && meta.completedCpCount < meta.totalCheckpoints;
    }

    /**
     * What the ⚠ sort pulls to the top: the incomplete-checkpoint alerts, plus
     * every DQ. A DQ is the other row an admin goes looking for — auto-DQ in
     * particular is the system's guess and wants checking — and both are needles
     * in a table of several hundred finishers.
     */
    function runnerNeedsAttention(runner: Runner) {
        return String(runner.status || '').toLowerCase() === 'dq' || runnerHasProgressAlert(runner);
    }

    useEffect(() => {
        const timer = setInterval(() => setCurrentTime(new Date()), 1000);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        setFollowedRunners(loadFollowedRunners());
        return subscribeFollowedRunners(setFollowedRunners);
    }, []);

    // Detect mobile viewport
    useEffect(() => {
        const checkMobile = () => setIsMobile(window.innerWidth < 768);
        checkMobile();
        window.addEventListener('resize', checkMobile);
        return () => window.removeEventListener('resize', checkMobile);
    }, []);

    useEffect(() => { if (eventKey) fetchEventData(); }, [eventKey]);

    // Load e-slip download stats once the campaign id is known (admin-only, refreshed every 60s).
    useEffect(() => {
        if (!isAdmin) { setEslipStats(null); return; }
        const slug = campaign?.slug || campaign?._id;
        if (!slug) return;
        let cancelled = false;
        const load = async () => {
            try {
                const res = await fetch(`/api/eslip-stats/${slug}`, { cache: 'no-store' });
                if (!res.ok) return;
                const json = await res.json().catch(() => ({}));
                const data = json?.data ?? json;
                if (!cancelled && data && typeof data.totalDownloads === 'number') {
                    setEslipStats({ totalDownloads: data.totalDownloads, uniqueRunners: data.uniqueRunners ?? 0 });
                }
            } catch { /* ignore */ }
        };
        load();
        const t = setInterval(load, 60000);
        return () => { cancelled = true; clearInterval(t); };
    }, [isAdmin, campaign?.slug, campaign?._id]);

    // Choose API endpoint based on raceFinished flag
    const isRaceFinished = campaign?.raceFinished ?? false;
    const runnersApiUrl = isRaceFinished
        ? `/api/runners?id=${campaign?._id}`
        : `/api/runners/passtime?id=${campaign?._id}`;

    // Auto-refresh runners every 10s while the race is live.
    // When raceFinished=true, results are frozen — no polling, no rank recompute.
    // Edits made via the admin panel trigger a full fetchEventData() refresh on their own.
    useEffect(() => {
        if (!campaign?._id) return;
        if (isRaceFinished) return;
        const refreshInterval = setInterval(async () => {
            try {
                const url = `/api/runners/passtime?id=${campaign._id}`;
                const runnersRes = await fetch(url, { cache: 'no-store' });
                if (runnersRes.ok) {
                    const runnersData = await runnersRes.json().catch(() => ({}));
                    const list = (runnersData?.data?.data as Runner[]) || (runnersData?.data as Runner[]) || (Array.isArray(runnersData) ? runnersData : []);
                    if (Array.isArray(list) && list.length > 0) {
                        const mapped = list.map(deriveEffectiveStatus).filter(r => !isPlaceholderRunner(r));
                        setRunners(applyPendingEdits(mapped));
                        setLastUpdated(new Date());
                    }
                }
            } catch { /* silently retry next interval */ }
        }, 10_000);
        return () => clearInterval(refreshInterval);
    }, [campaign?._id, isRaceFinished, applyPendingEdits]);

    // Which distances have a GPX course line. `meta=true` leaves out the coords,
    // so this stays cheap — the full track is only pulled when the popup opens.
    useEffect(() => {
        if (!campaign?._id) return;
        let alive = true;
        (async () => {
            try {
                const res = await fetch(`/api/routes?campaignId=${campaign._id}&meta=true`, { cache: 'no-store' });
                if (!res.ok) return;
                const data = await res.json();
                if (!alive || !Array.isArray(data)) return;
                setRouteCategories(new Set(
                    data.map((r: { category?: string }) => normalizeComparableText(r?.category)).filter(Boolean)
                ));
            } catch { /* the button simply stays hidden */ }
        })();
        return () => { alive = false; };
    }, [campaign?._id]);

    async function fetchEventData() {
        try {
            setLoading(true);
            setError(null);

            const campaignRes = await fetch(`/api/campaigns/${eventKey}`, { cache: 'no-store' });
            if (!campaignRes.ok) throw new Error(language === 'th' ? 'ไม่พบข้อมูลกิจกรรม' : 'Event not found');

            const campaignData = toApiData(await campaignRes.json().catch(() => ({}))) as Campaign;
            if (!campaignData?._id) throw new Error(language === 'th' ? 'ไม่พบข้อมูลกิจกรรม' : 'Event not found');
            setCampaign(campaignData);

            const usePassTime = !(campaignData.raceFinished ?? false);
            const runnersUrl = usePassTime
                ? `/api/runners/passtime?id=${campaignData._id}`
                : `/api/runners?id=${campaignData._id}`;
            const runnersRes = await fetch(runnersUrl, { cache: 'no-store' });
            if (runnersRes.ok) {
                const runnersData = await runnersRes.json().catch(() => ({}));
                const list = (runnersData?.data?.data as Runner[]) || (runnersData?.data as Runner[]) || (Array.isArray(runnersData) ? runnersData : []);
                // Unused RaceTiger spare chips ("Temp18", "Temp7_17") — see lib/placeholder-runners.
                const runnerList = (Array.isArray(list) ? list : []).map(deriveEffectiveStatus).filter(r => !isPlaceholderRunner(r));
                setRunners(applyPendingEdits(runnerList));

                // Fetch checkpoint mappings per event for distance-based progress
                const uniqueEventIds = Array.from(new Set(runnerList.map(r => r.eventId).filter(Boolean))) as string[];
                const lookup: CheckpointDistanceLookup = {};
                await Promise.all(uniqueEventIds.map(async (evId) => {
                    try {
                        const mapRes = await fetch(`/api/checkpoints/mapping/event/${evId}`, { cache: 'no-store' });
                        if (!mapRes.ok) return;
                        const mapData = await mapRes.json();
                        const mappings: CheckpointMapping[] = Array.isArray(mapData) ? mapData : (mapData?.data || []);
                        // Find matching category (name) from campaign categories, used to scope kmCumulativeByDistance
                        const evCategory = campaignData.categories?.find((c: any) =>
                            String(c.eventId || '') === evId || String(c._id || '') === evId
                        );
                        const cpMap: { [name: string]: number } = {};
                        const cpOrders: { [name: string]: number } = {};
                        const cpLabels: { [name: string]: string } = {};
                        let maxDist = 0;
                        for (const m of mappings) {
                            const cpObj = typeof m.checkpointId === 'object' ? m.checkpointId : null;
                            const cpName = cpObj?.name || '';
                            const dist = m.distanceFromStart
                                ?? (evCategory?.name ? cpObj?.kmCumulativeByDistance?.[evCategory.name] : undefined)
                                ?? cpObj?.kmCumulative ?? 0;
                            if (cpName) {
                                const key = cpName.trim().toLowerCase();
                                cpMap[key] = dist;
                                cpOrders[key] = m.orderNum || 0;
                                cpLabels[key] = cpName.trim();
                            }
                            if (dist > maxDist) maxDist = dist;
                        }
                        const catDist = evCategory ? (parseDistanceValue(evCategory.distance || evCategory.name) || 0) : 0;
                        const totalCheckpoints = Object.values(cpOrders).filter((order) => order > 0).length;
                        lookup[evId] = {
                            checkpoints: cpMap,
                            cpOrders,
                            cpLabels,
                            totalDistance: maxDist > 0 ? maxDist : catDist,
                            totalCheckpoints,
                        };
                    } catch { /* skip */ }
                }));
                setCpDistanceLookup(lookup);
            }
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : 'Error');
        } finally {
            setLoading(false);
        }
    }

    function formatTime(ms: number | undefined | null): string {
        if (ms === undefined || ms === null || ms < 0) return '-';
        if (ms === 0) return '0:00:00';
        const hours = Math.floor(ms / 3600000);
        const minutes = Math.floor((ms % 3600000) / 60000);
        const seconds = Math.floor((ms % 60000) / 1000);
        return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    }

    function formatStatusScanTime(dateString: string | undefined, showMilliseconds = isAdmin): string {
        if (!dateString) return '';
        const d = new Date(dateString);
        if (Number.isNaN(d.getTime())) return '';
        const baseTime = `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}:${d.getSeconds().toString().padStart(2, '0')}`;
        return showMilliseconds ? `${baseTime}.${d.getMilliseconds().toString().padStart(3, '0')}` : baseTime;
    }

    function formatDate(dateString: string) {
        const date = new Date(dateString);
        return date.toLocaleDateString(language === 'th' ? 'th-TH' : 'en-US', { day: '2-digit', month: 'short', year: 'numeric' });
    }

    // Takes a DISPLAY status (see getDisplayStatus): 'wait' = distance not released yet,
    // 'dns' = released but the runner never passed START.
    function getStatusLabel(status: string) {
        switch (status) {
            case 'finished': return 'FINISH';
            case 'in_progress': return 'Running';
            case 'dnf': return 'DNF';
            case 'dns': return 'DNS';
            case 'dq': return 'DQ';
            case 'wait': return 'Wait';
            case 'not_started': return 'DNS';
            default: return status?.toUpperCase() || '-';
        }
    }

    function getStatusBgColor(status: string) {
        switch (status) {
            case 'finished': return '#22c55e';
            case 'in_progress': return '#f97316';
            case 'dnf': return '#dc2626';
            case 'dns': return '#dc2626';
            case 'dq': return '#7c2d12';
            default: return '#94a3b8';
        }
    }

    const stats = useMemo(() => ({
        total: runners.length,
        started: runners.filter(r => r.status !== 'not_started' && r.status !== 'dns').length,
        finished: runners.filter(r => r.status === 'finished').length,
        racing: runners.filter(r => r.status === 'in_progress').length,
        dnf: runners.filter(r => r.status === 'dnf' || r.status === 'dns' || r.status === 'dq').length,
    }), [runners]);

    const categories = useMemo(() => {
        const campaignCategories = Array.isArray(campaign?.categories) ? campaign.categories : [];
        let cats;
        if (!campaignCategories.length) {
            const runnerCategories = new Set(runners.map(r => r.category).filter(Boolean));
            cats = Array.from(runnerCategories).map(v => ({ key: v, label: v, distanceLabel: v, categoryName: v, normalizedName: normalizeComparableText(v), normalizedDistance: normalizeComparableText(v), distanceValue: parseDistanceValue(v) }));
        } else {
            cats = campaignCategories.map((cat, i) => {
                const distance = String(cat?.distance || '').trim();
                const name = String(cat?.name || '').trim();
                const nd = normalizeComparableText(distance);
                const nn = normalizeComparableText(name);
                // The tab shows the category name (the "Badge" column on the event form, e.g.
                // "Mini marathon") — several categories can share one distance ("5 KM").
                // `key` still comes from the distance so existing ?cat= links keep working.
                return { key: `${nd || nn || i + 1}-${i}`, label: name || distance || `Category ${i + 1}`, distanceLabel: distance || name, categoryName: name, normalizedDistance: nd, normalizedName: nn, distanceValue: parseDistanceValue(distance || name) };
            }).filter(c => Boolean(c.label));
        }
        // Sort by distance descending
        return cats.sort((a, b) => (b.distanceValue ?? 0) - (a.distanceValue ?? 0));
    }, [campaign, runners, language]);

    // Raw campaign.categories[].name for the selected distance — the ranking menu
    // dropdown and its winner-board links key off this, not the derived UI `key`.
    const currentCategoryName = useMemo(() => {
        return categories.find(c => c.key === filterCategory)?.categoryName || '';
    }, [categories, filterCategory]);

    // Sync URL → state on back navigation (catFromUrl changes when browser restores URL)
    useEffect(() => {
        if (catFromUrl && catFromUrl !== filterCategory) {
            setFilterCategory(catFromUrl);
        }
    }, [catFromUrl]);

    // Sync state → URL when user switches category
    useEffect(() => {
        if (!filterCategory) return;
        const current = new URLSearchParams(window.location.search);
        if (current.get('cat') !== filterCategory) {
            current.set('cat', filterCategory);
            router.replace(`?${current.toString()}`, { scroll: false });
        }
    }, [filterCategory]);

    // Auto-select first category when categories change and none selected
    useEffect(() => {
        if (categories.length > 0 && (!filterCategory || !categories.find(c => c.key === filterCategory))) {
            setFilterCategory(categories[0].key);
        }
    }, [categories]);

    const resolveRunnerCategoryKey = useCallback((runner: Runner): string => {
        if (!categories.length) return runner.category;
        const rc = normalizeComparableText(runner.category);
        const rd = parseDistanceValue(runner.category);

        // Pass 1: exact normalized match (highest confidence)
        for (const cat of categories) {
            if (rc && (rc === cat.normalizedName || rc === cat.normalizedDistance)) return cat.key;
        }

        // Pass 2: numeric distance match (e.g., "21 KM" matches category with distanceValue 21)
        if (rd !== null) {
            for (const cat of categories) {
                if (cat.distanceValue !== null && Math.abs(rd - cat.distanceValue) < 0.001) return cat.key;
            }
        }

        // Pass 3: substring match only if one side fully contains the other AND
        // the shorter string is at least 3 chars (avoids "5km" matching "15km")
        for (const cat of categories) {
            if (!rc || !cat.normalizedName) continue;
            const shorter = rc.length <= cat.normalizedName.length ? rc : cat.normalizedName;
            const longer = rc.length <= cat.normalizedName.length ? cat.normalizedName : rc;
            if (shorter.length >= 3 && longer.startsWith(shorter)) return cat.key;
        }

        return runner.category;
    }, [categories]);

    // The AWARD column splits the Overall label by nationality ("OVERALL THA n" /
    // "OVERALL INT n") when the campaign marks the category — only the label changes;
    // the combined RANK number is untouched. Award pools are keyed by
    // resolveRunnerCategoryKey(), so map each split runner's raw category name
    // (stored on the campaign) onto its resolved pool key.
    const natSplitAwardKeys = useMemo(() => {
        const set = new Set<string>();
        const splitCats = campaign?.separateOverallNationalityCategories;
        if (!splitCats?.length) return set;
        for (const r of runners) {
            if (isNationalitySplitCategory(splitCats, r.category)) {
                set.add(resolveRunnerCategoryKey(r));
            }
        }
        return set;
    }, [runners, campaign?.separateOverallNationalityCategories, resolveRunnerCategoryKey]);

    // Canonical age-group buckets per resolved category. RaceTiger sometimes tags
    // a handful of individual runners with a differently-shaped age-group label
    // than the rest of the field for the same real bracket (e.g. "0-19" for 2
    // runners vs "U 19" for 44 others, or "50-54" for 2 runners vs "50-59" for
    // 68 others) — computed per category so distances with different bucket
    // granularities (e.g. 5-year vs 10-year bands) never get merged together.
    const ageGroupCanonicalByCategory = useMemo(() => {
        const rawByCategory = new Map<string, Array<string | undefined>>();
        for (const r of runners) {
            const key = resolveRunnerCategoryKey(r);
            const list = rawByCategory.get(key) ?? [];
            list.push(r.ageGroup);
            rawByCategory.set(key, list);
        }
        const result = new Map<string, ReturnType<typeof buildCanonicalAgeGroups>>();
        for (const [key, labels] of rawByCategory) {
            result.set(key, buildCanonicalAgeGroups(labels));
        }
        return result;
    }, [runners, resolveRunnerCategoryKey]);

    const canonicalAgeGroupOf = useCallback((r: Runner): string => {
        const canonical = ageGroupCanonicalByCategory.get(resolveRunnerCategoryKey(r));
        return canonical ? canonicalizeAgeGroup(r.ageGroup, canonical.canonicalLabelOf) : normalizeAgeGroupLabel(r.ageGroup);
    }, [ageGroupCanonicalByCategory, resolveRunnerCategoryKey]);

    // Distinct age groups present in the currently-selected distance, sorted by min age.
    const ageGroupOptions = useMemo(() => {
        if (filterCategory) {
            const canonical = ageGroupCanonicalByCategory.get(filterCategory);
            return canonical ? canonical.buckets.map(b => b.label) : [];
        }
        const seen = new Map<string, AgeGroupBucket>();
        for (const canonical of ageGroupCanonicalByCategory.values()) {
            for (const bucket of canonical.buckets) seen.set(bucket.label.toLowerCase(), bucket);
        }
        return Array.from(seen.values()).sort((a, b) => a.min - b.min || a.max - b.max).map(b => b.label);
    }, [ageGroupCanonicalByCategory, filterCategory]);

    // Reset the age-group filter whenever it no longer applies to the selected distance.
    useEffect(() => {
        if (filterAgeGroup && !ageGroupOptions.includes(filterAgeGroup)) {
            setFilterAgeGroup('');
        }
    }, [ageGroupOptions, filterAgeGroup]);

    // The campaign category a runner belongs to (matched by name, then by distance).
    const getRunnerCampaignCategory = useCallback((runner: Runner): RaceCategory | undefined => {
        const categoryList = Array.isArray(campaign?.categories) ? campaign.categories : [];
        const runnerCategoryText = normalizeComparableText(runner.category);
        const runnerDistance = parseDistanceValue(runner.category);
        return categoryList.find((cat) => {
            const normalizedName = normalizeComparableText(cat.name);
            const normalizedDistance = normalizeComparableText(cat.distance);
            const categoryDistance = parseDistanceValue(cat.distance || cat.name);
            if (runnerCategoryText && (runnerCategoryText === normalizedName || runnerCategoryText === normalizedDistance)) return true;
            if (runnerDistance !== null && categoryDistance !== null && Math.abs(runnerDistance - categoryDistance) < 0.001) return true;
            return false;
        }) || categoryList[0];
    }, [campaign?.categories]);

    // Gun-start datetime of a category ("HH:mm:ss" on the event date), or null when unset.
    const getCategoryStartDate = useCallback((category?: RaceCategory | null): Date | null => {
        if (!campaign?.eventDate) return null;
        const startTime = String(category?.startTime || '').trim();
        if (!startTime) return null;
        const baseDate = new Date(campaign.eventDate);
        if (Number.isNaN(baseDate.getTime())) return null;
        const [hours = '0', minutes = '0', seconds = '0'] = startTime.split(':');
        const startDate = new Date(baseDate);
        startDate.setHours(Number(hours) || 0, Number(minutes) || 0, Number(seconds) || 0, 0);
        return Number.isNaN(startDate.getTime()) ? null : startDate;
    }, [campaign?.eventDate]);

    const getRunnerCategoryStartDate = useCallback((runner: Runner): Date | null => {
        return getCategoryStartDate(getRunnerCampaignCategory(runner));
    }, [getRunnerCampaignCategory, getCategoryStartDate]);

    // Distances that already have at least one runner on course. Most events leave
    // the category startTime blank, so "somebody in this distance has passed START"
    // is the practical signal that the gun has fired. DQ is excluded — an auto-DQ can
    // be handed to a runner who never started.
    const categoriesWithStartersSignature = useMemo(() => {
        const started = new Set<string>();
        for (const runner of runners) {
            const hasEvidence = ['in_progress', 'finished', 'dnf'].includes(runner.status)
                || (runner.gunTime ?? 0) > 0 || !!runner.gunTimeStr
                || (runner.netTime ?? 0) > 0 || !!runner.netTimeStr
                || (runner.elapsedTime ?? 0) > 0
                || (runner.passedCount ?? 0) > 0
                || !!runner.latestCheckpoint
                || runner.isStarted === true;
            if (!hasEvidence) continue;
            const category = getRunnerCampaignCategory(runner);
            if (category) started.add(normalizeComparableText(category.name));
        }
        return Array.from(started).sort().join('|');
    }, [runners, getRunnerCampaignCategory]);

    // Distances whose gun has already fired. Recomputed on the 1s clock tick, but the
    // Set identity only changes when a distance is actually released — so the runner
    // lists below don't re-filter every second.
    const releasedCategorySignature = useMemo(() => {
        const categoryList = Array.isArray(campaign?.categories) ? campaign.categories : [];
        const now = currentTime.getTime();
        const withStarters = new Set(categoriesWithStartersSignature.split('|').filter(Boolean));
        const raceOver = !!campaign?.raceFinished || campaign?.status === 'finished';
        return categoryList
            .filter(cat => {
                // A configured gun time is authoritative when present.
                const start = getCategoryStartDate(cat);
                if (start) return now >= start.getTime();
                if (withStarters.has(normalizeComparableText(cat.name))) return true;
                return raceOver;
            })
            .map(cat => normalizeComparableText(cat.name))
            .join('|');
    }, [campaign?.categories, campaign?.raceFinished, campaign?.status, getCategoryStartDate, categoriesWithStartersSignature, currentTime]);

    const releasedCategories = useMemo(
        () => new Set(releasedCategorySignature.split('|').filter(Boolean)),
        [releasedCategorySignature],
    );

    // A runner who never passed START reads as "Wait" while their distance is still
    // waiting for the gun, and as DNS once it has been released (= did not show up).
    // Every other status passes through unchanged.
    const getDisplayStatus = useCallback((runner: Runner): string => {
        if (runner.status !== 'dns' && runner.status !== 'not_started') return runner.status;
        const category = getRunnerCampaignCategory(runner);
        if (!category) return 'dns';
        return releasedCategories.has(normalizeComparableText(category.name)) ? 'dns' : 'wait';
    }, [getRunnerCampaignCategory, releasedCategories]);

    // Determine active display mode and column set
    const isLabMode = campaign?.displayMode === 'lab';
    const activeColDefs = isLabMode ? LAB_COL_DEFS : COL_DEFS;
    const activeToggleableKeys = isLabMode ? LAB_TOGGLEABLE_KEYS : TOGGLEABLE_KEYS;

    // Whether the currently-selected distance has any age-group data. If not, we hide
    // the CAT column from the table — the rank value is meaningless without age groups.
    const currentCategoryHasAgeGroups = useMemo(() => {
        return runners.some(r =>
            (!filterCategory || resolveRunnerCategoryKey(r) === filterCategory)
            && !!r.ageGroup
        );
    }, [runners, filterCategory, resolveRunnerCategoryKey]);

    // Award assignment per runner — mirrors /admin/age-group-ranking and the public
    // Overall-Winners / Result-Winners boards so the AWARD column matches what is
    // published there. Awards are computed once per distance (resolved category):
    //   • Overall: top `overallDisplayCount` finishers per gender, ranked by time.
    //   • Age group: top `ageGroupDisplayCount` per (gender, age group), after
    //     excluding the top `excludeOverallFromAgeGroup` overall per gender and any
    //     runner whose RaceTiger ageGroupRank <= `excludeAgeGroupTop`.
    // A runner who earns an Overall award never also receives an Age-group award.
    const awardByRunnerId = useMemo(() => {
        // One award pool per distance (resolved category)
        const byCategory = new Map<string, Runner[]>();
        for (const r of runners) {
            const key = resolveRunnerCategoryKey(r);
            if (!byCategory.has(key)) byCategory.set(key, []);
            byCategory.get(key)!.push(r);
        }
        const map = new Map<string, AwardResult>();
        for (const [key, pool] of byCategory) {
            const cfg = {
                overallDisplayCount: campaign?.overallDisplayCount,
                overallDisplayCountByCategory: campaign?.overallDisplayCountByCategory,
                overallEnabled: campaign?.overallEnabled,
                overallDisabledCategories: campaign?.overallDisabledCategories,
                ageGroupDisabledCategories: campaign?.ageGroupDisabledCategories,
                categories: campaign?.categories,
                // Overall count is per distance — resolve the pool's campaign category name
                // (the pool key is the derived UI key, not the stored category name).
                category: categories.find(c => c.key === key)?.categoryName || key,
                ageGroupDisplayCount: campaign?.ageGroupDisplayCount,
                genderSplitEnabled: campaign?.genderSplitEnabled,
                excludeOverallFromAgeGroup: campaign?.excludeOverallFromAgeGroup,
                excludeOverallThaiFromAgeGroup: campaign?.excludeOverallThaiFromAgeGroup,
                excludeOverallForeignFromAgeGroup: campaign?.excludeOverallForeignFromAgeGroup,
                // Nationality split is decided per race category (AWARD label only)
                separateOverallByNationality: natSplitAwardKeys.has(key),
                // AWARD also carries the Top Runners placing, e.g. "Overall 1, TOP 1".
                topRunnersRangeByCategory: campaign?.topRunnersRangeByCategory,
                topRunnersExcludeOverallCategories: campaign?.topRunnersExcludeOverallCategories,
                topRunnersNetCategories: campaign?.topRunnersNetCategories,
                topRunnersEnabled: campaign?.topRunnersEnabled,
                includeTopRunners: true,
            };
            for (const [id, award] of computeAwardsForCategory(pool, cfg)) map.set(id, award);
        }
        return map;
    }, [runners, resolveRunnerCategoryKey, categories, campaign?.overallDisplayCount, campaign?.overallDisplayCountByCategory, campaign?.overallEnabled, campaign?.overallDisabledCategories, campaign?.ageGroupDisabledCategories, campaign?.categories, campaign?.ageGroupDisplayCount, campaign?.genderSplitEnabled, campaign?.excludeOverallFromAgeGroup, campaign?.excludeOverallThaiFromAgeGroup, campaign?.excludeOverallForeignFromAgeGroup, campaign?.excludeAgeGroupTop, campaign?.topRunnersRangeByCategory, campaign?.topRunnersExcludeOverallCategories, campaign?.topRunnersNetCategories, campaign?.topRunnersEnabled, natSplitAwardKeys]);

    // AWARDS column — placings of the awards whose trophy is on in /admin/award-builder,
    // ranked exactly like the award's own result page, in the builder's list order.
    const customAwards = useMemo(
        () => normalizeCustomAwards(campaign?.customAwards),
        [campaign?.customAwards],
    );
    const hasTrophyAwards = !isLabMode && customAwards.some(a => a.showOnEvent);
    const customAwardsByRunnerId = useMemo(() => {
        const map = new Map<string, { order: number; name: string; place: number }[]>();
        if (!hasTrophyAwards) return map;
        const norm = (v?: string | null) => String(v || '').trim().toLowerCase();
        customAwards.forEach((award, order) => {
            if (!award.showOnEvent) return;
            const pool = runners.filter(r => norm(r.category) === norm(award.category));
            const groups = computeCustomAward(pool, award, { genderSplitEnabled: campaign?.genderSplitEnabled !== false, allAwards: customAwards });
            for (const g of groups) {
                for (const row of g.runners) {
                    const list = map.get(row.runner._id) || [];
                    list.push({ order, name: award.name, place: row.place });
                    map.set(row.runner._id, list);
                }
            }
        });
        return map;
    }, [hasTrophyAwards, customAwards, runners, campaign?.genderSplitEnabled]);

    // Build ordered list of visible columns based on admin displayColumns + mobile
    const visibleColumns = useMemo(() => {
        const adminCols = isLabMode ? campaign?.displayColumnsLab : campaign?.displayColumns;
        const hasSavedAdminCols = Array.isArray(adminCols) && adminCols.length > 0;
        const defaultToggleKeys = isLabMode ? activeToggleableKeys : DEFAULT_VISIBLE_KEYS;
        const configuredToggleKeys = hasSavedAdminCols
            ? adminCols.filter((key: string) => activeToggleableKeys.includes(key))
            : defaultToggleKeys;
        // Public viewers see the intersection of:
        //   1) MARATHON_PUBLIC_DEFAULT_KEYS — the whitelist of columns ever allowed publicly
        //   2) configuredToggleKeys — what the admin currently has enabled
        // So if the admin turns OFF a column in /admin/display, public viewers ALSO stop
        // seeing it (previously the public list was hardcoded and ignored admin toggles —
        // which is why "Distance" kept showing for non-logged-in users even after admin
        // disabled it).
        const publicToggleKeys = isLabMode
            ? configuredToggleKeys
            : MARATHON_PUBLIC_KEYS.filter(k => configuredToggleKeys.includes(k));
        const allowedToggleKeys = isAuthenticated ? configuredToggleKeys : publicToggleKeys;
        // Rebuild the full column order from admin settings. /admin/display can now
        // drag the fixed columns (Rank / Runner / Status / Progress) too, and when it
        // does it saves the whole order — buildColumnOrder replays that verbatim and
        // falls back to the old "fill the toggleable slots" rule for legacy settings.
        const fullOrder = buildColumnOrder(
            hasSavedAdminCols ? adminCols : configuredToggleKeys,
            activeColDefs,
        );

        // Filter to only visible columns
        return fullOrder.filter(key => {
            const def = activeColDefs.find(c => c.key === key)!;
            if (!def) return false;
            if (key === 'progress' && !isAdmin) return false;
            if (def.fixed) return true;
            if (!allowedToggleKeys.includes(key)) return false;
            if (!isLabMode) {
                if (key === 'genRank' && !showGenRank) return false;
                if (key === 'catRank' && !showCatRank) return false;
                // Auto-hide CAT column when the selected distance has no age groups.
                if (key === 'catRank' && !currentCategoryHasAgeGroups) return false;
            }
            if (isMobile && !showAllColumns) {
                return isLabMode ? ['laps'].includes(key) : ['gunTime'].includes(key);
            }
            return true;
        });
    }, [isAdmin, isAuthenticated, isMobile, showAllColumns, campaign?.displayColumns, campaign?.displayColumnsLab, campaign?.displayMode, showGenRank, showCatRank, isLabMode, activeColDefs, activeToggleableKeys, currentCategoryHasAgeGroups]);

    // Compute median finish time per category for real progress estimation
    const categoryMedianTime = useMemo(() => {
        const map: Record<string, number[]> = {};
        runners.forEach(r => {
            if (r.status === 'finished' && (r.netTime || r.gunTime)) {
                const cat = r.category || '_';
                if (!map[cat]) map[cat] = [];
                map[cat].push(r.netTime || r.gunTime || 0);
            }
        });
        const medians: Record<string, number> = {};
        Object.entries(map).forEach(([cat, times]) => {
            const sorted = times.filter(t => t > 0).sort((a, b) => a - b);
            medians[cat] = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 0;
        });
        return medians;
    }, [runners]);

    /**
     * PROGRESS column figures. Lives outside the row render so the admin column
     * sort orders rows by exactly the percentage the bar shows.
     */
    function computeRunnerProgress(runner: Runner, checkpointMeta = getRunnerCheckpointMeta(runner)) {
        const statusCheckpointName = checkpointMeta.checkpointName;
        const totalCps = checkpointMeta.totalCheckpoints;
        const completedCpCount = checkpointMeta.completedCpCount;
        let progressPct = 0;
        let progressDistKm = 0;
        let eventTotalKm = 0;
        let progressLabel = '';
        // Stopped runners (DNS/DNF/DQ/not_started) must never be treated as
        // finish-like for progress/distance, even if RaceTiger sync left
        // latestCheckpoint='FINISH' on the Runner doc before status was set.
        const isStoppedStatus = ['dns', 'dnf', 'dq', 'not_started'].includes(runner.status);
        const isFinishCp = checkpointMeta.isFinishLike && !isStoppedStatus;
        if (runner.status === 'finished' || isFinishCp) {
            progressPct = 100;
            if (totalCps > 0 && completedCpCount > 0) {
                progressLabel = `${completedCpCount}/${totalCps} CP`;
            }
        } else if (['dns', 'not_started'].includes(runner.status)) {
            // DNS / not_started = runner never showed up. Progress is always 0%
            // regardless of any residual latestCheckpoint/passedCount/splitDesc
            // values left on the Runner doc by stale RaceTiger sync data.
            progressPct = 0;
        } else {
            // Calculate progress for ALL non-finished statuses
            const evLookup = checkpointMeta.evLookup;
            const matchedCpKey = checkpointMeta.checkpointKey;
            const checkpointOrder = checkpointMeta.checkpointOrder;

            // Method 1: passedCount / totalCheckpoints (from RaceTiger sync)
            if ((runner.passedCount ?? 0) > 0 && totalCps > 0) {
                const ratio = Math.round((runner.passedCount! / totalCps) * 100);
                progressPct = runner.passedCount! >= totalCps ? 100 : Math.min(99, ratio);
                progressLabel = `${runner.passedCount}/${totalCps} CP`;
            }

            // Method 2: distance-based from checkpoint mapping
            if (progressPct === 0 && evLookup && matchedCpKey) {
                const cpDist = evLookup.checkpoints[matchedCpKey] ?? 0;
                const total = parseDistanceValue(runner.category) || evLookup.totalDistance || 0;
                if (cpDist > 0 && total > 0) {
                    progressPct = Math.min(99, Math.round((cpDist / total) * 100));
                    progressDistKm = cpDist;
                    eventTotalKm = total;
                }
            }

            // Method 2.5: order-based from checkpoint mapping (fallback when distance is 0)
            if (progressPct === 0 && totalCps > 0 && checkpointOrder > 0) {
                const cpOrder = Math.min(checkpointOrder, totalCps);
                if (cpOrder > 0) {
                    progressPct = Math.min(99, Math.round((cpOrder / totalCps) * 100));
                    progressLabel = `${cpOrder}/${totalCps} CP`;
                }
            }

            // Method 3: elapsed time vs median finish time
            if (progressPct === 0) {
                const elapsed = runner.gunTime || runner.elapsedTime || 0;
                const median = categoryMedianTime[runner.category] || 0;
                if (elapsed > 0 && median > 0) {
                    const maxPct = runner.status === 'dnf' ? 90 : runner.status === 'dns' ? 0 : 95;
                    progressPct = Math.min(maxPct, Math.round((elapsed / median) * 100));
                } else if (statusCheckpointName) {
                    progressPct = runner.status === 'in_progress' ? 50 : 40;
                } else if (runner.isStarted || runner.status === 'in_progress') {
                    progressPct = 5;
                }
            }
        }
        return { progressPct, progressDistKm, eventTotalKm, progressLabel, isFinishCp };
    }

    /** DISTANCE column value in km, or null when there is nothing to show. */
    function computeRunnerDistanceKm(runner: Runner, checkpointMeta = getRunnerCheckpointMeta(runner)): number | null {
        const runnerCatDist = parseDistanceValue(runner.category);
        const isStoppedStatus = ['dns', 'dnf', 'dq', 'not_started'].includes(runner.status);
        const isFinishCp = checkpointMeta.isFinishLike && !isStoppedStatus;
        // Prefer the per-event checkpoint mapping over the timing
        // record's own `distanceFromStart` — that field is a snapshot
        // written once at scan/sync time, so it goes stale (and stays
        // wrong forever) whenever an admin later corrects a
        // checkpoint's per-category KM. The mapping lookup always
        // reflects the current, correct value; many older imports
        // never populated it at all, so still fall back when missing.
        let rawDist: number | null = null;
        const evLookupDist = checkpointMeta.evLookup;
        if (evLookupDist) {
            if (isFinishCp || runner.status === 'finished') {
                const total = evLookupDist.totalDistance || runnerCatDist || 0;
                if (total > 0) rawDist = total;
            } else if (checkpointMeta.checkpointKey) {
                const mapped = evLookupDist.checkpoints[checkpointMeta.checkpointKey];
                if (mapped != null && mapped > 0) rawDist = mapped;
            }
        }
        if (rawDist == null || rawDist <= 0) {
            rawDist = runner.distanceFromStart ?? null;
        }
        return rawDist != null
            ? (runnerCatDist != null && rawDist > runnerCatDist ? runnerCatDist : rawDist)
            : null;
    }

    /**
     * NEXT / ETA for a runner still on course: the next checkpoint and when they
     * should reach it. `arrivalAtMs` is a wall-clock instant (so it can be sorted
     * without the 1s clock ticking the order around); `etaMs` is the bare leg
     * estimate used when there is no scan time to anchor it.
     */
    function computeNextStation(runner: Runner, checkpointMeta = getRunnerCheckpointMeta(runner)) {
        const evLookupEta = checkpointMeta.evLookup;
        const statusCheckpointName = checkpointMeta.checkpointName;
        let nextCpName = '';
        let nextOrder = 0;
        let arrivalAtMs: number | null = null;
        let etaMs: number | null = null;

        if (evLookupEta) {
            const matchedKey = checkpointMeta.checkpointKey;

            if (matchedKey) {
                const currentCpDist = evLookupEta.checkpoints[matchedKey] ?? 0;
                const currentOrder = evLookupEta.cpOrders[matchedKey] ?? 0;
                const totalCps = evLookupEta.totalCheckpoints || 1;

                // Find next checkpoint by order
                let bestNextKey = '';
                let bestNextOrder = Infinity;
                for (const [k, ord] of Object.entries(evLookupEta.cpOrders)) {
                    if (ord > currentOrder && ord < bestNextOrder) {
                        bestNextOrder = ord;
                        bestNextKey = k;
                    }
                }
                let nextCpDist = 0;
                if (bestNextKey) {
                    nextCpName = bestNextKey.toUpperCase();
                    nextCpDist = evLookupEta.checkpoints[bestNextKey] ?? 0;
                    nextOrder = bestNextOrder;
                } else {
                    nextCpName = 'FINISH';
                    nextCpDist = evLookupEta.totalDistance || 0;
                    nextOrder = totalCps + 1;
                }

                // Parse elapsed time from all possible fields
                const elapsedMs = getRunnerEtaElapsedMs(runner);

                // Strategy 1: Distance-based ETA (when checkpoint km data exists)
                // Shared with the 2D course profile — see estimatePaceEtaMs.
                if (currentCpDist > 0 && elapsedMs > 0 && nextCpDist > currentCpDist) {
                    etaMs = estimatePaceEtaMs({
                        elapsedMs,
                        currentKm: currentCpDist,
                        nextKm: nextCpDist,
                    });
                }
                // Strategy 2: Order-based fallback (when no km data)
                else if (elapsedMs > 0 && currentOrder > 0) {
                    const orderSteps = (bestNextKey ? bestNextOrder : totalCps + 1) - currentOrder;
                    const timePerOrder = elapsedMs / currentOrder;
                    etaMs = timePerOrder * orderSteps * ETA_SLOWDOWN;
                }

                const scanDate = runner.scanTime ? new Date(runner.scanTime) : null;
                if (etaMs != null && scanDate && !isNaN(scanDate.getTime())) {
                    arrivalAtMs = scanDate.getTime() + etaMs;
                }
            } else if (!statusCheckpointName || statusCheckpointName.toLowerCase() === 'start') {
                let firstCpKey = '';
                let firstOrder = Infinity;
                for (const [k, ord] of Object.entries(evLookupEta.cpOrders)) {
                    if (ord > 1 && ord < firstOrder) { firstOrder = ord; firstCpKey = k; }
                }
                if (firstCpKey) {
                    nextCpName = firstCpKey.toUpperCase();
                    nextOrder = firstOrder;
                }
            }
        }
        return { nextCpName, nextOrder, arrivalAtMs, etaMs };
    }

    // Status counts for filter badges — keyed by DISPLAY status, so "Wait" counts the
    // runners whose distance has not been released yet and DNS the ones who missed it.
    const statusCounts = useMemo(() => {
        const counts: Record<string, number> = { ALL: 0, finished: 0, in_progress: 0, wait: 0, dnf: 0, dns: 0, dq: 0 };
        runners
            .filter(r => !filterCategory || resolveRunnerCategoryKey(r) === filterCategory)
            .forEach(r => {
                counts.ALL++;
                const key = getDisplayStatus(r);
                counts[key] = (counts[key] || 0) + 1;
            });
        return counts;
    }, [runners, filterCategory, resolveRunnerCategoryKey, getDisplayStatus]);

    // Runners shown in Manual Status modal — filtered by current category + modal search
    // Runners matching the modal's category + search box, before the
    // "show selected only" view filter is applied.
    const manualSearchedRunners = useMemo(() => {
        let base = runners;
        if (filterCategory) {
            base = base.filter(r => resolveRunnerCategoryKey(r) === filterCategory);
        }
        if (manualSearch.trim()) {
            const q = manualSearch.trim().toLowerCase();
            base = base.filter(r =>
                r.bib.toLowerCase().includes(q) ||
                `${r.firstName} ${r.lastName}`.toLowerCase().includes(q) ||
                `${r.firstNameTh || ''} ${r.lastNameTh || ''}`.toLowerCase().trim().includes(q)
            );
        }
        return [...base].sort((a, b) => {
            if (manualSort === 'rank') {
                const statusPriority: Record<string, number> = { finished: 0, in_progress: 1, dnf: 2, dq: 3, dns: 4, not_started: 5 };
                const aPrio = statusPriority[a.status] ?? 5;
                const bPrio = statusPriority[b.status] ?? 5;
                if (aPrio !== bPrio) return aPrio - bPrio;
                const aR = a.overallRank ?? 99999;
                const bR = b.overallRank ?? 99999;
                return aR !== bR ? aR - bR : (parseInt(a.bib) || 0) - (parseInt(b.bib) || 0);
            }
            if (manualSort === 'name') {
                const aName = `${a.firstName} ${a.lastName}`.toLowerCase();
                const bName = `${b.firstName} ${b.lastName}`.toLowerCase();
                return aName.localeCompare(bName);
            }
            // bib
            const aN = parseInt(a.bib) || 0;
            const bN = parseInt(b.bib) || 0;
            return aN !== bN ? aN - bN : a.bib.localeCompare(b.bib);
        });
    }, [runners, filterCategory, manualSearch, manualSort, resolveRunnerCategoryKey]);

    const manualModalRunners = useMemo(
        () => manualShowSelectedOnly
            ? manualSearchedRunners.filter(r => manualSelectedIds.has(r._id))
            : manualSearchedRunners,
        [manualSearchedRunners, manualShowSelectedOnly, manualSelectedIds]
    );

    // Selected runners resolved from the full runner list — a pick stays visible
    // in the chip bar even when the search box filters its row out of the table.
    const manualSelectedRunners = useMemo(() => {
        if (manualSelectedIds.size === 0) return [] as Runner[];
        const byId = new Map(runners.map(r => [r._id, r]));
        return [...manualSelectedIds]
            .map(id => byId.get(id))
            .filter((r): r is Runner => !!r)
            .sort((a, b) => {
                const aN = parseInt(a.bib) || 0;
                const bN = parseInt(b.bib) || 0;
                return aN !== bN ? aN - bN : a.bib.localeCompare(b.bib);
            });
    }, [manualSelectedIds, runners]);

    const toggleManualSelected = (id: string) => {
        setManualSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    // Enter in the search box selects the matching BIB(s) and clears the query,
    // so several BIBs can be typed in a row without losing earlier picks.
    // Accepts multiple BIBs at once, e.g. "4252 4269, 4248".
    const commitManualSearchSelection = () => {
        const q = manualSearch.trim();
        if (!q) return;
        const tokens = q.split(/[\s,]+/).filter(Boolean);
        const pool = manualShowSelectedOnly ? manualSearchedRunners : manualModalRunners;
        let targets: Runner[] = [];
        if (tokens.length > 1) {
            // Multi-BIB entry — match each token against the whole category list.
            const byBib = new Map<string, Runner>();
            for (const r of runners) {
                if (filterCategory && resolveRunnerCategoryKey(r) !== filterCategory) continue;
                byBib.set(r.bib.toLowerCase(), r);
            }
            targets = tokens.map(t => byBib.get(t.toLowerCase())).filter((r): r is Runner => !!r);
        } else {
            const exact = pool.filter(r => r.bib.toLowerCase() === q.toLowerCase());
            targets = exact.length > 0 ? exact : (pool.length === 1 ? pool : []);
        }
        if (targets.length === 0) return;
        setManualSelectedIds(prev => {
            const next = new Set(prev);
            targets.forEach(r => next.add(r._id));
            return next;
        });
        setManualSearch('');
    };

    const followedRunnersForEvent = useMemo(
        () => getFollowedRunnersForEvent(followedRunners, eventKey, campaign?._id),
        [followedRunners, eventKey, campaign?._id]
    );

    const followedRunnerIds = useMemo(
        () => new Set(followedRunnersForEvent.map((item) => item.runnerId)),
        [followedRunnersForEvent]
    );

    // AGE is ranked on the clock of the distance's Award Builder age-group award
    // (Gun/Net) when the event uses those awards — NET otherwise.
    const ageGroupRankByForCategoryKey = useCallback(
        (key: string) => ageGroupRankByFor(campaign, categories.find(c => c.key === key)?.categoryName || key),
        [campaign?.customAwards, campaign?.displayColumns, categories], // eslint-disable-line react-hooks/exhaustive-deps
    );

    const allRankedRunners = useMemo(() => {
        return [...runners].sort(compareRunnerRankOrder);
    }, [runners, campaign?.separateOverallNationalityCategories]); // eslint-disable-line react-hooks/exhaustive-deps

    // A BIB belongs to exactly one runner across the whole event, so searching is a lookup,
    // not a filter inside the open distance tab: typing a number (or a name) finds that
    // runner whichever KM tab happens to be selected. The row carries its own distance
    // label, and RANK/GEN/AGE still come from that distance's own pool.
    const isSearching = searchQuery.trim().length > 0;

    const filteredRunners = useMemo(() => {
        const filtered = allRankedRunners
            .filter(runner => {
                const matchesSearch = !searchQuery || runner.firstName?.toLowerCase().includes(searchQuery.toLowerCase()) || runner.lastName?.toLowerCase().includes(searchQuery.toLowerCase()) || runner.bib?.includes(searchQuery);
                const matchesGender = filterGender === 'ALL' || filterGender === 'FOLLOWED' || runner.gender === filterGender;
                const matchesFollowed = filterGender !== 'FOLLOWED' || followedRunnerIds.has(runner._id);
                const matchesCategory = isSearching || !filterCategory || resolveRunnerCategoryKey(runner) === filterCategory;
                const matchesStatus = filterStatus === 'ALL' || getDisplayStatus(runner) === filterStatus;
                const matchesAgeGroup = !filterAgeGroup || canonicalAgeGroupOf(runner) === filterAgeGroup;
                return matchesSearch && matchesGender && matchesFollowed && matchesCategory && matchesStatus && matchesAgeGroup;
            });
        // On the collapsed mobile view the RANK slot shows the gender / age-group
        // sub-rank when one of those filters is active, so the rows must follow the
        // SAME order the matching rank counter used or the numbers read out of
        // sequence (GEN 30, 31, 1, 32 …).
        //   • Gender filter → GEN comes from `liveRanks`, counted down
        //     `allRankedRunners` (progress → gun time). `filtered` already preserves
        //     that order, so leave it alone — re-sorting by time here was the bug.
        //   • Age-group filter → AGE comes from the age-group counter below (net, or
        //     gun per Award Builder), which is progress-ordered too, so reuse its
        //     exact comparator.
        const subRankOrder = isMobile && !showAllColumns && !!filterAgeGroup;
        let ordered = filtered;
        if (subRankOrder) {
            ordered = [...filtered].sort(compareRunnerAgeGroupOrder(ageGroupRankByForCategoryKey(filterCategory)));
        }
        if (!sortAlertsFirst) return ordered;
        // Stable sort: pull the rows worth a look (incomplete checkpoints, DQ) to
        // the top, keep rank order otherwise.
        return ordered
            .map((runner, i) => ({ runner, i, alert: runnerNeedsAttention(runner) }))
            .sort((a, b) => (a.alert === b.alert ? a.i - b.i : a.alert ? -1 : 1))
            .map(x => x.runner);
    }, [allRankedRunners, searchQuery, isSearching, filterGender, followedRunnerIds, filterCategory, filterStatus, filterAgeGroup, resolveRunnerCategoryKey, canonicalAgeGroupOf, getDisplayStatus, sortAlertsFirst, cpDistanceLookup, isMobile, showAllColumns, ageGroupRankByForCategoryKey]); // eslint-disable-line react-hooks/exhaustive-deps

    // Live overall + gender + age-group ranks — see @/lib/live-ranking for the
    // convention (RANK/GEN by GUN time, AGE by NET time, Overall combined).
    // Ranks are pooled by the SAME key the distance tabs filter on, not by eventId:
    // a runner whose category was changed without moving eventId is shown in one
    // distance tab while its eventId belongs to another, which used to restart the
    // counter and print a duplicate RANK/GEN number inside the table.
    const rankPoolKeyOf = useCallback(
        (runner: Runner) => resolveRunnerCategoryKey(runner) || runner.eventId || '_',
        [resolveRunnerCategoryKey],
    );

    const liveRanks = useMemo(
        () => computeLiveRanks(
            allRankedRunners,
            canonicalAgeGroupOf,
            rankPoolKeyOf,
            (runner) => ageGroupRankByForCategoryKey(rankPoolKeyOf(runner)),
        ),
        [allRankedRunners, canonicalAgeGroupOf, rankPoolKeyOf, ageGroupRankByForCategoryKey],
    );

    /**
     * Admin column sort — the value each column is ordered by, mirroring what its
     * cell shows. `null` means "nothing to show" ('-') and always sinks to the
     * bottom whichever way the column is sorted, so a click on GUN TIME puts the
     * real extremes at the top instead of a wall of empty rows.
     */
    function getColumnSortValue(runner: Runner, key: string): number | string | null {
        const hideRanks = ['dnf', 'dns', 'dq', 'not_started'].includes(runner.status);
        const positive = (v: number | null | undefined) => (typeof v === 'number' && v > 0 ? v : null);
        const text = (v: string | null | undefined) => (String(v ?? '').trim() ? String(v).trim().toLowerCase() : null);
        switch (key) {
            case 'rank': {
                if (hideRanks) return null;
                const live = liveRanks.get(runner._id);
                const useCatRank = isMobile && !showAllColumns && !!filterAgeGroup;
                const useGenderRank = isMobile && !showAllColumns && !useCatRank && (filterGender === 'M' || filterGender === 'F');
                if (useGenderRank) return positive(live?.genRank || runner.genderRank);
                if (useCatRank) return positive(live?.catRank || runner.ageGroupRank || runner.ageGroupNetRank);
                return positive(live?.overallRank || runner.overallRank);
            }
            case 'genRank':
                return hideRanks ? null : positive(liveRanks.get(runner._id)?.genRank || runner.genderRank);
            case 'catRank':
                return hideRanks ? null : positive(liveRanks.get(runner._id)?.catRank || runner.ageGroupRank || runner.ageGroupNetRank);
            case 'award': {
                // Overall places first, then age-group places, then Top-Runners-only.
                const award = awardByRunnerId.get(runner._id);
                if (award?.overall) return award.overall;
                if (award?.ageGroup) return 1000 + award.ageGroup;
                if (award?.topRunners) return 2000 + award.topRunners;
                return null;
            }
            case 'awards': {
                const first = customAwardsByRunnerId.get(runner._id)?.[0];
                return first ? first.order * 10000 + first.place : null;
            }
            case 'runner':
                return text(language === 'th' && runner.firstNameTh
                    ? `${runner.firstNameTh} ${runner.lastNameTh || ''}`
                    : `${runner.firstName || ''} ${runner.lastName || ''}`);
            case 'sex':
                return text(runner.gender);
            case 'status': {
                // Grouped by status, then by the scan time printed under the badge.
                const order: Record<string, number> = { finished: 1, in_progress: 2, wait: 3, dns: 4, dnf: 5, dq: 6 };
                const group = order[getDisplayStatus(runner)] ?? 7;
                const scanMs = Date.parse(String(runner.lastPassTime || runner.scanTime || ''));
                // Scan times are epoch ms (~1.7e12); 1e13 per group keeps groups apart.
                return group * 1e13 + (Number.isNaN(scanMs) ? 1e13 - 1 : scanMs);
            }
            case 'gunTime': {
                if (isMobile && !showAllColumns && !!filterAgeGroup) {
                    return positive(parseDurationMs(runner.netTimeStr) ?? runner.netTime);
                }
                return positive(parseDurationMs(runner.gunTimeStr) ?? (runner.gunTime || runner.elapsedTime));
            }
            case 'netTime':
                return positive(parseDurationMs(runner.netTimeStr) ?? runner.netTime);
            case 'genNet': return positive(runner.genderNetRank);
            case 'gunPace': return positive(parseDurationMs(runner.gunPace));
            case 'netPace': return positive(parseDurationMs(runner.netPace));
            case 'finish': return positive(runner.totalFinishers);
            case 'genFin': return positive(runner.genderFinishers);
            case 'chipCode': return text(runner.chipCode);
            case 'printingCode': return text(runner.printingCode);
            case 'splitNo': return typeof runner.splitNo === 'number' ? runner.splitNo : null;
            case 'splitName': return text(runner.splitDesc);
            case 'splitTime': return positive(runner.splitTime);
            case 'splitPace': return positive(parseDurationMs(runner.splitPace));
            case 'distFromStart': return computeRunnerDistanceKm(runner);
            case 'gunTimeMs': return positive(runner.gunTimeMs);
            case 'netTimeMs': return positive(runner.netTimeMs);
            case 'totalGunTime': return positive(runner.totalGunTime);
            case 'totalNetTime': return positive(runner.totalNetTime);
            case 'supplement': return text(runner.supplement);
            case 'cutOff': return text(runner.cutOff);
            case 'legTime': return positive(runner.legTime);
            case 'legPace': return positive(parseDurationMs(runner.legPace));
            case 'legDistance': return positive(runner.legDistance);
            case 'lagMs': return positive(runner.lagMs);
            case 'nextStation': {
                if (['dnf', 'dns', 'dq', 'not_started'].includes(runner.status || '')) return null;
                // Still on course (soonest arrival first), then finishers.
                if (runner.status === 'finished') return 3e13;
                const next = computeNextStation(runner);
                if (!next.nextCpName) return null;
                if (!isRaceFinished && next.arrivalAtMs != null) return next.arrivalAtMs;
                if (!isRaceFinished && next.etaMs != null) return currentTime.getTime() + next.etaMs;
                return 2e13 + next.nextOrder;
            }
            case 'progress': {
                const meta = getRunnerCheckpointMeta(runner);
                const { progressPct } = computeRunnerProgress(runner, meta);
                // Same % → fewer passed checkpoints first, so the ⚠ rows lead the 100% block.
                return progressPct * 1000 + meta.completedCpCount;
            }
            case 'laps': return runner.lapCount || runner.passedCount || 0;
            case 'bestLap': return positive(runner.bestLapTime);
            case 'avgLap': return positive(runner.avgLapTime);
            case 'lastLap': return positive(runner.lastLapTime);
            case 'totalTime': return positive(runner.elapsedTime || runner.gunTime);
            case 'lastPass': {
                const ms = Date.parse(String(runner.lastPassTime || ''));
                return Number.isNaN(ms) ? null : ms;
            }
            case 'lapPace': {
                const laps = runner.lapCount || runner.passedCount || 0;
                const totalMs = runner.elapsedTime || runner.gunTime || 0;
                return laps > 0 && totalMs > 0 ? totalMs / laps : null;
            }
            default:
                return null;
        }
    }

    // The rows the table renders: the filtered list, re-ordered by the admin's
    // column sort when one is active. Ties keep the rank order they came in with.
    const tableRunners = useMemo(() => {
        if (!isAdmin || !columnSort || !visibleColumns.includes(columnSort.key)) return filteredRunners;
        const dir = columnSort.dir === 'asc' ? 1 : -1;
        return filteredRunners
            .map((runner, i) => ({
                runner,
                i,
                value: getColumnSortValue(runner, columnSort.key),
                alert: sortAlertsFirst && runnerNeedsAttention(runner),
            }))
            .sort((a, b) => {
                // The ⚠ toggle still wins: its rows stay on top, sorted among themselves.
                if (a.alert !== b.alert) return a.alert ? -1 : 1;
                if (a.value === null || b.value === null) {
                    if (a.value === b.value) return a.i - b.i;
                    return a.value === null ? 1 : -1;
                }
                const cmp = typeof a.value === 'number' && typeof b.value === 'number'
                    ? a.value - b.value
                    : String(a.value).localeCompare(String(b.value), language === 'th' ? 'th' : 'en');
                return cmp !== 0 ? cmp * dir : a.i - b.i;
            })
            .map(x => x.runner);
    }, [isAdmin, columnSort, visibleColumns, filteredRunners, sortAlertsFirst, liveRanks, awardByRunnerId, customAwardsByRunnerId, language, isMobile, showAllColumns, filterAgeGroup, filterGender, cpDistanceLookup, categoryMedianTime, isRaceFinished]); // eslint-disable-line react-hooks/exhaustive-deps

    /** Header click: ascending → descending → back to the normal rank order. */
    function toggleColumnSort(key: string) {
        setColumnSort(prev => {
            if (!prev || prev.key !== key) return { key, dir: 'asc' };
            if (prev.dir === 'asc') return { key, dir: 'desc' };
            return null;
        });
    }



    const handleViewRunner = (runner: Runner) => {
        router.push(`/runner/${runner._id}`);
    };

    const openStatusEdit = async (runner: Runner, e: React.MouseEvent) => {
        e.stopPropagation(); // Don't navigate to runner page
        setEditingRunner(runner);
        setEditStatus(runner.status);
        setEditCheckpoint(runner.statusCheckpoint || runner.latestCheckpoint || '');
        setEditNote(runner.statusNote || '');
        setEditGunTime(msToHHMMSS(runner.gunTime) || runner.gunTimeStr || '');
        setEditChipTime(msToHHMMSS(runner.netTime) || runner.netTimeStr || '');
        setEditSaveError(null);
        setEditTimingChanges({});
        setEditTimingSaveMsg(null);

        // Fetch checkpoints and timing records for this runner
        if (campaign?._id && runner.eventId) {
            setEditTimingLoading(true);
            try {
                const [cpRes, trRes] = await Promise.all([
                    fetch(`/api/checkpoints/mapping/event/${runner.eventId}`, { cache: 'no-store' }),
                    fetch(`/api/timing/runner/${runner.eventId}/${runner._id}`, { cache: 'no-store' }),
                ]);
                if (cpRes.ok) {
                    const cpData = await cpRes.json();
                    const list = Array.isArray(cpData) ? cpData : cpData?.data || [];
                    const cps = list
                      .filter((m: any) => {
                          const cp = typeof m.checkpointId === 'object' && m.checkpointId !== null ? m.checkpointId : null;
                          const distanceMappings: string[] | undefined = cp?.distanceMappings;
                          if (!runner.category || !distanceMappings || distanceMappings.length === 0) return true;
                          return distanceMappings.includes(runner.category);
                      })
                      .map((m: any) => {
                        const cp = typeof m.checkpointId === 'object' && m.checkpointId !== null ? m.checkpointId : null;
                        return {
                            name: cp?.name || '',
                            orderNum: m.orderNum ?? cp?.orderNum ?? 0,
                            type: cp?.type || 'checkpoint',
                        };
                    }).filter((cp: { name: string }) => !!cp.name)
                      .sort((a: { orderNum: number }, b: { orderNum: number }) => a.orderNum - b.orderNum);
                    setEditCheckpoints(cps);
                }
                if (trRes.ok) {
                    const trData = await trRes.json();
                    const records = (Array.isArray(trData) ? trData : trData?.data || []).map((r: any) => ({
                        _id: r._id,
                        checkpoint: r.checkpoint || '',
                        scanTime: r.scanTime || '',
                        order: r.order,
                        isManualTime: r.isManualTime === true,
                    }));
                    setEditTimingRecords(records);
                }
            } catch { /* ignore fetch errors */ }
            setEditTimingLoading(false);
        }
    };

    const handleStatusUpdate = async () => {
        if (!editingRunner) return;
        setEditSaving(true);
        setEditSaveError(null);
        try {
            const res = await fetch(`/api/runners/${editingRunner._id}/status`, {
                method: 'PUT',
                headers: authHeaders(),
                body: JSON.stringify({
                    status: editStatus,
                    statusCheckpoint: editCheckpoint || undefined,
                    statusNote: editNote || undefined,
                    changedBy: 'admin',
                }),
            });
            if (!res.ok) {
                let message = language === 'th' ? 'บันทึกข้อมูลไม่สำเร็จ' : 'Failed to save runner status';
                try {
                    const payload = await res.json();
                    const rawMessage = payload?.message || payload?.error;
                    if (Array.isArray(rawMessage)) {
                        message = rawMessage.join(', ');
                    } else if (typeof rawMessage === 'string' && rawMessage.trim()) {
                        message = rawMessage;
                    }
                } catch {
                    try {
                        const text = await res.text();
                        if (text.trim()) message = text;
                    } catch {
                    }
                }
                throw new Error(message);
            }
            // The saved doc, not the form, is what the table should show: the backend may
            // promote Racing → Finish (has a FINISH record) or drop a leftover "Auto DQ" note.
            const saved = await res.json().catch(() => null) as Partial<Runner> | null;

            // Save gun/net time edits if changed
            const gunMs = parseTimeStrToMs(editGunTime);
            const chipMs = parseTimeStrToMs(editChipTime);
            const originalGunMs = editingRunner.gunTime || 0;
            const originalChipMs = editingRunner.netTime || 0;
            const gunChanged = gunMs !== null && gunMs !== originalGunMs;
            const chipChanged = chipMs !== null && chipMs !== originalChipMs;
            const gunCleared = editGunTime.trim() === '' && originalGunMs > 0;
            const chipCleared = editChipTime.trim() === '' && originalChipMs > 0;
            let timeSaved = true;
            if (gunChanged || chipChanged || gunCleared || chipCleared) {
                const updateData: Record<string, unknown> = {};
                if (gunChanged) {
                    updateData.gunTime = gunMs;
                    updateData.gunTimeStr = editGunTime.trim();
                } else if (gunCleared) {
                    updateData.gunTime = 0;
                    updateData.gunTimeStr = '';
                }
                if (chipChanged) {
                    updateData.netTime = chipMs;
                    updateData.netTimeStr = editChipTime.trim();
                } else if (chipCleared) {
                    updateData.netTime = 0;
                    updateData.netTimeStr = '';
                }
                try {
                    const timeRes = await fetch(`/api/runners/${editingRunner._id}`, {
                        method: 'PUT',
                        headers: authHeaders(),
                        body: JSON.stringify(updateData),
                    });
                    timeSaved = timeRes.ok;
                } catch { timeSaved = false; /* non-fatal */ }
            }

            const updatedGun = gunChanged ? gunMs! : (gunCleared ? 0 : originalGunMs);
            const updatedChip = chipChanged ? chipMs! : (chipCleared ? 0 : originalChipMs);
            const patch: Partial<Runner> = {
                status: saved?.status || editStatus,
                statusCheckpoint: saved ? (saved.statusCheckpoint ?? '') : editCheckpoint,
                statusNote: saved ? (saved.statusNote ?? '') : editNote,
                statusChangedAt: new Date().toISOString(),
            };
            // A failed time PUT must not be pinned over the feed for the next 45s.
            if (timeSaved && (gunChanged || gunCleared)) {
                patch.gunTime = updatedGun;
                patch.gunTimeStr = gunChanged ? editGunTime.trim() : '';
            }
            if (timeSaved && (chipChanged || chipCleared)) {
                patch.netTime = updatedChip;
                patch.netTimeStr = chipChanged ? editChipTime.trim() : '';
            }
            rememberRunnerEdit(editingRunner._id, patch);
            setRunners(prev => prev.map(r => (r._id === editingRunner._id ? { ...r, ...patch } : r)));
            setEditingRunner(null);
        } catch (err: unknown) {
            setEditSaveError(err instanceof Error ? err.message : (language === 'th' ? 'บันทึกข้อมูลไม่สำเร็จ' : 'Failed to save runner status'));
        } finally {
            setEditSaving(false);
        }
    };

    const openManualStatusModal = async () => {
        setShowManualStatusModal(true);
        setManualSelectedIds(new Set());
        setManualStatus('dnf');
        setManualCheckpoint('');
        setManualNote('');
        setManualSearch('');
        setManualShowSelectedOnly(false);
        setManualSaveError(null);
        setManualSaveSuccess(null);
        setManualTimeEdits({});
        // Scope checkpoints to the event of the runners currently shown (matches filterCategory).
        const targetEventId = manualModalRunners[0]?.eventId
            || runners.find(r => !filterCategory || resolveRunnerCategoryKey(r) === filterCategory)?.eventId;
        if (targetEventId) {
            setManualCheckpointsLoading(true);
            try {
                const cpRes = await fetch(`/api/checkpoints/mapping/event/${targetEventId}`, { cache: 'no-store' });
                if (cpRes.ok) {
                    const cpData = await cpRes.json();
                    const list = Array.isArray(cpData) ? cpData : cpData?.data || [];
                    const cps = list.map((m: any) => {
                        const cp = typeof m.checkpointId === 'object' && m.checkpointId !== null ? m.checkpointId : null;
                        return {
                            name: cp?.name || '',
                            orderNum: m.orderNum ?? cp?.orderNum ?? 0,
                            type: cp?.type || 'checkpoint',
                        };
                    }).filter((cp: { name: string }) => !!cp.name)
                      .sort((a: { orderNum: number }, b: { orderNum: number }) => a.orderNum - b.orderNum);
                    setManualCheckpoints(cps);
                }
            } catch { /* ignore */ }
            setManualCheckpointsLoading(false);
        } else {
            setManualCheckpoints([]);
        }
    };

    const handleManualStatusSave = async () => {
        // Gather time edits to commit; valid if any field parses cleanly.
        const timeEditEntries = Object.entries(manualTimeEdits).filter(([, e]) => {
            const gunOk = e.gun !== undefined && parseTimeStrToMs(e.gun) !== null;
            const netOk = e.net !== undefined && parseTimeStrToMs(e.net) !== null;
            const gunClear = e.gun !== undefined && e.gun.trim() === '';
            const netClear = e.net !== undefined && e.net.trim() === '';
            return gunOk || netOk || gunClear || netClear;
        });
        if (manualSelectedIds.size === 0 && timeEditEntries.length === 0) return;
        setManualSaving(true);
        setManualSaveError(null);
        setManualSaveSuccess(null);
        try {
            // 1. Bulk status update for checked runners
            if (manualSelectedIds.size > 0) {
                const updates = [...manualSelectedIds].map(id => ({
                    id,
                    status: manualStatus,
                    statusCheckpoint: manualCheckpoint || undefined,
                    statusNote: manualNote || undefined,
                    changedBy: 'admin',
                }));
                const res = await fetch('/api/runners/bulk-status', {
                    method: 'PUT',
                    headers: authHeaders(),
                    body: JSON.stringify({ runners: updates }),
                });
                if (!res.ok) {
                    let msg = language === 'th' ? 'บันทึกไม่สำเร็จ' : 'Failed to update statuses';
                    try { const j = await res.json(); msg = j.message || j.error || msg; } catch {}
                    throw new Error(msg);
                }
            }

            // 2. Per-runner gun/net time edits
            const timeUpdates: { id: string; data: Record<string, unknown> }[] = [];
            for (const [id, e] of timeEditEntries) {
                const runner = runners.find(r => r._id === id);
                if (!runner) continue;
                const data: Record<string, unknown> = {};
                if (e.gun !== undefined) {
                    if (e.gun.trim() === '') {
                        data.gunTime = 0;
                        data.gunTimeStr = '';
                    } else {
                        const ms = parseTimeStrToMs(e.gun);
                        if (ms !== null && ms !== (runner.gunTime || 0)) {
                            data.gunTime = ms;
                            data.gunTimeStr = e.gun.trim();
                        }
                    }
                }
                if (e.net !== undefined) {
                    if (e.net.trim() === '') {
                        data.netTime = 0;
                        data.netTimeStr = '';
                    } else {
                        const ms = parseTimeStrToMs(e.net);
                        if (ms !== null && ms !== (runner.netTime || 0)) {
                            data.netTime = ms;
                            data.netTimeStr = e.net.trim();
                        }
                    }
                }
                if (Object.keys(data).length > 0) timeUpdates.push({ id, data });
            }
            const timeResults = await Promise.all(timeUpdates.map(u =>
                fetch(`/api/runners/${u.id}`, {
                    method: 'PUT',
                    headers: authHeaders(),
                    body: JSON.stringify(u.data),
                }).catch(() => null)
            ));

            const statusCount = manualSelectedIds.size;
            const timeCount = timeUpdates.length;
            const changedAt = new Date().toISOString();
            const patches = new Map<string, Partial<Runner>>();
            for (const id of manualSelectedIds) {
                patches.set(id, { status: manualStatus, statusCheckpoint: manualCheckpoint, statusNote: manualNote, statusChangedAt: changedAt });
            }
            // bulk-status returns counts only, and may promote Racing → Finish for anyone with a
            // FINISH record — so a Racing pick is shown at once but not pinned over the feed.
            const pinStatus = manualStatus !== 'in_progress';
            timeUpdates.forEach((u, i) => {
                // A time PUT that failed must not be pinned over the feed.
                if (!timeResults[i]?.ok) return;
                const p: Partial<Runner> = { ...(patches.get(u.id) || {}) };
                if (u.data.gunTime !== undefined) p.gunTime = u.data.gunTime as number;
                if (u.data.gunTimeStr !== undefined) p.gunTimeStr = u.data.gunTimeStr as string;
                if (u.data.netTime !== undefined) p.netTime = u.data.netTime as number;
                if (u.data.netTimeStr !== undefined) p.netTimeStr = u.data.netTimeStr as string;
                patches.set(u.id, p);
            });
            for (const [id, p] of patches) {
                if (pinStatus || !manualSelectedIds.has(id)) { rememberRunnerEdit(id, p); continue; }
                const timeOnly: Partial<Runner> = {};
                for (const k of ['gunTime', 'gunTimeStr', 'netTime', 'netTimeStr'] as const) {
                    if (p[k] !== undefined) (timeOnly as Record<string, unknown>)[k] = p[k];
                }
                if (Object.keys(timeOnly).length > 0) rememberRunnerEdit(id, timeOnly);
            }
            setRunners(prev => prev.map(r => {
                const p = patches.get(r._id);
                return p ? { ...r, ...p } : r;
            }));
            setManualSelectedIds(new Set());
            setManualShowSelectedOnly(false);
            setManualTimeEdits({});
            const parts: string[] = [];
            if (statusCount > 0) parts.push(language === 'th' ? `${statusCount} คน → ${manualStatus.toUpperCase()}` : `${statusCount} → ${manualStatus.toUpperCase()}`);
            if (timeCount > 0) parts.push(language === 'th' ? `แก้เวลา ${timeCount} คน` : `${timeCount} time edits`);
            setManualSaveSuccess(parts.length > 0
                ? (language === 'th' ? `บันทึกแล้ว: ${parts.join(' · ')}` : `Saved: ${parts.join(' · ')}`)
                : (language === 'th' ? 'บันทึกแล้ว' : 'Saved'));
        } catch (err) {
            setManualSaveError(err instanceof Error ? err.message : (language === 'th' ? 'บันทึกไม่สำเร็จ' : 'Failed to save'));
        } finally {
            setManualSaving(false);
        }
    };

    const handleClearCheckpointTime = async (cpName: string, recordId: string, e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!editingRunner) return;
        if (!window.confirm(language === 'th' ? `ลบเวลา ${cpName} ของนักวิ่งคนนี้ และ sync ข้อมูลจาก RaceTiger ใช่ไหม?` : `Clear ${cpName} time for this runner and re-sync from RaceTiger?`)) return;
        setClearingCheckpoint(cpName);
        setEditTimingSaveMsg(null);
        try {
            // 1. Delete the erroneous timing record
            await fetch(`/api/timing/${recordId}`, {
                method: 'DELETE',
                headers: authHeaders(),
            });
            // 2. Reset this runner's status to in_progress so the finish is removed
            await fetch(`/api/runners/${editingRunner._id}/status`, {
                method: 'PUT',
                headers: authHeaders(),
                body: JSON.stringify({ status: 'in_progress', changedBy: 'admin' }),
            });
            // 3. Trigger full-sync for this campaign in background (fire-and-forget — don't await)
            if (campaign?._id) {
                fetch(`/api/sync/full-sync?id=${campaign._id}`, {
                    method: 'POST',
                    headers: authHeaders(),
                }).catch(() => { /* ignore sync errors */ });
            }
            // 4. Refresh timing records in modal for this runner only
            if (editingRunner.eventId) {
                const trRes = await fetch(`/api/timing/runner/${editingRunner.eventId}/${editingRunner._id}`, { cache: 'no-store' });
                if (trRes.ok) {
                    const trData = await trRes.json();
                    const records = (Array.isArray(trData) ? trData : trData?.data || []).map((r: any) => ({
                        _id: r._id,
                        checkpoint: r.checkpoint || '',
                        scanTime: r.scanTime || '',
                        order: r.order,
                        isManualTime: r.isManualTime === true,
                    }));
                    setEditTimingRecords(records);
                }
            }
            // Update local runner state immediately (status back to in_progress)
            rememberRunnerEdit(editingRunner._id, { status: 'in_progress' });
            setRunners(prev => prev.map(r =>
                r._id === editingRunner._id ? { ...r, status: 'in_progress' } : r
            ));
            setEditStatus('in_progress');
            setEditTimingChanges(prev => { const next = { ...prev }; delete next[cpName]; return next; });
            setEditTimingSaveMsg(language === 'th' ? `ลบเวลา ${cpName} เรียบร้อย — กำลัง sync จาก RaceTiger...` : `Cleared ${cpName} — syncing from RaceTiger...`);
            setTimeout(() => setEditTimingSaveMsg(null), 5000);
        } catch { /* ignore */ }
        setClearingCheckpoint(null);
    };

    // ── 2D course profile popup ──
    // A route is filed under the campaign category name, but older events have it
    // under the distance label, so both count as a match.
    const currentCategoryLabel = categories.find(c => c.key === filterCategory)?.label || '';
    const currentDistanceLabel = categories.find(c => c.key === filterCategory)?.distanceLabel || '';
    const courseProfileKeys = useMemo(
        () => [currentCategoryName, currentDistanceLabel].filter(Boolean),
        [currentCategoryName, currentDistanceLabel],
    );

    // ── Checkpoint bar charts popup ──
    // Checkpoints of the selected distance in course order. The lookup is keyed
    // by event, so take the event most of this distance's runners belong to.
    const checkpointBarNames = useMemo(() => {
        const pool = runners.filter(r => !filterCategory || resolveRunnerCategoryKey(r) === filterCategory);
        const tally = new Map<string, number>();
        for (const r of pool) if (r.eventId) tally.set(r.eventId, (tally.get(r.eventId) || 0) + 1);
        let bestEvent = '';
        let bestCount = 0;
        for (const [evId, n] of tally) if (n > bestCount) { bestEvent = evId; bestCount = n; }
        const ev = bestEvent ? cpDistanceLookup[bestEvent] : undefined;
        if (!ev) return [];
        // The timing API matches `checkpoint` exactly, so send the stored name,
        // not the lower-cased lookup key.
        return Object.entries(ev.cpOrders)
            .filter(([, order]) => order > 0)
            .sort((a, b) => a[1] - b[1])
            .map(([key]) => ev.cpLabels[key] || key);
    }, [runners, filterCategory, resolveRunnerCategoryKey, cpDistanceLookup]);

    const checkpointBarsRunners = useMemo(() => {
        if (!showCheckpointBars) return [];
        return runners
            .filter(r => !filterCategory || resolveRunnerCategoryKey(r) === filterCategory)
            .map(r => ({ bib: r.bib, status: r.status }));
    }, [showCheckpointBars, runners, filterCategory, resolveRunnerCategoryKey]);

    // When the distance closes. Null when the event leaves the start time or the
    // cut-off blank — most do, and the profile then just keeps drawing runners.
    const courseProfileCutoffAt = useMemo(() => {
        const wanted = courseProfileKeys.map(normalizeComparableText).filter(Boolean);
        const row = campaign?.categories?.find(c =>
            wanted.includes(normalizeComparableText(c.name))
            || wanted.includes(normalizeComparableText(c.distance)));
        return row
            ? cutoffAtMs({ eventDate: campaign?.eventDate, startTime: row.startTime, cutoff: row.cutoff })
            : null;
    }, [campaign?.categories, campaign?.eventDate, courseProfileKeys]);

    // Only the selected distance, trimmed down to what the profile needs.
    const courseProfileRunners = useMemo<CourseRunner[]>(() => {
        if (!showCourseProfile) return [];
        return runners
            .filter(r => !filterCategory || resolveRunnerCategoryKey(r) === filterCategory)
            .map(r => ({
                bib: r.bib,
                name: `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.bib,
                gender: r.gender,
                displayStatus: getDisplayStatus(r),
                latestCheckpoint: r.latestCheckpoint,
                rank: r.overallRank,
                // Where the figure starts creeping from, and the pace that
                // decides how fast — the Next/ETA column's own two numbers.
                lastPassTime: r.scanTime || r.lastPassTime,
                elapsedMs: getRunnerEtaElapsedMs(r),
            }));
    }, [showCourseProfile, runners, filterCategory, resolveRunnerCategoryKey, getDisplayStatus]);

    // Loading state
    if (loading) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-slate-50 font-['Inter','Prompt',sans-serif]">
                <div className="text-center">
                    <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-[3px] border-slate-200 border-t-green-500" />
                    <p className="text-sm text-slate-400">{language === 'th' ? 'กำลังโหลด...' : 'Loading...'}</p>
                    <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
                </div>
            </div>
        );
    }

    if (error || !campaign) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-slate-50 font-['Inter','Prompt',sans-serif]">
                <div className="max-w-[400px] rounded-2xl bg-white p-8 text-center shadow-[0_4px_24px_rgba(0,0,0,0.08)]">
                    <div className="mb-4 text-5xl">😔</div>
                    <h2 className="mb-2 text-xl font-bold text-slate-900">{language === 'th' ? 'ไม่พบข้อมูล' : 'Not Found'}</h2>
                    <p className="mb-4 text-slate-400">{error}</p>
                    <Link href="/" className="inline-block rounded-lg bg-green-500 px-6 py-2 font-semibold text-white no-underline">
                        {language === 'th' ? 'กลับหน้าแรก' : 'Back'}
                    </Link>
                </div>
            </div>
        );
    }

    const isDark = theme === 'dark';
    const themeStyles = {
        bg: isDark ? '#0a0a0f' : '#f8fafc',
        cardBg: isDark ? '#18181f' : '#fff',
        text: isDark ? '#f8fafc' : '#1e293b',
        textMuted: isDark ? '#94a3b8' : '#64748b',
        textSecondary: isDark ? '#64748b' : '#94a3b8',
        border: isDark ? 'rgba(255,255,255,0.08)' : '#e2e8f0',
        inputBg: isDark ? '#1e1e26' : '#f1f5f9',
        hoverBg: isDark ? 'rgba(34,197,94,0.1)' : '#f0fdf4',
    };

    const hasCourseRoute = courseProfileKeys.some(k => routeCategories.has(normalizeComparableText(k)));

    const courseProfileEl = hasCourseRoute ? (
        <button
            onClick={() => setShowCourseProfile(true)}
            aria-label={language === 'th' ? 'ดูโปรไฟล์เส้นทาง 2D' : 'View 2D course profile'}
            title={language === 'th' ? `ดูโปรไฟล์เส้นทาง ${currentCategoryLabel}` : `View the ${currentCategoryLabel} course profile`}
            className={`flex shrink-0 cursor-pointer items-center justify-center rounded-full bg-transparent text-[var(--muted-foreground)] transition-all duration-200 hover:text-[var(--foreground)] ${isMobile ? 'h-[24px] w-[24px]' : 'h-[29px] w-[40px]'}`}
        >
            {/* Mountain profile with a peak — reads as "elevation graph" at 14px */}
            <svg width={isMobile ? '13' : '15'} height={isMobile ? '13' : '15'} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 20h18" />
                <path d="M3 16l5-7 4 5 3-4 6 6" />
            </svg>
        </button>
    ) : null;

    // Sits next to the course profile: the same two checkpoint bar charts the
    // admin dashboard shows. Needs checkpoints, not a GPX, so it can appear on
    // distances that have no route uploaded.
    const checkpointBarsEl = checkpointBarNames.length ? (
        <button
            onClick={() => setShowCheckpointBars(true)}
            aria-label={language === 'th' ? 'ดูกราฟแท่งจุดเช็คพอยต์' : 'View checkpoint bar charts'}
            title={language === 'th' ? `ดูกราฟแท่งจุดเช็คพอยต์ ${currentCategoryLabel}` : `View the ${currentCategoryLabel} checkpoint bar charts`}
            className={`flex shrink-0 cursor-pointer items-center justify-center rounded-full bg-transparent text-[var(--muted-foreground)] transition-all duration-200 hover:text-[var(--foreground)] ${isMobile ? 'h-[24px] w-[24px]' : 'h-[29px] w-[40px]'}`}
        >
            {/* Three columns of different heights — reads as "bar chart" at 14px */}
            <svg width={isMobile ? '13' : '15'} height={isMobile ? '13' : '15'} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 21h18" />
                <path d="M6 21V11" /><path d="M12 21V5" /><path d="M18 21V14" />
            </svg>
        </button>
    ) : null;

    // ── Filter bar controls, shared between the mobile (3 rows) and desktop (single row) layouts ──
    const searchBoxEl = (
        <div className={`relative min-w-0 flex-1 ${isMobile ? '' : 'max-w-[340px]'}`}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]">
                <circle cx="11" cy="11" r="8" /><path d="M21 21l-4.35-4.35" />
            </svg>
            <input
                type="text"
                placeholder={language === 'th' ? 'ค้นหา BIB หรือ ชื่อ..' : 'Search BIB or Name..'}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-transparent py-2 pl-[34px] pr-3 text-xs font-medium text-[var(--foreground)] outline-none transition-colors duration-150 placeholder:text-[var(--muted-foreground)] focus:border-[var(--muted-foreground)]"
            />
        </div>
    );

    const genderBoxEl = (
        <div className="flex shrink-0 items-center rounded-full border border-[var(--border)] bg-[var(--card-solid)] p-[3px]">
            {(['ALL', 'M', 'F'] as const).map(g => (
                <button
                    key={g}
                    onClick={() => setFilterGender(g)}
                    className={`cursor-pointer whitespace-nowrap rounded-full border-none font-bold transition-all duration-200 ${isMobile ? 'px-2 py-0.5 text-[10px]' : 'px-3 py-1 text-[11px]'} ${filterGender === g
                        ? 'bg-[var(--foreground)] text-[var(--background)]'
                        : 'bg-transparent text-[var(--muted-foreground)]'}`}
                >
                    {g === 'ALL' ? (language === 'th' ? 'ทั้งหมด' : 'All') : g === 'M' ? (language === 'th' ? 'ชาย' : 'Male') : (language === 'th' ? 'หญิง' : 'Female')}
                </button>
            ))}
            <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border)]" />
            <button
                onClick={() => setFilterGender('FOLLOWED')}
                aria-label={language === 'th' ? 'แสดงเฉพาะนักกีฬาที่ติดตาม' : 'Show followed runners only'}
                title={language === 'th' ? 'แสดงเฉพาะนักกีฬาที่ติดตาม' : 'Show followed runners only'}
                className={`flex cursor-pointer items-center justify-center rounded-full border-none transition-all duration-200 ${isMobile ? 'px-1.5 py-0.5' : 'px-2.5 py-1'}`}
                style={{ background: filterGender === 'FOLLOWED' ? (isDark ? 'rgba(225,29,72,0.18)' : '#fff1f2') : 'transparent' }}
            >
                <FollowHeartIcon filled={filterGender === 'FOLLOWED'} size={isMobile ? 11 : 13} color="#e11d48" />
            </button>
        </div>
    );

    const ageSelectEl = ageGroupOptions.length > 0 ? (
        <select
            value={filterAgeGroup}
            onChange={(e) => setFilterAgeGroup(e.target.value)}
            title={language === 'th' ? 'ช่วงอายุ' : 'Age group'}
            className={`shrink-0 cursor-pointer appearance-none rounded-full border font-bold outline-none transition-all duration-200 ${isMobile ? 'px-1.5 py-0.5 text-[9px]' : 'px-3.5 py-1.5 text-[11px]'} ${filterAgeGroup
                ? 'border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]'
                : 'border-[var(--border)] bg-transparent text-[var(--muted-foreground)]'}`}
        >
            <option value="">{language === 'th' ? 'ทุกอายุ' : 'All ages'}</option>
            {ageGroupOptions.map(ag => (
                <option key={ag} value={ag}>{language === 'th' ? `อายุ ${ag}` : `Age ${ag}`}</option>
            ))}
        </select>
    ) : null;

    const slidersEl = (
        <div className="relative shrink-0">
            <button
                onClick={() => (isMobile ? setShowAllColumns(!showAllColumns) : setShowColDropdown(!showColDropdown))}
                title={isMobile
                    ? (showAllColumns ? (language === 'th' ? 'ย่อคอลัมน์' : 'Less columns') : (language === 'th' ? 'แสดงคอลัมน์เพิ่มเติม' : 'More columns'))
                    : 'Columns'}
                className={`flex cursor-pointer items-center justify-center rounded-full border transition-all duration-200 ${isMobile ? 'h-[24px] w-[24px]' : 'h-[29px] w-[40px]'} ${(isMobile ? showAllColumns : showColDropdown)
                    ? 'border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]'
                    : 'border-[var(--border)] bg-transparent text-[var(--muted-foreground)]'}`}
            >
                <svg width={isMobile ? '11' : '13'} height={isMobile ? '11' : '13'} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" />
                    <line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" />
                    <line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" />
                    <line x1="1" y1="14" x2="7" y2="14" /><line x1="9" y1="8" x2="15" y2="8" /><line x1="17" y1="16" x2="23" y2="16" />
                </svg>
            </button>
            {!isMobile && showColDropdown && (
                <div className="absolute right-0 top-9 z-30 min-w-40 rounded-lg border p-2" style={{ background: themeStyles.cardBg, boxShadow: isDark ? '0 8px 16px rgba(0,0,0,0.4)' : '0 8px 16px rgba(0,0,0,0.1)', borderColor: themeStyles.border }}>
                    <p className="mb-1 px-2 text-[10px] font-bold uppercase" style={{ color: themeStyles.textSecondary }}>Display</p>
                    <label className="flex cursor-pointer items-center gap-2 px-2 py-1 text-xs" style={{ color: themeStyles.text }}>
                        <input type="checkbox" checked={showGenRank} onChange={e => setShowGenRank(e.target.checked)} /> Gender Rank
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 px-2 py-1 text-xs" style={{ color: themeStyles.text }}>
                        <input type="checkbox" checked={showCatRank} onChange={e => setShowCatRank(e.target.checked)} /> Category Rank
                    </label>
                </div>
            )}
        </div>
    );

    // Each award column in /admin/display brings its own menu, for everyone (admins too):
    // AWARD (the original setup) → "อันดับ/รางวัล", AWARDS (Award Builder) → "Result".
    // Both off → neither. Lab mode has no award columns, so its menu is left as it was.
    const savedDisplayCols = campaign.displayColumns;
    const enabledCols = Array.isArray(savedDisplayCols) && savedDisplayCols.length > 0 ? savedDisplayCols : DEFAULT_VISIBLE_KEYS;
    const showRankingMenu = isLabMode || enabledCols.includes('award');
    const showResultMenu = !isLabMode && enabledCols.includes('awards');

    // Ranking menu — General / Best of / Nationality / Age Group for the selected distance
    const rankingMenuEl = showRankingMenu && currentCategoryName ? (
        <RankingMenuDropdown
            campaignId={campaign._id}
            campaignSlugOrId={campaign.slug || campaign._id}
            campaignName={campaign.name}
            categoryName={currentCategoryName}
            overallDisplayCount={campaign.overallDisplayCount}
            overallDisplayCountByCategory={campaign.overallDisplayCountByCategory}
            overallEnabled={campaign.overallEnabled}
            overallDisabledCategories={campaign.overallDisabledCategories}
            ageGroupDisabledCategories={campaign.ageGroupDisabledCategories}
            categories={campaign.categories}
            topRunnersRangeByCategory={campaign.topRunnersRangeByCategory}
            topRunnersExcludeOverallCategories={campaign.topRunnersExcludeOverallCategories}
            topRunnersEnabled={campaign.topRunnersEnabled}
            excludeOverallThaiFromAgeGroup={campaign.excludeOverallThaiFromAgeGroup}
            excludeOverallForeignFromAgeGroup={campaign.excludeOverallForeignFromAgeGroup}
            ageGroupDisplayCount={campaign.ageGroupDisplayCount}
            bestOfDisplayCount={campaign.bestOfDisplayCount}
            rankingMenuVisibility={campaign.rankingMenuVisibility}
            isAdmin={isAdmin}
            language={language}
            align="right"
            iconOnly={isMobile}
            onSaved={(next) => setCampaign(prev => prev ? { ...prev, rankingMenuVisibility: next } : prev)}
        />
    ) : null;

    // "Result" — awards built on /admin/award-builder for the selected distance
    // (admins: all of them, everyone else: the trophy ones)
    const customAwardMenuEl = showResultMenu && currentCategoryName ? (
        <CustomAwardMenu
            trophyOnly={!isAdmin}
            customAwards={campaign.customAwards}
            categoryName={currentCategoryName}
            campaignSlugOrId={campaign.slug || campaign._id}
            language={language}
            align="right"
            compact={isMobile}
        />
    ) : null;

    // Sort incomplete-checkpoint alerts to the top — admin only
    const adminSortEl = isAdmin ? (
        <button
            onClick={() => setSortAlertsFirst(v => !v)}
            title={language === 'th' ? 'เรียงคนที่ขึ้นแจ้งเตือน (⚠) และคนที่ DQ / Auto DQ ขึ้นบนสุด' : 'Sort incomplete-checkpoint alerts and DQ runners to the top'}
            className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-[11px] font-bold transition-all duration-200"
            style={sortAlertsFirst
                ? { background: '#f59e0b', borderColor: '#f59e0b', color: '#fff' }
                : { background: 'transparent', borderColor: themeStyles.border, color: themeStyles.textMuted }}
        >
            <span aria-hidden>⚠</span>
            {language === 'th' ? 'จัดเรียง' : 'Sort'}
        </button>
    ) : null;

    return (
        <div className="min-h-screen overflow-hidden bg-[var(--background)] font-['Inter','Prompt',sans-serif] text-[var(--foreground)]">
            <style>{`
                @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=Prompt:wght@400;500;600;700&display=swap');
                @keyframes pulseLive { 0% { transform: scale(0.9); opacity: 0.7; } 50% { transform: scale(1.2); opacity: 1; } 100% { transform: scale(0.9); opacity: 0.7; } }
                .live-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; animation: pulseLive 1.5s infinite; border: 1.5px solid white; }
                .runner-row:hover { background-color: ${themeStyles.hoverBg} !important; border-left-color: #22c55e !important; }
                .runner-row.runner-row-danger,
                .runner-row.runner-row-danger:hover { background-color: ${isDark ? 'rgba(254,226,226,0.12)' : '#fee2e2'} !important; border-left-color: #dc2626 !important; }
                ${isMobile ? `.table-scroll::-webkit-scrollbar { display: none; }
                .table-scroll { scrollbar-width: none; }` : ''}
            `}</style>

            {/* ===== HEADER ===== */}
            <header className="relative z-30 border-b border-[var(--border)] bg-[var(--card-solid)] px-4 py-2 shadow-[0_1px_3px_rgba(0,0,0,0.04)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.2)]">
                <div className="flex max-w-full items-center justify-between overflow-hidden">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                        <button
                            onClick={() => router.back()}
                            title={language === 'th' ? 'ย้อนกลับ' : 'Go back'}
                            className="flex shrink-0 items-center gap-1 rounded-md border border-[var(--border)] bg-transparent px-2.5 py-1 text-[11px] font-semibold text-[var(--muted-foreground)] transition-all duration-200"
                            onMouseEnter={e => { e.currentTarget.style.background = themeStyles.hoverBg; e.currentTarget.style.color = themeStyles.text; }}
                            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = themeStyles.textMuted; }}
                        >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
                            {!isMobile && <span>{language === 'th' ? 'ย้อนกลับ' : 'Back'}</span>}
                        </button>
                        <Link href="/" className="flex shrink-0 items-center gap-2 no-underline">
                            <Image
                                src={theme === 'dark' ? '/logo-white.png' : '/logo-black.png'}
                                alt="Logo"
                                width={isMobile ? 80 : 100}
                                height={isMobile ? 26 : 32}
                                className="object-contain"
                            />
                        </Link>
                        {!isMobile && (
                            <span className="flex items-center gap-2 border-l border-[var(--border)] pl-3 text-[18px] font-black italic text-[var(--foreground)]">
                                <span className={`font-bold not-italic uppercase ${isRaceFinished ? 'text-blue-500' : 'text-green-500'}`}>
                                    {isRaceFinished ? 'Results' : 'Live'}
                                </span>
                                {!isRaceFinished && <span className="live-dot bg-green-500" />}
                            </span>
                        )}
                        <div className="min-w-0">
                            <h1 className={`m-0 overflow-hidden text-ellipsis whitespace-nowrap font-bold leading-[1.2] text-[var(--foreground)] ${isMobile ? 'text-xs' : 'text-sm'}`}>{campaign.name}</h1>
                            {!isMobile && (
                                <p className="m-0 text-[10px] font-medium text-[var(--muted-foreground)]">
                                    {formatDate(campaign.eventDate)} | {campaign.location}
                                </p>
                            )}
                        </div>
                    </div>

                    {/* E-Slip download counter — how many runners saved their e-slip (admin-only) */}
                    {isAdmin && eslipStats && eslipStats.totalDownloads > 0 && (
                        <div
                            title={language === 'th'
                                ? `บันทึก E-Slip ${eslipStats.totalDownloads.toLocaleString()} ครั้ง จาก ${eslipStats.uniqueRunners.toLocaleString()} คน`
                                : `E-Slip saved ${eslipStats.totalDownloads.toLocaleString()} times by ${eslipStats.uniqueRunners.toLocaleString()} runners`}
                            className="mr-1 flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card-solid)] px-2.5 py-1"
                        >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" />
                            </svg>
                            <span className="whitespace-nowrap text-[11px] font-extrabold text-[var(--foreground)]">
                                {eslipStats.uniqueRunners.toLocaleString()}
                            </span>
                            {!isMobile && (
                                <span className="whitespace-nowrap text-[9px] font-bold uppercase tracking-[0.05em] text-[var(--muted-foreground)]">
                                    E-Slip
                                </span>
                            )}
                        </div>
                    )}

                    {!isMobile && isAuthenticated && (
                        <div className="flex items-center gap-1.5">
                            <span className="whitespace-nowrap text-[9px] font-bold uppercase tracking-[0.05em] text-[var(--muted-foreground)]">
                                STATUS:
                            </span>
                            <div className="flex rounded-lg bg-[var(--muted)] p-[3px]">
                                {([
                                    { key: 'ALL', label: language === 'th' ? 'ทั้งหมด' : 'All', color: '#22c55e' },
                                    { key: 'finished', label: 'Finish', color: '#22c55e' },
                                    { key: 'in_progress', label: 'Racing', color: '#f97316' },
                                    { key: 'dnf', label: 'DNF', color: '#ef4444' },
                                    // DNS = the gun has fired but the runner never passed START.
                                    { key: 'dns', label: 'DNS', color: '#ef4444' },
                                    { key: 'dq', label: 'DQ', color: '#7c2d12' },
                                    // Wait = the distance has not been released yet.
                                    { key: 'wait', label: 'Wait', color: '#94a3b8' },
                                ] as const).map(s => (
                                    <button
                                        key={s.key}
                                        onClick={() => setFilterStatus(s.key)}
                                        className="whitespace-nowrap rounded-md border-none px-2.5 py-1 text-[10px] font-bold transition-all duration-200"
                                        style={filterStatus === s.key
                                            ? { background: s.color, color: '#fff' }
                                            : { background: 'transparent', color: themeStyles.textMuted }}
                                    >
                                        {s.label}
                                        {statusCounts[s.key] > 0 && (
                                            <span className="text-[8px]" style={{ opacity: filterStatus === s.key ? 1 : 0.7 }}>{statusCounts[s.key]}</span>
                                        )}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                    {isAdmin && (
                        <button
                            onClick={openManualStatusModal}
                            title={language === 'th' ? 'แก้ไขสถานะทีละหลายคน' : 'Manual Status — bulk edit runner statuses'}
                            className="ml-1 flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold transition-all duration-150"
                            style={{ border: '1.5px solid rgba(249,115,22,0.4)', background: 'rgba(249,115,22,0.08)', color: isDark ? '#fb923c' : '#ea580c' }}
                            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'rgba(249,115,22,0.18)'; }}
                            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'rgba(249,115,22,0.08)'; }}
                        >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
                                <path d="M15 5l4 4"/>
                            </svg>
                            {!isMobile && <span>Manual Status</span>}
                        </button>
                    )}
                </div>
                {/* Status filter moved to header right side */}
            </header>

            {/* ===== FILTER BAR ===== */}
            <div className="border-b border-[var(--border)] bg-[var(--card-solid)] px-4 py-2.5">
                {isMobile ? (
                    <>
                        {/* Row 1: Distance + Search — half & half (distance first on mobile) */}
                        <div className="flex items-center gap-2">
                            <div className="relative min-w-0 flex-1">
                                <select
                                    value={filterCategory}
                                    onChange={e => setFilterCategory(e.target.value)}
                                    title="Distance"
                                    className="w-full cursor-pointer appearance-none rounded-xl border border-[var(--border)] bg-transparent py-2 pl-3.5 pr-8 text-xs font-bold text-[var(--foreground)] outline-none"
                                >
                                    {categories.map(cat => (
                                        <option key={cat.key} value={cat.key}>{cat.label}</option>
                                    ))}
                                </select>
                                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]">
                                    <path d="M6 9l6 6 6-6" />
                                </svg>
                            </div>
                            {searchBoxEl}
                        </div>

                        {/* Row 2: Gender box + Age group + course/checkpoint charts + ranking trophy + column toggle — wraps instead of clipping */}
                        <div className="mt-2 flex flex-wrap items-center gap-1">
                            {genderBoxEl}
                            {ageSelectEl}
                            {courseProfileEl}
                            {checkpointBarsEl}
                            <div className="ml-auto flex items-center gap-0.5">
                                {customAwardMenuEl}
                                {rankingMenuEl}
                                {slidersEl}
                            </div>
                        </div>

                        {/* Row 3: admin tools */}
                        {adminSortEl && (
                            <div className="mt-2 flex items-center gap-1.5">
                                {adminSortEl}
                            </div>
                        )}
                    </>
                ) : (
                    /* Desktop: all tools on a single row */
                    <div className="flex flex-wrap items-center gap-2.5">
                        {/* Distance segmented control */}
                        <div className="flex shrink-0 items-center gap-2">
                            <span className="text-[10px] font-bold uppercase tracking-[0.05em] text-[var(--muted-foreground)]">KM:</span>
                            <div className="flex flex-wrap rounded-full bg-[var(--muted)] p-[3px]">
                                {categories.map(cat => (
                                    <button
                                        key={cat.key}
                                        onClick={() => setFilterCategory(cat.key)}
                                        className="cursor-pointer whitespace-nowrap rounded-full border-none px-3.5 py-1.5 text-[11px] font-bold transition-all duration-200"
                                        style={filterCategory === cat.key
                                            ? { background: '#22c55e', color: '#fff' }
                                            : { background: 'transparent', color: themeStyles.textMuted }}
                                    >
                                        {cat.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {searchBoxEl}
                        {genderBoxEl}
                        {ageSelectEl}
                        {courseProfileEl}
                        {checkpointBarsEl}
                        {slidersEl}
                        {rankingMenuEl}
                        {customAwardMenuEl}
                        {adminSortEl}
                    </div>
                )}

            </div>

            {/* ===== 2D COURSE PROFILE POPUP ===== */}
            {showCourseProfile && (
                <CourseProfileModal
                    open={showCourseProfile}
                    onClose={() => setShowCourseProfile(false)}
                    campaignId={campaign._id}
                    categoryLabel={currentCategoryLabel}
                    categoryKeys={courseProfileKeys}
                    runners={courseProfileRunners}
                    cutoffAt={courseProfileCutoffAt}
                    clusterMinutes={campaign.profileClusterMinutes}
                    th={language === 'th'}
                    isDark={isDark}
                />
            )}

            {/* ===== CHECKPOINT BAR CHARTS POPUP ===== */}
            {showCheckpointBars && (
                <CheckpointBarsModal
                    open={showCheckpointBars}
                    onClose={() => setShowCheckpointBars(false)}
                    campaignId={campaign._id}
                    categoryLabel={currentCategoryLabel}
                    cpNames={checkpointBarNames}
                    runners={checkpointBarsRunners}
                    th={language === 'th'}
                    isDark={isDark}
                />
            )}

            {/* ===== TABLE ===== */}
            {/* Full-bleed on mobile (no side gutters) so the results table uses the entire screen width */}
            <main className={isMobile ? 'px-0' : 'px-4'}>
                <div className={`table-scroll ${isMobile ? '' : 'border border-x-[var(--border)]'} border-y-0 bg-[var(--card-solid)] pb-10 ${isMobile && showAllColumns ? 'overflow-x-auto' : 'overflow-x-hidden'} overflow-y-auto`} style={{ height: 'calc(100vh - 100px)' }}>
                    <table className="table-fixed border-collapse text-left" style={{ width: isMobile && showAllColumns ? Math.max(760, visibleColumns.length * 86) : '100%' }}>
                        <thead>
                            <tr className="sticky top-0 z-20 border-b-2 border-[var(--border)] bg-[var(--card-solid)] text-[10px] font-bold uppercase tracking-[-0.02em] text-[var(--muted-foreground)]">
                                {visibleColumns.map(key => {
                                    const def = activeColDefs.find(c => c.key === key)!;
                                    // On collapsed mobile only a handful of columns show, so stretch them to
                                    // fill the full screen width (and give GUN TIME room so it stops clipping).
                                    const collapsedMobile = isMobile && !showAllColumns;
                                    const collapsedW: Record<string, string> = { rank: '13%', runner: '46%', status: '22%', gunTime: '19%', laps: '30%' };
                                    const thWidth = collapsedMobile ? (collapsedW[key] || def.mw) : (isMobile ? def.mw : def.w);
                                    // On the collapsed mobile view the RANK / GUN TIME headers switch to match
                                    // the value shown in the slot: gender filter → GEN rank, age-group filter →
                                    // AGE rank + NET TIME (age-group placings are decided by net/chip time).
                                    const collapsedAgeFilter = collapsedMobile && !!filterAgeGroup;
                                    const collapsedGenderFilter = collapsedMobile && !collapsedAgeFilter && (filterGender === 'M' || filterGender === 'F');
                                    let thLabel = def.label;
                                    if (key === 'rank') {
                                        if (collapsedGenderFilter) thLabel = 'Gen';
                                        else if (collapsedAgeFilter) thLabel = 'Age';
                                    } else if (key === 'gunTime' && collapsedAgeFilter) {
                                        thLabel = 'Net Time';
                                    }
                                    const sortDir = isAdmin && columnSort?.key === key ? columnSort.dir : null;
                                    return (
                                        <th
                                            key={key}
                                            className={`${isMobile ? 'overflow-hidden text-ellipsis whitespace-nowrap' : ''} ${isAdmin ? 'cursor-pointer select-none hover:text-[var(--foreground)]' : ''}`}
                                            style={{ padding: isMobile && key === 'status' ? '6px 4px' : isMobile && key === 'gunTime' ? '6px 1px' : !isMobile && key === 'status' ? '8px 6px' : isMobile ? '6px 4px' : '8px 6px', textAlign: key === 'status' ? 'center' : def.align, width: thWidth, color: sortDir ? '#2563eb' : undefined }}
                                            onClick={isAdmin ? () => toggleColumnSort(key) : undefined}
                                            aria-sort={sortDir ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                                            title={isAdmin
                                                ? (language === 'th' ? 'กดเพื่อเรียง: น้อย→มาก / มาก→น้อย / ปิด (แอดมินเท่านั้น)' : 'Click to sort: ascending / descending / off (admin only)')
                                                : undefined}
                                        >
                                            {thLabel}
                                            {isAdmin && (
                                                <span aria-hidden className="ml-0.5 inline-block" style={{ opacity: sortDir ? 1 : 0.3 }}>
                                                    {sortDir === 'asc' ? '▲' : sortDir === 'desc' ? '▼' : '↕'}
                                                </span>
                                            )}
                                        </th>
                                    );
                                })}
                            </tr>
                        </thead>
                        <tbody>
                            {tableRunners.length === 0 ? (
                                <tr><td colSpan={visibleColumns.length} className="px-4 py-12 text-center text-sm text-slate-400">
                                    {filterGender === 'FOLLOWED'
                                        ? (language === 'th' ? 'ยังไม่มีนักกีฬาที่คุณติดตามในรายการนี้' : 'No followed runners in this event')
                                        : (language === 'th' ? 'ไม่พบข้อมูลผู้เข้าแข่งขัน' : 'No participants found')}
                                </td></tr>
                            ) : (
                                tableRunners.map((runner, idx) => {
                                    const rank = idx + 1;
                                    const isFollowedRunner = isRunnerFollowed(followedRunnersForEvent, runner._id);
                                    const checkpointMeta = getRunnerCheckpointMeta(runner);
                                    const statusCheckpointName = checkpointMeta.checkpointName;
                                    const checkpointKey = checkpointMeta.checkpointKey;
                                    const totalCps = checkpointMeta.totalCheckpoints;
                                    const completedCpCount = checkpointMeta.completedCpCount;
                                    // Calculate progress % based on RaceTiger checkpoint data
                                    const { progressPct, progressDistKm, eventTotalKm, progressLabel, isFinishCp } = computeRunnerProgress(runner, checkpointMeta);

                                    const showProgressAlert = progressPct >= 100 && totalCps > 0 && completedCpCount > 0 && completedCpCount < totalCps;
                                    const currentCheckpointTime = String(runner.lastPassTime || runner.scanTime || '').trim();
                                    const statusScanTimeLabel = currentCheckpointTime
                                        ? formatStatusScanTime(currentCheckpointTime, true)
                                        : '';

                                    // Render cell content per column key
                                    const renderCell = (key: string) => {
                                        switch (key) {
                                            case 'rank': {
                                                const hideRank = ['dnf', 'dns', 'dq', 'not_started'].includes(runner.status);
                                                // Use position-based live rank so values are always unique and sequential.
                                                // Falls back to overallRank, then idx+1 if neither is available.
                                                const liveRank = liveRanks.get(runner._id);
                                                // On the collapsed mobile view, when the list is filtered to a single
                                                // gender, show that gender's rank in the RANK slot (matches the GEN column).
                                                // The expanded "More" view keeps the overall rank — it shows GEN separately.
                                                // Age-group filter takes priority: when it's active (even alongside a
                                                // gender filter) show the age-group (net-time) rank in the RANK slot.
                                                const useCatRank = isMobile && !showAllColumns && !!filterAgeGroup;
                                                const useGenderRank = isMobile && !showAllColumns && !useCatRank && (filterGender === 'M' || filterGender === 'F');
                                                const displayRank = useGenderRank
                                                    ? (liveRank?.genRank || runner.genderRank || rank)
                                                    : useCatRank
                                                    ? (liveRank?.catRank || runner.ageGroupRank || runner.ageGroupNetRank || rank)
                                                    : (liveRank?.overallRank || runner.overallRank || rank);
                                                // All ranks (1 → last) are rendered in the primary text color;
                                                // only DNS/DNF/DQ/not-started fall back to the muted grey "-".
                                                const rankColor = hideRank
                                                    ? (isDark ? '#64748b' : '#cbd5e1')
                                                    : (isDark ? '#f1f5f9' : '#0f172a');
                                                return (
                                                    <td key={key} className={isMobile ? 'px-0.5 py-1 text-center' : 'px-2 py-1.5 text-center'}>
                                                        <span className={isMobile ? 'text-sm font-black' : 'text-base font-black'} style={{ color: rankColor }}>{hideRank ? '-' : displayRank}</span>
                                                    </td>
                                                );
                                            }
                                            case 'genRank': {
                                                const hideGenRank = ['dnf', 'dns', 'dq', 'not_started'].includes(runner.status);
                                                const liveGen = liveRanks.get(runner._id)?.genRank;
                                                const displayGenRank = hideGenRank ? '-' : (liveGen || runner.genderRank || '-');
                                                return (
                                                    <td key={key} className={isMobile ? 'px-0.5 py-1 text-center' : 'px-1.5 py-1.5 text-center'}>
                                                        <span className={isMobile ? 'text-[11px] font-bold' : 'text-xs font-bold'} style={{ color: isMobile ? '#0f172a' : themeStyles.textMuted }}>{displayGenRank}</span>
                                                    </td>
                                                );
                                            }
                                            case 'catRank': {
                                                const hideCatRank = ['dnf', 'dns', 'dq', 'not_started'].includes(runner.status);
                                                const liveCat = liveRanks.get(runner._id)?.catRank;
                                                // Prefer our own live rank (time-ordered, canonical-bucket-scoped) over
                                                // RaceTiger's ageGroupRank/ageGroupNetRank, which can be stale or wrong
                                                // for individual runners after a time correction.
                                                const displayCatRank = hideCatRank ? '-' : (liveCat || runner.ageGroupRank || runner.ageGroupNetRank || '-');
                                                // Age group label sits right after the CAT rank number (same number size,
                                                // age group as a smaller muted suffix), moved here from the runner column.
                                                const catAgeGroup = runner.ageGroup || '';
                                                return (
                                                    <td key={key} className={isMobile ? 'px-0.5 py-1 text-center' : 'px-1.5 py-1.5 text-center'}>
                                                        <span className="inline-flex items-baseline justify-center gap-1 whitespace-nowrap">
                                                            <span className={isMobile ? 'text-[11px] font-bold' : 'text-xs font-bold'} style={{ color: isMobile ? '#0f172a' : themeStyles.textMuted }}>{displayCatRank}</span>
                                                            {catAgeGroup ? (
                                                                <span className={isMobile ? 'text-[9px] font-semibold' : 'text-[10px] font-semibold'} style={{ color: themeStyles.textMuted }}>({catAgeGroup})</span>
                                                            ) : null}
                                                        </span>
                                                    </td>
                                                );
                                            }
                                            case 'award': {
                                                const award = awardByRunnerId.get(runner._id);
                                                const textCls = isMobile ? 'text-[11px] font-bold' : 'text-xs font-bold';
                                                const textColor = isMobile ? '#0f172a' : themeStyles.textMuted;
                                                return (
                                                    <td key={key} className={isMobile ? 'px-0.5 py-1 text-center' : 'px-1.5 py-1.5 text-center'}>
                                                        {award && (award.overall || award.ageGroup || award.topRunners) ? (
                                                            <span className="inline-flex flex-col items-center leading-tight whitespace-nowrap">
                                                                {award.overall ? <span className={textCls} style={{ color: textColor }}>{award.overallNat ? `OVERALL ${award.overallNat === 'thai' ? 'THA' : 'INT'}` : 'Overall'} {award.overall}</span> : null}
                                                                {award.ageGroup ? <span className={textCls} style={{ color: textColor }}>Age Group {award.ageGroup}</span> : null}
                                                                {award.topRunners ? <span className={textCls} style={{ color: textColor }}>TOP {award.topRunners}</span> : null}
                                                            </span>
                                                        ) : (
                                                            <span className={textCls} style={{ color: textColor }}>-</span>
                                                        )}
                                                    </td>
                                                );
                                            }
                                            case 'awards': {
                                                const wins = customAwardsByRunnerId.get(runner._id);
                                                const textCls = isMobile ? 'text-[11px] font-bold' : 'text-xs font-bold';
                                                const textColor = isMobile ? '#0f172a' : themeStyles.textMuted;
                                                return (
                                                    <td key={key} className={isMobile ? 'px-0.5 py-1 text-center' : 'px-1.5 py-1.5 text-center'}>
                                                        {wins?.length ? (
                                                            <span className="inline-flex flex-col items-center leading-tight whitespace-nowrap">
                                                                {wins.map(w => <span key={w.order} className={textCls} style={{ color: textColor }}>{w.name} {w.place}</span>)}
                                                            </span>
                                                        ) : (
                                                            <span className={textCls} style={{ color: textColor }}>-</span>
                                                        )}
                                                    </td>
                                                );
                                            }
                                            case 'runner':
                                                return (
                                                    <td key={key} className={isMobile ? 'overflow-hidden px-1 py-1' : 'overflow-hidden px-2 py-1.5'}>
                                                        <div className={isMobile ? 'grid min-h-7 overflow-hidden [grid-template-rows:auto_auto] gap-y-[3px]' : 'grid min-h-8 overflow-hidden [grid-template-rows:auto_auto] gap-y-[3px]'}>
                                                            <span className={`flex min-w-0 items-center ${isMobile ? 'gap-1' : 'gap-1.5'}`}>
                                                                <span className={`block min-w-0 flex-1 truncate font-bold uppercase ${isMobile ? 'text-[11px]' : 'text-[13px]'}`} style={{ color: runner.gender === 'F' ? '#be185d' : themeStyles.text, lineHeight: 1.15 }}>
                                                                    {language === 'th' && runner.firstNameTh
                                                                        ? `${runner.firstNameTh} ${runner.lastNameTh || ''}`.trim()
                                                                        : `${runner.firstName} ${runner.lastName}`}
                                                                </span>
                                                                {/* A DNF/DQ who is back at the finish. It rides after the name
                                                                    rather than in the STATUS cell, where the admin edit pencil
                                                                    already sits in the top-right corner.
                                                                    A FINISH scan settles it on its own; without one the house
                                                                    is a greyed-out button an admin clicks once the runner turns
                                                                    up, so nobody has to fake a finish time to record it. */}
                                                                {(() => {
                                                                    // Staff-only. Whether a runner has been accounted for is an
                                                                    // operations question, not a result — the public table says
                                                                    // nothing about it either way.
                                                                    if (!isAdmin || !isStoppedRunner(runner)) return null;
                                                                    const home = hasReturnedHome(runner);
                                                                    const scanProven = !!runner.finishScanTime;
                                                                    const iconClass = `${isMobile ? 'text-[11px]' : 'text-[13px]'} shrink-0 leading-none`;
                                                                    if (scanProven) {
                                                                        return home ? (
                                                                            <span className={iconClass} title={returnedHomeTitle(runner)} aria-label={returnedHomeTitle(runner)}>🏠</span>
                                                                        ) : null;
                                                                    }
                                                                    const saving = homeSavingId === runner._id;
                                                                    const label = home
                                                                        ? returnedHomeTitle(runner)
                                                                        : (language === 'th' ? 'ยังไม่ยืนยันว่ากลับถึงเส้นชัย — กดเพื่อระบุว่ากลับมาแล้ว' : 'Not yet confirmed back at the finish — click to mark them returned');
                                                                    return (
                                                                        <button
                                                                            type="button"
                                                                            onClick={(e) => toggleReturnedHome(runner, e)}
                                                                            disabled={saving}
                                                                            title={label}
                                                                            aria-label={label}
                                                                            aria-pressed={home}
                                                                            className={`${iconClass} border-none bg-transparent p-0 transition-opacity duration-150`}
                                                                            style={{
                                                                                cursor: saving ? 'wait' : 'pointer',
                                                                                opacity: saving ? 0.4 : home ? 1 : 0.3,
                                                                                filter: home ? 'none' : 'grayscale(1)',
                                                                            }}
                                                                        >
                                                                            🏠
                                                                        </button>
                                                                    );
                                                                })()}
                                                            </span>
                                                            <span className={`flex items-center whitespace-nowrap font-semibold ${isMobile ? 'gap-1 text-[9px]' : 'gap-1.5 text-[10px]'}`} style={{ color: themeStyles.text, lineHeight: 1.15 }}>
                                                                <span className={`rounded bg-[#dc2626] px-1.5 py-px font-extrabold tracking-[0.05em] text-white ${isMobile ? 'text-[9px]' : 'text-[10px]'}`}>
                                                                    BIB {runner.bib}
                                                                </span>
                                                                {/* Age group moved to the CAT column; show nationality here, falling back to
                                                                    category when there is no age group — or whenever a search pulls in a row
                                                                    from a distance other than the open tab, so it is clear where it came from. */}
                                                                {runner.nationality ? (
                                                                    // The flag replaces the code ("THA"); the code stays as the
                                                                    // fallback for anything the table cannot resolve, and the
                                                                    // full country name is on hover.
                                                                    <span
                                                                        title={`${countryName(runner.nationality, language === 'th' ? 'th' : 'en')} (${runner.nationality.toUpperCase()})`}
                                                                        className={isMobile ? 'text-[12px]' : 'text-[13px]'}
                                                                        style={{ lineHeight: 1 }}
                                                                    >
                                                                        {countryToFlag(runner.nationality) || runner.nationality.toUpperCase()}
                                                                    </span>
                                                                ) : null}
                                                                {(() => {
                                                                    if (!runner.category) return '';
                                                                    const otherDistance = isSearching && !!filterCategory
                                                                        && resolveRunnerCategoryKey(runner) !== filterCategory;
                                                                    if (runner.ageGroup && !otherDistance) return '';
                                                                    return `${runner.nationality ? ' | ' : ''}${runner.category}`;
                                                                })()}
                                                            </span>
                                                        </div>
                                                    </td>
                                                );
                                            case 'sex':
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center text-[22px] font-black" style={{ color: runner.gender === 'M' ? '#3b82f6' : '#ec4899' }}>
                                                        {runner.gender === 'F' ? '♀' : '♂'}
                                                    </td>
                                                );
                                            case 'status': {
                                                const isDnfStatus = runner.status === 'dnf';
                                                // Non-starters read as "Wait" before their distance is released, DNS after.
                                                const displayStatus = getDisplayStatus(runner);
                                                const showStatusBadge = !['finished', 'in_progress', 'dnf'].includes(runner.status);
                                                const showFinishCheckpointBadge = !!statusCheckpointName && isFinishCp;
                                                const showInProgressCheckpointBadge = !!statusCheckpointName && runner.status === 'in_progress' && !isFinishCp;
                                                const showDnfChip = isDnfStatus;
                                                // Why they were pulled — staff only. The public table shows a bare
                                                // "DNF"; an admin gets the cut-off (or hand-typed) reason under it.
                                                const dnfReason = isDnfStatus && isAdmin ? getStatusReason(runner.statusNote) : '';
                                                // Where and why a DNF stopped. This replaces the wall-clock
                                                // time of their last scan, which says nothing useful once a
                                                // runner is out of the race.
                                                const dnfDetailLabel = isDnfStatus ? getDnfDetailLabel(runner, statusCheckpointName) : '';
                                                const showStatusScanTime = !!statusScanTimeLabel && !isDnfStatus;
                                                const showCheckpointChip = showFinishCheckpointBadge || showInProgressCheckpointBadge || showDnfChip;
                                                // Signed-out viewers get a bare "DQ" badge — no checkpoint the runner was
                                                // pulled at, no note. Staff still see where and why.
                                                const hideCheckpointText = runner.status === 'dns' || runner.status === 'not_started' || isDnfStatus
                                                    || (runner.status === 'dq' && !isAuthenticated);
                                                const showCheckpointBelow = false;
                                                const inlineStatusCheckpoint = showDnfChip
                                                    ? getStatusLabel(runner.status)
                                                    : !hideCheckpointText && !showCheckpointBelow ? statusCheckpointName : '';
                                                const statusNameColor = showFinishCheckpointBadge
                                                    ? '#166534'
                                                    : showInProgressCheckpointBadge
                                                        ? '#92400e'
                                                        : showDnfChip
                                                            ? '#ffffff'
                                                            : runner.statusCheckpoint ? '#dc2626' : themeStyles.text;
                                                // A hand-entered scan time overrides the status colouring — orange
                                    // is the signal that this figure was typed in, not measured.
                                    const isManualStatusTime = isManualCheckpoint(runner, statusCheckpointName);
                                    const statusTimeColor = isManualStatusTime
                                        ? MANUAL_TIME_COLOR
                                        : statusCheckpointName ? statusNameColor : themeStyles.text;
                                                return (
                                                    <td key={key} className={isMobile ? 'px-0 py-1 align-top' : 'px-1.5 py-1.5 align-top'}>
                                                        <div className={`${isMobile ? 'min-h-7' : 'min-h-8'} relative grid min-w-0 justify-items-center gap-y-[3px]`} style={{ gridTemplateRows: showCheckpointBelow ? (showStatusScanTime ? 'auto auto auto' : 'auto auto') : ((showStatusScanTime || dnfDetailLabel) ? 'auto auto' : 'auto') }}>
                                                            <div className="relative flex w-full min-w-0 items-center justify-center gap-1">
                                                                {showStatusBadge && (
                                                                    <span className={`${isMobile ? 'px-1 py-px text-[8px]' : 'px-2 py-0.5 text-[10px]'} inline-block shrink-0 rounded-[3px] font-bold leading-[1.3] text-white`} style={{ background: getStatusBgColor(displayStatus) }}>
                                                                        {getStatusLabel(displayStatus)}
                                                                    </span>
                                                                )}
                                                                {inlineStatusCheckpoint ? (
                                                                    <span className={`${showCheckpointChip ? 'inline-block' : 'block'} min-w-0 max-w-full ${showCheckpointChip ? 'shrink-0 grow-0 basis-auto' : 'flex-1'} whitespace-nowrap font-bold leading-[1.15] ${showCheckpointChip ? 'overflow-visible text-clip rounded-full' : 'overflow-hidden text-ellipsis'} ${isMobile ? 'text-[9px]' : 'text-[11px]'}`} style={{ color: statusNameColor, background: showFinishCheckpointBadge ? '#dcfce7' : showInProgressCheckpointBadge ? '#fef3c7' : showDnfChip ? '#dc2626' : 'transparent', border: 'none', padding: showCheckpointChip ? (isMobile ? '2px 7px' : '3px 10px') : 0 }}>
                                                                        {inlineStatusCheckpoint}
                                                                        {/* The status note is staff-only. Signed-out viewers see the status alone —
                                                                            a DQ reads as "DQ", never "FINISH · Auto DQ", and a note left behind after an
                                                                            admin corrected the status can no longer leak onto the public table.
                                                                            Admins get the full note, other signed-in roles the short label. */}
                                                                        {!showDnfChip && isAuthenticated && runner.statusNote ? ` · ${isAdmin ? runner.statusNote : runner.statusNote.split(':')[0].trim()}` : ''}
                                                                    </span>
                                                                ) : null}
                                                                {isFollowedRunner && (
                                                                    <span className={`${isMobile ? 'right-0 h-4 w-4' : isAdmin ? 'right-5 h-[18px] w-[18px]' : 'right-0 h-[18px] w-[18px]'} absolute inline-flex shrink-0 items-center justify-center rounded-full`} title={language === 'th' ? 'กำลังติดตามนักกีฬา' : 'Following runner'}>
                                                                        <FollowHeartIcon filled={true} size={isMobile ? 9 : 10} color="#e11d48" />
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {dnfReason ? (
                                                                <span
                                                                    className={`${isMobile ? 'text-[8px]' : 'text-[10px]'} block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-center font-semibold leading-[1.15] text-red-600`}
                                                                    title={runner.statusNote}
                                                                >
                                                                    {dnfReason}
                                                                </span>
                                                            ) : null}
                                                            {showCheckpointBelow && statusCheckpointName ? (
                                                                <span className={`${isMobile ? 'text-[9px]' : 'text-[10px]'} block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-center font-semibold leading-[1.15] text-red-600`}>
                                                                    {statusCheckpointName}
                                                                </span>
                                                            ) : null}
                                                            {isAdmin && !isMobile && (
                                                                <button
                                                                    onClick={(e) => openStatusEdit(runner, e)}
                                                                    title="Edit status"
                                                                    className="absolute right-0 top-0 border-none bg-transparent p-0.5 text-[15px] leading-[0.8] opacity-50 transition-opacity duration-150 hover:opacity-100"
                                                                    style={{ color: themeStyles.textSecondary }}
                                                                >
                                                                    ✏️
                                                                </button>
                                                            )}
                                                            {showStatusScanTime && (
                                                                <span
                                                                    className={`${isMobile ? 'text-[9px]' : 'text-[10px]'} block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-center font-semibold leading-[1.15]`}
                                                                    style={{ color: isManualStatusTime ? MANUAL_TIME_COLOR : isDnfStatus ? '#dc2626' : statusTimeColor }}
                                                                    title={isManualStatusTime ? manualTimeTitle() : undefined}
                                                                >
                                                                    {statusScanTimeLabel}
                                                                </span>
                                                            )}
                                                            {dnfDetailLabel ? (
                                                                <span
                                                                    className={`${isMobile ? 'text-[9px]' : 'text-[10px]'} block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-center font-semibold leading-[1.15] text-red-600`}
                                                                    title={dnfDetailLabel}
                                                                >
                                                                    {dnfDetailLabel}
                                                                </span>
                                                            ) : null}
                                                        </div>
                                                    </td>
                                                );
                                            }
                                            case 'gunTime': {
                                                // When an age-group filter is active on collapsed mobile the header
                                                // switches to NET TIME, so this slot must show the net (chip) time.
                                                const showNetInGunSlot = isMobile && !showAllColumns && !!filterAgeGroup;
                                                const manualFinish = hasManualFinishTime(runner);
                                                return (
                                                    <td key={key} className={isMobile ? 'px-0 py-1 text-center' : 'px-1.5 py-1.5 text-left'}>
                                                        <span
                                                            className={`${isMobile ? 'text-[11px]' : 'text-xs'} font-bold font-mono`}
                                                            style={{ color: manualFinish ? MANUAL_TIME_COLOR : themeStyles.text }}
                                                            title={manualFinish ? manualTimeTitle() : undefined}
                                                        >
                                                            {showNetInGunSlot
                                                                ? (formatDurationString(runner.netTimeStr, isAdmin) || formatTime(runner.netTime) || '-')
                                                                : (formatDurationString(runner.gunTimeStr, isAdmin) || formatTime(runner.gunTime || runner.elapsedTime))}
                                                        </span>
                                                    </td>
                                                );
                                            }
                                            case 'netTime': {
                                                const manualFinish = hasManualFinishTime(runner);
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span
                                                            className="font-mono text-xs font-bold"
                                                            style={{ color: manualFinish ? MANUAL_TIME_COLOR : (runner.netTimeStr || runner.netTime) ? '#22c55e' : themeStyles.textSecondary }}
                                                            title={manualFinish ? manualTimeTitle() : undefined}
                                                        >
                                                            {formatDurationString(runner.netTimeStr, isAdmin) || formatTime(runner.netTime)}
                                                        </span>
                                                    </td>
                                                );
                                            }
                                            case 'genNet':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center text-[11px] font-semibold" style={{ color: themeStyles.textMuted }}>
                                                        {runner.genderNetRank || '-'}
                                                    </td>
                                                );
                                            case 'gunPace':
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span className="font-mono text-[11px] font-semibold" style={{ color: themeStyles.textMuted }}>
                                                            {runner.gunPace || '-'}
                                                        </span>
                                                    </td>
                                                );
                                            case 'netPace':
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span className="font-mono text-[11px] font-semibold" style={{ color: runner.netPace ? '#22c55e' : themeStyles.textSecondary }}>
                                                            {runner.netPace || '-'}
                                                        </span>
                                                    </td>
                                                );
                                            case 'finish':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center text-[11px] font-semibold" style={{ color: themeStyles.textMuted }}>
                                                        {runner.totalFinishers || '-'}
                                                    </td>
                                                );
                                            case 'genFin':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center text-[11px] font-semibold" style={{ color: themeStyles.textMuted }}>
                                                        {runner.genderFinishers || '-'}
                                                    </td>
                                                );
                                            // ===== RaceTiger Pass Time columns =====
                                            case 'chipCode':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[10px]" style={{ color: themeStyles.textSecondary }}>
                                                        {runner.chipCode || '-'}
                                                    </td>
                                                );
                                            case 'printingCode':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[10px]" style={{ color: themeStyles.textSecondary }}>
                                                        {runner.printingCode || '-'}
                                                    </td>
                                                );
                                            case 'splitNo':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center text-[11px] font-semibold" style={{ color: themeStyles.textMuted }}>
                                                        {runner.splitNo ?? '-'}
                                                    </td>
                                                );
                                            case 'splitName':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center text-[10px]" style={{ color: themeStyles.textSecondary }}>
                                                        {runner.splitDesc || '-'}
                                                    </td>
                                                );
                                            case 'splitTime':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[11px] font-semibold" style={{ color: runner.splitTime ? themeStyles.text : themeStyles.textSecondary }}>
                                                        {runner.splitTime ? formatTime(runner.splitTime) : '-'}
                                                    </td>
                                                );
                                            case 'splitPace':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[11px] font-semibold" style={{ color: runner.splitPace ? '#22c55e' : themeStyles.textSecondary }}>
                                                        {runner.splitPace || '-'}
                                                    </td>
                                                );
                                            case 'distFromStart': {
                                                const displayDist = computeRunnerDistanceKm(runner, checkpointMeta);
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center text-[11px] font-semibold" style={{ color: themeStyles.textMuted }}>
                                                        {displayDist != null ? `${displayDist.toFixed(1)}km` : '-'}
                                                    </td>
                                                );
                                            }
                                            case 'gunTimeMs':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[11px] font-semibold" style={{ color: runner.gunTimeMs ? themeStyles.text : themeStyles.textSecondary }}>
                                                        {runner.gunTimeMs ? formatTime(runner.gunTimeMs) : '-'}
                                                    </td>
                                                );
                                            case 'netTimeMs':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[11px] font-semibold" style={{ color: runner.netTimeMs ? themeStyles.text : themeStyles.textSecondary }}>
                                                        {runner.netTimeMs ? formatTime(runner.netTimeMs) : '-'}
                                                    </td>
                                                );
                                            case 'totalGunTime':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[11px] font-semibold" style={{ color: runner.totalGunTime ? themeStyles.text : themeStyles.textSecondary }}>
                                                        {runner.totalGunTime ? formatTime(runner.totalGunTime) : '-'}
                                                    </td>
                                                );
                                            case 'totalNetTime':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[11px] font-semibold" style={{ color: runner.totalNetTime ? themeStyles.text : themeStyles.textSecondary }}>
                                                        {runner.totalNetTime ? formatTime(runner.totalNetTime) : '-'}
                                                    </td>
                                                );
                                            case 'supplement':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center text-[10px]" style={{ color: themeStyles.textSecondary }}>
                                                        {runner.supplement || '-'}
                                                    </td>
                                                );
                                            case 'cutOff':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center text-[10px] font-semibold" style={{ color: runner.cutOff ? '#dc2626' : themeStyles.textSecondary }}>
                                                        {runner.cutOff || '-'}
                                                    </td>
                                                );
                                            case 'legTime':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[11px] font-semibold" style={{ color: runner.legTime ? themeStyles.text : themeStyles.textSecondary }}>
                                                        {runner.legTime ? formatTime(runner.legTime) : '-'}
                                                    </td>
                                                );
                                            case 'legPace':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[11px] font-semibold" style={{ color: runner.legPace ? '#22c55e' : themeStyles.textSecondary }}>
                                                        {runner.legPace || '-'}
                                                    </td>
                                                );
                                            case 'legDistance':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center text-[11px] font-semibold" style={{ color: themeStyles.textMuted }}>
                                                        {runner.legDistance ? `${runner.legDistance.toFixed(1)}km` : '-'}
                                                    </td>
                                                );
                                            case 'lagMs':
                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center font-mono text-[11px] font-semibold" style={{ color: runner.lagMs ? themeStyles.text : themeStyles.textSecondary }}>
                                                        {runner.lagMs ? formatTime(runner.lagMs) : '-'}
                                                    </td>
                                                );
                                            case 'nextStation': {
                                                // --- Live ETA Countdown with order-based fallback ---
                                                if (runner.status === 'finished') {
                                                    return (
                                                        <td key={key} className="px-1 py-1.5 text-center">
                                                            <span className="text-[11px] font-bold text-green-500">🏁 FINISH</span>
                                                        </td>
                                                    );
                                                }
                                                if (['dnf', 'dns', 'dq', 'not_started'].includes(runner.status || '')) {
                                                    return (
                                                        <td key={key} className="px-1 py-1.5 text-center text-[10px]" style={{ color: themeStyles.textSecondary }}>-</td>
                                                    );
                                                }

                                                // For finished events — ETA is meaningless, show static info only
                                                if (isRaceFinished) {
                                                    const evLookupFin = checkpointMeta.evLookup;
                                                    let nextLabel = '';
                                                    const matchedKeyFin = checkpointKey;
                                                    if (evLookupFin && matchedKeyFin) {
                                                        if (matchedKeyFin) {
                                                            const curOrd = evLookupFin.cpOrders[matchedKeyFin] ?? 0;
                                                            let bestKey = '';
                                                            let bestOrd = Infinity;
                                                            for (const [k, ord] of Object.entries(evLookupFin.cpOrders)) {
                                                                if (ord > curOrd && ord < bestOrd) { bestOrd = ord; bestKey = k; }
                                                            }
                                                            nextLabel = bestKey ? bestKey.toUpperCase() : 'FINISH';
                                                        }
                                                    }
                                                    return (
                                                        <td key={key} className="px-1 py-1.5 text-center">
                                                            {nextLabel ? (
                                                                <div>
                                                                    <div className="text-[10px] font-bold text-blue-500">
                                                                        → {nextLabel}
                                                                    </div>
                                                                    <div className="mt-px text-[8px]" style={{ color: themeStyles.textSecondary }}>
                                                                        {language === 'th' ? 'จบแล้ว' : 'ended'}
                                                                    </div>
                                                                </div>
                                                            ) : (
                                                                <span className="text-[10px]" style={{ color: themeStyles.textSecondary }}>-</span>
                                                            )}
                                                        </td>
                                                    );
                                                }

                                                const { nextCpName, arrivalAtMs, etaMs } = computeNextStation(runner, checkpointMeta);
                                                let etaRemainingSec = -1;
                                                let isPastDue = false;
                                                if (arrivalAtMs != null) {
                                                    const remainMs = arrivalAtMs - currentTime.getTime();
                                                    if (remainMs > 0) {
                                                        etaRemainingSec = Math.floor(remainMs / 1000);
                                                    } else {
                                                        etaRemainingSec = 0;
                                                        isPastDue = true;
                                                    }
                                                } else if (etaMs != null) {
                                                    etaRemainingSec = Math.round(etaMs / 1000);
                                                }

                                                // Format remaining time as mm:ss or h:mm:ss
                                                let etaDisplay = '';
                                                if (etaRemainingSec > 0) {
                                                    const hrs = Math.floor(etaRemainingSec / 3600);
                                                    const mins = Math.floor((etaRemainingSec % 3600) / 60);
                                                    const secs = etaRemainingSec % 60;
                                                    etaDisplay = hrs > 0
                                                        ? `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
                                                        : `${mins}:${String(secs).padStart(2, '0')}`;
                                                } else if (isPastDue) {
                                                    etaDisplay = language === 'th' ? 'ใกล้ถึงแล้ว!' : 'arriving!';
                                                }

                                                return (
                                                    <td key={key} className="px-1 py-1.5 text-center">
                                                        {nextCpName ? (
                                                            <div>
                                                                <div className="text-[10px] font-bold text-blue-500">
                                                                    → {nextCpName}
                                                                </div>
                                                                {etaDisplay ? (
                                                                    <div className={`mt-px font-bold ${isPastDue ? 'text-[9px] text-orange-500' : 'text-[11px] font-mono'}`}
                                                                        style={{ color: isPastDue ? undefined : themeStyles.text }}>
                                                                        {isPastDue ? etaDisplay : `≈${etaDisplay}`}
                                                                    </div>
                                                                ) : statusCheckpointName ? (
                                                                    <div className="mt-px text-[8px]" style={{ color: themeStyles.textSecondary }}>...</div>
                                                                ) : null}
                                                            </div>
                                                        ) : (
                                                            <span className="text-[10px]" style={{ color: themeStyles.textSecondary }}>-</span>
                                                        )}
                                                    </td>
                                                );
                                            }
                                            case 'progress':
                                                return (
                                                    <td key={key} className="px-2 py-1.5 text-right">
                                                        <div className="flex flex-col items-end">
                                                            <div className="mb-1 flex items-baseline gap-1">
                                                                <span className="text-[11px] font-bold" style={{ color: themeStyles.text }}>
                                                                    {progressPct}%
                                                                </span>
                                                                {progressLabel ? (
                                                                    <span className="text-[9px] font-medium" style={{ color: themeStyles.textSecondary }}>
                                                                        {progressLabel}
                                                                    </span>
                                                                ) : progressDistKm > 0 && eventTotalKm > 0 ? (
                                                                    <span className="text-[9px] font-medium" style={{ color: themeStyles.textSecondary }}>
                                                                        {progressDistKm.toFixed(1)}/{eventTotalKm.toFixed(0)}km
                                                                    </span>
                                                                ) : null}
                                                            </div>
                                                            <div className="flex w-full items-center justify-end gap-1">
                                                                {showProgressAlert && (
                                                                    <span className="text-xs leading-none text-amber-500" title={language === 'th' ? 'จำนวน checkpoint ที่ผ่านยังไม่ครบ' : 'Checkpoint count is incomplete'}>
                                                                        ⚠
                                                                    </span>
                                                                )}
                                                                <div className="h-1.5 w-full max-w-20 overflow-hidden rounded-[3px]" style={{ background: isDark ? 'rgba(255,255,255,0.1)' : '#f1f5f9' }}>
                                                                    <div style={{
                                                                        height: '100%',
                                                                        width: `${progressPct}%`,
                                                                        borderRadius: 3,
                                                                        background: progressPct >= 100
                                                                            ? '#22c55e'
                                                                            : progressPct > 75
                                                                                ? 'linear-gradient(90deg, #334155 0%, #ef4444 33%, #eab308 66%, #22c55e 100%)'
                                                                                : progressPct > 50
                                                                                    ? 'linear-gradient(90deg, #334155 0%, #ef4444 50%, #eab308 100%)'
                                                                                    : progressPct > 25
                                                                                        ? 'linear-gradient(90deg, #334155 0%, #ef4444 100%)'
                                                                                        : '#334155',
                                                                        transition: 'width 0.5s ease',
                                                                    }} />
                                                                </div>
                                                            </div>
                                                        </div>
                                                    </td>
                                                );
                                            // ===== LAB / LAP columns =====
                                            case 'laps':
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span className="text-[18px] font-black" style={{ color: (runner.lapCount || runner.passedCount || 0) > 0 ? '#8b5cf6' : themeStyles.textSecondary }}>
                                                            {runner.lapCount || runner.passedCount || 0}
                                                        </span>
                                                    </td>
                                                );
                                            case 'bestLap':
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span className="font-mono text-xs font-bold" style={{ color: runner.bestLapTime ? '#22c55e' : themeStyles.textSecondary }}>
                                                            {runner.bestLapTime ? formatTime(runner.bestLapTime) : '-'}
                                                        </span>
                                                    </td>
                                                );
                                            case 'avgLap':
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span className="font-mono text-xs font-semibold" style={{ color: runner.avgLapTime ? themeStyles.text : themeStyles.textSecondary }}>
                                                            {runner.avgLapTime ? formatTime(runner.avgLapTime) : '-'}
                                                        </span>
                                                    </td>
                                                );
                                            case 'lastLap':
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span className="font-mono text-xs font-semibold" style={{ color: runner.lastLapTime ? themeStyles.text : themeStyles.textSecondary }}>
                                                            {runner.lastLapTime ? formatTime(runner.lastLapTime) : '-'}
                                                        </span>
                                                    </td>
                                                );
                                            case 'totalTime': {
                                                const manualFinish = hasManualFinishTime(runner);
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span
                                                            className="font-mono text-xs font-bold"
                                                            style={{ color: manualFinish ? MANUAL_TIME_COLOR : themeStyles.text }}
                                                            title={manualFinish ? manualTimeTitle() : undefined}
                                                        >
                                                            {formatTime(runner.elapsedTime || runner.gunTime)}
                                                        </span>
                                                    </td>
                                                );
                                            }
                                            case 'lastPass': {
                                                const manualLastPass = isManualCheckpoint(runner, statusCheckpointName);
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span
                                                            className="font-mono text-[11px]"
                                                            style={{ color: manualLastPass ? MANUAL_TIME_COLOR : runner.lastPassTime ? themeStyles.text : themeStyles.textSecondary }}
                                                            title={manualLastPass ? manualTimeTitle() : undefined}
                                                        >
                                                            {runner.lastPassTime ? new Date(runner.lastPassTime).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '-'}
                                                        </span>
                                                    </td>
                                                );
                                            }
                                            case 'lapPace': {
                                                const lapsCount = runner.lapCount || runner.passedCount || 0;
                                                const totalMs = runner.elapsedTime || runner.gunTime || 0;
                                                let lapPaceStr = '-';
                                                if (lapsCount > 0 && totalMs > 0) {
                                                    const msPerLap = totalMs / lapsCount;
                                                    const minPerLap = msPerLap / 60000;
                                                    const pM = Math.floor(minPerLap);
                                                    const pS = Math.round((minPerLap - pM) * 60);
                                                    lapPaceStr = `${pM.toString().padStart(2, '0')}:${pS.toString().padStart(2, '0')}`;
                                                }
                                                return (
                                                    <td key={key} className="px-1.5 py-1.5 text-center">
                                                        <span className="font-mono text-[11px] font-semibold" style={{ color: lapPaceStr !== '-' ? '#8b5cf6' : themeStyles.textSecondary }}>
                                                            {lapPaceStr}
                                                        </span>
                                                    </td>
                                                );
                                            }
                                            default:
                                                return null;
                                        }
                                    };

                                    const isDangerStatus = runner.status === 'dnf' || runner.status === 'dns' || runner.status === 'not_started';
                                    const rowBorderColor = isDangerStatus ? '#dc2626' : 'transparent';
                                    const rowBg = isDangerStatus ? (isDark ? 'rgba(254,226,226,0.12)' : '#fee2e2') : undefined;

                                    return (
                                        <tr
                                            key={runner._id}
                                            className={`runner-row${isDangerStatus ? ' runner-row-danger' : ''}`}
                                            onClick={() => handleViewRunner(runner)}
                                            style={{ cursor: 'pointer', transition: 'all 0.15s', borderBottom: `1px solid ${themeStyles.border}`, borderLeft: `4px solid ${rowBorderColor}`, background: rowBg }}
                                        >
                                            {visibleColumns.map(renderCell)}
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </main>

            {/* Runner detail now navigated to /runner/[id] page */}

            {/* ===== ADMIN STATUS EDIT MODAL ===== */}
            {editingRunner && (
                <div
                    onClick={() => setEditingRunner(null)}
                    className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50"
                >
                    <div
                        onClick={e => e.stopPropagation()}
                        className="max-h-[90vh] w-[820px] max-w-[95vw] overflow-y-auto rounded-xl p-6 shadow-[0_20px_60px_rgba(0,0,0,0.3)]"
                        style={{ background: isDark ? '#1e293b' : '#fff' }}
                    >
                        <div className="mb-4">
                            <h3 className="mb-2 mt-0 text-sm font-bold uppercase tracking-[0.05em]" style={{ color: themeStyles.textSecondary }}>
                                {language === 'th' ? 'แก้ไขข้อมูล Runner' : 'Edit Runner'}
                            </h3>
                            <div className="flex items-center gap-2.5">
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-blue-600 px-3 py-1 font-mono text-[13px] font-extrabold tracking-[0.05em] text-white">
                                    BIB {editingRunner.bib}
                                </span>
                                <span className="text-base font-bold leading-[1.3]" style={{ color: themeStyles.text }}>
                                    {editingRunner.firstName} {editingRunner.lastName}
                                </span>
                            </div>
                        </div>

                        <label className="mb-1 block text-[11px] font-bold uppercase" style={{ color: themeStyles.textSecondary }}>
                            {language === 'th' ? 'สถานะ' : 'Status'}
                        </label>
                        <div className="mb-3.5 flex flex-wrap gap-1.5">
                            {[
                                { value: 'not_started', label: 'Not Started', color: '#94a3b8' },
                                { value: 'in_progress', label: 'Racing', color: '#f97316' },
                                { value: 'finished', label: 'Finish', color: '#22c55e' },
                                { value: 'dnf', label: 'DNF', color: '#dc2626' },
                                { value: 'dns', label: 'DNS', color: '#dc2626' },
                                { value: 'dq', label: 'DQ', color: '#7c2d12' },
                            ].map(opt => (
                                <button
                                    key={opt.value}
                                    onClick={() => setEditStatus(opt.value)}
                                    className="cursor-pointer rounded-md px-3.5 py-1.5 text-xs font-bold transition-all duration-150"
                                    style={{
                                        border: editStatus === opt.value ? `2px solid ${opt.color}` : '2px solid transparent',
                                        background: editStatus === opt.value ? opt.color : (isDark ? '#334155' : '#f1f5f9'),
                                        color: editStatus === opt.value ? '#fff' : themeStyles.text,
                                    }}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>

                        <label className="mb-1 block text-[11px] font-bold uppercase" style={{ color: themeStyles.textSecondary }}>
                            {language === 'th' ? 'จุด Checkpoint' : 'Checkpoint'}
                        </label>
                        <input
                            value={editCheckpoint}
                            onChange={e => setEditCheckpoint(e.target.value)}
                            placeholder={language === 'th' ? 'เช่น CP3, FINISH' : 'e.g. CP3, FINISH'}
                            className="mb-3.5 w-full rounded-md border px-3 py-2 text-[13px] box-border"
                            style={{ borderColor: themeStyles.border, background: isDark ? '#0f172a' : '#fff', color: themeStyles.text }}
                        />

                        <label className="mb-1 block text-[11px] font-bold uppercase" style={{ color: themeStyles.textSecondary }}>
                            {language === 'th' ? 'หมายเหตุ' : 'Note'}
                        </label>
                        <input
                            value={editNote}
                            onChange={e => setEditNote(e.target.value)}
                            placeholder={language === 'th' ? 'เช่น ขาเจ็บ, หลงทาง' : 'e.g. injury, lost route'}
                            className="mb-3.5 w-full rounded-md border px-3 py-2 text-[13px] box-border"
                            style={{ borderColor: themeStyles.border, background: isDark ? '#0f172a' : '#fff', color: themeStyles.text }}
                        />

                        {/* ===== GUN / NET TIME ===== */}
                        <div className="mb-3.5 grid grid-cols-2 gap-3">
                            <div>
                                <label className="mb-1 block text-[11px] font-bold uppercase" style={{ color: themeStyles.textSecondary }}>
                                    ⏱ {language === 'th' ? 'Gun Time' : 'Gun Time'}
                                </label>
                                <input
                                    value={editGunTime}
                                    onChange={e => setEditGunTime(e.target.value)}
                                    placeholder="HH:MM:SS"
                                    inputMode="numeric"
                                    className="w-full rounded-md border px-3 py-2 font-mono text-[13px] box-border"
                                    style={{
                                        borderColor: editGunTime && parseTimeStrToMs(editGunTime) === null ? '#dc2626' : themeStyles.border,
                                        background: isDark ? '#0f172a' : '#fff',
                                        color: themeStyles.text,
                                    }}
                                />
                                {editGunTime && parseTimeStrToMs(editGunTime) === null && (
                                    <div className="mt-1 text-[10px] text-red-500">
                                        {language === 'th' ? 'รูปแบบ: HH:MM:SS' : 'Format: HH:MM:SS'}
                                    </div>
                                )}
                            </div>
                            <div>
                                <label className="mb-1 block text-[11px] font-bold uppercase" style={{ color: themeStyles.textSecondary }}>
                                    🏃 {language === 'th' ? 'Chip Time (Net)' : 'Chip Time (Net)'}
                                </label>
                                <input
                                    value={editChipTime}
                                    onChange={e => setEditChipTime(e.target.value)}
                                    placeholder="HH:MM:SS"
                                    inputMode="numeric"
                                    className="w-full rounded-md border px-3 py-2 font-mono text-[13px] box-border"
                                    style={{
                                        borderColor: editChipTime && parseTimeStrToMs(editChipTime) === null ? '#dc2626' : themeStyles.border,
                                        background: isDark ? '#0f172a' : '#fff',
                                        color: themeStyles.text,
                                    }}
                                />
                                {editChipTime && parseTimeStrToMs(editChipTime) === null && (
                                    <div className="mt-1 text-[10px] text-red-500">
                                        {language === 'th' ? 'รูปแบบ: HH:MM:SS' : 'Format: HH:MM:SS'}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* ===== CHECKPOINT TIMING SECTION ===== */}
                        <div className="mb-3.5 border-t pt-3.5" style={{ borderTopColor: themeStyles.border }}>
                            <label className="mb-2 block text-[11px] font-bold uppercase" style={{ color: themeStyles.textSecondary }}>
                                {language === 'th' ? 'เวลาเข้าจุด Checkpoint' : 'Checkpoint Times'}
                            </label>
                            {editTimingLoading ? (
                                <div className="p-4 text-center text-xs" style={{ color: themeStyles.textSecondary }}>
                                    {language === 'th' ? 'กำลังโหลด...' : 'Loading...'}
                                </div>
                            ) : editCheckpoints.length === 0 ? (
                                <div className="rounded-md p-3 text-center text-xs" style={{ color: themeStyles.textSecondary, background: isDark ? '#0f172a' : '#f9fafb' }}>
                                    {language === 'th' ? 'ไม่พบข้อมูล Checkpoint' : 'No checkpoints found'}
                                </div>
                            ) : (
                                <div className="grid grid-cols-2 gap-1.5">
                                    {editCheckpoints.map((cp, i) => {
                                        const matchedRecord = editTimingRecords.find(r =>
                                            r.checkpoint.toUpperCase() === cp.name.toUpperCase()
                                        );
                                        // Get display value: from pending changes or existing record
                                        const isoValue = editTimingChanges[cp.name] !== undefined
                                            ? editTimingChanges[cp.name]
                                            : (matchedRecord?.scanTime ? (() => {
                                                const d = new Date(matchedRecord.scanTime);
                                                if (isNaN(d.getTime())) return '';
                                                const pad2 = (n: number) => String(n).padStart(2, '0');
                                                return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
                                            })() : '');
                                        // Format for display as DD/MM/YYYY HH:MM
                                        let displayTime = '';
                                        if (isoValue) {
                                            const m = isoValue.match(/(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
                                            if (m) displayTime = `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}`;
                                        }
                                        const cpColor = cp.type === 'start' ? '#3b82f6' : cp.type === 'finish' ? '#22c55e' : '#8b5cf6';
                                        const hasChanged = editTimingChanges[cp.name] !== undefined;
                                        const isClearing = clearingCheckpoint === cp.name;
                                        // Already-saved manual times keep the orange treatment used on the
                                        // results table, so staff can tell them from RFID-captured times.
                                        const isManualRecord = matchedRecord?.isManualTime === true;
                                        const timeColor = displayTime
                                            ? (isManualRecord && !hasChanged ? MANUAL_TIME_COLOR : themeStyles.text)
                                            : themeStyles.textSecondary;
                                        return (
                                            <div key={cp.name + i} className="flex items-center gap-2">
                                                <span className="inline-block min-w-[60px] whitespace-nowrap rounded px-2 py-0.5 text-center text-[10px] font-bold text-white" style={{ background: cpColor }}>
                                                    {cp.name}
                                                </span>
                                                <button
                                                    onClick={() => setCpTimingPickerOpen(cp.name)}
                                                    title={isManualRecord ? manualTimeTitle() : undefined}
                                                    className="box-border flex-1 cursor-pointer rounded-md px-2.5 py-1.5 text-left font-mono text-xs transition-all duration-150"
                                                    style={{ border: `1px solid ${hasChanged ? '#8b5cf6' : isManualRecord ? MANUAL_TIME_COLOR : themeStyles.border}`, background: isDark ? '#0f172a' : '#fff', color: timeColor }}
                                                >
                                                    {displayTime || (language === 'th' ? 'กดเพื่อตั้งเวลา' : 'Click to set time')}
                                                </button>
                                                {matchedRecord?._id && (
                                                    <button
                                                        type="button"
                                                        onClick={(e) => handleClearCheckpointTime(cp.name, matchedRecord._id!, e)}
                                                        disabled={isClearing}
                                                        title={language === 'th' ? 'ลบเวลาและ sync จาก RaceTiger' : 'Clear time & re-sync from RaceTiger'}
                                                        className="flex shrink-0 items-center justify-center rounded-md border-none px-2 py-1.5 text-xs font-bold text-white transition-opacity duration-150"
                                                        style={{ background: '#dc2626', opacity: isClearing ? 0.5 : 1, cursor: isClearing ? 'not-allowed' : 'pointer', minWidth: 28 }}
                                                    >
                                                        {isClearing ? '...' : '🗑'}
                                                    </button>
                                                )}
                                            </div>
                                        );
                                    })}
                                    {/* Save checkpoint times button */}
                                    {Object.keys(editTimingChanges).length > 0 && (
                                        <button
                                            onClick={async () => {
                                                setEditTimingSaveMsg(null);
                                                let savedCount = 0;
                                                for (const [cpName, isoVal] of Object.entries(editTimingChanges)) {
                                                    if (!isoVal.trim()) continue;
                                                    // Convert ISO to full ISO date string
                                                    const isoDate = new Date(isoVal).toISOString();
                                                    const matchedRecord = editTimingRecords.find(r =>
                                                        r.checkpoint.toUpperCase() === cpName.toUpperCase()
                                                    );
                                                    try {
                                                        if (matchedRecord?._id) {
                                                            await fetch(`/api/timing/${matchedRecord._id}`, {
                                                                method: 'PUT',
                                                                headers: { 'Content-Type': 'application/json' },
                                                                body: JSON.stringify({ scanTime: isoDate }),
                                                            });
                                                            savedCount++;
                                                        } else if (editingRunner?.eventId) {
                                                            await fetch('/api/timing/scan', {
                                                                method: 'POST',
                                                                headers: { 'Content-Type': 'application/json' },
                                                                body: JSON.stringify({
                                                                    eventId: editingRunner.eventId,
                                                                    bib: editingRunner.bib,
                                                                    checkpoint: cpName,
                                                                    scanTime: isoDate,
                                                                    note: 'Admin manual entry',
                                                                    isManual: true,
                                                                }),
                                                            });
                                                            savedCount++;
                                                        }
                                                    } catch { /* ignore individual save errors */ }
                                                }
                                                setEditTimingChanges({});
                                                setEditTimingSaveMsg(
                                                    language === 'th'
                                                        ? `บันทึกเวลา ${savedCount} จุด เรียบร้อย`
                                                        : `Saved ${savedCount} checkpoint time(s)`
                                                );
                                                // Saving a START/FINISH time makes the backend recompute
                                                // net/gun time, so pull the runner back in — otherwise the
                                                // boxes above keep showing the pre-edit (wrong) times.
                                                // A runner still out on course carries no gun/net time on
                                                // their own document (those land at the finish); the times
                                                // on screen come off the timing records instead, so take the
                                                // refetched ones only once they are real — otherwise adding a
                                                // mid-race checkpoint would blank both boxes.
                                                if (editingRunner?._id) {
                                                    try {
                                                        const rRes = await fetch(`/api/runners/${editingRunner._id}`, { cache: 'no-store' });
                                                        if (rRes.ok) {
                                                            const fresh = await rRes.json();
                                                            if (fresh?._id) {
                                                                const hasGun = Number(fresh.gunTime) > 0;
                                                                const hasNet = Number(fresh.netTime) > 0;
                                                                const gunTime = hasGun ? fresh.gunTime : editingRunner.gunTime;
                                                                const netTime = hasNet ? fresh.netTime : editingRunner.netTime;
                                                                const gunTimeStr = hasGun ? fresh.gunTimeStr : editingRunner.gunTimeStr;
                                                                const netTimeStr = hasNet ? fresh.netTimeStr : editingRunner.netTimeStr;
                                                                setEditingRunner(prev => (prev ? { ...prev, ...fresh, gunTime, netTime, gunTimeStr, netTimeStr } : prev));
                                                                // The table row would otherwise wait for the cached feed to catch up.
                                                                const rowPatch: Partial<Runner> = {
                                                                    status: fresh.status,
                                                                    statusCheckpoint: fresh.statusCheckpoint,
                                                                    statusNote: fresh.statusNote,
                                                                    ...(hasGun ? { gunTime, gunTimeStr } : {}),
                                                                    ...(hasNet ? { netTime, netTimeStr } : {}),
                                                                };
                                                                rememberRunnerEdit(fresh._id, rowPatch);
                                                                setRunners(list => list.map(r => (r._id === fresh._id ? deriveEffectiveStatus({ ...r, ...rowPatch }) : r)));
                                                                setEditGunTime(msToHHMMSS(gunTime) || gunTimeStr || '');
                                                                setEditChipTime(msToHHMMSS(netTime) || netTimeStr || '');
                                                            }
                                                        }
                                                    } catch { /* ignore */ }
                                                }
                                                // Re-fetch timing records
                                                if (editingRunner?.eventId) {
                                                    try {
                                                        const trRes = await fetch(`/api/timing/runner/${editingRunner.eventId}/${editingRunner._id}`, { cache: 'no-store' });
                                                        if (trRes.ok) {
                                                            const trData = await trRes.json();
                                                            const records = (Array.isArray(trData) ? trData : trData?.data || []).map((r: any) => ({
                                                                _id: r._id,
                                                                checkpoint: r.checkpoint || '',
                                                                scanTime: r.scanTime || '',
                                                                order: r.order,
                                                                isManualTime: r.isManualTime === true,
                                                            }));
                                                            setEditTimingRecords(records);
                                                        }
                                                    } catch { /* ignore */ }
                                                }
                                                setTimeout(() => setEditTimingSaveMsg(null), 3000);
                                            }}
                                            className="col-span-2 mt-1 justify-self-end rounded-md border-none bg-violet-500 px-4 py-1.5 text-xs font-bold text-white"
                                        >
                                            {language === 'th' ? 'บันทึกเวลา Checkpoint' : 'Save Checkpoint Times'}
                                        </button>
                                    )}
                                    {editTimingSaveMsg && (
                                        <span className="col-span-2 justify-self-end text-[11px] font-semibold text-green-500">
                                            ✓ {editTimingSaveMsg}
                                        </span>
                                    )}
                                </div>
                            )}
                        </div>

                        {editSaveError && (
                            <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-700">
                                {editSaveError}
                            </div>
                        )}

                        <div className="flex justify-end gap-2">
                            <button
                                onClick={() => setEditingRunner(null)}
                                className="rounded-md border bg-transparent px-5 py-2 text-[13px] font-semibold"
                                style={{ borderColor: themeStyles.border, color: themeStyles.text }}
                            >
                                {language === 'th' ? 'ยกเลิก' : 'Cancel'}
                            </button>
                            <button
                                onClick={handleStatusUpdate}
                                disabled={editSaving}
                                className="rounded-md border-none bg-blue-600 px-6 py-2 text-[13px] font-bold text-white"
                                style={{ cursor: editSaving ? 'not-allowed' : 'pointer', opacity: editSaving ? 0.6 : 1 }}
                            >
                                {editSaving ? '...' : (language === 'th' ? 'บันทึก' : 'Save')}
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {/* ===== MANUAL STATUS BULK MODAL ===== */}
            {showManualStatusModal && (
                <div
                    onClick={() => setShowManualStatusModal(false)}
                    className="fixed inset-0 z-[1100] flex items-end justify-center bg-black/60 sm:items-center sm:p-3"
                >
                    <div
                        onClick={e => e.stopPropagation()}
                        className="flex h-[100dvh] w-full flex-col rounded-t-2xl shadow-[0_-8px_40px_rgba(0,0,0,0.3)] sm:h-full sm:max-w-5xl sm:rounded-xl"
                        style={{ background: isDark ? '#1e293b' : '#fff' }}
                    >
                        {/* Modal Header */}
                        <div className="flex shrink-0 items-center justify-between border-b px-5 py-3.5" style={{ borderColor: themeStyles.border }}>
                            <div>
                                <h2 className="m-0 text-sm font-bold" style={{ color: themeStyles.text }}>
                                    {language === 'th' ? 'แก้ไขสถานะนักวิ่งหลายคน' : 'Manual Status — Bulk Edit'}
                                </h2>
                                <p className="m-0 mt-0.5 text-[11px]" style={{ color: themeStyles.textSecondary }}>
                                    {language === 'th' ? `ระยะ: ${filterCategory || 'ทั้งหมด'} · ${manualModalRunners.length} คน` : `Distance: ${filterCategory || 'All'} · ${manualModalRunners.length} runners`}
                                </p>
                            </div>
                            <button
                                onClick={() => setShowManualStatusModal(false)}
                                className="flex h-7 w-7 items-center justify-center rounded-full border-none text-lg font-bold"
                                style={{ background: isDark ? '#334155' : '#f1f5f9', color: themeStyles.textMuted }}
                            >
                                ×
                            </button>
                        </div>

                        {/* Controls */}
                        <div className="shrink-0 border-b px-5 py-3 space-y-2.5" style={{ borderColor: themeStyles.border }}>
                            {/* Search + Sort */}
                            <div className="flex gap-2">
                                <input
                                    type="text"
                                    value={manualSearch}
                                    onChange={e => setManualSearch(e.target.value)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            commitManualSearchSelection();
                                        }
                                    }}
                                    placeholder={language === 'th' ? 'พิมพ์เลข BIB แล้วกด Enter เพื่อเลือก (ใส่หลายเลขคั่นด้วยเว้นวรรคได้)' : 'Type BIB and press Enter to select (space-separated for many)'}
                                    className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-[13px] outline-none"
                                    style={{ borderColor: themeStyles.border, background: isDark ? '#0f172a' : '#f8fafc', color: themeStyles.text }}
                                />
                                <select
                                    value={manualSort}
                                    onChange={e => setManualSort(e.target.value as 'rank' | 'name' | 'bib')}
                                    className="shrink-0 rounded-lg border px-2 py-2 text-[12px] outline-none"
                                    style={{ borderColor: themeStyles.border, background: isDark ? '#0f172a' : '#f8fafc', color: themeStyles.text }}
                                >
                                    <option value="rank">{language === 'th' ? 'เรียง: อันดับ' : 'Sort: Rank'}</option>
                                    <option value="bib">{language === 'th' ? 'เรียง: BIB' : 'Sort: BIB'}</option>
                                    <option value="name">{language === 'th' ? 'เรียง: ชื่อ' : 'Sort: Name'}</option>
                                </select>
                            </div>

                            {/* Status selector + Select All/Deselect All */}
                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className="shrink-0 text-[10px] font-bold uppercase" style={{ color: themeStyles.textSecondary }}>
                                    {language === 'th' ? 'สถานะ:' : 'Status:'}
                                </span>
                                {[
                                    { value: 'dnf', label: 'DNF', color: '#dc2626' },
                                    { value: 'dns', label: 'DNS', color: '#dc2626' },
                                    { value: 'dq', label: 'DQ', color: '#7c2d12' },
                                    { value: 'in_progress', label: 'Racing', color: '#f97316' },
                                    { value: 'not_started', label: 'Not Started', color: '#94a3b8' },
                                    { value: 'finished', label: 'Finish', color: '#22c55e' },
                                ].map(opt => (
                                    <button
                                        key={opt.value}
                                        onClick={() => setManualStatus(opt.value)}
                                        className="cursor-pointer rounded-md px-3 py-1 text-[11px] font-bold transition-all duration-150"
                                        style={{
                                            border: manualStatus === opt.value ? `2px solid ${opt.color}` : '2px solid transparent',
                                            background: manualStatus === opt.value ? opt.color : (isDark ? '#334155' : '#f1f5f9'),
                                            color: manualStatus === opt.value ? '#fff' : themeStyles.text,
                                        }}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                                <div className="ml-auto flex items-center gap-1.5">
                                    <button
                                        onClick={() => setManualSelectedIds(prev => {
                                            // Union, not replace — adds the rows currently shown
                                            // without discarding picks made under an earlier search.
                                            const next = new Set(prev);
                                            manualModalRunners.forEach(r => next.add(r._id));
                                            return next;
                                        })}
                                        className="rounded-md border-none px-3 py-1 text-[11px] font-bold"
                                        style={{ background: isDark ? '#334155' : '#e2e8f0', color: themeStyles.text }}
                                    >
                                        {language === 'th' ? `เลือกที่แสดง (${manualModalRunners.length})` : `Add shown (${manualModalRunners.length})`}
                                    </button>
                                    <button
                                        onClick={() => { setManualSelectedIds(new Set()); setManualShowSelectedOnly(false); }}
                                        className="rounded-md border-none px-3 py-1 text-[11px] font-bold"
                                        style={{ background: isDark ? '#334155' : '#e2e8f0', color: themeStyles.text }}
                                    >
                                        {language === 'th' ? 'ล้างที่เลือก' : 'Clear'}
                                    </button>
                                </div>
                            </div>

                            {/* Selected BIB chips — every pick stays visible even when the
                                search box filters its row out of the table below. */}
                            {manualSelectedRunners.length > 0 && (
                                <div
                                    className="rounded-lg border px-2.5 py-2"
                                    style={{
                                        borderColor: '#f97316',
                                        background: isDark ? 'rgba(249,115,22,0.08)' : 'rgba(249,115,22,0.05)',
                                    }}
                                >
                                    <div className="mb-1.5 flex items-center gap-2">
                                        <span className="text-[11px] font-bold" style={{ color: '#f97316' }}>
                                            {language === 'th'
                                                ? `เลือกแล้ว ${manualSelectedRunners.length} คน → ${manualStatus.toUpperCase()}`
                                                : `${manualSelectedRunners.length} selected → ${manualStatus.toUpperCase()}`}
                                        </span>
                                        <button
                                            onClick={() => setManualShowSelectedOnly(v => !v)}
                                            className="ml-auto shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold"
                                            style={{
                                                border: `1px solid ${manualShowSelectedOnly ? '#f97316' : themeStyles.border}`,
                                                background: manualShowSelectedOnly ? '#f97316' : 'transparent',
                                                color: manualShowSelectedOnly ? '#fff' : themeStyles.textSecondary,
                                            }}
                                        >
                                            {language === 'th'
                                                ? (manualShowSelectedOnly ? 'แสดงทั้งหมด' : 'ดูเฉพาะที่เลือก')
                                                : (manualShowSelectedOnly ? 'Show all' : 'Selected only')}
                                        </button>
                                    </div>
                                    <div className="flex max-h-[84px] flex-wrap gap-1 overflow-y-auto">
                                        {manualSelectedRunners.map(r => (
                                            <span
                                                key={r._id}
                                                className="inline-flex shrink-0 items-center gap-1 rounded-full py-0.5 pl-2 pr-1 text-[11px] font-bold"
                                                style={{ background: '#f97316', color: '#fff' }}
                                                title={`${r.bib} · ${r.firstName} ${r.lastName}`}
                                            >
                                                <span className="font-mono">{r.bib}</span>
                                                <button
                                                    onClick={() => toggleManualSelected(r._id)}
                                                    className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border-none text-[11px] leading-none"
                                                    style={{ background: 'rgba(0,0,0,0.22)', color: '#fff' }}
                                                    aria-label={language === 'th' ? `เอา ${r.bib} ออก` : `Remove ${r.bib}`}
                                                >
                                                    ×
                                                </button>
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Runner List */}
                        {/* ── Table header (sticky) ── */}
                        <div
                            className="flex shrink-0 items-center gap-2 border-b px-4 py-1.5 text-[10px] font-bold uppercase tracking-[0.05em]"
                            style={{ borderColor: themeStyles.border, background: isDark ? '#0f172a' : '#f8fafc', color: themeStyles.textSecondary, position: 'sticky', top: 0, zIndex: 2 }}
                        >
                            {/* Checkbox placeholder */}
                            <div style={{ width: 18, flexShrink: 0 }} />
                            {/* Rank */}
                            {!isMobile && <div className="w-8 shrink-0 text-center">{language === 'th' ? 'อันดับ' : 'Rank'}</div>}
                            {/* BIB */}
                            <div className="w-10 shrink-0">{language === 'th' ? 'บิบ' : 'BIB'}</div>
                            {/* Runner name */}
                            <div className="min-w-0 flex-1 overflow-hidden">{language === 'th' ? 'นักวิ่ง' : 'Runner'}</div>
                            {/* Desktop-only columns */}
                            {!isMobile && <div className="w-20 shrink-0 text-right">{language === 'th' ? 'เวลาปืน' : 'Gun'}</div>}
                            {!isMobile && <div className="w-20 shrink-0 text-right">{language === 'th' ? 'เวลาชิป' : 'Net'}</div>}
                            {!isMobile && <div className="w-24 shrink-0">{language === 'th' ? 'ความคืบหน้า' : 'Progress'}</div>}
                            {/* Status */}
                            <div className="shrink-0 w-24 text-center">{language === 'th' ? 'สถานะ' : 'Status'}</div>
                        </div>

                        <div className="flex-1 overflow-y-auto">
                            {manualModalRunners.length === 0 ? (
                                <div className="flex h-40 items-center justify-center text-center text-sm" style={{ color: themeStyles.textSecondary }}>
                                    {manualShowSelectedOnly && manualSearch.trim()
                                        ? (language === 'th' ? 'ไม่มีคนที่เลือกไว้ตรงกับคำค้นนี้' : 'No selected runners match this search')
                                        : (language === 'th' ? 'ไม่พบนักวิ่ง' : 'No runners found')}
                                </div>
                            ) : (
                                <div>
                                    {manualModalRunners.map(runner => {
                                        const isChecked = manualSelectedIds.has(runner._id);
                                        const statusColor: Record<string, string> = { finished: '#22c55e', in_progress: '#f97316', dnf: '#dc2626', dns: '#dc2626', dq: '#7c2d12', not_started: '#94a3b8' };
                                        const gunStr = formatDurationString(runner.gunTimeStr) || formatTime(runner.gunTime);
                                        const netStr = formatDurationString(runner.netTimeStr) || formatTime(runner.netTime);
                                        const cpName = runner.latestCheckpoint || runner.statusCheckpoint || '';

                                        // Progress calculation (same logic as main table)
                                        const checkpointMeta = getRunnerCheckpointMeta(runner);
                                        const { evLookup, checkpointKey, checkpointOrder, totalCheckpoints: totalCps, completedCpCount, isFinishLike: rawIsFinishLike } = checkpointMeta;
                                        // Stopped runners must never inherit a stale "FINISH" latestCheckpoint
                                        const isStoppedStatus = ['dns', 'dnf', 'dq', 'not_started'].includes(runner.status);
                                        const isFinishLike = rawIsFinishLike && !isStoppedStatus;
                                        let progressPct = 0;
                                        let progressDistKm = 0;
                                        let eventTotalKm = 0;
                                        let progressLabel = '';
                                        if (runner.status === 'finished' || isFinishLike) {
                                            progressPct = 100;
                                            if (totalCps > 0 && completedCpCount > 0) progressLabel = `${completedCpCount}/${totalCps} CP`;
                                        } else if (['dns', 'not_started'].includes(runner.status)) {
                                            // DNS = runner never started — always 0%, ignore any stale data
                                            progressPct = 0;
                                        } else {
                                            if ((runner.passedCount ?? 0) > 0 && totalCps > 0) {
                                                const ratio = Math.round((runner.passedCount! / totalCps) * 100);
                                                progressPct = runner.passedCount! >= totalCps ? 100 : Math.min(99, ratio);
                                                progressLabel = `${runner.passedCount}/${totalCps} CP`;
                                            }
                                            if (progressPct === 0 && evLookup && checkpointKey) {
                                                const cpDist = evLookup.checkpoints[checkpointKey] ?? 0;
                                                const total = parseDistanceValue(runner.category) || evLookup.totalDistance || 0;
                                                if (cpDist > 0 && total > 0) {
                                                    progressPct = Math.min(99, Math.round((cpDist / total) * 100));
                                                    progressDistKm = cpDist;
                                                    eventTotalKm = total;
                                                }
                                            }
                                            if (progressPct === 0 && totalCps > 0 && checkpointOrder > 0) {
                                                const cpOrder = Math.min(checkpointOrder, totalCps);
                                                progressPct = Math.min(99, Math.round((cpOrder / totalCps) * 100));
                                                progressLabel = `${cpOrder}/${totalCps} CP`;
                                            }
                                            if (progressPct === 0) {
                                                const elapsed = runner.gunTime || runner.elapsedTime || 0;
                                                const median = categoryMedianTime[runner.category] || 0;
                                                if (elapsed > 0 && median > 0) {
                                                    const maxPct = runner.status === 'dnf' ? 90 : runner.status === 'dns' ? 0 : 95;
                                                    progressPct = Math.min(maxPct, Math.round((elapsed / median) * 100));
                                                } else if (runner.isStarted || runner.status === 'in_progress') {
                                                    progressPct = 5;
                                                }
                                            }
                                        }
                                        const progressBarBg = progressPct >= 100
                                            ? '#22c55e'
                                            : progressPct > 75
                                                ? 'linear-gradient(90deg,#334155 0%,#ef4444 33%,#eab308 66%,#22c55e 100%)'
                                                : progressPct > 50
                                                    ? 'linear-gradient(90deg,#334155 0%,#ef4444 50%,#eab308 100%)'
                                                    : progressPct > 25
                                                        ? 'linear-gradient(90deg,#334155 0%,#ef4444 100%)'
                                                        : '#334155';
                                        const progressSubLabel = progressLabel
                                            ? progressLabel
                                            : progressDistKm > 0 && eventTotalKm > 0
                                                ? `${progressDistKm.toFixed(1)}/${eventTotalKm.toFixed(0)}km`
                                                : '';

                                        return (
                                            <div
                                                key={runner._id}
                                                onClick={() => toggleManualSelected(runner._id)}
                                                className="flex cursor-pointer items-center gap-2 border-b px-4 py-2 transition-colors"
                                                style={{
                                                    borderColor: themeStyles.border,
                                                    background: isChecked ? (isDark ? 'rgba(249,115,22,0.10)' : 'rgba(249,115,22,0.06)') : 'transparent',
                                                }}
                                                onMouseEnter={e => { if (!isChecked) (e.currentTarget as HTMLElement).style.background = isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.02)'; }}
                                                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = isChecked ? (isDark ? 'rgba(249,115,22,0.10)' : 'rgba(249,115,22,0.06)') : 'transparent'; }}
                                            >
                                                {/* Checkbox */}
                                                <div
                                                    className="shrink-0"
                                                    style={{
                                                        width: 18, height: 18,
                                                        border: isChecked ? '2px solid #f97316' : `2px solid ${themeStyles.border}`,
                                                        background: isChecked ? '#f97316' : 'transparent',
                                                        borderRadius: 4,
                                                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                    }}
                                                >
                                                    {isChecked && (
                                                        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                            <polyline points="2 6 5 9 10 3"/>
                                                        </svg>
                                                    )}
                                                </div>

                                                {/* Rank — desktop only */}
                                                {!isMobile && (
                                                    <div className="w-8 shrink-0 text-center font-mono text-[11px] font-bold" style={{ color: runner.overallRank ? themeStyles.text : themeStyles.textSecondary }}>
                                                        {runner.overallRank || '—'}
                                                    </div>
                                                )}

                                                {/* BIB */}
                                                <span className="w-10 shrink-0 font-mono text-[12px] font-bold" style={{ color: '#3b82f6' }}>
                                                    {runner.bib}
                                                </span>

                                                {/* Name */}
                                                <div className="min-w-0 flex-1 overflow-hidden">
                                                    <div className="truncate text-[12px] font-semibold" style={{ color: themeStyles.text }}>
                                                        {language === 'th' && runner.firstNameTh
                                                            ? `${runner.firstNameTh} ${runner.lastNameTh || ''}`.trim()
                                                            : `${runner.firstName} ${runner.lastName}`}
                                                        {language === 'th' && runner.firstNameTh ? (
                                                            <span className="ml-1 text-[10px] font-normal" style={{ color: themeStyles.textSecondary }}>
                                                                {runner.firstName} {runner.lastName}
                                                            </span>
                                                        ) : (runner.firstNameTh || runner.lastNameTh) && (
                                                            <span className="ml-1 text-[10px] font-normal" style={{ color: themeStyles.textSecondary }}>
                                                                {runner.firstNameTh} {runner.lastNameTh}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-[10px]" style={{ color: themeStyles.textSecondary }}>
                                                        {runner.category}{runner.gender ? ` · ${runner.gender}` : ''}{runner.ageGroup ? ` · ${runner.ageGroup}` : ''}
                                                        {/* Mobile: inline timing */}
                                                        {isMobile && gunStr && gunStr !== '-' && <span className="ml-1.5 font-mono" style={{ color: themeStyles.textSecondary }}>G:{gunStr}</span>}
                                                        {isMobile && netStr && netStr !== '-' && <span className="ml-1 font-mono text-green-500">N:{netStr}</span>}
                                                        {isMobile && cpName && <span className="ml-1">📍{cpName}</span>}
                                                    </div>
                                                </div>

                                                {/* Gun Time — desktop editable */}
                                                {!isMobile && (() => {
                                                    const orig = msToHHMMSS(runner.gunTime) || runner.gunTimeStr || '';
                                                    const draft = manualTimeEdits[runner._id]?.gun;
                                                    const val = draft !== undefined ? draft : orig;
                                                    const dirty = draft !== undefined && draft !== orig;
                                                    const invalid = !!val && parseTimeStrToMs(val) === null;
                                                    return (
                                                        <div className="w-20 shrink-0" onClick={e => e.stopPropagation()}>
                                                            <input
                                                                value={val}
                                                                onChange={e => setManualTimeEdits(prev => ({ ...prev, [runner._id]: { ...prev[runner._id], gun: e.target.value } }))}
                                                                placeholder="HH:MM:SS"
                                                                className="w-full rounded border px-1.5 py-0.5 text-right font-mono text-[11px] outline-none box-border"
                                                                style={{
                                                                    borderColor: invalid ? '#dc2626' : dirty ? '#f97316' : themeStyles.border,
                                                                    background: dirty ? (isDark ? 'rgba(249,115,22,0.08)' : 'rgba(249,115,22,0.05)') : (isDark ? '#0f172a' : '#fff'),
                                                                    color: themeStyles.text,
                                                                }}
                                                            />
                                                            <div className="text-[9px] uppercase tracking-wide" style={{ color: themeStyles.textSecondary }}>Gun</div>
                                                        </div>
                                                    );
                                                })()}

                                                {/* Net Time — desktop editable */}
                                                {!isMobile && (() => {
                                                    const orig = msToHHMMSS(runner.netTime) || runner.netTimeStr || '';
                                                    const draft = manualTimeEdits[runner._id]?.net;
                                                    const val = draft !== undefined ? draft : orig;
                                                    const dirty = draft !== undefined && draft !== orig;
                                                    const invalid = !!val && parseTimeStrToMs(val) === null;
                                                    return (
                                                        <div className="w-20 shrink-0" onClick={e => e.stopPropagation()}>
                                                            <input
                                                                value={val}
                                                                onChange={e => setManualTimeEdits(prev => ({ ...prev, [runner._id]: { ...prev[runner._id], net: e.target.value } }))}
                                                                placeholder="HH:MM:SS"
                                                                className="w-full rounded border px-1.5 py-0.5 text-right font-mono text-[11px] outline-none box-border"
                                                                style={{
                                                                    borderColor: invalid ? '#dc2626' : dirty ? '#16a34a' : themeStyles.border,
                                                                    background: dirty ? (isDark ? 'rgba(22,163,74,0.08)' : 'rgba(22,163,74,0.05)') : (isDark ? '#0f172a' : '#fff'),
                                                                    color: dirty || (val && val !== '-') ? (dirty ? '#16a34a' : themeStyles.text) : themeStyles.textSecondary,
                                                                }}
                                                            />
                                                            <div className="text-[9px] uppercase tracking-wide" style={{ color: themeStyles.textSecondary }}>Net</div>
                                                        </div>
                                                    );
                                                })()}

                                                {/* Progress — desktop only */}
                                                {!isMobile && (
                                                    <div className="w-24 shrink-0">
                                                        <div className="mb-0.5 flex items-baseline justify-between gap-1">
                                                            <span className="text-[11px] font-bold" style={{ color: themeStyles.text }}>{progressPct}%</span>
                                                            {progressSubLabel && (
                                                                <span className="truncate text-[9px]" style={{ color: themeStyles.textSecondary }}>{progressSubLabel}</span>
                                                            )}
                                                        </div>
                                                        <div className="h-1.5 w-full overflow-hidden rounded-[3px]" style={{ background: isDark ? 'rgba(255,255,255,0.1)' : '#f1f5f9' }}>
                                                            <div style={{
                                                                height: '100%',
                                                                width: `${progressPct}%`,
                                                                borderRadius: 3,
                                                                background: progressBarBg,
                                                                transition: 'width 0.5s ease',
                                                            }} />
                                                        </div>
                                                    </div>
                                                )}

                                                {/* Status — rich cell like main table */}
                                                {(() => {
                                                    const isDnfSt = runner.status === 'dnf';
                                                    const cpMeta2 = getRunnerCheckpointMeta(runner);
                                                    const stCpName = cpMeta2.checkpointName || cpName;
                                                    const stStopped = ['dns', 'dnf', 'dq', 'not_started'].includes(runner.status);
                                                    const isFinish2 = cpMeta2.isFinishLike && !stStopped;
                                                    const showBadge = !['finished', 'in_progress', 'dnf'].includes(runner.status);
                                                    const displaySt = getDisplayStatus(runner);
                                                    const showFinishChip = !!stCpName && isFinish2;
                                                    const showInProgChip = !!stCpName && runner.status === 'in_progress' && !isFinish2;
                                                    const chipBg = showFinishChip ? '#dcfce7' : showInProgChip ? '#fef3c7' : isDnfSt ? '#dc2626' : 'transparent';
                                                    const chipColor = showFinishChip ? '#166534' : showInProgChip ? '#92400e' : isDnfSt ? '#fff' : themeStyles.text;
                                                    const chipLabel = isDnfSt ? 'DNF' : (!['dns','not_started'].includes(runner.status) ? stCpName : '');
                                                    const scanTimeStr = String(runner.lastPassTime || runner.scanTime || '').trim();
                                                    const scanLabel = scanTimeStr ? formatStatusScanTime(scanTimeStr, true) : '';
                                                    return (
                                                        <div className="w-24 shrink-0 flex flex-col items-center justify-center gap-0.5 text-center">
                                                            <div className="flex flex-wrap items-center justify-center gap-1">
                                                                {showBadge && (
                                                                    <span className="inline-block shrink-0 rounded-[3px] px-1.5 py-px text-[10px] font-bold leading-[1.3] text-white" style={{ background: getStatusBgColor(displaySt) }}>
                                                                        {getStatusLabel(displaySt)}
                                                                    </span>
                                                                )}
                                                                {chipLabel ? (
                                                                    <span className="inline-block shrink-0 overflow-visible rounded-full px-2 py-px text-[10px] font-bold leading-[1.3]" style={{ background: chipBg, color: chipColor }}>
                                                                        {chipLabel}
                                                                    </span>
                                                                ) : null}
                                                                {isAdmin && isStoppedRunner(runner) && hasReturnedHome(runner) && (
                                                                    <span className="shrink-0 text-[11px] leading-none" title={returnedHomeTitle(runner)}>🏠</span>
                                                                )}
                                                            </div>
                                                            {scanLabel && (
                                                                <div className="truncate text-[9px] font-semibold" style={{ color: isDnfSt ? '#dc2626' : themeStyles.textSecondary }}>
                                                                    {scanLabel}
                                                                </div>
                                                            )}
                                                            {/* Mobile: show on status row too */}
                                                            {isMobile && stCpName && !chipLabel && (
                                                                <div className="truncate text-[9px]" style={{ color: themeStyles.textSecondary }}>{stCpName}</div>
                                                            )}
                                                        </div>
                                                    );
                                                })()}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* Footer */}
                        <div className="shrink-0 border-t px-5 py-3" style={{ borderColor: themeStyles.border }}>
                            {manualSaveError && (
                                <div className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-semibold text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
                                    {manualSaveError}
                                </div>
                            )}
                            {manualSaveSuccess && (
                                <div className="mb-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-[12px] font-semibold text-green-700 dark:border-green-800 dark:bg-green-950 dark:text-green-300">
                                    ✓ {manualSaveSuccess}
                                </div>
                            )}
                            {(() => {
                                const timeEditCount = Object.values(manualTimeEdits).filter(e => {
                                    const gunOk = e.gun !== undefined;
                                    const netOk = e.net !== undefined;
                                    return gunOk || netOk;
                                }).length;
                                const canSave = manualSelectedIds.size > 0 || timeEditCount > 0;
                                const summaryParts: string[] = [];
                                if (manualSelectedIds.size > 0) {
                                    summaryParts.push(language === 'th'
                                        ? `เลือก ${manualSelectedIds.size} คน → ${manualStatus.toUpperCase()}`
                                        : `${manualSelectedIds.size} selected → ${manualStatus.toUpperCase()}`);
                                }
                                if (timeEditCount > 0) {
                                    summaryParts.push(language === 'th'
                                        ? `แก้เวลา ${timeEditCount} คน`
                                        : `${timeEditCount} time edits`);
                                }
                                return (
                            <div className="flex items-center justify-between gap-3">
                                <span className="text-[11px]" style={{ color: themeStyles.textSecondary }}>
                                    {summaryParts.length > 0
                                        ? summaryParts.join(' · ')
                                        : (language === 'th' ? 'ยังไม่ได้เลือกนักวิ่งหรือแก้เวลา' : 'No runners selected or time edits')}
                                </span>
                                <div className="flex gap-2">
                                    <button
                                        onClick={() => setShowManualStatusModal(false)}
                                        className="rounded-lg border bg-transparent px-4 py-2 text-[12px] font-semibold"
                                        style={{ borderColor: themeStyles.border, color: themeStyles.text }}
                                    >
                                        {language === 'th' ? 'ปิด' : 'Close'}
                                    </button>
                                    <button
                                        onClick={handleManualStatusSave}
                                        disabled={manualSaving || !canSave}
                                        className="rounded-lg border-none px-5 py-2 text-[12px] font-bold text-white transition-opacity"
                                        style={{
                                            background: !canSave ? '#94a3b8' : '#f97316',
                                            cursor: (manualSaving || !canSave) ? 'not-allowed' : 'pointer',
                                            opacity: (manualSaving || !canSave) ? 0.6 : 1,
                                        }}
                                    >
                                        {manualSaving ? '...' : (language === 'th' ? `บันทึก${manualSelectedIds.size > 0 ? ` (${manualSelectedIds.size})` : ''}` : `Save${manualSelectedIds.size > 0 ? ` (${manualSelectedIds.size})` : ''}`)}
                                    </button>
                                </div>
                            </div>
                                );
                            })()}
                        </div>
                    </div>
                </div>
            )}

            {/* ===== CHECKPOINT TIMING DATE/TIME PICKER POPUP ===== */}
            {cpTimingPickerOpen && (() => {
                // Find the ISO value for the checkpoint being edited
                const cpName = cpTimingPickerOpen;
                const matchedRecord = editTimingRecords.find(r =>
                    r.checkpoint.toUpperCase() === cpName.toUpperCase()
                );
                const currentIso = editTimingChanges[cpName] !== undefined
                    ? editTimingChanges[cpName]
                    : (matchedRecord?.scanTime ? (() => {
                        const d = new Date(matchedRecord.scanTime);
                        if (isNaN(d.getTime())) return '';
                        const pad2 = (n: number) => String(n).padStart(2, '0');
                        return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
                    })() : '');
                return (
                    <CutoffDateTimePicker
                        value={currentIso}
                        onChange={(isoValue) => {
                            if (isoValue) {
                                setEditTimingChanges(prev => ({ ...prev, [cpName]: isoValue }));
                            } else {
                                // Clear was pressed
                                setEditTimingChanges(prev => {
                                    const next = { ...prev };
                                    delete next[cpName];
                                    return next;
                                });
                            }
                        }}
                        onClose={() => setCpTimingPickerOpen(null)}
                    />
                );
            })()}
        </div>
    );
}
