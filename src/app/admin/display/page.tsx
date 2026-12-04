'use client';

import { useState, useEffect, useRef } from 'react';
import AdminLayout from '@/app/admin/AdminLayout';
import { useLanguage } from '@/lib/language-context';
import { authHeaders } from '@/lib/authHeaders';
import { buildColumnOrder, moveKey, serializeColumnOrder } from '@/lib/display-columns';

type ColDef = { key: string; thLabel: string; thLabelTh: string; width: string; align: 'left' | 'center' | 'right'; fixed?: boolean };

// Marathon columns — only columns that have data from RaceTiger API
const MARATHON_COLUMNS: ColDef[] = [
    { key: 'rank', thLabel: 'Rank', thLabelTh: 'อันดับ', width: '3%', align: 'center', fixed: true },
    { key: 'genRank', thLabel: 'Gen', thLabelTh: 'Gen', width: '3%', align: 'center' },
    { key: 'catRank', thLabel: 'Cat', thLabelTh: 'Cat', width: '3%', align: 'center' },
    { key: 'award', thLabel: 'Award', thLabelTh: 'Award', width: '6%', align: 'center' },
    // Awards built on /admin/award-builder whose trophy is on (Award = the older Top-Overall / age-group setup).
    { key: 'awards', thLabel: 'Awards', thLabelTh: 'Awards', width: '7%', align: 'center' },
    { key: 'runner', thLabel: 'Runner', thLabelTh: 'นักวิ่ง', width: '15%', align: 'left', fixed: true },
    { key: 'sex', thLabel: 'Sex', thLabelTh: 'เพศ', width: '3%', align: 'center' },
    { key: 'status', thLabel: 'Status', thLabelTh: 'สถานะ', width: '8%', align: 'left', fixed: true },
    { key: 'gunTime', thLabel: 'Gun Time', thLabelTh: 'Gun Time', width: '7%', align: 'center' },
    { key: 'netTime', thLabel: 'Net Time', thLabelTh: 'Net Time', width: '7%', align: 'center' },
    { key: 'genNet', thLabel: 'Gen Net', thLabelTh: 'Gen Net', width: '4%', align: 'center' },
    { key: 'gunPace', thLabel: 'Gun Pace', thLabelTh: 'Gun Pace', width: '5%', align: 'center' },
    { key: 'netPace', thLabel: 'Net Pace', thLabelTh: 'Net Pace', width: '5%', align: 'center' },
    { key: 'finish', thLabel: 'Finish', thLabelTh: 'จบ', width: '4%', align: 'center' },
    { key: 'genFin', thLabel: 'Gen Fin', thLabelTh: 'Gen Fin', width: '4%', align: 'center' },
    // RaceTiger Pass Time columns (only fields that RaceTiger API actually provides)
    { key: 'chipCode', thLabel: 'Chip Code', thLabelTh: 'Chip Code', width: '6%', align: 'center' },
    { key: 'splitTime', thLabel: 'Split Time', thLabelTh: 'Split Time', width: '5%', align: 'center' },
    { key: 'splitPace', thLabel: 'Split Pace', thLabelTh: 'Split Pace', width: '5%', align: 'center' },
    { key: 'distFromStart', thLabel: 'Distance', thLabelTh: 'ระยะทาง', width: '5%', align: 'center' },
    { key: 'legTime', thLabel: 'Leg Time', thLabelTh: 'Leg Time', width: '5%', align: 'center' },
    { key: 'legPace', thLabel: 'Leg Pace', thLabelTh: 'Leg Pace', width: '5%', align: 'center' },
    { key: 'nextStation', thLabel: 'Next / ETA', thLabelTh: 'จุดถัดไป / ETA', width: '8%', align: 'center' },
    { key: 'progress', thLabel: 'Progress', thLabelTh: 'ความคืบหน้า', width: '8%', align: 'right', fixed: true },
];

// Lab columns — lap-based display
const LAB_COLUMNS: ColDef[] = [
    { key: 'rank', thLabel: 'Rank', thLabelTh: 'อันดับ', width: '4%', align: 'center', fixed: true },
    { key: 'runner', thLabel: 'Runner', thLabelTh: 'นักวิ่ง', width: '16%', align: 'left', fixed: true },
    { key: 'sex', thLabel: 'Sex', thLabelTh: 'เพศ', width: '4%', align: 'center' },
    { key: 'laps', thLabel: 'Laps', thLabelTh: 'รอบ', width: '5%', align: 'center', fixed: true },
    { key: 'bestLap', thLabel: 'Best Lap', thLabelTh: 'รอบเร็วสุด', width: '8%', align: 'center' },
    { key: 'avgLap', thLabel: 'Avg Lap', thLabelTh: 'รอบเฉลี่ย', width: '8%', align: 'center' },
    { key: 'lastLap', thLabel: 'Last Lap', thLabelTh: 'รอบล่าสุด', width: '8%', align: 'center' },
    { key: 'totalTime', thLabel: 'Total Time', thLabelTh: 'เวลารวม', width: '8%', align: 'center' },
    { key: 'lastPass', thLabel: 'Last Pass', thLabelTh: 'ผ่านล่าสุด', width: '10%', align: 'center' },
    { key: 'lapPace', thLabel: 'Lap Pace', thLabelTh: 'Pace/รอบ', width: '7%', align: 'center' },
    { key: 'status', thLabel: 'Status', thLabelTh: 'สถานะ', width: '7%', align: 'left' },
    { key: 'progress', thLabel: 'Progress', thLabelTh: 'ความคืบหน้า', width: '8%', align: 'right', fixed: true },
];

