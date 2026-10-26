'use client';

import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useLanguage } from '@/lib/language-context';
import { authHeaders } from '@/lib/authHeaders';
import { buildCanonicalAgeGroups, canonicalizeAgeGroup } from '@/lib/age-groups';
import AdminLayout from '../AdminLayout';
import '../admin.css';

interface RaceCategory { name: string; distance?: string; }
interface Campaign { _id: string; name: string; categories?: RaceCategory[]; raceFinished?: boolean; }

interface PasstimeRunner {
    _id: string;
    bib: string;
    firstName: string;
    lastName: string;
    firstNameTh?: string;
    lastNameTh?: string;
    gender: string;
    category: string;
    ageGroup?: string;
    nationality?: string;
    status: string;
    netTime?: number;
    gunTime?: number;
    overallRank?: number;
    genderRank?: number;
    ageGroupRank?: number;
    categoryRank?: number;
    latestCheckpoint?: string;
    passedCount?: number;
    scanTime?: string;
    netTimeStr?: string;
    gunTimeStr?: string;
    netPace?: string;
    gunPace?: string;
    statusCheckpoint?: string;
    statusNote?: string;
    eventId?: string;
    elapsedTime?: number;
    statusChangedAt?: string;
}

interface Checkpoint {
    _id: string;
    name: string;
    orderNum?: number;
    type?: string;
    distanceMappings?: string[];
}

interface EditCheckpoint {
    name: string;
    orderNum: number;
    type: string;
}

interface EditTimingRecord {
    _id?: string;
    checkpoint: string;
    scanTime: string;
    order?: number;
}

// Per-bib checkpoint scan times: bib → checkpoint → scanTime (ISO)
type CheckpointTimingMap = Record<string, Record<string, { scanTime: string; elapsedTime?: number; splitTime?: number; netTime?: number }>>;