const MARATHON_TOGGLEABLE = MARATHON_COLUMNS.filter(c => !c.fixed).map(c => c.key);
const LAB_TOGGLEABLE = LAB_COLUMNS.filter(c => !c.fixed).map(c => c.key);

const MARATHON_PUBLIC_DEFAULT_KEYS = ['genRank', 'catRank', 'award', 'sex', 'gunTime', 'netTime', 'distFromStart'];
// Columns a viewer without login can see when switched on — the defaults plus "awards",
// which starts off (it only has data once an award has its trophy on in Award Builder).
// Old campaigns with nothing saved still fall back to the defaults above ("award");
// new campaigns are created with "awards" saved instead (backend campaigns.service).
// "awards" is listed before "award" since it is now the default one.
const MARATHON_PUBLIC_KEYS = [...MARATHON_PUBLIC_DEFAULT_KEYS.slice(0, 2), 'awards', ...MARATHON_PUBLIC_DEFAULT_KEYS.slice(2)];
// Admin-only chip labels — the /event column header itself stays plain "Award".
const ADMIN_CHIP_LABELS: Record<string, { th: string; en: string }> = {
    award: { th: 'Award (แบบเก่า)', en: 'Award (old)' },
};
// What each award column shows — under the public column chips.
const AWARD_COLUMN_HINTS: Record<string, { th: string; en: string }> = {
    award: { th: 'Award (แบบเก่า) = รางวัลแบบเดิม (ตั้งค่าที่ Top Runners / อันดับกลุ่มอายุ) เช่น OVERALL THA 1, Age Group 1, TOP 1', en: 'Award (old) = the original awards (Top Runners / age-group ranking settings), e.g. OVERALL THA 1, Age Group 1, TOP 1' },
    awards: { th: 'Awards (ค่าเริ่มต้น) = รางวัลจากหน้า "สร้างรายการรางวัล" ที่กดรูปถ้วย 🏆 ไว้ เช่น Overall Result 1, TOP 100 3', en: 'Awards (default) = awards from the Award Builder with the trophy 🏆 on, e.g. Overall Result 1, TOP 100 3' },
};

type DisplayMode = 'marathon' | 'lab';