function formatTime(ms?: number): string {
    if (!ms || ms <= 0) return '-';
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function parseTimeToMs(str: string): number | null {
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

function msToTimeInput(ms?: number): string {
    if (!ms || ms <= 0) return '';
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function formatClockTime(iso?: string): string {
    if (!iso) return '-';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '-';
    const hh = d.getHours().toString().padStart(2, '0');
    const mm = d.getMinutes().toString().padStart(2, '0');
    const ss = d.getSeconds().toString().padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
}

const STATUS_LABELS: Record<string, { th: string; en: string; color: string; icon: string }> = {
    not_started: { th: 'ยังไม่เริ่ม', en: 'Not Started', color: '#94a3b8', icon: '⏳' },
    in_progress: { th: 'กำลังวิ่ง', en: 'In Progress', color: '#f59e0b', icon: '🏃' },
    finished: { th: 'เข้าเส้นชัย', en: 'Finished', color: '#22c55e', icon: '🏆' },
    dnf: { th: 'ไม่จบ', en: 'DNF', color: '#ef4444', icon: '❌' },
    dns: { th: 'ไม่ออกวิ่ง', en: 'DNS', color: '#6b7280', icon: '🚫' },
    dq: { th: 'ตัดสิทธิ์', en: 'DQ', color: '#7c2d12', icon: '⛔' },
};

const AUTO_REFRESH_INTERVAL = 15_000;

function deriveEffectiveStatus(runner: PasstimeRunner): PasstimeRunner {
    if (['finished', 'dq', 'dnf', 'dns'].includes(runner.status)) return runner;

    const hasGunTime = (runner.gunTime && runner.gunTime > 0) || !!runner.gunTimeStr;
    const hasNetTime = (runner.netTime && runner.netTime > 0) || !!runner.netTimeStr;
    const hasCheckpoint = !!runner.latestCheckpoint && runner.latestCheckpoint.toLowerCase() !== 'start';
    const hasPassedCount = (runner.passedCount ?? 0) > 0;
    const hasElapsed = (runner.elapsedTime && runner.elapsedTime > 0);

    if (hasGunTime || hasNetTime || hasCheckpoint || hasPassedCount || hasElapsed) {
        return { ...runner, status: 'in_progress' };
    }

    return runner;
}

function toDatetimeLocalValue(iso?: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const pad2 = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function compareString(a?: string, b?: string): number {
    return (a || '').localeCompare(b || '', undefined, { numeric: true, sensitivity: 'base' });
}

function compareNumberNullable(a?: number, b?: number): number {
    const aValid = typeof a === 'number' && a > 0;
    const bValid = typeof b === 'number' && b > 0;
    if (aValid && bValid) return (a as number) - (b as number);
    if (aValid) return -1;
    if (bValid) return 1;
    return 0;
}

function formatResultTime(ms?: number, raw?: string): string {
    const formatted = formatTime(ms);
    if (formatted !== '-') return formatted;
    return raw && raw.trim() ? raw : '-';
}

export default function ResultsPage() {
    const { language } = useLanguage();
    const [campaign, setCampaign] = useState<Campaign | null>(null);
    const [loading, setLoading] = useState(true);
    const [selectedCategory, setSelectedCategory] = useState('all');
    const [genderFilter, setGenderFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState('all');
    // ageGroupFilter encodes "<gender>:<range>", e.g. "M:40-49" / "F:>=60"
    const [ageGroupFilter, setAgeGroupFilter] = useState('all');
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [runners, setRunners] = useState<PasstimeRunner[]>([]);
    const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
    const [cpTimingMap, setCpTimingMap] = useState<CheckpointTimingMap>({});
    const [runnersLoading, setRunnersLoading] = useState(false);
    const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
    const [autoRefresh, setAutoRefresh] = useState(true);
    const refreshTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const [editingRunner, setEditingRunner] = useState<PasstimeRunner | null>(null);
    const [editStatus, setEditStatus] = useState('');
    const [editCheckpoint, setEditCheckpoint] = useState('');
    const [editNote, setEditNote] = useState('');
    const [editSaveError, setEditSaveError] = useState<string | null>(null);
    const [editSaving, setEditSaving] = useState(false);
    const [editTimingChanges, setEditTimingChanges] = useState<Record<string, string>>({});
    const [editTimingLoading, setEditTimingLoading] = useState(false);
    const [editTimingSaving, setEditTimingSaving] = useState(false);
    const [editTimingSaveMsg, setEditTimingSaveMsg] = useState<string | null>(null);
    const [editCheckpoints, setEditCheckpoints] = useState<EditCheckpoint[]>([]);
    const [editTimingRecords, setEditTimingRecords] = useState<EditTimingRecord[]>([]);

    // Gun/Chip time edit state (in the single-runner edit modal)
    const [editGunTime, setEditGunTime] = useState('');
    const [editChipTime, setEditChipTime] = useState('');

    const [sortBy, setSortBy] = useState('default');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');

    // ── Column drag-and-drop reorder state ──
    const [columnOrder, setColumnOrder] = useState<string[]>([]);
    const [dragColKey, setDragColKey] = useState<string | null>(null);
    const [dragOverColKey, setDragOverColKey] = useState<string | null>(null);
    const [dragDirection, setDragDirection] = useState<'left' | 'right' | null>(null);
    const dragStartXRef = useRef(0);

    // ── Bulk selection state ──
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [bulkMode, setBulkMode] = useState<'none' | 'guntime' | 'status'>('none');
    const [bulkGunTime, setBulkGunTime] = useState('');
    const [bulkStatus, setBulkStatus] = useState('dns');
    const [bulkSaving, setBulkSaving] = useState(false);
    const [bulkMsg, setBulkMsg] = useState<string | null>(null);

    const isRaceFinished = campaign?.raceFinished ?? false;
    const runnersApiUrl = isRaceFinished
        ? `/api/runners?id=${campaign?._id}`
        : `/api/runners/passtime?id=${campaign?._id}`;

    // ── Load featured campaign ──
    useEffect(() => {
        (async () => {
            try {
                const res = await fetch('/api/campaigns/featured', { cache: 'no-store', headers: authHeaders() });
                if (!res.ok) throw new Error('No featured');
                const data = await res.json();
                if (data?._id) setCampaign(data);
            } catch { setCampaign(null); }
            finally { setLoading(false); }
        })();
    }, []);

    // ── Load checkpoints when campaign is set ──
    useEffect(() => {
        if (!campaign?._id) return;
        (async () => {
            try {
                const res = await fetch(`/api/checkpoints/campaign/${campaign._id}`, { cache: 'no-store' });
                if (!res.ok) return;
                const data: Checkpoint[] = await res.json();
                // Order: START → CP1, CP2, … (numeric suffix ascending) → FINISH.
                // The persisted orderNum sometimes places FINISH right after START
                // because it was created first; force a logical race order here so
                // the columns read left-to-right the way the runners pass them.
                const cpRank = (cp: Checkpoint): [number, number, number] => {
                    const name = (cp.name || '').trim();
                    const up = name.toUpperCase();
                    if (up === 'START') return [0, 0, cp.orderNum ?? 0];
                    if (up === 'FINISH' || cp.type === 'finish') return [2, 0, cp.orderNum ?? 0];
                    const numMatch = name.match(/(\d+)/);
                    const cpNum = numMatch ? parseInt(numMatch[1], 10) : Number.MAX_SAFE_INTEGER;
                    return [1, cpNum, cp.orderNum ?? 0];
                };
                const sorted = [...data].sort((a, b) => {
                    const ra = cpRank(a);
                    const rb = cpRank(b);
                    if (ra[0] !== rb[0]) return ra[0] - rb[0];
                    if (ra[1] !== rb[1]) return ra[1] - rb[1];
                    return ra[2] - rb[2];
                });
                setCheckpoints(sorted);
            } catch { setCheckpoints([]); }
        })();
    }, [campaign?._id]);

    // ── Fetch all runners via passtime API + timing per checkpoint ──
    const fetchAllData = useCallback(async (silent = false) => {
        if (!campaign?._id) return;
        if (!silent) setRunnersLoading(true);
        try {
            const runnersRes = await fetch(runnersApiUrl, { cache: 'no-store' });
            let runnersPayload: any = {};
            try { runnersPayload = await runnersRes.json(); } catch { runnersPayload = {}; }
            let runnerList: PasstimeRunner[] = [];
            if (Array.isArray(runnersPayload)) {
                runnerList = runnersPayload;
            } else if (Array.isArray(runnersPayload?.data?.data)) {
                runnerList = runnersPayload.data.data;
            } else if (Array.isArray(runnersPayload?.data)) {
                runnerList = runnersPayload.data;
            }
            setRunners((Array.isArray(runnerList) ? runnerList : []).map(deriveEffectiveStatus));

            if (checkpoints.length > 0) {
                const cpResults = await Promise.all(
                    checkpoints.map(async (cp) => {
                        try {
                            const res = await fetch(`/api/timing/checkpoint-by-campaign/${campaign._id}?cp=${encodeURIComponent(cp.name)}`, { cache: 'no-store' });
                            const records: Array<{ bib: string; scanTime?: string; elapsedTime?: number; splitTime?: number; netTime?: number }> = await res.json();
                            return { cpName: cp.name, records };
                        } catch {
                            return { cpName: cp.name, records: [] };
                        }
                    })
                );
                const newMap: CheckpointTimingMap = {};
                for (const { cpName, records } of cpResults) {
                    for (const rec of records) {
                        if (!rec.bib) continue;
                        if (!newMap[rec.bib]) newMap[rec.bib] = {};
                        newMap[rec.bib][cpName] = {
                            scanTime: rec.scanTime || '',
                            elapsedTime: rec.elapsedTime,
                            splitTime: rec.splitTime,
                            netTime: rec.netTime,
                        };
                    }
                }
                setCpTimingMap(newMap);
            }

            setLastRefresh(new Date());
        } catch (err) {
            console.error('Failed to fetch results data:', err);
        } finally {
            if (!silent) setRunnersLoading(false);
        }
    }, [campaign?._id, checkpoints, runnersApiUrl]);

    // ── Initial load + refresh when deps change ──
    useEffect(() => {
        if (campaign?._id && checkpoints.length >= 0) fetchAllData(false);
    }, [fetchAllData]);

    // ── Auto-refresh ──
    useEffect(() => {
        if (refreshTimerRef.current) clearInterval(refreshTimerRef.current);
        if (autoRefresh && campaign?._id) {
            refreshTimerRef.current = setInterval(() => fetchAllData(true), isRaceFinished ? AUTO_REFRESH_INTERVAL : 10_000);
        }
        return () => { if (refreshTimerRef.current) clearInterval(refreshTimerRef.current); };
    }, [autoRefresh, fetchAllData, campaign?._id, isRaceFinished]);

    useEffect(() => {
        if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
        searchTimerRef.current = setTimeout(() => setDebouncedSearch(search), 250);
        return () => { if (searchTimerRef.current) clearTimeout(searchTimerRef.current); };
    }, [search]);

    // ── Age-group brackets actually in use ──
    // Built from the runners themselves with the same canonicalizer every other
    // surface uses (/event, /Result-Winners, /admin/age-group-ranking, export),
    // so the options here are exactly the brackets those boards rank by —
    // including one-off RaceTiger spellings ("50-54", "M 40-49") folded into the
    // real bracket. Scoped to the selected distance because each distance can
    // bracket differently.
    const ageRanges = useMemo(() => {
        const safeRunners = Array.isArray(runners) ? runners : [];
        const scoped = selectedCategory === 'all'
            ? safeRunners
            : safeRunners.filter(r => r.category === selectedCategory);
        return buildCanonicalAgeGroups(scoped.map(r => r.ageGroup));
    }, [runners, selectedCategory]);

    // Switching distance can retire the selected bracket — fall back to "all"
    // rather than silently showing an empty table.
    useEffect(() => {
        if (ageGroupFilter === 'all') return;
        const range = ageGroupFilter.slice(ageGroupFilter.indexOf(':') + 1);
        if (!ageRanges.buckets.some(b => b.label === range)) setAgeGroupFilter('all');
    }, [ageRanges, ageGroupFilter]);

    // ── Filter + sort runners ──
    const filteredRunners = useMemo(() => {
        const safeRunners = Array.isArray(runners) ? runners : [];
        let list = [...safeRunners];

        // Category filter
        if (selectedCategory !== 'all') {
            list = list.filter(r => r.category === selectedCategory);
        }
        // Gender filter
        if (genderFilter !== 'all') {
            list = list.filter(r => (r.gender || '').toUpperCase() === genderFilter.toUpperCase());
        }
        // Status filter
        if (statusFilter !== 'all') {
            list = list.filter(r => r.status === statusFilter);
        }
        // Age group filter (encodes "<gender>:<bracket label>")
        if (ageGroupFilter !== 'all') {
            const sep = ageGroupFilter.indexOf(':');
            const agGender = ageGroupFilter.slice(0, sep);
            const agRange = ageGroupFilter.slice(sep + 1);
            list = list.filter(r => {
                if ((r.gender || '').toUpperCase() !== agGender.toUpperCase()) return false;
                return canonicalizeAgeGroup(r.ageGroup, ageRanges.canonicalLabelOf) === agRange;
            });
        }
        // Search filter
        if (debouncedSearch) {
            const q = debouncedSearch.toLowerCase().trim();
            list = list.filter(r =>
                (r.bib || '').toLowerCase().includes(q) ||
                `${r.firstName} ${r.lastName}`.toLowerCase().includes(q) ||
                `${r.firstNameTh || ''} ${r.lastNameTh || ''}`.toLowerCase().includes(q)
            );
        }

        if (sortBy === 'default') {
            // Default sort: by passtime order matching RaceTiger
            // 1. Finished runners sorted by netTime/gunTime (fastest first)
            // 2. In-progress runners sorted by checkpoint progress (most checkpoints passed first), then by elapsed time
            // 3. DNF/DNS/DQ at the end
            list.sort((a, b) => {
                const statusOrder: Record<string, number> = { finished: 0, in_progress: 1, dnf: 2, dns: 3, dq: 4, not_started: 5 };
                const aOrd = statusOrder[a.status] ?? 9;
                const bOrd = statusOrder[b.status] ?? 9;
                if (aOrd !== bOrd) return aOrd - bOrd;
                if (a.status === 'finished' && b.status === 'finished') {
                    // Sort by net time (chip time) ascending — fastest finisher first
                    const aNet = a.netTime || a.gunTime || 0;
                    const bNet = b.netTime || b.gunTime || 0;
                    if (aNet > 0 && bNet > 0 && aNet !== bNet) return aNet - bNet;
                    if (aNet > 0 && bNet <= 0) return -1;
                    if (aNet <= 0 && bNet > 0) return 1;
                    // If both have same time, use scanTime as tiebreaker (earlier finish = better)
                    const aScan = a.scanTime ? new Date(a.scanTime).getTime() : 0;
                    const bScan = b.scanTime ? new Date(b.scanTime).getTime() : 0;
                    if (aScan > 0 && bScan > 0 && aScan !== bScan) return aScan - bScan;
                }
                if (a.status === 'in_progress' && b.status === 'in_progress') {
                    const aPassed = a.passedCount ?? 0;
                    const bPassed = b.passedCount ?? 0;
                    if (aPassed !== bPassed) return bPassed - aPassed;
                    const liveTimeCompare = compareNumberNullable(a.netTime || a.gunTime || a.elapsedTime, b.netTime || b.gunTime || b.elapsedTime);
                    if (liveTimeCompare !== 0) return liveTimeCompare;
                }
                return compareString(a.bib, b.bib);
            });
        } else {
            list.sort((a, b) => {
                let result = 0;
                if (sortBy === 'bib') result = compareString(a.bib, b.bib);
                else if (sortBy === 'name') result = compareString(`${a.firstName} ${a.lastName}`, `${b.firstName} ${b.lastName}`);
                else if (sortBy === 'gender') result = compareString(a.gender, b.gender);
                else if (sortBy === 'category') result = compareString(a.category, b.category);
                else if (sortBy === 'status') {
                    const statusOrder: Record<string, number> = { finished: 0, in_progress: 1, dnf: 2, dns: 3, dq: 4, not_started: 5 };
                    result = (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9);
                } else if (sortBy === 'overallRank') result = compareNumberNullable(a.overallRank, b.overallRank);
                else if (sortBy === 'genderRank') result = compareNumberNullable(a.genderRank, b.genderRank);
                else if (sortBy === 'ageGroupRank') result = compareNumberNullable(a.ageGroupRank || a.categoryRank, b.ageGroupRank || b.categoryRank);
                else if (sortBy === 'gunTime') result = compareNumberNullable(a.gunTime, b.gunTime);
                else if (sortBy === 'chipTime' || sortBy === 'netTime') result = compareNumberNullable(a.netTime || a.gunTime, b.netTime || b.gunTime);
                else if (sortBy.startsWith('cp:')) {
                    const cpName = sortBy.slice(3);
                    const aTiming = cpTimingMap[a.bib]?.[cpName];
                    const bTiming = cpTimingMap[b.bib]?.[cpName];
                    const aValue = aTiming?.elapsedTime || (aTiming?.scanTime ? new Date(aTiming.scanTime).getTime() : undefined);
                    const bValue = bTiming?.elapsedTime || (bTiming?.scanTime ? new Date(bTiming.scanTime).getTime() : undefined);
                    result = compareNumberNullable(aValue, bValue);
                }
                if (result === 0) result = compareString(a.bib, b.bib);
                return sortDirection === 'asc' ? result : -result;
            });
        }

        return list;
    }, [runners, selectedCategory, genderFilter, statusFilter, ageGroupFilter, ageRanges, debouncedSearch, sortBy, sortDirection, cpTimingMap]);

    // ── Status counts from runner list (scoped to currently selected category) ──
    const categoryScopedRunners = useMemo(() => {
        const safe = Array.isArray(runners) ? runners : [];
        if (selectedCategory === 'all') return safe;
        return safe.filter(r => r.category === selectedCategory);
    }, [runners, selectedCategory]);
    const statusCounts = useMemo(() => {
        const counts: Record<string, number> = {};
        categoryScopedRunners.forEach(r => {
            // Once the race is over, a runner still sitting as "not_started" never showed
            // up — that's a DNS, not "yet to start". Fold it into the DNS tile so the
            // summary counts reflect reality instead of an in-progress-race snapshot.
            const key = (isRaceFinished && r.status === 'not_started') ? 'dns' : r.status;
            counts[key] = (counts[key] || 0) + 1;
        });
        return counts;
    }, [categoryScopedRunners, isRaceFinished]);
    const totalRunners = categoryScopedRunners.length;
    const getStatusCount = (st: string) => statusCounts[st] || 0;

    // ── Unique categories from runners ──
    const categories = useMemo(() => {
        const cats = new Set<string>();
        const safe = Array.isArray(runners) ? runners : [];
        safe.forEach(r => { if (r.category) cats.add(r.category); });
        return Array.from(cats).sort();
    }, [runners]);

    // ── Filter checkpoints by selected category's distanceMappings ──
    const filteredCheckpoints = useMemo(() => {
        if (selectedCategory === 'all') return checkpoints;
        return checkpoints.filter(cp => {
            // If no distanceMappings defined, show for all categories
            if (!cp.distanceMappings || cp.distanceMappings.length === 0) return true;
            return cp.distanceMappings.includes(selectedCategory);
        });
    }, [checkpoints, selectedCategory]);

    const setColumnSort = useCallback((column: string, direction: 'asc' | 'desc') => {
        setSortBy(column);
        setSortDirection(direction);
    }, []);

    const renderSortableHeader = useCallback((label: string, column: string, extraStyle: Record<string, unknown> = {}) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, ...extraStyle }}>
            <span>{label}</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                <button
                    type="button"
                    onClick={() => setColumnSort(column, 'asc')}
                    style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        cursor: 'pointer',
                        color: sortBy === column && sortDirection === 'asc' ? '#dc2626' : '#cbd5e1',
                        fontSize: 11,
                        lineHeight: 1,
                        fontWeight: 900,
                    }}
                    aria-label={`Sort ${label} ascending`}
                >
                    ▲
                </button>
                <button
                    type="button"
                    onClick={() => setColumnSort(column, 'desc')}
                    style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        cursor: 'pointer',
                        color: sortBy === column && sortDirection === 'desc' ? '#2563eb' : '#cbd5e1',
                        fontSize: 11,
                        lineHeight: 1,
                        fontWeight: 900,
                    }}
                    aria-label={`Sort ${label} descending`}
                >
                    ▼
                </button>
            </span>
        </div>
    ), [setColumnSort, sortBy, sortDirection]);

    const loadEditData = useCallback(async (runner: PasstimeRunner) => {
        setEditingRunner(runner);
        setEditStatus(runner.status);
        setEditCheckpoint(runner.statusCheckpoint || runner.latestCheckpoint || '');
        setEditNote(runner.statusNote || '');
        setEditSaveError(null);
        setEditTimingChanges({});
        setEditTimingSaveMsg(null);
        // Initialize gun/chip time from runner data
        setEditGunTime(msToTimeInput(runner.gunTime) || runner.gunTimeStr || '');
        setEditChipTime(msToTimeInput(runner.netTime) || runner.netTimeStr || '');

        if (!campaign?._id || !runner.eventId) {
            setEditCheckpoints([]);
            setEditTimingRecords([]);
            return;
        }

        setEditTimingLoading(true);
        try {
            const [cpRes, trRes] = await Promise.all([
                fetch(`/api/checkpoints/campaign/${campaign._id}`, { cache: 'no-store' }),
                fetch(`/api/timing/runner/${runner.eventId}/${runner._id}`, { cache: 'no-store' }),
            ]);

            if (cpRes.ok) {
                const cpData = await cpRes.json();
                const allCps: any[] = Array.isArray(cpData) ? cpData : cpData?.data || [];
                // Only show checkpoints that apply to this runner's own category/distance
                const scopedCps = runner.category
                    ? allCps.filter(cp => !cp.distanceMappings || cp.distanceMappings.length === 0 || cp.distanceMappings.includes(runner.category))
                    : allCps;
                const cps = scopedCps.map((cp: any) => ({
                    name: cp.name || '',
                    orderNum: cp.orderNum ?? 0,
                    type: cp.type || 'checkpoint',
                })).sort((a: EditCheckpoint, b: EditCheckpoint) => a.orderNum - b.orderNum);
                setEditCheckpoints(cps);
            } else {
                setEditCheckpoints([]);
            }

            if (trRes.ok) {
                const trData = await trRes.json();
                const records = (Array.isArray(trData) ? trData : trData?.data || []).map((r: any) => ({
                    _id: r._id,
                    checkpoint: r.checkpoint || '',
                    scanTime: r.scanTime || '',
                    order: r.order,
                }));
                setEditTimingRecords(records);
            } else {
                setEditTimingRecords([]);
            }
        } catch {
            setEditCheckpoints([]);
            setEditTimingRecords([]);
        } finally {
            setEditTimingLoading(false);
        }
    }, [campaign?._id]);

    const handleStatusUpdate = useCallback(async () => {
        if (!editingRunner) return;
        setEditSaving(true);
        setEditSaveError(null);
        try {
            // 1. Save status change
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
                const payload = await res.json().catch(() => ({}));
                throw new Error(payload?.message || payload?.error || (language === 'th' ? 'บันทึกข้อมูลไม่สำเร็จ' : 'Failed to save runner status'));
            }

            // 2. Save gun/chip time changes
            const gunMs = parseTimeToMs(editGunTime);
            const chipMs = parseTimeToMs(editChipTime);
            const originalGunMs = editingRunner.gunTime || 0;
            const originalChipMs = editingRunner.netTime || 0;
            const gunChanged = gunMs !== null && gunMs !== originalGunMs;
            const chipChanged = chipMs !== null && chipMs !== originalChipMs;
            const gunCleared = editGunTime.trim() === '' && originalGunMs > 0;
            const chipCleared = editChipTime.trim() === '' && originalChipMs > 0;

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

                await fetch(`/api/runners/${editingRunner._id}`, {
                    method: 'PUT',
                    headers: authHeaders(),
                    body: JSON.stringify(updateData),
                });

                // Also create/update START timing record if gunTime was set
                if (gunChanged && gunMs && gunMs > 0 && editingRunner.eventId) {
                    const startRecord = editTimingRecords.find(r => r.checkpoint.toUpperCase() === 'START');
                    // Calculate a scan time from event date + gun time offset
                    if (startRecord?._id) {
                        // Update existing START timing record with the new scanTime
                        // Note: We don't change scanTime here since gunTime is a duration, not a timestamp
                    } else {
                        // Create new START timing record using existing /api/timing/scan
                        // Only if there's no START record yet
                        try {
                            await fetch('/api/timing/scan', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    eventId: editingRunner.eventId,
                                    bib: editingRunner.bib,
                                    checkpoint: 'START',
                                    scanTime: new Date().toISOString(),
                                    note: 'Admin manual gun time entry',
                                }),
                            });
                        } catch { /* non-critical */ }
                    }
                }
            }
            setRunners(prev => prev.map(r => r._id === editingRunner._id
                ? { ...r, status: editStatus, statusCheckpoint: editCheckpoint, statusNote: editNote, statusChangedAt: new Date().toISOString() }
                : r));
            await fetchAllData(true);
            setEditingRunner(null);
        } catch (err: any) {
            setEditSaveError(err?.message || (language === 'th' ? 'บันทึกข้อมูลไม่สำเร็จ' : 'Failed to save runner status'));
        } finally {
            setEditSaving(false);
        }
    }, [editingRunner, editStatus, editCheckpoint, editNote, language, fetchAllData]);

    const handleTimingSave = useCallback(async () => {
        if (!editingRunner) return;
        setEditTimingSaving(true);
        setEditTimingSaveMsg(null);
        try {
            let savedCount = 0;
            for (const [cpName, localValue] of Object.entries(editTimingChanges)) {
                if (!localValue.trim()) continue;
                const isoDate = new Date(localValue).toISOString();
                const matchedRecord = editTimingRecords.find(r => r.checkpoint.toUpperCase() === cpName.toUpperCase());
                if (matchedRecord?._id) {
                    const res = await fetch(`/api/timing/${matchedRecord._id}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ scanTime: isoDate }),
                    });
                    if (res.ok) savedCount++;
                } else if (editingRunner.eventId) {
                    const res = await fetch('/api/timing/scan', {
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
                    if (res.ok) savedCount++;
                }
            }

            setEditTimingChanges({});
            setEditTimingSaveMsg(language === 'th' ? `บันทึกเวลา ${savedCount} จุด เรียบร้อย` : `Saved ${savedCount} checkpoint time(s)`);
            // Saving a START/FINISH time makes the backend recompute net/gun time, so reload the
            // runner itself — reusing the in-memory copy would redisplay the pre-edit times.
            let refreshed = editingRunner;
            try {
                const rRes = await fetch(`/api/runners/${editingRunner._id}`, { cache: 'no-store' });
                if (rRes.ok) {
                    const fresh = await rRes.json();
                    if (fresh?._id) refreshed = { ...editingRunner, ...fresh };
                }
            } catch { /* fall back to the in-memory runner */ }
            await loadEditData(refreshed);
            await fetchAllData(true);
            // Backend caches checkpoint-by-campaign for 5s — schedule a second
            // refresh just past the TTL so newly-saved scan times reliably show
            // up on the table even if the first refresh hit cached data.
            setTimeout(() => { fetchAllData(true); }, 5500);
            setTimeout(() => setEditTimingSaveMsg(null), 3000);
        } finally {
            setEditTimingSaving(false);
        }
    }, [editingRunner, editTimingChanges, editTimingRecords, language, loadEditData, fetchAllData]);

    // ── Bulk Actions ──
    const toggleSelectAll = useCallback(() => {
        if (selectedIds.size === filteredRunners.length) {
            setSelectedIds(new Set());
        } else {
            setSelectedIds(new Set(filteredRunners.map(r => r._id)));
        }
    }, [filteredRunners, selectedIds.size]);

    const toggleSelect = useCallback((id: string) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    }, []);

    const handleBulkSetGunTime = useCallback(async () => {
        if (!bulkGunTime || selectedIds.size === 0) return;
        setBulkSaving(true);
        setBulkMsg(null);
        try {
            const isoDate = new Date(bulkGunTime).toISOString();
            const selected = filteredRunners.filter(r => selectedIds.has(r._id));
            let savedCount = 0;

            // Create START timing records for each selected runner
            for (const runner of selected) {
                if (!runner.eventId) continue;
                try {
                    const res = await fetch('/api/timing/scan', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            eventId: runner.eventId,
                            bib: runner.bib,
                            checkpoint: 'START',
                            scanTime: isoDate,
                            note: 'Admin bulk gun time',
                        }),
                    });
                    if (res.ok) savedCount++;
                } catch { /* continue with next runner */ }
            }

            setBulkMsg(language === 'th' ? `ตั้ง Gun Time ${savedCount} คน เรียบร้อย` : `Set gun time for ${savedCount} runner(s)`);
            setBulkMode('none');
            setBulkGunTime('');
            setSelectedIds(new Set());
            await fetchAllData(true);
            setTimeout(() => setBulkMsg(null), 4000);
        } finally {
            setBulkSaving(false);
        }
    }, [bulkGunTime, selectedIds, filteredRunners, language, fetchAllData]);

    // ── CSV download (respects all active filters) ──
    const handleDownloadCsv = useCallback(() => {
        if (filteredRunners.length === 0) return;

        const eventName = campaign?.name || '';
        const statusLabelFor = (s: string) => {
            const st = STATUS_LABELS[s];
            return st ? (language === 'th' ? st.th : st.en) : (s || '-');
        };
        const csvTime = (ms?: number, raw?: string) => formatResultTime(ms, raw);

        // CSV columns: event/category/gender/age group + bib/name/status/ranks/times + every visible checkpoint
        const headers: string[] = [
            'Event', 'Category', 'Gender', 'AgeGroup',
            'BIB', 'Name', 'Status',
            '#Overall', '#Gender', '#AgeGroup',
            'GunTime', 'ChipTime',
            ...filteredCheckpoints.map(cp => `${cp.name} ScanTime`),
            ...filteredCheckpoints.map(cp => `${cp.name} Elapsed`),
        ];

        const escapeCell = (val: unknown): string => {
            const s = val === null || val === undefined ? '' : String(val);
            if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
            return s;
        };

        const rows: string[] = [headers.map(escapeCell).join(',')];
        for (const r of filteredRunners) {
            const bibTimings = cpTimingMap[r.bib] || {};
            const name = language === 'th' && r.firstNameTh
                ? `${r.firstNameTh} ${r.lastNameTh || ''}`.trim()
                : `${r.firstName || ''} ${r.lastName || ''}`.trim();
            const cells: (string | number)[] = [
                eventName,
                r.category || '',
                r.gender || '',
                r.ageGroup || '',
                r.bib || '',
                name,
                statusLabelFor(r.status),
                r.overallRank ?? '',
                r.genderRank ?? '',
                r.ageGroupRank ?? r.categoryRank ?? '',
                csvTime(r.gunTime, r.gunTimeStr),
                csvTime(r.netTime, r.netTimeStr),
                ...filteredCheckpoints.map(cp => {
                    const t = bibTimings[cp.name];
                    return t?.scanTime ? formatClockTime(t.scanTime) : '';
                }),
                ...filteredCheckpoints.map(cp => {
                    const t = bibTimings[cp.name];
                    return t?.elapsedTime && t.elapsedTime > 0 ? formatTime(t.elapsedTime) : '';
                }),
            ];
            rows.push(cells.map(escapeCell).join(','));
        }

        // BOM for Excel UTF-8 compatibility (Thai characters)
        const csvContent = '﻿' + rows.join('\r\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        const filenameSafe = (eventName || 'results').replace(/[^\w\-]+/g, '_');
        link.download = `${filenameSafe}-results-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }, [filteredRunners, filteredCheckpoints, cpTimingMap, campaign, language]);

    const handleBulkSetStatus = useCallback(async () => {
        if (selectedIds.size === 0) return;
        setBulkSaving(true);
        setBulkMsg(null);
        try {
            const updates = Array.from(selectedIds).map(id => ({
                id,
                status: bulkStatus,
                changedBy: 'admin',
            }));
            const res = await fetch('/api/runners/bulk-status', {
                method: 'PUT',
                headers: authHeaders(),
                body: JSON.stringify({ runners: updates }),
            });
            if (!res.ok) throw new Error('Failed');
            const result = await res.json();
            const count = result?.updated || selectedIds.size;
            const statusLabel = STATUS_LABELS[bulkStatus];
            const label = language === 'th' ? statusLabel?.th : statusLabel?.en;
            setBulkMsg(language === 'th' ? `อัปเดตสถานะ ${count} คน เป็น ${label}` : `Updated ${count} runner(s) to ${label}`);
            setBulkMode('none');
            setSelectedIds(new Set());
            await fetchAllData(true);
            setTimeout(() => setBulkMsg(null), 4000);
        } catch {
            setBulkMsg(language === 'th' ? 'เกิดข้อผิดพลาดในการอัปเดต' : 'Error updating statuses');
            setTimeout(() => setBulkMsg(null), 4000);
        } finally {
            setBulkSaving(false);
        }
    }, [selectedIds, bulkStatus, language, fetchAllData]);

    // `top: 0` freezes the header row against the scroll box below; the BIB/#/checkbox
    // columns are also `left`-pinned, so they need a higher z-index to stay above the
    // headers they slide under. borderBottom does not paint on a sticky cell once it
    // detaches, hence the boxShadow standing in for the rule.
    const thStyle = {
        padding: '8px 10px', textAlign: 'center' as const, fontWeight: 700, fontSize: 11, color: '#555',
        whiteSpace: 'nowrap' as const,
        position: 'sticky' as const, top: 0, zIndex: 2,
        boxShadow: 'inset 0 -2px 0 0 #e5e7eb',
    };
    const tdStyle = { padding: '6px 10px', borderBottom: '1px solid #f3f4f6', fontSize: 12 };

    // ── Column definitions (draggable columns only — checkbox/#/BIB are pinned) ──
    const allColumnDefs = useMemo(() => {
        const cols: Array<{
            key: string;
            label: string;
            sortKey: string;
            minWidth: number;
            thBg?: string;
            renderHeader: () => React.ReactNode;
            renderCell: (r: PasstimeRunner, bibTimings: Record<string, { scanTime: string; elapsedTime?: number; splitTime?: number; netTime?: number }>) => React.ReactNode;
        }> = [
            {
                key: 'name', label: language === 'th' ? 'ชื่อ' : 'Name', sortKey: 'name', minWidth: 140,
                renderHeader: () => renderSortableHeader(language === 'th' ? 'ชื่อ' : 'Name', 'name', { justifyContent: 'flex-start' }),
                renderCell: (r) => <span style={{ whiteSpace: 'nowrap' }}>{language === 'th' && r.firstNameTh ? `${r.firstNameTh} ${r.lastNameTh || ''}` : `${r.firstName} ${r.lastName}`}</span>,
            },
            {
                key: 'gender', label: language === 'th' ? 'เพศ' : 'G', sortKey: 'gender', minWidth: 36,
                renderHeader: () => renderSortableHeader(language === 'th' ? 'เพศ' : 'G', 'gender'),
                renderCell: (r) => <span style={{ color: r.gender === 'M' ? '#2563eb' : '#db2777', fontWeight: 700, fontSize: 13 }}>{r.gender === 'F' ? '♀' : '♂'}</span>,
            },
            {
                key: 'category', label: language === 'th' ? 'ประเภท' : 'Cat', sortKey: 'category', minWidth: 70,
                renderHeader: () => renderSortableHeader(language === 'th' ? 'ประเภท' : 'Cat', 'category'),
                renderCell: (r) => <span style={{ fontSize: 11 }}>{r.category || '-'}</span>,
            },
            {
                key: 'status', label: language === 'th' ? 'สถานะ' : 'Status', sortKey: 'status', minWidth: 50,
                renderHeader: () => renderSortableHeader(language === 'th' ? 'สถานะ' : 'Status', 'status'),
                renderCell: (r) => { const st = STATUS_LABELS[r.status] || STATUS_LABELS.not_started; return <span style={{ display: 'inline-block', padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 700, color: '#fff', background: st.color, lineHeight: 1.3 }}>{language === 'th' ? st.th : st.en}</span>; },
            },
            {
                key: 'overallRank', label: '#OA', sortKey: 'overallRank', minWidth: 36,
                renderHeader: () => renderSortableHeader(language === 'th' ? '#รวม' : '#OA', 'overallRank'),
                renderCell: (r) => <span style={{ fontWeight: 700, fontSize: 11 }}>{r.overallRank || '-'}</span>,
            },
            {
                key: 'genderRank', label: '#G', sortKey: 'genderRank', minWidth: 36,
                renderHeader: () => renderSortableHeader(language === 'th' ? '#เพศ' : '#G', 'genderRank'),
                renderCell: (r) => <span style={{ fontSize: 11 }}>{r.genderRank || '-'}</span>,
            },
            {
                key: 'ageGroupRank', label: 'AG', sortKey: 'ageGroupRank', minWidth: 52,
                renderHeader: () => renderSortableHeader(language === 'th' ? '#อายุ' : 'AG Rank', 'ageGroupRank'),
                renderCell: (r) => <span style={{ fontSize: 11 }}>{r.ageGroupRank || r.categoryRank || '-'}</span>,
            },
            {
                key: 'gunTime', label: 'Gun Time', sortKey: 'gunTime', minWidth: 78,
                renderHeader: () => renderSortableHeader('Gun Time', 'gunTime'),
                renderCell: (r) => <span style={{ fontFamily: 'monospace', fontWeight: 600, color: r.gunTime ? '#f59e0b' : '#aaa', cursor: 'pointer' }} onClick={() => loadEditData(r)} title={language === 'th' ? 'คลิกเพื่อแก้ไข' : 'Click to edit'}>{formatResultTime(r.gunTime, r.gunTimeStr)}</span>,
            },
            {
                key: 'chipTime', label: 'Chip Time', sortKey: 'chipTime', minWidth: 78,
                renderHeader: () => renderSortableHeader('Chip Time', 'chipTime'),
                renderCell: (r) => <span style={{ fontFamily: 'monospace', fontWeight: 600, color: r.netTime ? '#16a34a' : '#aaa', cursor: 'pointer' }} onClick={() => loadEditData(r)} title={language === 'th' ? 'คลิกเพื่อแก้ไข' : 'Click to edit'}>{formatResultTime(r.netTime, r.netTimeStr)}</span>,
            },
            ...filteredCheckpoints.map(cp => ({
                key: `cp:${cp.name}`, label: cp.name, sortKey: `cp:${cp.name}`, minWidth: 80, thBg: '#eef2ff',
                renderHeader: () => renderSortableHeader(cp.name, `cp:${cp.name}`),
                renderCell: (_r: PasstimeRunner, bibTimings: Record<string, any>) => {
                    const timing = bibTimings[cp.name];
                    const hasTiming = Boolean(timing?.scanTime);
                    return hasTiming ? (
                        <div style={{ fontFamily: 'monospace', fontSize: 11, color: '#0f172a' }}>
                            <div style={{ fontWeight: 600 }}>{formatClockTime(timing!.scanTime)}</div>
                            {timing!.elapsedTime && timing!.elapsedTime > 0 && (
                                <div style={{ fontSize: 9, color: '#64748b', marginTop: 1 }}>{formatTime(timing!.elapsedTime)}</div>
                            )}
                        </div>
                    ) : <span style={{ color: '#d1d5db' }}>-</span>;
                },
            })),
            {
                key: 'edit', label: language === 'th' ? 'จัดการ' : 'Edit', sortKey: 'default', minWidth: 70,
                renderHeader: () => renderSortableHeader(language === 'th' ? 'จัดการ' : 'Edit', 'default'),
                renderCell: (r) => <button onClick={() => loadEditData(r)} style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', fontSize: 11, cursor: 'pointer', fontWeight: 600, color: '#3b82f6' }}>✏️</button>,
            },
        ];
        return cols;
    }, [language, filteredCheckpoints, renderSortableHeader, loadEditData]);

    // Initialize/sync column order when column defs change
    useEffect(() => {
        const defKeys = allColumnDefs.map(c => c.key);
        setColumnOrder(prev => {
            // Preserve user's ordering for columns that still exist
            const existing = prev.filter(k => defKeys.includes(k));
            const newOnes = defKeys.filter(k => !existing.includes(k));
            // Insert new checkpoint columns before 'edit'
            const editIdx = existing.indexOf('edit');
            if (newOnes.length > 0 && editIdx >= 0) {
                return [...existing.slice(0, editIdx), ...newOnes, ...existing.slice(editIdx)];
            }
            return [...existing, ...newOnes];
        });
    }, [allColumnDefs]);

    // Ordered column defs based on user's drag order
    const orderedColumns = useMemo(() => {
        const colMap = new Map(allColumnDefs.map(c => [c.key, c]));
        const ordered = columnOrder.map(k => colMap.get(k)).filter(Boolean) as typeof allColumnDefs;
        // Append any not in order yet
        const inOrder = new Set(columnOrder);
        allColumnDefs.forEach(c => { if (!inOrder.has(c.key)) ordered.push(c); });
        return ordered;
    }, [allColumnDefs, columnOrder]);

    // ── Drag handlers ──
    const handleDragStart = useCallback((e: React.DragEvent, colKey: string) => {
        setDragColKey(colKey);
        dragStartXRef.current = e.clientX;
        e.dataTransfer.effectAllowed = 'move';
        // Create a minimal drag image
        const el = e.currentTarget as HTMLElement;
        const ghost = el.cloneNode(true) as HTMLElement;
        ghost.style.cssText = 'position:absolute;top:-9999px;background:#dbeafe;border-radius:6px;padding:6px 12px;font-size:11px;font-weight:700;opacity:0.9;box-shadow:0 4px 12px rgba(0,0,0,0.15);';
        document.body.appendChild(ghost);
        e.dataTransfer.setDragImage(ghost, 40, 16);
        requestAnimationFrame(() => document.body.removeChild(ghost));
    }, []);

    const handleDragOver = useCallback((e: React.DragEvent, colKey: string) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (colKey !== dragColKey) {
            setDragOverColKey(colKey);
            setDragDirection(e.clientX > dragStartXRef.current ? 'right' : 'left');
        }
    }, [dragColKey]);

    const handleDrop = useCallback((e: React.DragEvent, targetKey: string) => {
        e.preventDefault();
        if (!dragColKey || dragColKey === targetKey) {
            setDragColKey(null);
            setDragOverColKey(null);
            setDragDirection(null);
            return;
        }
        setColumnOrder(prev => {
            const newOrder = prev.filter(k => k !== dragColKey);
            const targetIdx = newOrder.indexOf(targetKey);
            if (targetIdx >= 0) {
                newOrder.splice(targetIdx + (dragDirection === 'right' ? 1 : 0), 0, dragColKey);
            }
            return newOrder;
        });
        setDragColKey(null);
        setDragOverColKey(null);
        setDragDirection(null);
    }, [dragColKey, dragDirection]);

    const handleDragEnd = useCallback(() => {
        setDragColKey(null);
        setDragOverColKey(null);
        setDragDirection(null);
    }, []);

    return (
        <AdminLayout breadcrumbItems={[{ label: 'ผลการแข่งขัน', labelEn: 'Results' }]}>
            {loading ? (
                <div className="content-box" style={{ padding: 30, textAlign: 'center', color: '#999' }}>
                    {language === 'th' ? 'กำลังโหลด...' : 'Loading...'}
                </div>
            ) : !campaign ? (
                <div className="content-box" style={{ padding: 24 }}>
                    <p style={{ color: '#666', fontSize: 14 }}>
                        {language === 'th' ? 'ยังไม่ได้เลือกกิจกรรมหลัก' : 'No featured campaign selected.'}
                    </p>
                    <a href="/admin/events" style={{ display: 'inline-block', marginTop: 8, padding: '6px 16px', borderRadius: 6, background: '#3b82f6', color: '#fff', fontWeight: 600, textDecoration: 'none', fontSize: 13 }}>
                        {language === 'th' ? 'ไปหน้าอีเวนต์' : 'Go to Events'}
                    </a>
                </div>
            ) : (
                <>
                    {/* Status Summary Cards */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 10, marginBottom: 16 }}>
                        {[
                            { key: 'total', label: language === 'th' ? 'ทั้งหมด' : 'Total', count: totalRunners, color: '#3c8dbc', icon: '👥' },
                            ...Object.entries(STATUS_LABELS).map(([key, val]) => ({
                                key, label: language === 'th' ? val.th : val.en, count: getStatusCount(key), color: val.color, icon: val.icon,
                            })),
                        ].map(card => (
                            <div key={card.key} style={{
                                padding: '12px 14px', borderRadius: 10, background: '#fff',
                                border: `2px solid ${card.count > 0 ? card.color + '40' : '#e5e7eb'}`,
                                transition: 'all .2s',
                            }}>
                                <div style={{ fontSize: 20, marginBottom: 2 }}>{card.icon}</div>
                                <div style={{ fontSize: 20, fontWeight: 800, color: card.color }}>{card.count}</div>
                                <div style={{ fontSize: 11, color: '#888', fontWeight: 600 }}>{card.label}</div>
                            </div>
                        ))}
                    </div>

                    {/* Filters + refresh controls */}
                    <div className="content-box" style={{ padding: '10px 14px', marginBottom: 14 }}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                            <select className="form-input" value={selectedCategory} onChange={e => setSelectedCategory(e.target.value)}
                                style={{ width: 180, fontSize: 12, padding: '5px 8px' }}>
                                <option value="all">{language === 'th' ? 'ทุกประเภท' : 'All Categories'}</option>
                                {categories.map(cat => (
                                    <option key={cat} value={cat}>{cat}</option>
                                ))}
                            </select>
                            <select className="form-input" value={genderFilter} onChange={e => setGenderFilter(e.target.value)}
                                style={{ width: 90, fontSize: 12, padding: '5px 8px' }}>
                                <option value="all">{language === 'th' ? 'ทุกเพศ' : 'All'}</option>
                                <option value="M">{language === 'th' ? 'ชาย' : 'M'}</option>
                                <option value="F">{language === 'th' ? 'หญิง' : 'F'}</option>
                            </select>
                            <select className="form-input" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
                                style={{ width: 130, fontSize: 12, padding: '5px 8px' }}>
                                <option value="all">{language === 'th' ? 'ทุกสถานะ' : 'All Status'}</option>
                                {Object.entries(STATUS_LABELS).map(([key, val]) => (
                                    <option key={key} value={key}>{language === 'th' ? val.th : val.en}</option>
                                ))}
                            </select>
                            <select className="form-input" value={ageGroupFilter} onChange={e => setAgeGroupFilter(e.target.value)}
                                style={{ width: 180, fontSize: 12, padding: '5px 8px' }}>
                                <option value="all">{language === 'th' ? 'เลือกช่วงอายุ / Choose' : 'Choose age group'}</option>
                                <optgroup label={language === 'th' ? 'ชาย / Male' : 'Male'}>
                                    {ageRanges.buckets.map(b => (
                                        <option key={`M:${b.label}`} value={`M:${b.label}`}>{b.label}</option>
                                    ))}
                                </optgroup>
                                <optgroup label={language === 'th' ? 'หญิง / Female' : 'Female'}>
                                    {ageRanges.buckets.map(b => (
                                        <option key={`F:${b.label}`} value={`F:${b.label}`}>{b.label}</option>
                                    ))}
                                </optgroup>
                            </select>
                            <input
                                className="form-input"
                                placeholder={language === 'th' ? '🔍 ค้นหา BIB / ชื่อ...' : '🔍 Search BIB / name...'}
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                                style={{ flex: 1, minWidth: 140, fontSize: 12, padding: '5px 8px' }}
                            />
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
                                <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: '#666', cursor: 'pointer', userSelect: 'none' }}>
                                    <input type="checkbox" checked={autoRefresh} onChange={e => setAutoRefresh(e.target.checked)} style={{ accentColor: '#3b82f6' }} />
                                    {language === 'th' ? 'รีเฟรชอัตโนมัติ' : 'Auto-refresh'}
                                </label>
                                <button onClick={() => fetchAllData(false)}
                                    style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', fontSize: 11, cursor: 'pointer', fontWeight: 600, color: '#3b82f6' }}>
                                    ↻ {language === 'th' ? 'รีเฟรช' : 'Refresh'}
                                </button>
                                <button onClick={handleDownloadCsv}
                                    disabled={filteredRunners.length === 0}
                                    style={{
                                        padding: '4px 12px', borderRadius: 4, border: 'none',
                                        background: filteredRunners.length === 0 ? '#cbd5e1' : '#16a34a',
                                        color: '#fff', fontSize: 11, fontWeight: 700,
                                        cursor: filteredRunners.length === 0 ? 'not-allowed' : 'pointer',
                                        display: 'inline-flex', alignItems: 'center', gap: 4,
                                    }}
                                    title={language === 'th' ? 'ดาวน์โหลด CSV ตามตัวกรองที่เลือก' : 'Download CSV (filtered)'}
                                >
                                    ⬇ {language === 'th' ? 'ดาวน์โหลด CSV' : 'Download CSV'}
                                </button>
                                {lastRefresh && (
                                    <span style={{ fontSize: 10, color: '#999' }}>
                                        {lastRefresh.toLocaleTimeString()}
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Main Passtime Table */}
                    <div className="content-box" style={{ padding: 0 }}>
                        {runnersLoading ? (
                            <div style={{ padding: 30, textAlign: 'center', color: '#999' }}>
                                {language === 'th' ? 'กำลังโหลดข้อมูล...' : 'Loading data...'}
                            </div>
                        ) : filteredRunners.length === 0 ? (
                            <div style={{ padding: 40, textAlign: 'center' }}>
                                <div style={{ fontSize: 48, marginBottom: 12 }}>🏆</div>
                                <p style={{ color: '#999', fontSize: 14 }}>
                                    {language === 'th' ? 'ไม่พบข้อมูล' : 'No results found'}
                                </p>
                            </div>
                        ) : (
                            // The header row is frozen (position: sticky), which only works inside a
                            // scroll box — hence the capped height here rather than letting the page
                            // itself scroll.
                            <div style={{ overflow: 'auto', maxHeight: 'calc(100vh - 230px)' }}>
                                <style>{`
                                    .drag-col-over-left { box-shadow: inset 3px 0 0 0 #3b82f6 !important; }
                                    .drag-col-over-right { box-shadow: inset -3px 0 0 0 #3b82f6 !important; }
                                    .drag-col-active { opacity: 0.4; background: #dbeafe !important; }
                                    th[draggable="true"] { cursor: grab; }
                                    th[draggable="true"]:active { cursor: grabbing; }
                                `}</style>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                                    <thead>
                                        <tr style={{ background: '#f8fafc' }}>
                                            {/* Pinned columns */}
                                            <th style={{ ...thStyle, minWidth: 32, left: 0, background: '#f8fafc', zIndex: 3 }}>
                                                <input type="checkbox" checked={selectedIds.size > 0 && selectedIds.size === filteredRunners.length} onChange={toggleSelectAll} style={{ accentColor: '#3b82f6', cursor: 'pointer', width: 15, height: 15 }} />
                                            </th>
                                            <th style={{ ...thStyle, minWidth: 36, left: 32, background: '#f8fafc', zIndex: 3 }}>{renderSortableHeader('#', 'default')}</th>
                                            <th style={{ ...thStyle, minWidth: 54, left: 68, background: '#f8fafc', zIndex: 3, textAlign: 'left' }}>{renderSortableHeader('BIB', 'bib', { justifyContent: 'flex-start' })}</th>
                                            {/* Draggable columns */}
                                            {orderedColumns.map(col => {
                                                const isDragging = dragColKey === col.key;
                                                const isOver = dragOverColKey === col.key;
                                                const overClass = isOver ? (dragDirection === 'left' ? 'drag-col-over-left' : 'drag-col-over-right') : '';
                                                return (
                                                    <th
                                                        key={col.key}
                                                        draggable
                                                        onDragStart={e => handleDragStart(e, col.key)}
                                                        onDragOver={e => handleDragOver(e, col.key)}
                                                        onDrop={e => handleDrop(e, col.key)}
                                                        onDragEnd={handleDragEnd}
                                                        onDragLeave={() => { if (dragOverColKey === col.key) setDragOverColKey(null); }}
                                                        className={`${isDragging ? 'drag-col-active' : ''} ${overClass}`}
                                                        style={{
                                                            ...thStyle,
                                                            minWidth: col.minWidth,
                                                            background: col.thBg || '#f8fafc',
                                                            textAlign: col.key === 'name' ? 'left' as const : 'center' as const,
                                                            transition: 'box-shadow 0.15s ease, opacity 0.15s ease',
                                                            userSelect: 'none',
                                                        }}
                                                        title={language === 'th' ? 'ลากเพื่อย้ายคอลัมน์' : 'Drag to reorder'}
                                                    >
                                                        {col.renderHeader()}
                                                    </th>
                                                );
                                            })}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {filteredRunners.map((r, idx) => {
                                            const bibTimings = cpTimingMap[r.bib] || {};
                                            const isSelected = selectedIds.has(r._id);
                                            return (
                                                <tr key={r._id || `${r.bib}-${idx}`}
                                                    style={{ borderBottom: '1px solid #f3f4f6', transition: 'background .12s', background: isSelected ? '#eff6ff' : undefined }}
                                                    onMouseOver={e => { if (!isSelected) e.currentTarget.style.background = '#f8fafc'; }}
                                                    onMouseOut={e => { if (!isSelected) e.currentTarget.style.background = 'transparent'; }}
                                                >
                                                    {/* Pinned cells */}
                                                    <td style={{ ...tdStyle, textAlign: 'center', position: 'sticky', left: 0, background: isSelected ? '#eff6ff' : '#fff', zIndex: 1 }}>
                                                        <input type="checkbox" checked={isSelected} onChange={() => toggleSelect(r._id)} style={{ accentColor: '#3b82f6', cursor: 'pointer', width: 14, height: 14 }} />
                                                    </td>
                                                    <td style={{ ...tdStyle, textAlign: 'center', color: '#aaa', fontSize: 11, position: 'sticky', left: 32, background: isSelected ? '#eff6ff' : '#fff', zIndex: 1 }}>{idx + 1}</td>
                                                    <td style={{ ...tdStyle, fontWeight: 700, position: 'sticky', left: 68, background: isSelected ? '#eff6ff' : '#fff', zIndex: 1 }}>{r.bib}</td>
                                                    {/* Draggable cells in same order */}
                                                    {orderedColumns.map(col => {
                                                        const isDragging = dragColKey === col.key;
                                                        const cpTiming = col.key.startsWith('cp:') ? bibTimings : {};
                                                        const hasCpTiming = col.key.startsWith('cp:') && Boolean(cpTiming[col.key.slice(3)]?.scanTime);
                                                        return (
                                                            <td key={col.key} style={{
                                                                ...tdStyle,
                                                                textAlign: col.key === 'name' ? undefined : 'center',
                                                                whiteSpace: col.key === 'name' || col.key.startsWith('cp:') ? 'nowrap' : undefined,
                                                                background: hasCpTiming ? '#f0fdf4' : isDragging ? '#dbeafe22' : undefined,
                                                                opacity: isDragging ? 0.4 : 1,
                                                                transition: 'opacity 0.15s ease',
                                                            }}>
                                                                {col.renderCell(r, bibTimings)}
                                                            </td>
                                                        );
                                                    })}
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}

                        {/* Count footer */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 14px', borderTop: '1px solid #f3f4f6', fontSize: 11, color: '#888' }}>
                            <span>
                                {language === 'th'
                                    ? `แสดง ${filteredRunners.length} จาก ${totalRunners} คน`
                                    : `Showing ${filteredRunners.length} of ${totalRunners} runners`}
                                {selectedIds.size > 0 && (
                                    <span style={{ fontWeight: 700, color: '#2563eb', marginLeft: 8 }}>
                                        ({language === 'th' ? `เลือก ${selectedIds.size} คน` : `${selectedIds.size} selected`})
                                    </span>
                                )}
                            </span>
                            <span>
                                {filteredCheckpoints.length > 0 && (
                                    language === 'th'
                                        ? `${filteredCheckpoints.length} Checkpoint`
                                        : `${filteredCheckpoints.length} Checkpoints`
                                )}
                            </span>
                        </div>
                    </div>

                    {/* ═══ Bulk Action Toolbar ═══ */}
                    {selectedIds.size > 0 && (
                        <div style={{
                            position: 'sticky', bottom: 0, zIndex: 100,
                            background: 'linear-gradient(135deg, #1e293b 0%, #334155 100%)',
                            borderRadius: 12, padding: '12px 18px', marginTop: 12,
                            boxShadow: '0 -4px 20px rgba(0,0,0,0.15)',
                            display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
                        }}>
                            <span style={{ color: '#fff', fontSize: 13, fontWeight: 700, marginRight: 4 }}>
                                ✅ {language === 'th' ? `เลือก ${selectedIds.size} คน` : `${selectedIds.size} selected`}
                            </span>

                            {bulkMode === 'none' && (
                                <>
                                    <button onClick={() => setBulkMode('guntime')}
                                        style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: '#f59e0b', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                                        ⏱ {language === 'th' ? 'ตั้ง Gun Time (START)' : 'Set Gun Time (START)'}
                                    </button>
                                    <button onClick={() => setBulkMode('status')}
                                        style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: '#8b5cf6', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                                        🏷 {language === 'th' ? 'ตั้งสถานะ' : 'Set Status'}
                                    </button>
                                    <button onClick={() => setSelectedIds(new Set())}
                                        style={{ padding: '6px 14px', borderRadius: 6, border: '1px solid #64748b', background: 'transparent', color: '#94a3b8', fontSize: 12, fontWeight: 600, cursor: 'pointer', marginLeft: 'auto' }}>
                                        ✕ {language === 'th' ? 'ยกเลิกเลือก' : 'Deselect'}
                                    </button>
                                </>
                            )}

                            {bulkMode === 'guntime' && (
                                <>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#1e293b', borderRadius: 8, padding: '4px 10px', border: '1px solid #475569' }}>
                                        <label style={{ color: '#f59e0b', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>
                                            {language === 'th' ? 'เวลา Gun (START):' : 'Gun Time (START):'}
                                        </label>
                                        <input
                                            type="datetime-local"
                                            step="1"
                                            value={bulkGunTime}
                                            onChange={e => setBulkGunTime(e.target.value)}
                                            style={{ padding: '4px 8px', borderRadius: 4, border: '1px solid #475569', background: '#0f172a', color: '#fff', fontSize: 12, fontFamily: 'monospace' }}
                                        />
                                    </div>
                                    <button
                                        onClick={handleBulkSetGunTime}
                                        disabled={!bulkGunTime || bulkSaving}
                                        style={{ padding: '6px 16px', borderRadius: 6, border: 'none', background: bulkGunTime ? '#22c55e' : '#475569', color: '#fff', fontSize: 12, fontWeight: 700, cursor: bulkGunTime && !bulkSaving ? 'pointer' : 'not-allowed', opacity: bulkSaving ? 0.6 : 1 }}>
                                        {bulkSaving ? '...' : (language === 'th' ? '✓ บันทึก' : '✓ Save')}
                                    </button>
                                    <button onClick={() => { setBulkMode('none'); setBulkGunTime(''); }}
                                        style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #64748b', background: 'transparent', color: '#94a3b8', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                                        {language === 'th' ? 'ยกเลิก' : 'Cancel'}
                                    </button>
                                </>
                            )}

                            {bulkMode === 'status' && (
                                <>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                        {[
                                            { value: 'not_started', label: 'Not Started', color: '#94a3b8' },
                                            { value: 'in_progress', label: 'Running', color: '#f97316' },
                                            { value: 'finished', label: 'Finish', color: '#22c55e' },
                                            { value: 'dnf', label: 'DNF', color: '#dc2626' },
                                            { value: 'dns', label: 'DNS', color: '#6b7280' },
                                            { value: 'dq', label: 'DQ', color: '#7c2d12' },
                                        ].map(opt => (
                                            <button
                                                key={opt.value}
                                                type="button"
                                                onClick={() => setBulkStatus(opt.value)}
                                                style={{
                                                    padding: '5px 12px', borderRadius: 5, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                                                    border: bulkStatus === opt.value ? `2px solid ${opt.color}` : '2px solid transparent',
                                                    background: bulkStatus === opt.value ? opt.color : '#334155',
                                                    color: '#fff', transition: 'all 0.15s',
                                                }}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                    <button
                                        onClick={handleBulkSetStatus}
                                        disabled={bulkSaving}
                                        style={{ padding: '6px 16px', borderRadius: 6, border: 'none', background: '#22c55e', color: '#fff', fontSize: 12, fontWeight: 700, cursor: bulkSaving ? 'not-allowed' : 'pointer', opacity: bulkSaving ? 0.6 : 1 }}>
                                        {bulkSaving ? '...' : (language === 'th' ? '✓ บันทึก' : '✓ Save')}
                                    </button>
                                    <button onClick={() => setBulkMode('none')}
                                        style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #64748b', background: 'transparent', color: '#94a3b8', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                                        {language === 'th' ? 'ยกเลิก' : 'Cancel'}
                                    </button>
                                </>
                            )}
                        </div>
                    )}

                    {/* Bulk action success/error toast */}
                    {bulkMsg && (
                        <div style={{
                            position: 'fixed', bottom: 24, right: 24, zIndex: 10000,
                            padding: '12px 20px', borderRadius: 10,
                            background: bulkMsg.includes('ผิดพลาด') || bulkMsg.includes('Error') ? '#dc2626' : '#22c55e',
                            color: '#fff', fontSize: 13, fontWeight: 700,
                            boxShadow: '0 8px 24px rgba(0,0,0,0.2)',
                            animation: 'fadeIn 0.3s ease-out',
                        }}>
                            {bulkMsg.includes('ผิดพลาด') || bulkMsg.includes('Error') ? '❌' : '✅'} {bulkMsg}
                        </div>
                    )}

                    {editingRunner && (
                        <div
                            onClick={() => setEditingRunner(null)}
                            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                        >
                            <div
                                onClick={e => e.stopPropagation()}
                                style={{ background: '#fff', borderRadius: 12, padding: 24, width: 820, maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}
                            >
                                <div style={{ marginBottom: 16 }}>
                                    <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                        {language === 'th' ? 'แก้ไขข้อมูล Runner' : 'Edit Runner'}
                                    </h3>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 12px', borderRadius: 6, background: '#2563eb', color: '#fff', fontSize: 13, fontWeight: 800, fontFamily: 'monospace', letterSpacing: '0.05em', flexShrink: 0 }}>
                                            BIB {editingRunner.bib}
                                        </span>
                                        <span style={{ fontSize: 16, fontWeight: 700, color: '#0f172a', lineHeight: 1.3 }}>
                                            {language === 'th' && editingRunner.firstNameTh
                                                ? `${editingRunner.firstNameTh} ${editingRunner.lastNameTh || ''}`
                                                : `${editingRunner.firstName} ${editingRunner.lastName}`}
                                        </span>
                                    </div>
                                </div>

                                {/* Gun Time / Chip Time Edit */}
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 16, padding: 14, background: '#fffbeb', borderRadius: 8, border: '1px solid #fde68a' }}>
                                    <div>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: '#b45309', marginBottom: 4, textTransform: 'uppercase' }}>
                                            ⏱ Gun Time
                                        </label>
                                        <input
                                            type="text"
                                            value={editGunTime}
                                            onChange={e => setEditGunTime(e.target.value)}
                                            placeholder="HH:MM:SS"
                                            style={{ width: '100%', padding: '8px 12px', borderRadius: 6, border: '1px solid #fbbf24', background: '#fff', color: '#0f172a', fontSize: 14, fontFamily: 'monospace', fontWeight: 700, boxSizing: 'border-box' }}
                                        />
                                        <div style={{ fontSize: 10, color: '#92400e', marginTop: 3 }}>
                                            {editGunTime && parseTimeToMs(editGunTime) !== null
                                                ? `= ${(parseTimeToMs(editGunTime)! / 1000).toLocaleString()} sec`
                                                : (language === 'th' ? 'รูปแบบ: HH:MM:SS เช่น 01:30:00' : 'Format: HH:MM:SS e.g. 01:30:00')}
                                        </div>
                                    </div>
                                    <div>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: '#15803d', marginBottom: 4, textTransform: 'uppercase' }}>
                                            🏃 Chip Time (Net)
                                        </label>
                                        <input
                                            type="text"
                                            value={editChipTime}
                                            onChange={e => setEditChipTime(e.target.value)}
                                            placeholder="HH:MM:SS"
                                            style={{ width: '100%', padding: '8px 12px', borderRadius: 6, border: '1px solid #86efac', background: '#fff', color: '#0f172a', fontSize: 14, fontFamily: 'monospace', fontWeight: 700, boxSizing: 'border-box' }}
                                        />
                                        <div style={{ fontSize: 10, color: '#166534', marginTop: 3 }}>
                                            {editChipTime && parseTimeToMs(editChipTime) !== null
                                                ? `= ${(parseTimeToMs(editChipTime)! / 1000).toLocaleString()} sec`
                                                : (language === 'th' ? 'รูปแบบ: HH:MM:SS เช่น 01:28:30' : 'Format: HH:MM:SS e.g. 01:28:30')}
                                        </div>
                                    </div>
                                </div>

                                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: '#64748b', marginBottom: 4, textTransform: 'uppercase' }}>
                                    {language === 'th' ? 'สถานะ' : 'Status'}
                                </label>
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
                                    {[
                                        { value: 'not_started', label: 'Not Started', color: '#94a3b8' },
                                        { value: 'in_progress', label: 'Running', color: '#f97316' },
                                        { value: 'finished', label: 'Finish', color: '#22c55e' },
                                        { value: 'dnf', label: 'DNF', color: '#dc2626' },
                                        { value: 'dns', label: 'DNS', color: '#6b7280' },
                                        { value: 'dq', label: 'DQ', color: '#7c2d12' },
                                    ].map(opt => (
                                        <button
                                            key={opt.value}
                                            type="button"
                                            onClick={() => setEditStatus(opt.value)}
                                            style={{
                                                padding: '6px 14px', borderRadius: 6, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                                                border: editStatus === opt.value ? `2px solid ${opt.color}` : '2px solid transparent',
                                                background: editStatus === opt.value ? opt.color : '#f1f5f9',
                                                color: editStatus === opt.value ? '#fff' : '#0f172a', transition: 'all 0.15s',
                                            }}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </div>

                                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: '#64748b', marginBottom: 4, textTransform: 'uppercase' }}>
                                    {language === 'th' ? 'จุด Checkpoint' : 'Checkpoint'}
                                </label>
                                <input
                                    value={editCheckpoint}
                                    onChange={e => setEditCheckpoint(e.target.value)}
                                    placeholder={language === 'th' ? 'เช่น CP3, FINISH' : 'e.g. CP3, FINISH'}
                                    style={{ width: '100%', padding: '8px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a', fontSize: 13, marginBottom: 14, boxSizing: 'border-box' }}
                                />

                                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: '#64748b', marginBottom: 4, textTransform: 'uppercase' }}>
                                    {language === 'th' ? 'หมายเหตุ' : 'Note'}
                                </label>
                                <input
                                    value={editNote}
                                    onChange={e => setEditNote(e.target.value)}
                                    placeholder={language === 'th' ? 'เช่น ขาเจ็บ, หลงทาง' : 'e.g. injury, lost route'}
                                    style={{ width: '100%', padding: '8px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a', fontSize: 13, marginBottom: 14, boxSizing: 'border-box' }}
                                />

                                <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 14, marginBottom: 14 }}>
                                    <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: '#64748b', marginBottom: 8, textTransform: 'uppercase' }}>
                                        {language === 'th' ? 'เวลาเข้าจุด Checkpoint' : 'Checkpoint Times'}
                                    </label>
                                    {editTimingLoading ? (
                                        <div style={{ textAlign: 'center', padding: 16, color: '#64748b', fontSize: 12 }}>
                                            {language === 'th' ? 'กำลังโหลด...' : 'Loading...'}
                                        </div>
                                    ) : editCheckpoints.length === 0 ? (
                                        <div style={{ textAlign: 'center', padding: 12, color: '#64748b', fontSize: 12, background: '#f8fafc', borderRadius: 6 }}>
                                            {language === 'th' ? 'ไม่พบข้อมูล Checkpoint' : 'No checkpoints found'}
                                        </div>
                                    ) : (
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                                            {editCheckpoints.map((cp) => {
                                                const matchedRecord = editTimingRecords.find(r => r.checkpoint.toUpperCase() === cp.name.toUpperCase());
                                                const currentValue = editTimingChanges[cp.name] !== undefined
                                                    ? editTimingChanges[cp.name]
                                                    : toDatetimeLocalValue(matchedRecord?.scanTime);
                                                const cpColor = cp.type === 'start' ? '#3b82f6' : cp.type === 'finish' ? '#22c55e' : '#8b5cf6';
                                                return (
                                                    <div key={cp.name} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                        <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 4, fontSize: 10, fontWeight: 700, color: '#fff', background: cpColor, minWidth: 68, textAlign: 'center', whiteSpace: 'nowrap' }}>
                                                            {cp.name}
                                                        </span>
                                                        <input
                                                            type="datetime-local"
                                                            step="1"
                                                            value={currentValue}
                                                            onChange={e => setEditTimingChanges(prev => ({ ...prev, [cp.name]: e.target.value }))}
                                                            style={{ flex: 1, padding: '6px 10px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a', fontSize: 12, fontFamily: 'monospace', boxSizing: 'border-box' }}
                                                        />
                                                    </div>
                                                );
                                            })}
                                            {Object.keys(editTimingChanges).length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={handleTimingSave}
                                                    disabled={editTimingSaving}
                                                    style={{ gridColumn: '1 / -1', justifySelf: 'flex-end', padding: '6px 16px', borderRadius: 6, border: 'none', background: '#8b5cf6', color: '#fff', fontSize: 12, fontWeight: 700, cursor: editTimingSaving ? 'not-allowed' : 'pointer', marginTop: 4, opacity: editTimingSaving ? 0.6 : 1 }}
                                                >
                                                    {editTimingSaving ? (language === 'th' ? 'กำลังบันทึก...' : 'Saving...') : (language === 'th' ? 'บันทึกเวลา Checkpoint' : 'Save Checkpoint Times')}
                                                </button>
                                            )}
                                            {editTimingSaveMsg && (
                                                <span style={{ fontSize: 11, fontWeight: 600, color: '#22c55e', alignSelf: 'flex-end' }}>
                                                    ✓ {editTimingSaveMsg}
                                                </span>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {editSaveError && (
                                    <div style={{ marginBottom: 12, borderRadius: 8, border: '1px solid #fecaca', background: '#fef2f2', padding: '10px 12px', fontSize: 12, fontWeight: 600, color: '#b91c1c' }}>
                                        {editSaveError}
                                    </div>
                                )}

                                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                                    <button
                                        type="button"
                                        onClick={() => setEditingRunner(null)}
                                        style={{ padding: '8px 20px', borderRadius: 6, border: '1px solid #cbd5e1', background: 'transparent', color: '#0f172a', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                                    >
                                        {language === 'th' ? 'ยกเลิก' : 'Cancel'}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleStatusUpdate}
                                        disabled={editSaving}
                                        style={{ padding: '8px 24px', borderRadius: 6, border: 'none', background: '#2563eb', color: '#fff', fontSize: 13, fontWeight: 700, cursor: editSaving ? 'not-allowed' : 'pointer', opacity: editSaving ? 0.6 : 1 }}
                                    >
                                        {editSaving ? (language === 'th' ? 'กำลังบันทึก...' : 'Saving...') : (language === 'th' ? '💾 บันทึกทั้งหมด' : '💾 Save All')}
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}
                </>
            )}
        </AdminLayout>
    );
}