export default function DisplaySettingsPage() {
    const { language } = useLanguage();
    const [campaign, setCampaign] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [displayMode, setDisplayMode] = useState<DisplayMode>('marathon');

    // Marathon state
    const [selectedCols, setSelectedCols] = useState<string[]>([]);
    const [colOrder, setColOrder] = useState<string[]>(MARATHON_COLUMNS.map(c => c.key));

    // Lab state
    const [selectedColsLab, setSelectedColsLab] = useState<string[]>([]);
    const [colOrderLab, setColOrderLab] = useState<string[]>(LAB_COLUMNS.map(c => c.key));

    // Dropdown open state per mode
    const [dropdownOpen, setDropdownOpen] = useState<DisplayMode | null>(null);
    const dropdownRef = useRef<HTMLDivElement>(null);

    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

    const dragKey = useRef<string | null>(null);
    const dragOverKey = useRef<string | null>(null);
    const [draggingKey, setDraggingKey] = useState<string | null>(null);
    const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);

    useEffect(() => { fetchCampaign(); }, []);

    // Close dropdown when clicking outside
    useEffect(() => {
        const handleClick = (e: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
                setDropdownOpen(null);
            }
        };
        document.addEventListener('mousedown', handleClick);
        return () => document.removeEventListener('mousedown', handleClick);
    }, []);

    const fetchCampaign = async () => {
        try {
            const res = await fetch('/api/campaigns/featured', { cache: 'no-store', headers: authHeaders() });
            if (res.ok) {
                const data = await res.json();
                setCampaign(data);
                const saved: string[] = Array.isArray(data.displayColumns) && data.displayColumns.length > 0
                    ? data.displayColumns
                    : MARATHON_PUBLIC_DEFAULT_KEYS;
                // A saved order now carries the fixed columns too (they became
                // draggable) — the checkbox state is only ever about toggleable ones.
                setSelectedCols(saved.filter(k => MARATHON_TOGGLEABLE.includes(k)));
                setColOrder(buildColumnOrder(saved, MARATHON_COLUMNS));
                // Lab — same treatment
                const savedLab: string[] = Array.isArray(data.displayColumnsLab) ? data.displayColumnsLab : LAB_TOGGLEABLE;
                setSelectedColsLab(savedLab.filter(k => LAB_TOGGLEABLE.includes(k)));
                setColOrderLab(buildColumnOrder(savedLab, LAB_COLUMNS));
                // Mode
                setDisplayMode(data.displayMode === 'lab' ? 'lab' : 'marathon');
            }
        } catch { /* */ } finally { setLoading(false); }
    };

    const showToast = (message: string, type: 'success' | 'error') => {
        setToast({ message, type });
        setTimeout(() => setToast(null), 3000);
    };

    const toggleColumn = (key: string, mode: DisplayMode) => {
        if (mode === 'marathon') {
            setSelectedCols(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
        } else {
            setSelectedColsLab(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
        }
    };

    const selectAll = (mode: DisplayMode) => mode === 'marathon' ? setSelectedCols([...MARATHON_TOGGLEABLE]) : setSelectedColsLab([...LAB_TOGGLEABLE]);
    const selectNone = (mode: DisplayMode) => mode === 'marathon' ? setSelectedCols([]) : setSelectedColsLab([]);

    // ── Drag & drop reordering ──────────────────────────────────────────────
    // Every column is movable now, fixed ones included ("fixed" only means the
    // column can't be switched off). The list reorders live as you drag over a
    // neighbour rather than swapping two columns on drop, which is what made the
    // old behaviour feel jumpy: what you see mid-drag is the final order.
    const moveColumn = (mode: DisplayMode, from: string, to: string) => {
        const setter = mode === 'marathon' ? setColOrder : setColOrderLab;
        setter(prev => moveKey(prev, from, to));
    };

    const handleDragStart = (e: React.DragEvent, key: string) => {
        dragKey.current = key;
        setDraggingKey(key);
        // Firefox refuses to start a drag without payload on the dataTransfer.
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', key); } catch { /* older browsers */ }
    };

    const handleDragEnter = (mode: DisplayMode, key: string) => {
        const from = dragKey.current;
        if (!from || from === key) return;
        dragOverKey.current = key;
        setDropTargetKey(key);
        // After the move the pointer sits on the dragged header itself, so the
        // next dragenter events are ignored by the guard above — no oscillation.
        moveColumn(mode, from, key);
    };

    const handleDragEnd = () => {
        dragKey.current = null;
        dragOverKey.current = null;
        setDraggingKey(null);
        setDropTargetKey(null);
    };

    /** Nudge a column one slot left/right — the keyboard/touch-friendly path. */
    const nudgeColumn = (mode: DisplayMode, key: string, direction: -1 | 1, visibleOrder: string[]) => {
        const idx = visibleOrder.indexOf(key);
        const neighbour = visibleOrder[idx + direction];
        if (!neighbour) return;
        moveColumn(mode, key, neighbour);
    };

    const resetOrder = (mode: DisplayMode) => {
        if (mode === 'marathon') setColOrder(MARATHON_COLUMNS.map(c => c.key));
        else setColOrderLab(LAB_COLUMNS.map(c => c.key));
    };

    const handleSave = async () => {
        if (!campaign?._id) return;
        setSaving(true);
        try {
            // Persist the visible columns *including* the fixed ones, so /event
            // can replay the exact left-to-right order the admin arranged here.
            const orderedMarathon = serializeColumnOrder(colOrder, MARATHON_COLUMNS, selectedCols);
            const orderedLab = serializeColumnOrder(colOrderLab, LAB_COLUMNS, selectedColsLab);
            const res = await fetch(`/api/campaigns/${campaign._id}`, {
                method: 'PUT',
                headers: authHeaders(),
                body: JSON.stringify({
                    displayColumns: orderedMarathon,
                    displayColumnsLab: orderedLab,
                    displayMode,
                }),
            });
            if (res.ok) {
                showToast(language === 'th' ? 'บันทึกสำเร็จ' : 'Settings saved', 'success');
            } else {
                showToast(language === 'th' ? 'บันทึกล้มเหลว' : 'Save failed', 'error');
            }
        } catch {
            showToast('Error saving', 'error');
        } finally { setSaving(false); }
    };

    // Sample data per mode
    const marathonSample: Record<string, string> = {
        rank: '1', genRank: '1', catRank: '1', award: 'Overall 1', awards: 'Overall Result 1', runner: 'John Doe', sex: 'M',
        status: 'FINISH', gunTime: '1:23:45', netTime: '1:22:30', genNet: '1',
        gunPace: '5:30', netPace: '5:25', finish: '120', genFin: '55', progress: '100%',
        chipCode: '026F86D3', printingCode: 'AF755693', splitNo: '3',
        splitName: 'CP2', splitTime: '0:25:10', splitPace: '5:20',
        distFromStart: '15.0', gunTimeMs: '5025000', netTimeMs: '4950000',
        totalGunTime: '1:23:45', totalNetTime: '1:22:30',
        supplement: 'S1', cutOff: 'OK',
        legTime: '0:25:10', legPace: '5:20', legDistance: '5.0', lagMs: '1200',
        nextStation: '→ CP2 (≈33m)',
    };
    const labSample: Record<string, string> = {
        rank: '1', runner: 'John Doe', sex: 'M', laps: '12',
        bestLap: '0:01:19', avgLap: '0:01:21', lastLap: '0:01:16',
        totalTime: '0:16:40', lastPass: '17:16:40', lapPace: '3:20',
        status: 'FINISH', progress: '100%',
    };

    const MONOSPACE_KEYS = ['gunTime', 'netTime', 'gunPace', 'netPace', 'bestLap', 'avgLap', 'lastLap', 'totalTime', 'lapPace', 'chipCode', 'printingCode', 'splitTime', 'splitPace', 'gunTimeMs', 'netTimeMs', 'totalGunTime', 'totalNetTime', 'legTime', 'legPace', 'lagMs'];

    const renderBox = (mode: DisplayMode) => {
        const isActive = displayMode === mode;
        const columns = mode === 'marathon' ? MARATHON_COLUMNS : LAB_COLUMNS;
        const toggleableKeys = mode === 'marathon' ? MARATHON_TOGGLEABLE : LAB_TOGGLEABLE;
        const quickDefaultKeys = mode === 'marathon' ? MARATHON_PUBLIC_KEYS.filter(key => toggleableKeys.includes(key)) : [];
        const dropdownKeys = mode === 'marathon' ? toggleableKeys.filter(key => !quickDefaultKeys.includes(key)) : toggleableKeys;
        const currentOrder = mode === 'marathon' ? colOrder : colOrderLab;
        const currentSelected = mode === 'marathon' ? selectedCols : selectedColsLab;
        const sampleData = mode === 'marathon' ? marathonSample : labSample;
        const colDef = (key: string) => columns.find(c => c.key === key)!;
        const borderColor = isActive ? (mode === 'marathon' ? '#3b82f6' : '#8b5cf6') : '#dee2e6';
        const headerBg = isActive ? (mode === 'marathon' ? '#eff6ff' : '#f5f3ff') : '#f8fafc';
        const isDropdownOpen = dropdownOpen === mode;

        // Only show enabled columns + fixed columns in the table
        const visibleOrder = currentOrder.filter(key => {
            const col = colDef(key);
            return col.fixed || currentSelected.includes(key);
        });

        const enabledCount = currentSelected.filter(k => dropdownKeys.includes(k)).length;

        return (
            <div style={{
                border: `2px solid ${borderColor}`, borderRadius: 10, marginBottom: 20,
                opacity: isActive ? 1 : 0.6, transition: 'all 0.3s', position: 'relative',
            }}>
                {/* Box header with radio + dropdown button */}
                <div style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    padding: '10px 16px', background: headerBg, borderBottom: `1px solid ${borderColor}`,
                    borderRadius: '8px 8px 0 0',
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                            <input
                                type="radio"
                                name="displayMode"
                                checked={isActive}
                                onChange={() => setDisplayMode(mode)}
                                style={{ width: 18, height: 18, accentColor: mode === 'marathon' ? '#3b82f6' : '#8b5cf6' }}
                            />
                            <span style={{ fontSize: 14, fontWeight: 700, color: isActive ? '#1e293b' : '#94a3b8' }}>
                                {mode === 'marathon'
                                    ? (language === 'th' ? 'Marathon' : 'Marathon')
                                    : (language === 'th' ? 'Lab' : 'Lab')}
                            </span>
                        </label>
                        {isActive && (
                            <span style={{ fontSize: 10, background: mode === 'marathon' ? '#3b82f6' : '#8b5cf6', color: '#fff', padding: '2px 8px', borderRadius: 10, fontWeight: 700 }}>
                                {language === 'th' ? 'ใช้งานอยู่' : 'Active'}
                            </span>
                        )}
                    </div>

                    {/* Dropdown button */}
                    <div style={{ position: 'relative' }} ref={isDropdownOpen ? dropdownRef : undefined}>
                        <button
                            onClick={() => setDropdownOpen(isDropdownOpen ? null : mode)}
                            style={{
                                display: 'flex', alignItems: 'center', gap: 6,
                                padding: '6px 14px', border: `1px solid ${isActive ? (mode === 'marathon' ? '#93c5fd' : '#c4b5fd') : '#d1d5db'}`,
                                borderRadius: 8, background: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                                color: isActive ? (mode === 'marathon' ? '#2563eb' : '#7c3aed') : '#6b7280',
                            }}
                        >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7" />
                                <path d="M9 12l2 2 4-4" />
                            </svg>
                            {language === 'th' ? 'เลือกคอลัมน์' : 'Columns'}
                            <span style={{ fontSize: 10, background: '#e2e8f0', padding: '1px 6px', borderRadius: 8, fontWeight: 700 }}>
                                {enabledCount}/{toggleableKeys.length}
                            </span>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" style={{ transform: isDropdownOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}>
                                <polyline points="6 9 12 15 18 9" />
                            </svg>
                        </button>

                        {/* Dropdown panel */}
                        {isDropdownOpen && (
                            <div style={{
                                position: 'absolute', top: '100%', right: 0, zIndex: 50,
                                marginTop: 4, width: 280, maxHeight: 400, overflowY: 'auto',
                                background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10,
                                boxShadow: '0 10px 25px rgba(0,0,0,0.15)',
                            }}>
                                {/* Quick actions */}
                                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 12px', borderBottom: '1px solid #f1f5f9', alignItems: 'center' }}>
                                    <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }}>
                                        {language === 'th' ? 'คอลัมน์ที่แสดง' : 'Visible Columns'}
                                    </span>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        <button onClick={() => mode === 'marathon' ? setSelectedCols(prev => Array.from(new Set([...prev, ...dropdownKeys]))) : setSelectedColsLab([...dropdownKeys])} style={{ fontSize: 10, padding: '2px 8px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 4, cursor: 'pointer', color: '#2563eb', fontWeight: 600 }}>
                                            {language === 'th' ? 'เลือกทั้งหมด' : 'All'}
                                        </button>
                                        <button onClick={() => mode === 'marathon' ? setSelectedCols(prev => prev.filter(k => !dropdownKeys.includes(k))) : setSelectedColsLab(prev => prev.filter(k => !dropdownKeys.includes(k)))} style={{ fontSize: 10, padding: '2px 8px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 4, cursor: 'pointer', color: '#64748b', fontWeight: 600 }}>
                                            {language === 'th' ? 'ยกเลิก' : 'None'}
                                        </button>
                                    </div>
                                </div>
                                {/* Column items */}
                                <div style={{ padding: '4px 0' }}>
                                    {dropdownKeys.map(key => {
                                        const col = colDef(key);
                                        const isOn = currentSelected.includes(key);
                                        return (
                                            <label
                                                key={key}
                                                style={{
                                                    display: 'flex', alignItems: 'center', gap: 10,
                                                    padding: '7px 14px', cursor: 'pointer', fontSize: 12,
                                                    background: isOn ? '#f0f9ff' : 'transparent',
                                                    transition: 'background 0.15s',
                                                }}
                                                onMouseEnter={e => (e.currentTarget.style.background = isOn ? '#dbeafe' : '#f8fafc')}
                                                onMouseLeave={e => (e.currentTarget.style.background = isOn ? '#f0f9ff' : 'transparent')}
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={isOn}
                                                    onChange={() => toggleColumn(key, mode)}
                                                    style={{ width: 15, height: 15, accentColor: mode === 'marathon' ? '#3b82f6' : '#8b5cf6', cursor: 'pointer' }}
                                                />
                                                <span style={{ fontWeight: isOn ? 600 : 400, color: isOn ? '#1e293b' : '#94a3b8' }}>
                                                    {language === 'th' ? col.thLabelTh : col.thLabel}
                                                </span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* Order strip — big drag targets for every visible column, fixed ones
                    included. Same array as the table preview, just easier to grab. */}
                {visibleOrder.length > 0 && (
                    <div style={{ padding: '12px 16px 0' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                            <span style={{ fontSize: 11.5, fontWeight: 800, color: '#0f172a' }}>
                                {language === 'th' ? 'ลำดับคอลัมน์ (ซ้าย → ขวา)' : 'Column order (left → right)'}
                            </span>
                            <span style={{ fontSize: 11, color: '#64748b' }}>
                                {language === 'th' ? 'ลากสลับตำแหน่ง หรือกดลูกศร' : 'Drag to reorder, or use the arrows'}
                            </span>
                            <button
                                type="button"
                                onClick={() => resetOrder(mode)}
                                style={{
                                    marginLeft: 'auto', fontSize: 11, fontWeight: 700, padding: '4px 10px',
                                    border: '1px solid #cbd5e1', borderRadius: 6, background: '#fff',
                                    color: '#475569', cursor: 'pointer',
                                }}
                            >
                                {language === 'th' ? 'รีเซ็ตลำดับ' : 'Reset order'}
                            </button>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {visibleOrder.map((key, idx) => {
                                const col = colDef(key);
                                const isFixed = !!col.fixed;
                                const isDragging = draggingKey === key;
                                const isTarget = dropTargetKey === key && !isDragging;
                                return (
                                    <div
                                        key={key}
                                        draggable
                                        onDragStart={e => handleDragStart(e, key)}
                                        onDragEnter={() => handleDragEnter(mode, key)}
                                        onDragEnd={handleDragEnd}
                                        onDragOver={e => e.preventDefault()}
                                        onDrop={e => { e.preventDefault(); handleDragEnd(); }}
                                        style={{
                                            display: 'inline-flex', alignItems: 'center', gap: 4,
                                            padding: '5px 6px 5px 8px', borderRadius: 8,
                                            border: `1px solid ${isTarget ? '#f97316' : (isFixed ? '#86efac' : '#bfdbfe')}`,
                                            background: isDragging ? '#fff7ed' : (isFixed ? '#f0fdf4' : '#eff6ff'),
                                            color: isFixed ? '#166534' : '#1e40af',
                                            fontSize: 12, fontWeight: 700,
                                            cursor: isDragging ? 'grabbing' : 'grab',
                                            opacity: isDragging ? 0.5 : 1,
                                            transition: 'opacity 0.15s ease, border-color 0.15s ease, background 0.15s ease',
                                            userSelect: 'none',
                                        }}
                                    >
                                        <span style={{ opacity: 0.5, fontSize: 11, letterSpacing: -1 }}>⋮⋮</span>
                                        <span style={{
                                            minWidth: 16, textAlign: 'center', fontSize: 10, fontWeight: 800,
                                            color: '#64748b', background: '#fff', borderRadius: 4, padding: '0 3px',
                                        }}>{idx + 1}</span>
                                        {ADMIN_CHIP_LABELS[key] ? (language === 'th' ? ADMIN_CHIP_LABELS[key].th : ADMIN_CHIP_LABELS[key].en) : (language === 'th' ? col.thLabelTh : col.thLabel)}
                                        <span style={{ display: 'inline-flex', gap: 2, marginLeft: 2 }}>
                                            {([-1, 1] as const).map(dir => (
                                                <button
                                                    key={dir}
                                                    type="button"
                                                    onClick={() => nudgeColumn(mode, key, dir, visibleOrder)}
                                                    disabled={dir === -1 ? idx === 0 : idx === visibleOrder.length - 1}
                                                    title={dir === -1
                                                        ? (language === 'th' ? 'เลื่อนไปซ้าย' : 'Move left')
                                                        : (language === 'th' ? 'เลื่อนไปขวา' : 'Move right')}
                                                    style={{
                                                        width: 18, height: 18, lineHeight: '16px', padding: 0,
                                                        border: '1px solid #cbd5e1', borderRadius: 4, background: '#fff',
                                                        color: '#475569', fontSize: 10, fontWeight: 800,
                                                        cursor: 'pointer',
                                                        opacity: (dir === -1 ? idx === 0 : idx === visibleOrder.length - 1) ? 0.3 : 1,
                                                    }}
                                                >
                                                    {dir === -1 ? '‹' : '›'}
                                                </button>
                                            ))}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}

                {/* Table preview — only shows enabled columns */}
                <div style={{ overflowX: 'auto', padding: '12px 16px 16px' }}>
                    {visibleOrder.length === 0 ? (
                        <div style={{ textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13 }}>
                            {language === 'th' ? 'ไม่มีคอลัมน์ที่เลือก — กดปุ่ม "เลือกคอลัมน์" เพื่อเปิดคอลัมน์' : 'No columns selected — click "Columns" to enable'}
                        </div>
                    ) : (
                        <table style={{ width: '100%', minWidth: 600, textAlign: 'left', borderCollapse: 'collapse', tableLayout: 'fixed', border: '1px solid #e5e7eb', borderRadius: 6 }}>
                            <thead>
                                <tr style={{ fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
                                    {visibleOrder.map(key => {
                                        const col = colDef(key);
                                        const isFixed = !!col.fixed;
                                        const isDragging = draggingKey === key;
                                        return (
                                            <th key={key} draggable
                                                onDragStart={e => handleDragStart(e, key)}
                                                onDragEnter={() => handleDragEnter(mode, key)}
                                                onDragEnd={handleDragEnd}
                                                onDragOver={e => e.preventDefault()}
                                                onDrop={e => { e.preventDefault(); handleDragEnd(); }}
                                                style={{
                                                    padding: '10px 5px', textAlign: col.align, width: col.width,
                                                    cursor: isDragging ? 'grabbing' : 'grab',
                                                    opacity: isDragging ? 0.5 : 1,
                                                    background: isDragging ? '#fff7ed' : (isFixed ? '#ecfdf5' : '#eff6ff'),
                                                    outline: isDragging ? '2px dashed #f97316' : 'none',
                                                    outlineOffset: -2,
                                                    transition: 'opacity 0.15s ease, background 0.15s ease',
                                                    userSelect: 'none', position: 'relative',
                                                }}>
                                                <div style={{ position: 'absolute', top: 1, right: 1, opacity: 0.4, fontSize: 7 }}>⋮⋮</div>
                                                <span style={{ color: isFixed ? '#16a34a' : '#1e40af' }}>{language === 'th' ? col.thLabelTh : col.thLabel}</span>
                                            </th>
                                        );
                                    })}
                                </tr>
                            </thead>
                            <tbody>
                                {[1, 2, 3].map(rowIdx => (
                                    <tr key={rowIdx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                        {visibleOrder.map(key => {
                                            const col = colDef(key);
                                            let cellContent = sampleData[key] || '-';
                                            if (key === 'rank') cellContent = String(rowIdx);
                                            if (key === 'runner') cellContent = ['John Doe', 'Jane Smith', 'Bob Runner'][rowIdx - 1];
                                            if (key === 'laps') cellContent = String([12, 8, 3][rowIdx - 1]);
                                            if (key === 'sex') cellContent = rowIdx === 2 ? 'F' : 'M';
                                            if (key === 'status') {
                                                const statuses = mode === 'marathon' ? ['FINISH', 'RACING', 'DNS'] : ['FINISH', 'RACING', 'LAP 3'];
                                                const colors = ['#22c55e', '#f97316', mode === 'marathon' ? '#dc2626' : '#3b82f6'];
                                                return (
                                                    <td key={key} style={{ padding: '8px 5px', width: col.width }}>
                                                        <span style={{ display: 'inline-block', padding: '2px 7px', borderRadius: 3, fontWeight: 700, fontSize: 10, color: '#fff', background: colors[rowIdx - 1] }}>
                                                            {statuses[rowIdx - 1]}
                                                        </span>
                                                    </td>
                                                );
                                            }
                                            if (key === 'progress') {
                                                const pcts = [100, 60, 25];
                                                return (
                                                    <td key={key} style={{ padding: '8px 5px', textAlign: 'right', width: col.width }}>
                                                        <span style={{ fontSize: 11, fontWeight: 700 }}>{pcts[rowIdx - 1]}%</span>
                                                    </td>
                                                );
                                            }
                                            return (
                                                <td key={key} style={{
                                                    padding: '8px 5px', textAlign: col.align, width: col.width,
                                                    fontSize: 11, fontWeight: key === 'runner' ? 700 : 500,
                                                    color: key === 'runner' ? '#1e293b' : '#64748b',
                                                    fontFamily: MONOSPACE_KEYS.includes(key) ? 'monospace' : 'inherit',
                                                    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                                                }}>
                                                    {cellContent}
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    <p style={{ fontSize: 10, color: '#aaa', margin: '8px 0 0', fontStyle: 'italic' }}>
                        {language === 'th'
                            ? '* ติ๊กถูกใน Dropdown = เปิดการมองเห็นในหน้า Events + เพิ่มในตาราง  |  ลากหัวคอลัมน์ได้ทุกคอลัมน์ (สีเขียว = ปิดไม่ได้ แต่ย้ายได้)  |  ลำดับที่จัดไว้จะไปแสดงที่หน้า /event หลังกดบันทึก'
                            : '* Check in Dropdown = visible on Events page + added to table  |  Every header is draggable (green = always shown, still movable)  |  The saved order is what /event renders'}
                    </p>
                </div>
            </div>
        );
    };

    return (
        <AdminLayout breadcrumbItems={[{ label: 'การแสดงผล', labelEn: 'Display Settings' }]}>
            {/* Toast */}
            {toast && (
                <div style={{
                    position: 'fixed', top: 20, right: 20, zIndex: 9999,
                    padding: '12px 24px', borderRadius: 8, color: '#fff', fontWeight: 600,
                    background: toast.type === 'success' ? '#22c55e' : '#ef4444',
                    boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                }}>
                    {toast.message}
                </div>
            )}

            <div className="content-box">
                {loading ? (
                    <div style={{ textAlign: 'center', padding: 30, color: '#999', fontSize: 13 }}>
                        {language === 'th' ? 'กำลังโหลด...' : 'Loading...'}
                    </div>
                ) : !campaign ? (
                    <div style={{ textAlign: 'center', padding: 30, color: '#999', fontSize: 13 }}>
                        {language === 'th' ? 'ไม่พบแคมเปญที่กดดาว — กรุณากดดาวเลือกกิจกรรมก่อน' : 'No featured campaign — please star a campaign first'}
                    </div>
                ) : (
                    <>
                        {/* Campaign badge */}
                        <div style={{ marginBottom: 16 }}>
                            <p style={{ fontSize: 12, color: '#888', margin: '0 0 8px 0' }}>
                                {language === 'th'
                                    ? 'เลือกโหมดการแสดงผล แล้วกดปุ่ม "เลือกคอลัมน์" เพื่อเปิด/ปิดคอลัมน์ที่ต้องการ'
                                    : 'Select a display mode and click "Columns" to toggle column visibility'}
                            </p>
                            <div style={{ padding: '8px 12px', background: '#eff6ff', borderRadius: 6, border: '1px solid #bfdbfe', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <i className="fas fa-star" style={{ color: '#f59e0b', fontSize: 12 }} />
                                <span style={{ fontSize: 12, fontWeight: 700, color: '#1e40af' }}>{campaign.name}</span>
                            </div>
                        </div>

                        <div style={{ marginBottom: 16, padding: '12px 14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10 }}>
                            <div style={{ fontSize: 12, fontWeight: 800, color: '#0f172a', marginBottom: 8 }}>
                                {language === 'th' ? 'คอลัมน์เริ่มต้นสำหรับผู้ชมทั่วไป (ไม่ต้อง Login)' : 'Default public columns (visible without login)'}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                {MARATHON_PUBLIC_KEYS.map((key) => {
                                    const col = MARATHON_COLUMNS.find(item => item.key === key);
                                    if (!col) return null;
                                    const isOn = selectedCols.includes(key);
                                    return (
                                        <button
                                            key={key}
                                            type="button"
                                            onClick={() => toggleColumn(key, 'marathon')}
                                            style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: 6,
                                                padding: '8px 12px',
                                                borderRadius: 999,
                                                border: `1px solid ${isOn ? '#22c55e' : '#cbd5e1'}`,
                                                background: isOn ? '#dcfce7' : '#fff',
                                                color: isOn ? '#166534' : '#475569',
                                                fontSize: 12,
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                            }}
                                        >
                                            <span style={{ width: 16, height: 16, borderRadius: 999, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: isOn ? '#22c55e' : '#e2e8f0', color: isOn ? '#fff' : '#64748b', fontSize: 10, fontWeight: 800 }}>
                                                {isOn ? '✓' : '+'}
                                            </span>
                                            {ADMIN_CHIP_LABELS[key]
                                                ? (language === 'th' ? ADMIN_CHIP_LABELS[key].th : ADMIN_CHIP_LABELS[key].en)
                                                : (language === 'th' ? col.thLabelTh : col.thLabel)}
                                        </button>
                                    );
                                })}
                            </div>
                            <div style={{ margin: '10px 0 0', padding: '8px 10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, fontSize: 11, color: '#78350f', lineHeight: 1.6 }}>
                                <div style={{ fontWeight: 800, marginBottom: 2 }}>
                                    {language === 'th' ? 'คอลัมน์รางวัล — เลือกแบบที่จะให้ผู้ชมเห็น (เปิดแบบเดียวหรือทั้งสองแบบก็ได้)' : 'Award columns — pick which one viewers see (one or both)'}
                                </div>
                                {(['awards', 'award'] as const).map(k => (
                                    <div key={k}>
                                        <strong>{selectedCols.includes(k) ? '✓' : '○'}</strong> {language === 'th' ? AWARD_COLUMN_HINTS[k].th : AWARD_COLUMN_HINTS[k].en}
                                    </div>
                                ))}
                            </div>
                            <p style={{ fontSize: 11, color: '#64748b', margin: '8px 0 0' }}>
                                {language === 'th' ? 'คอลัมน์อื่นนอกเหนือจากนี้ จะแสดงเฉพาะผู้ใช้ที่ Login แล้วเท่านั้น' : 'Any extra columns beyond these will be shown only to logged-in users.'}
                            </p>
                        </div>

                        {/* Marathon Box */}
                        {renderBox('marathon')}

                        {/* Lab Box */}
                        {renderBox('lab')}

                        {/* Save */}
                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
                            <button
                                className="btn"
                                onClick={handleSave}
                                disabled={saving}
                                style={{
                                    background: '#00a65a', fontSize: 13, padding: '8px 28px',
                                    fontWeight: 700, opacity: saving ? 0.6 : 1,
                                }}
                            >
                                {saving
                                    ? (language === 'th' ? 'กำลังบันทึก...' : 'Saving...')
                                    : (language === 'th' ? 'บันทึกการตั้งค่า' : 'Save Settings')}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </AdminLayout>
    );
}
