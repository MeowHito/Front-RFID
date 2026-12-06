'use client';

import { useEffect, useState, useCallback } from 'react';
import { useLanguage } from '@/lib/language-context';
import { authHeaders } from '@/lib/authHeaders';
import AdminLayout from '../../AdminLayout';
import CutoffDateTimePicker from '@/components/CutoffDateTimePicker';
import '../../admin.css';

interface RaceCategory {
    name: string;
    distance?: string;
    startTime?: string;
    remoteEventNo?: string;
}

interface CampaignEvent {
    _id: string;
    name?: string;
    rfidEventId?: number;
}

interface Campaign {
    _id: string;
    name: string;
    nameTh?: string;
    nameEn?: string;
    eventDate?: string;
    categories?: RaceCategory[];
}

interface Checkpoint {
    _id: string;
    uuid: string;
    campaignId: string;
    name: string;
    type: string; // 'start' | 'checkpoint' | 'finish'
    orderNum: number;
    active: boolean;
    description?: string;
    readerId?: string;
    kmCumulative?: number; // LEGACY (global). Per-distance KM lives in kmCumulativeByDistance.
    kmCumulativeByDistance?: Record<string, number>; // key: category name, value: cumulative KM
    cutoffTime?: string; // LEGACY (global). Per-distance cutoffs live in cutoffTimes.
    cutoffTimes?: Record<string, string>; // key: category name, value: ISO datetime
    distanceMappings?: string[];
}

interface ManualRunner {
    _id: string;
    eventId: string;
    bib: string;
    firstName: string;
    lastName: string;
    firstNameTh?: string;
    lastNameTh?: string;
    category: string;
    status: string;
    gunTimeStr?: string;
    gunTime?: number;
    elapsedTime?: number;
    latestCheckpoint?: string;
    timeInput: string;
}

export default function RouteMappingPage() {
    const { language } = useLanguage();
    const [campaign, setCampaign] = useState<Campaign | null>(null);
    const [categories, setCategories] = useState<RaceCategory[]>([]);
    const [selectedCategory, setSelectedCategory] = useState<string>('');
    const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
    const [events, setEvents] = useState<CampaignEvent[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadingCps, setLoadingCps] = useState(false);
    const [saving, setSaving] = useState(false);
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const [dirtyIds, setDirtyIds] = useState<Set<string>>(new Set());

    // Popup state for selecting checkpoints from inventory per distance
    const [pickerOpen, setPickerOpen] = useState(false);
    const [pickerSelectedIds, setPickerSelectedIds] = useState<Set<string>>(new Set());

    // Drag-and-drop reorder state (per distance view)
    const [dragIdx, setDragIdx] = useState<number | null>(null);
    const [overIdx, setOverIdx] = useState<number | null>(null);
    const [cutoffPickerCpId, setCutoffPickerCpId] = useState<string | null>(null);
    const [cutoffPickerAnchor, setCutoffPickerAnchor] = useState<DOMRect | null>(null);

    // Delete confirmation modal state
    const [deleteConfirm, setDeleteConfirm] = useState<{ open: boolean; checkpoint: Checkpoint | null }>({
        open: false,
        checkpoint: null,
    });

    const hasUnsavedChanges = dirtyIds.size > 0;
    const [syncing, setSyncing] = useState(false);

    // Manual Start state
    const [manualStartOpen, setManualStartOpen] = useState(false);
    const [manualRunners, setManualRunners] = useState<ManualRunner[]>([]);
    const [manualSelectedIds, setManualSelectedIds] = useState<Set<string>>(new Set());
    const [manualLoading, setManualLoading] = useState(false);
    const [manualSaving, setManualSaving] = useState(false);
    const [manualSelectAll, setManualSelectAll] = useState(false);
    // runnerId → Set of checkpoint _ids that are ticked
    const [manualCpChecks, setManualCpChecks] = useState<Record<string, string[]>>({});

    const showToast = (message: string, type: 'success' | 'error') => {
        setToast({ message, type });
        setTimeout(() => setToast(null), 3000);
    };

    const parseTimeToMs = (timeStr: string): number => {
        if (!timeStr?.trim()) return 0;
        const parts = timeStr.trim().split(':').map(s => parseInt(s, 10) || 0);
        if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
        if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
        return 0;
    };

    const msToTimeStr = (ms: number): string => {
        if (!ms || ms <= 0) return '';
        const s = Math.floor(ms / 1000);
        return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    };

    const markDirty = useCallback((cpId: string) => {
        setDirtyIds(prev => { const n = new Set(prev); n.add(cpId); return n; });
    }, []);

    // Sync checkpoints from RaceTiger for the ONE distance being configured.
    // scope=checkpoints + category means: no runner re-import, no event/category writes,
    // no timing-record changes, and no other distance's checkpoint layout is touched.
    const handleSyncFromRaceTiger = async () => {
        if (!campaign?._id) return;
        if (!selectedCategory) {
            showToast(language === 'th' ? 'กรุณาเลือกระยะทางก่อน' : 'Please select a distance first', 'error');
            return;
        }
        if (hasUnsavedChanges && !confirm(
            language === 'th'
                ? `มีการเปลี่ยนแปลงที่ยังไม่บันทึก การ Sync จะทับค่าของระยะ ${selectedCategory} ต้องการ Sync หรือไม่?`
                : `Unsaved changes for ${selectedCategory} will be overwritten. Sync anyway?`
        )) return;
        setSyncing(true);
        try {
            const q = new URLSearchParams({ id: campaign._id, scope: 'checkpoints', category: selectedCategory });
            const res = await fetch(`/api/sync/import-events?${q.toString()}`, { method: 'POST', headers: authHeaders() });
            const result = await res.json().catch(() => null);
            if (!res.ok) throw new Error(result?.error || 'Sync failed');
            const cp = (result?.data || result)?.checkpoints;
            const names: string[] = Array.isArray(cp?.checkpoints) ? cp.checkpoints : [];
            showToast(
                language === 'th'
                    ? `Sync ระยะ ${selectedCategory} สำเร็จ! ${names.length} จุด: ${names.join(' → ')}`
                    : `Synced ${selectedCategory}! ${names.length} checkpoints: ${names.join(' → ')}`,
                'success'
            );
            await loadCheckpoints(campaign._id);
        } catch (err) {
            showToast(
                (err as Error)?.message || (language === 'th' ? 'Sync ไม่สำเร็จ' : 'Sync failed'),
                'error'
            );
        } finally {
            setSyncing(false);
        }
    };

    // Manual Start handlers
    const handleOpenManualStart = async () => {
        if (!campaign?._id || !selectedCategory) {
            showToast(language === 'th' ? 'กรุณาเลือกระยะทางก่อน' : 'Please select a distance first', 'error');
            return;
        }
        setManualStartOpen(true);
        setManualLoading(true);
        setManualSelectedIds(new Set());
        setManualSelectAll(false);
        setManualCpChecks({});
        try {
            const params = new URLSearchParams({
                campaignId: campaign._id,
                category: selectedCategory,
                limit: '2000',
                sortBy: 'bib',
                sortOrder: 'asc',
            });
            const res = await fetch(`/api/runners/paged?${params.toString()}`);
            const json = await res.json();
            const list: any[] = json.data || json || [];
            setManualRunners(list.map((r: any) => ({
                _id: r._id,
                eventId: String(r.eventId || ''),
                bib: r.bib,
                firstName: r.firstName,
                lastName: r.lastName,
                firstNameTh: r.firstNameTh,
                lastNameTh: r.lastNameTh,
                category: r.category,
                status: r.status || 'not_started',
                gunTimeStr: r.gunTimeStr,
                gunTime: r.gunTime,
                elapsedTime: r.elapsedTime,
                latestCheckpoint: r.latestCheckpoint,
                timeInput: r.gunTimeStr || msToTimeStr(r.gunTime || r.elapsedTime || 0) || '',
            })));
        } catch {
            showToast(language === 'th' ? 'โหลดรายชื่อไม่สำเร็จ' : 'Failed to load runners', 'error');
            setManualStartOpen(false);
        } finally {
            setManualLoading(false);
        }
    };

    const handleManualToggleAll = () => {
        if (manualSelectAll) {
            setManualSelectedIds(new Set());
            setManualSelectAll(false);
        } else {
            setManualSelectedIds(new Set(manualRunners.map(r => r._id)));
            setManualSelectAll(true);
        }
    };

    const handleManualToggleRunner = (id: string) => {
        setManualSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) {
                next.delete(id);
                if (manualSelectAll) setManualSelectAll(false);
            } else {
                next.add(id);
            }
            return next;
        });
    };

    const handleManualTimeChange = (id: string, value: string, currentSelectedIds: Set<string>, isSelectAll: boolean) => {
        if (isSelectAll && currentSelectedIds.has(id)) {
            setManualRunners(prev => prev.map(r =>
                currentSelectedIds.has(r._id) ? { ...r, timeInput: value } : r
            ));
        } else {
            setManualRunners(prev => prev.map(r => r._id === id ? { ...r, timeInput: value } : r));
        }
    };

    const handleManualBulkStatus = (status: string) => {
        setManualRunners(prev => prev.map(r =>
            manualSelectedIds.has(r._id) ? { ...r, status } : r
        ));
    };

    const handleManualCpToggle = (runnerId: string, cpId: string) => {
        const selectedIds = manualSelectedIds;
        setManualCpChecks(prev => {
            const current = prev[runnerId] || [];
            const isNowTicked = !current.includes(cpId);
            // If this runner is selected, propagate to all selected runners
            if (selectedIds.has(runnerId)) {
                const updates: Record<string, string[]> = {};
                selectedIds.forEach(id => {
                    const runnerCps = prev[id] || [];
                    updates[id] = isNowTicked
                        ? (runnerCps.includes(cpId) ? runnerCps : [...runnerCps, cpId])
                        : runnerCps.filter(c => c !== cpId);
                });
                return { ...prev, ...updates };
            }
            return {
                ...prev,
                [runnerId]: isNowTicked ? [...current, cpId] : current.filter(id => id !== cpId),
            };
        });
    };

    const handleManualSave = async () => {
        if (manualSelectedIds.size === 0) {
            showToast(language === 'th' ? 'กรุณาเลือกนักวิ่งก่อน' : 'Please select runners first', 'error');
            return;
        }
        setManualSaving(true);

        // Build race start datetime from campaign eventDate + category startTime
        const selectedCat = categories.find(c => c.name === selectedCategory);
        const startTimeStr = selectedCat?.startTime || '00:00';
        const [startH, startM] = startTimeStr.split(':').map(s => parseInt(s, 10) || 0);
        const campaignDate = campaign?.eventDate ? new Date(campaign.eventDate) : new Date();
        const raceStart = new Date(
            campaignDate.getFullYear(), campaignDate.getMonth(), campaignDate.getDate(),
            startH, startM, 0, 0
        );
        const raceStartMs = raceStart.getTime();

        // Sorted checkpoints for the selected distance
        const cpsSorted = visibleCheckpoints.slice().sort((a, b) => a.orderNum - b.orderNum);
        const totalCps = cpsSorted.length;

        const selectedRunners = manualRunners.filter(r => manualSelectedIds.has(r._id));
        let ok = 0, fail = 0;

        const saveOneRunner = async (runner: ManualRunner) => {
            try {
                const gunTimeMs = parseTimeToMs(runner.timeInput);
                const tickedCpIds = manualCpChecks[runner._id] || [];
                const tickedCps = cpsSorted.filter(cp => tickedCpIds.includes(cp._id));

                // Step 1: if any ticked CPs or gunTime set, pre-set startTime so processScan
                //         can calculate correct elapsedTime for each timing record
                if ((tickedCps.length > 0 || gunTimeMs > 0) && runner.eventId) {
                    await fetch(`/api/runners/${runner._id}`, {
                        method: 'PUT',
                        headers: authHeaders(),
                        body: JSON.stringify({ startTime: raceStart.toISOString() }),
                    });
                }

                // Step 2: create a timing record for each ticked checkpoint (sequential)
                for (const cp of tickedCps) {
                    if (!runner.eventId) continue;
                    const cpIdx = cpsSorted.findIndex(c => c._id === cp._id);
                    let scanTimeMs = raceStartMs;
                    if (cp.type === 'start') {
                        scanTimeMs = raceStartMs;
                    } else if (cp.type === 'finish' && gunTimeMs > 0) {
                        scanTimeMs = raceStartMs + gunTimeMs;
                    } else if (gunTimeMs > 0 && totalCps > 1 && cpIdx > 0) {
                        const fraction = cpIdx / (totalCps - 1);
                        scanTimeMs = raceStartMs + Math.floor(fraction * gunTimeMs);
                    }
                    await fetch('/api/timing/scan', {
                        method: 'POST',
                        headers: authHeaders(),
                        body: JSON.stringify({
                            eventId: runner.eventId,
                            bib: runner.bib,
                            checkpoint: cp.name,
                            scanTime: new Date(scanTimeMs).toISOString(),
                            note: 'manual',
                        }),
                    });
                }

                // Step 3: final runner update — explicit set of all fields so event/runner pages
                //         reflect the correct checkpoint, time and status without waiting for
                //         an auto-refresh cycle.
                const lastTickedCp = tickedCps.length > 0 ? tickedCps[tickedCps.length - 1] : null;
                const payload: Record<string, unknown> = {
                    status: runner.status,
                    isManualStatus: true,
                    statusChangedBy: 'manual-start',
                };
                // latestCheckpoint — drives the checkpoint badge in event-page status column
                if (lastTickedCp) {
                    payload.latestCheckpoint = lastTickedCp.name;
                    payload.passedCount = tickedCps.length;
                    payload.isStarted = true;
                }
                if (gunTimeMs > 0) {
                    payload.gunTime = gunTimeMs;
                    payload.gunTimeStr = runner.timeInput.trim();
                    payload.elapsedTime = gunTimeMs;
                    payload.startTime = raceStart.toISOString();
                    if (runner.status === 'finished') {
                        payload.finishTime = new Date(raceStartMs + gunTimeMs).toISOString();
                        payload.netTime = gunTimeMs;
                        // latestCheckpoint for finished = FINISH checkpoint if it exists
                        const finishCp = cpsSorted.find(c => c.type === 'finish');
                        if (finishCp && !lastTickedCp) {
                            payload.latestCheckpoint = finishCp.name;
                        }
                    }
                }
                const res = await fetch(`/api/runners/${runner._id}`, {
                    method: 'PUT',
                    headers: authHeaders(),
                    body: JSON.stringify(payload),
                });
                if (!res.ok) throw new Error('Failed');
                return { success: true };
            } catch {
                return { success: false };
            }
        };

        const results = await Promise.all(selectedRunners.map(saveOneRunner));
        ok = results.filter(r => r.success).length;
        fail = results.filter(r => !r.success).length;
        setManualSaving(false);
        if (fail === 0) {
            showToast(language === 'th' ? `บันทึกสำเร็จ ${ok} คน` : `Saved ${ok} runner(s)`, 'success');
            setManualStartOpen(false);
        } else {
            showToast(language === 'th' ? `สำเร็จ ${ok} คน, ล้มเหลว ${fail} คน` : `Saved ${ok}, failed ${fail}`, 'error');
        }
    };

    // Load featured campaign
    useEffect(() => {
        async function loadFeatured() {
            try {
                const fRes = await fetch('/api/campaigns/featured', { cache: 'no-store', headers: authHeaders() });
                if (!fRes.ok) throw new Error('No featured');
                const data = await fRes.json();
                if (data && data._id) {
                    setCampaign(data);
                    const cats = data.categories || [];
                    setCategories(cats);
                    if (cats.length > 0) {
                        setSelectedCategory(cats[0].name);
                    }
                }
            } catch {
                setCampaign(null);
            } finally {
                setLoading(false);
            }
        }
        loadFeatured();
    }, []);

    // Load checkpoints when campaign is available
    const loadCheckpoints = useCallback(async (campaignId: string) => {
        setLoadingCps(true);
        try {
            const res = await fetch(`/api/checkpoints/campaign/${campaignId}`, { cache: 'no-store', headers: authHeaders() });
            const json = await res.json();
            const list: Checkpoint[] = Array.isArray(json) ? json : [];
            list.sort((a, b) => a.orderNum - b.orderNum);
            setCheckpoints(list);
            setDirtyIds(new Set());
        } catch {
            setCheckpoints([]);
        } finally {
            setLoadingCps(false);
        }
    }, []);

    useEffect(() => {
        if (campaign?._id) {
            loadCheckpoints(campaign._id);
        }
    }, [campaign, loadCheckpoints]);

    // Events are needed to unlink a checkpoint from a single distance — the checkpoint-to-event
    // mapping rows are what /event and the timing pipeline actually read.
    useEffect(() => {
        if (!campaign?._id) return;
        (async () => {
            try {
                const res = await fetch(`/api/events/by-campaign/${campaign._id}`, { cache: 'no-store' });
                const json = await res.json();
                setEvents(Array.isArray(json) ? json : (json?.data || []));
            } catch {
                setEvents([]);
            }
        })();
    }, [campaign]);

    // The Event doc backing the distance currently being configured.
    // Matched on the RaceTiger event number first (exact), falling back to the name.
    const selectedEventId = (() => {
        if (!selectedCategory) return '';
        const cat = categories.find(c => c.name === selectedCategory);
        const remoteNo = cat?.remoteEventNo ? String(cat.remoteEventNo) : '';
        const byRemote = remoteNo
            ? events.find(e => e.rfidEventId !== undefined && String(e.rfidEventId) === remoteNo)
            : undefined;
        const ev = byRemote || events.find(e => (e.name || '').trim() === selectedCategory.trim());
        return ev ? String(ev._id) : '';
    })();

    // Local update helper
    const updateCheckpoint = (cpId: string, field: Partial<Checkpoint>) => {
        setCheckpoints(prev => prev.map(cp =>
            cp._id === cpId ? { ...cp, ...field } : cp
        ));
        markDirty(cpId);
    };

    // Toggle distance mapping for a checkpoint
    const toggleDistanceMapping = (cpId: string, categoryName: string) => {
        setCheckpoints(prev => prev.map(cp => {
            if (cp._id !== cpId) return cp;
            const current = cp.distanceMappings || [];
            const has = current.includes(categoryName);
            const updated = has
                ? current.filter(n => n !== categoryName)
                : [...current, categoryName];
            return { ...cp, distanceMappings: updated };
        }));
        markDirty(cpId);
    };

    // Toggle active
    const handleToggle = (cp: Checkpoint) => {
        updateCheckpoint(cp._id, { active: !cp.active });
    };

    // Open delete confirmation modal
    const handleDeleteClick = (cp: Checkpoint) => {
        setDeleteConfirm({ open: true, checkpoint: cp });
    };

    // How many distances still use this checkpoint. A Checkpoint doc is shared campaign-wide,
    // so a checkpoint used by 15K and 25K must survive being removed from 15K.
    const distancesUsing = (cp: Checkpoint) =>
        (cp.distanceMappings || []).filter(name => categories.some(c => c.name === name));

    // Confirm delete and execute — scoped to the distance currently being configured.
    // Removes this distance from the checkpoint (and drops its checkpoint↔event mapping);
    // only when no other distance is left does the checkpoint doc itself get deleted.
    const handleDeleteConfirm = async () => {
        if (!deleteConfirm.checkpoint) return;
        const cp = deleteConfirm.checkpoint;
        setDeleteConfirm({ open: false, checkpoint: null });

        const others = distancesUsing(cp).filter(name => name !== selectedCategory);
        const removeWholeCheckpoint = !selectedCategory || others.length === 0;

        try {
            if (removeWholeCheckpoint) {
                const res = await fetch(`/api/checkpoints/${cp._id}`, { method: 'DELETE', headers: authHeaders() });
                if (!res.ok) throw new Error('Failed');
                setCheckpoints(prev => prev.filter(c => c._id !== cp._id));
                showToast(language === 'th' ? 'ลบสำเร็จ' : 'Deleted', 'success');
                return;
            }

            const nextMappings = (cp.distanceMappings || []).filter(name => name !== selectedCategory);
            const nextKm = { ...(cp.kmCumulativeByDistance || {}) };
            delete nextKm[selectedCategory];
            const nextCutoffs = { ...(cp.cutoffTimes || {}) };
            delete nextCutoffs[selectedCategory];

            const res = await fetch(`/api/checkpoints/${cp._id}`, {
                method: 'PUT',
                headers: authHeaders(),
                body: JSON.stringify({
                    name: cp.name,
                    type: cp.type,
                    orderNum: cp.orderNum,
                    active: cp.active,
                    description: cp.description,
                    readerId: cp.readerId || '',
                    kmCumulative: cp.kmCumulative,
                    kmCumulativeByDistance: nextKm,
                    cutoffTime: cp.cutoffTime,
                    cutoffTimes: nextCutoffs,
                    distanceMappings: nextMappings,
                }),
            });
            if (!res.ok) throw new Error('Failed');

            if (selectedEventId) {
                await fetch(`/api/checkpoints/mapping/unlink/${cp._id}/${selectedEventId}`, {
                    method: 'DELETE',
                    headers: authHeaders(),
                });
            }

            setCheckpoints(prev => prev.map(c => c._id === cp._id
                ? { ...c, distanceMappings: nextMappings, kmCumulativeByDistance: nextKm, cutoffTimes: nextCutoffs }
                : c));
            showToast(
                language === 'th'
                    ? `เอา "${cp.name}" ออกจากระยะ ${selectedCategory} แล้ว (ระยะอื่นยังใช้อยู่)`
                    : `Removed "${cp.name}" from ${selectedCategory} (still used by other distances)`,
                'success'
            );
        } catch {
            showToast(language === 'th' ? 'ลบไม่สำเร็จ' : 'Delete failed', 'error');
        }
    };

    // Cancel delete
    const handleDeleteCancel = () => {
        setDeleteConfirm({ open: false, checkpoint: null });
    };

    // Save all dirty checkpoints
    const handleSaveAll = async () => {
        if (!hasUnsavedChanges) {
            showToast(language === 'th' ? 'ไม่มีการเปลี่ยนแปลง' : 'No changes', 'success');
            return;
        }

        // Validate orderNum uniqueness for all checkpoints (not just visible)
        const allCheckpoints = [...checkpoints];
        const orderNums = new Map<number, string>();
        for (const cp of allCheckpoints) {
            if (orderNums.has(cp.orderNum)) {
                const existingId = orderNums.get(cp.orderNum);
                if (existingId !== cp._id) {
                    showToast(
                        language === 'th'
                            ? `ลำดับ ${cp.orderNum} ซ้ำกัน กรุณาแก้ไขก่อนบันทึก`
                            : `Order number ${cp.orderNum} is duplicated. Please fix before saving.`,
                        'error'
                    );
                    setSaving(false);
                    return;
                }
            }
            orderNums.set(cp.orderNum, cp._id);
        }

        if (dirtyIds.size === 0) {
            showToast(language === 'th' ? 'ไม่มีการเปลี่ยนแปลง' : 'No changes', 'success');
            setSaving(false);
            return;
        }

        setSaving(true);
        let ok = 0, fail = 0;
        const savePromises = Array.from(dirtyIds).map(async (cpId) => {
            const cp = checkpoints.find(c => c._id === cpId);
            if (!cp) return { success: false };
            try {
                const payload = {
                    name: cp.name,
                    type: cp.type,
                    orderNum: cp.orderNum,
                    active: cp.active,
                    description: cp.description,
                    readerId: cp.readerId || '',
                    kmCumulative: cp.kmCumulative,
                    kmCumulativeByDistance: cp.kmCumulativeByDistance || {},
                    cutoffTime: cp.cutoffTime,
                    cutoffTimes: cp.cutoffTimes || {},
                    distanceMappings: cp.distanceMappings || [],
                };
                const res = await fetch(`/api/checkpoints/${cpId}`, {
                    method: 'PUT',
                    headers: authHeaders(),
                    body: JSON.stringify(payload),
                });
                if (!res.ok) {
                    const errorText = await res.text();
                    console.error(`Save failed for ${cpId}:`, errorText);
                    return { success: false };
                }
                return { success: true };
            } catch (err) {
                console.error(`Error saving checkpoint ${cpId}:`, err);
                return { success: false };
            }
        });

        const results = await Promise.all(savePromises);
        ok = results.filter(r => r.success).length;
        fail = results.filter(r => !r.success).length;
        setSaving(false);
        setDirtyIds(new Set());

        // Reload checkpoints from backend after save
        if (campaign?._id) {
            try {
                const res = await fetch(`/api/checkpoints/campaign/${campaign._id}`, { cache: 'no-store', headers: authHeaders() });
                const json = await res.json();
                const list: Checkpoint[] = Array.isArray(json) ? json : [];
                list.sort((a, b) => a.orderNum - b.orderNum);
                setCheckpoints(list);
            } catch (err) {
                console.error('Error reloading checkpoints:', err);
            }
        }

        if (fail === 0) {
            showToast(language === 'th' ? `บันทึกสำเร็จ ${ok} รายการ` : `Saved ${ok} item(s)`, 'success');
        } else {
            showToast(language === 'th' ? `สำเร็จ ${ok}, ล้มเหลว ${fail}` : `Saved ${ok}, failed ${fail}`, 'error');
        }
    };

    // Navigate to checkpoint management page (master inventory)
    const handleManageInventory = () => {
        window.location.href = '/admin/checkpoints';
    };

    // Open popup to pick checkpoints from inventory for the current distance
    const handleOpenPicker = () => {
        if (!selectedCategory) {
            showToast(language === 'th' ? 'กรุณาเลือกระยะทางก่อน' : 'Please select a distance first', 'error');
            return;
        }
        const initial = new Set(
            checkpoints
                .filter(cp => isEnabledForCategory(cp, selectedCategory))
                .map(cp => cp._id)
        );
        setPickerSelectedIds(initial);
        setPickerOpen(true);
    };

    const handleTogglePickerItem = (cpId: string) => {
        setPickerSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(cpId)) next.delete(cpId); else next.add(cpId);
            return next;
        });
    };

    const handleApplyPickerSelection = async () => {
        if (!selectedCategory) {
            setPickerOpen(false);
            return;
        }
        const currentCategory = selectedCategory;
        const changedIds: string[] = [];
        const updates: Array<{ cp: Checkpoint; newMappings: string[] }> = [];

        // Calculate which checkpoints need to be updated
        checkpoints.forEach(cp => {
            const current = cp.distanceMappings || [];
            const has = current.includes(currentCategory);
            const shouldHave = pickerSelectedIds.has(cp._id);
            if (has !== shouldHave) {
                changedIds.push(cp._id);
                const updated = shouldHave
                    ? [...current, currentCategory]
                    : current.filter(name => name !== currentCategory);
                updates.push({ cp, newMappings: updated });
            }
        });

        if (changedIds.length === 0) {
            showToast(
                language === 'th'
                    ? 'ไม่มีการเปลี่ยนแปลง'
                    : 'No changes',
                'success'
            );
            setPickerOpen(false);
            return;
        }

        // Show saving state
        setSaving(true);
        showToast(
            language === 'th'
                ? `กำลังบันทึก ${changedIds.length} จุด...`
                : `Saving ${changedIds.length} checkpoint(s)...`,
            'success'
        );

        // Save all changed checkpoints to database immediately
        let ok = 0;
        let fail = 0;

        const savePromises = updates.map(async ({ cp, newMappings }) => {
            try {
                const payload = {
                    name: cp.name,
                    type: cp.type,
                    orderNum: cp.orderNum,
                    active: cp.active,
                    description: cp.description,
                    readerId: cp.readerId || '',
                    kmCumulative: cp.kmCumulative,
                    kmCumulativeByDistance: cp.kmCumulativeByDistance || {},
                    cutoffTime: cp.cutoffTime,
                    cutoffTimes: cp.cutoffTimes || {},
                    distanceMappings: newMappings,
                };
                const res = await fetch(`/api/checkpoints/${cp._id}`, {
                    method: 'PUT',
                    headers: authHeaders(),
                    body: JSON.stringify(payload),
                });
                if (!res.ok) {
                    const errorText = await res.text();
                    console.error(`Save failed for ${cp._id}:`, errorText);
                    return { success: false };
                }
                return { success: true };
            } catch (err) {
                console.error(`Error saving checkpoint ${cp._id}:`, err);
                return { success: false };
            }
        });

        const results = await Promise.all(savePromises);
        ok = results.filter(r => r.success).length;
        fail = results.filter(r => !r.success).length;

        setSaving(false);
        setPickerOpen(false); // Close popup after saving

        // Reload checkpoints from backend to get fresh data
        if (campaign?._id) {
            try {
                const res = await fetch(`/api/checkpoints/campaign/${campaign._id}`, { cache: 'no-store', headers: authHeaders() });
                const json = await res.json();
                const list: Checkpoint[] = Array.isArray(json) ? json : [];
                list.sort((a, b) => a.orderNum - b.orderNum);
                setCheckpoints(list);
                setDirtyIds(new Set()); // Clear dirty flags since we just saved
            } catch (err) {
                console.error('Error reloading checkpoints:', err);
            }
        }

        if (fail === 0) {
            showToast(
                language === 'th'
                    ? `บันทึกสำเร็จ ${ok} จุด`
                    : `Saved ${ok} checkpoint(s) successfully`,
                'success'
            );
        } else {
            showToast(
                language === 'th'
                    ? `บันทึกสำเร็จ ${ok} จุด, ล้มเหลว ${fail} จุด`
                    : `Saved ${ok} checkpoint(s), failed ${fail} checkpoint(s)`,
                'error'
            );
        }
    };

    // Check if checkpoint is enabled for the selected category
    const isEnabledForCategory = (cp: Checkpoint, categoryName: string) => {
        if (!cp.distanceMappings || cp.distanceMappings.length === 0) {
            // If no mappings set, treat as not used for any distance
            return false;
        }
        return cp.distanceMappings.includes(categoryName);
    };

    const visibleCheckpoints = checkpoints.filter(cp =>
        selectedCategory ? isEnabledForCategory(cp, selectedCategory) : false
    );

    // Drag-and-drop handlers for visible checkpoints
    const handleDragStart = (idx: number) => {
        setDragIdx(idx);
    };

    const handleDragOver = (e: any, idx: number) => {
        e.preventDefault();
        setOverIdx(idx);
    };

    const handleDrop = (idx: number) => {
        if (dragIdx === null || dragIdx === idx) {
            setDragIdx(null);
            setOverIdx(null);
            return;
        }

        const visibleSorted = [...visibleCheckpoints].sort((a, b) => a.orderNum - b.orderNum);
        const fromId = visibleSorted[dragIdx]?._id;
        const toId = visibleSorted[idx]?._id;

        if (!fromId || !toId) {
            setDragIdx(null);
            setOverIdx(null);
            return;
        }

        const allSorted = [...checkpoints].sort((a, b) => a.orderNum - b.orderNum);
        const fromIndex = allSorted.findIndex(cp => cp._id === fromId);
        const toIndex = allSorted.findIndex(cp => cp._id === toId);

        if (fromIndex === -1 || toIndex === -1) {
            setDragIdx(null);
            setOverIdx(null);
            return;
        }

        const [moved] = allSorted.splice(fromIndex, 1);
        allSorted.splice(toIndex, 0, moved);

        const updated = allSorted.map((cp, i) => ({ ...cp, orderNum: i + 1 }));
        setCheckpoints(updated);
        setDirtyIds(prev => {
            const next = new Set(prev);
            visibleSorted.forEach(cp => next.add(cp._id));
            return next;
        });

        setDragIdx(null);
        setOverIdx(null);
    };

    const handleDragEnd = () => {
        setDragIdx(null);
        setOverIdx(null);
    };

    // Cutoff time helpers: stored as "YYYY-MM-DDTHH:mm", displayed as "DD/MM/YYYY" + "HH:MM" (24h)
    const parseCutoffDate = (iso: string | undefined): string => {
        if (!iso) return '';
        const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
        return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
    };
    const parseCutoffTime = (iso: string | undefined): string => {
        if (!iso) return '';
        const m = iso.match(/T(\d{2}):(\d{2})/);
        return m ? `${m[1]}:${m[2]}` : '';
    };
    const getModeBadgeStyle = (mode: 'rfid' | 'manual') => {
        return mode === 'manual'
            ? { bg: '#fef3c7', text: '#b45309', border: '#fbbf24' }
            : { bg: '#e0f2fe', text: '#0369a1', border: '#38bdf8' };
    };

    const getCampaignDisplayName = () => {
        if (!campaign) return '';
        return language === 'th' ? (campaign.nameTh || campaign.name) : (campaign.nameEn || campaign.name);
    };

    return (
        <AdminLayout
            breadcrumbItems={[
                { label: 'Checkpoint Mapping', labelEn: 'Checkpoint Mapping' }
            ]}
        >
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

            {/* Delete Confirmation Modal */}
            {deleteConfirm.open && deleteConfirm.checkpoint && (
                <div
                    style={{
                        position: 'fixed',
                        inset: 0,
                        background: 'rgba(0,0,0,0.5)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 10000,
                    }}
                    onClick={handleDeleteCancel}
                >
                    <div
                        onClick={e => e.stopPropagation()}
                        style={{
                            background: '#fff',
                            borderRadius: 10,
                            padding: '24px',
                            maxWidth: 400,
                            width: '90%',
                            boxShadow: '0 10px 40px rgba(0,0,0,0.2)',
                        }}
                    >
                        <h3 style={{ margin: '0 0 12px', fontSize: 18, fontWeight: 600, color: '#333' }}>
                            {language === 'th' ? 'ยืนยันการลบ' : 'Confirm Delete'}
                        </h3>
                        {(() => {
                            const others = distancesUsing(deleteConfirm.checkpoint).filter(n => n !== selectedCategory);
                            const wholeDelete = !selectedCategory || others.length === 0;
                            return (
                                <>
                                    <p style={{ margin: '0 0 20px', fontSize: 14, color: '#666', lineHeight: 1.6 }}>
                                        {wholeDelete
                                            ? (language === 'th'
                                                ? `คุณแน่ใจหรือไม่ว่าต้องการลบจุด Checkpoint "${deleteConfirm.checkpoint.name}"? (ไม่มีระยะอื่นใช้จุดนี้แล้ว)`
                                                : `Are you sure you want to delete checkpoint "${deleteConfirm.checkpoint.name}"? (No other distance uses it)`)
                                            : (language === 'th'
                                                ? `เอาจุด "${deleteConfirm.checkpoint.name}" ออกจากระยะ ${selectedCategory} เท่านั้น`
                                                : `Remove "${deleteConfirm.checkpoint.name}" from ${selectedCategory} only`)
                                        }
                                    </p>
                                    <p style={{ margin: '0 0 20px', fontSize: 13, color: wholeDelete ? '#ef4444' : '#0891b2', fontWeight: 500 }}>
                                        {wholeDelete
                                            ? (language === 'th' ? '⚠️ การลบนี้ไม่สามารถยกเลิกได้' : '⚠️ This action cannot be undone')
                                            : (language === 'th'
                                                ? `ℹ️ ระยะ ${others.join(', ')} ยังใช้จุดนี้อยู่ และจะไม่ถูกแตะต้อง`
                                                : `ℹ️ ${others.join(', ')} still use this checkpoint and will not be affected`)
                                        }
                                    </p>
                                </>
                            );
                        })()}
                        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                            <button
                                onClick={handleDeleteCancel}
                                style={{
                                    padding: '8px 20px',
                                    borderRadius: 6,
                                    border: '1px solid #d1d5db',
                                    background: '#fff',
                                    color: '#4b5563',
                                    fontSize: 14,
                                    fontWeight: 500,
                                    cursor: 'pointer',
                                }}
                            >
                                {language === 'th' ? 'ยกเลิก' : 'Cancel'}
                            </button>
                            <button
                                onClick={handleDeleteConfirm}
                                style={{
                                    padding: '8px 20px',
                                    borderRadius: 6,
                                    border: 'none',
                                    background: '#ef4444',
                                    color: '#fff',
                                    fontSize: 14,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                }}
                            >
                                {language === 'th' ? 'ลบ' : 'Delete'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Inventory picker popup */}
            {pickerOpen && (
                <div
                    style={{
                        position: 'fixed',
                        inset: 0,
                        background: 'rgba(0,0,0,0.35)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 9998,
                    }}
                    onClick={() => setPickerOpen(false)}
                >
                    <div
                        onClick={e => e.stopPropagation()}
                        style={{
                            width: 'min(700px, 95vw)',
                            maxHeight: '80vh',
                            background: '#fff',
                            borderRadius: 10,
                            boxShadow: '0 18px 45px rgba(0,0,0,0.25)',
                            display: 'flex',
                            flexDirection: 'column',
                            overflow: 'hidden',
                        }}
                    >
                        <div style={{ padding: '12px 18px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
                                    {language === 'th' ? 'เลือกจุด Checkpoint จากคลัง' : 'Select Checkpoints from Inventory'}
                                </h3>
                                <p style={{ margin: '2px 0 0', fontSize: 12, color: '#6b7280' }}>
                                    {selectedCategory
                                        ? (language === 'th'
                                            ? `ระยะที่กำลังตั้งค่า: ${selectedCategory}`
                                            : `Configuring distance: ${selectedCategory}`)
                                        : (language === 'th'
                                            ? 'กรุณาเลือกระยะทางด้านบนก่อน'
                                            : 'Please select a distance above')}
                                </p>
                            </div>
                            <button
                                onClick={() => setPickerOpen(false)}
                                style={{
                                    border: 'none',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                    color: '#6b7280',
                                    padding: 4,
                                }}
                            >
                                ✕
                            </button>
                        </div>

                        <div style={{ padding: '10px 18px', borderBottom: '1px solid #e5e7eb', fontSize: 12, color: '#6b7280' }}>
                            {language === 'th'
                                ? 'ติ๊กเลือกจุดจากคลัง CP หลักที่ต้องการใช้ในระยะนี้ แล้วกดบันทึกด้านล่าง'
                                : 'Tick checkpoints from the master inventory to use for this distance, then click Save below.'}
                        </div>

                        <div style={{ padding: '10px 18px', overflowY: 'auto' }}>
                            {checkpoints.length === 0 ? (
                                <div style={{ textAlign: 'center', padding: 30 }}>
                                    <p style={{ fontSize: 40, margin: '0 0 8px' }}>📍</p>
                                    <p style={{ fontSize: 13, color: '#6b7280', margin: 0 }}>
                                        {language === 'th'
                                            ? 'ยังไม่มีจุด Checkpoint ในคลังสำหรับกิจกรรมนี้'
                                            : 'No checkpoints in inventory for this campaign yet.'}
                                    </p>
                                    <button
                                        onClick={handleManageInventory}
                                        style={{
                                            marginTop: 12,
                                            padding: '7px 18px',
                                            borderRadius: 6,
                                            border: 'none',
                                            background: '#3b82f6',
                                            color: '#fff',
                                            fontSize: 13,
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                        }}
                                    >
                                        {language === 'th' ? 'ไปเพิ่มจุดในคลัง' : 'Go to checkpoint inventory'}
                                    </button>
                                </div>
                            ) : (
                                <table className="data-table" style={{ width: '100%', tableLayout: 'fixed' }}>
                                    <thead>
                                        <tr>
                                            <th style={{ width: 40 }} />
                                            <th style={{ width: 60 }}>{language === 'th' ? 'ลำดับ' : 'Order'}</th>
                                            <th style={{ textAlign: 'left' }}>{language === 'th' ? 'ชื่อจุด' : 'Checkpoint'}</th>
                                            <th style={{ width: 120 }}>{language === 'th' ? 'Timing Method' : 'Timing Method'}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {checkpoints
                                            .slice()
                                            .sort((a, b) => a.orderNum - b.orderNum)
                                            .map(cp => {
                                                const checked = pickerSelectedIds.has(cp._id);
                                                return (
                                                    <tr key={cp._id} style={checked ? { background: '#eff6ff' } : undefined}>
                                                        <td style={{ textAlign: 'center' }}>
                                                            <input
                                                                type="checkbox"
                                                                checked={checked}
                                                                onChange={() => handleTogglePickerItem(cp._id)}
                                                            />
                                                        </td>
                                                        <td style={{ textAlign: 'center', fontSize: 12 }}>{cp.orderNum}</td>
                                                        <td
                                                            style={{
                                                                textAlign: 'left',
                                                                maxWidth: 320,
                                                                whiteSpace: 'nowrap',
                                                                overflow: 'hidden',
                                                                textOverflow: 'ellipsis',
                                                                fontSize: 13,
                                                                fontWeight: 500,
                                                            }}
                                                            title={cp.name}
                                                        >
                                                            {cp.name}
                                                        </td>
                                                        <td style={{ textAlign: 'center', fontSize: 11 }}>
                                                            {(cp.description === 'manual' || cp.description === 'rfid')
                                                                ? cp.description.toUpperCase()
                                                                : 'RFID'}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                    </tbody>
                                </table>
                            )}
                        </div>

                        <div style={{ padding: '10px 18px', borderTop: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: 12, color: '#6b7280' }}>
                                {language === 'th'
                                    ? `เลือกแล้ว ${pickerSelectedIds.size} จุด`
                                    : `Selected ${pickerSelectedIds.size} checkpoint(s)`}
                            </span>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button
                                    onClick={() => setPickerOpen(false)}
                                    style={{
                                        padding: '6px 14px',
                                        borderRadius: 6,
                                        border: '1px solid #d1d5db',
                                        background: '#fff',
                                        fontSize: 13,
                                        cursor: 'pointer',
                                        color: '#4b5563',
                                    }}
                                >
                                    {language === 'th' ? 'ยกเลิก' : 'Cancel'}
                                </button>
                                <button
                                    onClick={handleApplyPickerSelection}
                                    disabled={saving}
                                    style={{
                                        padding: '6px 16px',
                                        borderRadius: 6,
                                        border: 'none',
                                        background: saving ? '#9ca3af' : '#16a34a',
                                        color: '#fff',
                                        fontSize: 13,
                                        fontWeight: 600,
                                        cursor: saving ? 'not-allowed' : 'pointer',
                                        opacity: saving ? 0.7 : 1,
                                    }}
                                >
                                    {saving
                                        ? (language === 'th' ? 'กำลังบันทึก...' : 'Saving...')
                                        : (language === 'th' ? 'บันทึกการเลือก' : 'Save selection')
                                    }
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}


            {/* Manual Start Modal */}
            {manualStartOpen && (() => {
                const cpsSorted = visibleCheckpoints.slice().sort((a, b) => a.orderNum - b.orderNum);
                const cpTypeStyle = (type: string) => {
                    if (type === 'start') return { bg: '#dcfce7', color: '#15803d', border: '#86efac' };
                    if (type === 'finish') return { bg: '#fee2e2', color: '#dc2626', border: '#fca5a5' };
                    return { bg: '#eff6ff', color: '#1d4ed8', border: '#93c5fd' };
                };
                const statusMap: Record<string, { label: string; color: string; bg: string }> = {
                    not_started: { label: 'Not Start', color: '#6b7280', bg: '#f3f4f6' },
                    in_progress: { label: 'Racing', color: '#1d4ed8', bg: '#dbeafe' },
                    finished: { label: 'Finish', color: '#15803d', bg: '#dcfce7' },
                    dnf: { label: 'DNF', color: '#b45309', bg: '#fef3c7' },
                    dns: { label: 'DNS', color: '#7c3aed', bg: '#ede9fe' },
                    dq: { label: 'DQ', color: '#dc2626', bg: '#fee2e2' },
                };
                return (
                    <div
                        style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}
                        onClick={() => !manualSaving && setManualStartOpen(false)}
                    >
                        <div
                            onClick={e => e.stopPropagation()}
                            style={{ width: 'min(1100px, 97vw)', maxHeight: '92vh', background: '#fff', borderRadius: 10, boxShadow: '0 20px 60px rgba(0,0,0,0.3)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
                        >
                            {/* Header */}
                            <div style={{ padding: '13px 20px', background: '#8e44ad', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
                                <div>
                                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3" /></svg>
                                        {language === 'th' ? 'Manual Start — ตั้งเวลา / Checkpoint / สถานะ' : 'Manual Start — Set Time / Checkpoint / Status'}
                                    </h3>
                                    <p style={{ margin: '2px 0 0', fontSize: 11, opacity: 0.85 }}>
                                        {language === 'th'
                                            ? `ระยะ: ${selectedCategory}  |  ✓ ติ๊ก Checkpoint = นักวิ่งผ่านจุดนั้น  |  Gun Time → แสดงที่ /event และ /runner`
                                            : `Distance: ${selectedCategory}  |  ✓ Tick checkpoint = runner passed it  |  Gun Time → visible on /event and /runner`}
                                    </p>
                                </div>
                                <button onClick={() => setManualStartOpen(false)} disabled={manualSaving} style={{ background: 'rgba(255,255,255,0.2)', border: 'none', borderRadius: 6, color: '#fff', padding: '5px 10px', cursor: 'pointer', fontSize: 16, fontWeight: 700 }}>✕</button>
                            </div>

                            {/* Status bulk buttons */}
                            <div style={{ padding: '8px 16px', borderBottom: '1px solid #e5e7eb', background: '#faf5ff', display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
                                <span style={{ fontSize: 11, color: '#6b7280', fontWeight: 600, marginRight: 4 }}>
                                    {language === 'th' ? `ตั้งสถานะทุกคนที่เลือก (${manualSelectedIds.size}):` : `Bulk status for ${manualSelectedIds.size} selected:`}
                                </span>
                                {Object.entries(statusMap).map(([key, { label, color, bg }]) => (
                                    <button
                                        key={key}
                                        onClick={() => handleManualBulkStatus(key)}
                                        disabled={manualSelectedIds.size === 0}
                                        style={{
                                            padding: '3px 10px', borderRadius: 20, border: `1.5px solid ${color}`,
                                            background: bg, color, fontSize: 11, fontWeight: 700,
                                            cursor: manualSelectedIds.size === 0 ? 'not-allowed' : 'pointer',
                                            opacity: manualSelectedIds.size === 0 ? 0.4 : 1,
                                        }}
                                    >{label}</button>
                                ))}
                                {manualSelectAll && (
                                    <span style={{ fontSize: 10, color: '#8e44ad', fontWeight: 600, marginLeft: 6, background: '#f3e8ff', padding: '2px 8px', borderRadius: 10, border: '1px solid #c084fc' }}>
                                        {language === 'th' ? '⚡ Select All เปิด — แก้เวลาคนเดียว ทุกคนที่เลือกได้รับเวลาเดียวกัน' : '⚡ Select All on — editing one time syncs all selected'}
                                    </span>
                                )}
                            </div>

                            {/* Table (horizontally scrollable) */}
                            <div style={{ overflowY: 'auto', overflowX: 'auto', flex: 1 }}>
                                {manualLoading ? (
                                    <div style={{ textAlign: 'center', padding: 40, color: '#999', fontSize: 14 }}>
                                        {language === 'th' ? 'กำลังโหลดรายชื่อ...' : 'Loading runners...'}
                                    </div>
                                ) : manualRunners.length === 0 ? (
                                    <div style={{ textAlign: 'center', padding: 40, color: '#999', fontSize: 14 }}>
                                        {language === 'th' ? 'ไม่พบนักวิ่งในระยะนี้' : 'No runners found for this distance'}
                                    </div>
                                ) : (
                                    <table
                                        className="data-table"
                                        style={{
                                            tableLayout: 'fixed',
                                            minWidth: 420 + cpsSorted.length * 56,
                                            width: '100%',
                                        }}
                                    >
                                        <thead>
                                            <tr>
                                                {/* Fixed columns */}
                                                <th style={{ width: 36, textAlign: 'center', position: 'sticky', left: 0, background: '#f8fafc', zIndex: 2 }}>
                                                    <input
                                                        type="checkbox"
                                                        checked={manualSelectAll}
                                                        onChange={handleManualToggleAll}
                                                        title={language === 'th' ? 'เลือกทั้งหมด' : 'Select all'}
                                                        style={{ cursor: 'pointer', width: 14, height: 14 }}
                                                    />
                                                </th>
                                                <th style={{ width: 62, textAlign: 'center', position: 'sticky', left: 36, background: '#f8fafc', zIndex: 2 }}>BIB</th>
                                                <th style={{ width: 150, textAlign: 'left', position: 'sticky', left: 98, background: '#f8fafc', zIndex: 2 }}>
                                                    {language === 'th' ? 'ชื่อ' : 'Name'}
                                                </th>
                                                {/* Checkpoint columns */}
                                                {cpsSorted.map(cp => {
                                                    const ts = cpTypeStyle(cp.type);
                                                    return (
                                                        <th
                                                            key={cp._id}
                                                            style={{
                                                                width: 56, textAlign: 'center', fontSize: 10,
                                                                background: ts.bg, color: ts.color,
                                                                borderBottom: `2px solid ${ts.border}`,
                                                                padding: '4px 2px',
                                                            }}
                                                            title={cp.name}
                                                        >
                                                            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 52 }}>
                                                                {cp.name.length > 7 ? cp.name.slice(0, 6) + '…' : cp.name}
                                                            </div>
                                                            <div style={{ fontSize: 9, opacity: 0.7, textTransform: 'uppercase' }}>{cp.type}</div>
                                                        </th>
                                                    );
                                                })}
                                                {/* Status + Gun Time */}
                                                <th style={{ width: 100, textAlign: 'center' }}>{language === 'th' ? 'สถานะ' : 'Status'}</th>
                                                <th style={{ width: 128, textAlign: 'center' }}>Gun Time</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {manualRunners.map(runner => {
                                                const selected = manualSelectedIds.has(runner._id);
                                                const st = statusMap[runner.status] || statusMap['not_started'];
                                                const ticked = manualCpChecks[runner._id] || [];
                                                const displayName = language === 'th'
                                                    ? `${runner.firstNameTh || runner.firstName} ${runner.lastNameTh || runner.lastName}`
                                                    : `${runner.firstName} ${runner.lastName}`;
                                                const rowBg = selected ? '#faf5ff' : undefined;
                                                return (
                                                    <tr key={runner._id} style={{ background: rowBg }}>
                                                        {/* Select checkbox */}
                                                        <td style={{ textAlign: 'center', position: 'sticky', left: 0, background: rowBg || '#fff', zIndex: 1 }}>
                                                            <input
                                                                type="checkbox"
                                                                checked={selected}
                                                                onChange={() => handleManualToggleRunner(runner._id)}
                                                                style={{ cursor: 'pointer', width: 14, height: 14 }}
                                                            />
                                                        </td>
                                                        {/* BIB */}
                                                        <td style={{ textAlign: 'center', fontWeight: 700, fontSize: 12, position: 'sticky', left: 36, background: rowBg || '#fff', zIndex: 1 }}>
                                                            {runner.bib}
                                                        </td>
                                                        {/* Name */}
                                                        <td
                                                            style={{ textAlign: 'left', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', position: 'sticky', left: 98, background: rowBg || '#fff', zIndex: 1 }}
                                                            title={displayName}
                                                        >
                                                            {displayName}
                                                        </td>
                                                        {/* Checkpoint tick columns */}
                                                        {cpsSorted.map(cp => {
                                                            const isTicked = ticked.includes(cp._id);
                                                            const ts = cpTypeStyle(cp.type);
                                                            return (
                                                                <td key={cp._id} style={{ textAlign: 'center', padding: '3px 2px', background: isTicked ? ts.bg : undefined }}>
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={isTicked}
                                                                        onChange={() => handleManualCpToggle(runner._id, cp._id)}
                                                                        title={cp.name}
                                                                        style={{ cursor: 'pointer', width: 14, height: 14, accentColor: ts.color }}
                                                                    />
                                                                </td>
                                                            );
                                                        })}
                                                        {/* Status badge */}
                                                        <td style={{ textAlign: 'center' }}>
                                                            <span style={{ display: 'inline-block', padding: '2px 7px', borderRadius: 12, fontSize: 10, fontWeight: 700, background: st.bg, color: st.color }}>
                                                                {st.label}
                                                            </span>
                                                        </td>
                                                        {/* Gun Time input */}
                                                        <td style={{ textAlign: 'center' }}>
                                                            <input
                                                                type="text"
                                                                value={runner.timeInput}
                                                                placeholder="01:30:00"
                                                                onChange={e => handleManualTimeChange(runner._id, e.target.value, manualSelectedIds, manualSelectAll)}
                                                                style={{
                                                                    width: '100%', padding: '3px 5px', borderRadius: 4,
                                                                    border: `1px solid ${selected ? '#c084fc' : '#d1d5db'}`,
                                                                    fontSize: 12, textAlign: 'center', fontFamily: 'monospace',
                                                                    background: selected ? '#faf5ff' : '#fff',
                                                                    fontWeight: runner.timeInput ? 600 : 400,
                                                                    color: runner.timeInput ? '#8e44ad' : '#9ca3af',
                                                                }}
                                                            />
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                )}
                            </div>

                            {/* Footer */}
                            <div style={{ padding: '10px 20px', borderTop: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, background: '#fafafa' }}>
                                <span style={{ fontSize: 12, color: '#6b7280' }}>
                                    {language === 'th'
                                        ? `เลือกแล้ว ${manualSelectedIds.size} / ${manualRunners.length} คน`
                                        : `Selected ${manualSelectedIds.size} / ${manualRunners.length} runner(s)`}
                                    {Object.values(manualCpChecks).some(arr => arr.length > 0) && (
                                        <span style={{ marginLeft: 10, color: '#8e44ad', fontWeight: 600 }}>
                                            {language === 'th' ? '✓ มีการติ๊ก Checkpoint' : '✓ Checkpoints ticked'}
                                        </span>
                                    )}
                                </span>
                                <div style={{ display: 'flex', gap: 8 }}>
                                    <button
                                        onClick={() => setManualStartOpen(false)}
                                        disabled={manualSaving}
                                        style={{ padding: '6px 16px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', color: '#4b5563', fontSize: 13, cursor: 'pointer' }}
                                    >
                                        {language === 'th' ? 'ยกเลิก' : 'Cancel'}
                                    </button>
                                    <button
                                        onClick={handleManualSave}
                                        disabled={manualSaving || manualSelectedIds.size === 0}
                                        style={{
                                            padding: '6px 18px', borderRadius: 6, border: 'none',
                                            background: (manualSaving || manualSelectedIds.size === 0) ? '#9ca3af' : '#8e44ad',
                                            color: '#fff', fontSize: 13, fontWeight: 700,
                                            cursor: (manualSaving || manualSelectedIds.size === 0) ? 'not-allowed' : 'pointer',
                                            display: 'inline-flex', alignItems: 'center', gap: 6,
                                        }}
                                    >
                                        {manualSaving
                                            ? (language === 'th' ? 'กำลังบันทึก...' : 'Saving...')
                                            : (language === 'th' ? `บันทึก ${manualSelectedIds.size} คน` : `Save ${manualSelectedIds.size} runner(s)`)}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })()}

            <div className="content-box">
                {loading ? (
                    <div style={{ textAlign: 'center', padding: 30, color: '#999', fontSize: 13 }}>Loading...</div>
                ) : !campaign ? (
                    <div style={{ padding: 24 }}>
                        <p style={{ color: '#666', marginBottom: 8, fontSize: 14 }}>
                            {language === 'th'
                                ? 'ยังไม่ได้เลือกกิจกรรมหลัก กรุณาไปที่หน้าอีเวนต์แล้วกดดาวที่กิจกรรมที่ต้องการตั้งค่า Checkpoint.'
                                : 'No featured event selected. Please go to the Events page and star the campaign you want to configure checkpoints for.'}
                        </p>
                        <a href="/admin/events" style={{
                            display: 'inline-block', marginTop: 4, padding: '6px 16px',
                            borderRadius: 6, background: '#3b82f6', color: '#fff',
                            fontWeight: 600, textDecoration: 'none', fontSize: 13,
                        }}>
                            {language === 'th' ? 'ไปหน้าจัดการอีเวนต์' : 'Go to Events'}
                        </a>
                    </div>
                ) : (
                    <>
                        {/* Filter toolbar */}

                        <div className="filter-toolbar" style={{ display: 'flex', gap: 10, marginBottom: 15, flexWrap: 'wrap', alignItems: 'center' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontWeight: 600, fontSize: 13 }}>
                                    {language === 'th' ? 'ระยะทางที่กำลังตั้งค่า:' : 'Configuring distance:'}
                                </span>
                                <select
                                    className="form-input"
                                    value={selectedCategory}
                                    onChange={e => setSelectedCategory(e.target.value)}
                                    style={{ width: 220, fontWeight: 700, borderColor: '#3c8dbc', fontSize: 13, padding: '6px 10px' }}
                                >
                                    {categories.map((cat, i) => (
                                        <option key={`${cat.name}-${i}`} value={cat.name}>
                                            {cat.name}{cat.distance ? ` (${cat.distance})` : ''}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <button onClick={handleOpenPicker} className="btn btn-query" style={{ background: '#3c8dbc', fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="16" /><line x1="8" y1="12" x2="16" y2="12" /></svg>
                                {language === 'th' ? 'ดึงจุด Checkpoint' : 'Pull checkpoints'}

                            </button>
                            <button
                                onClick={handleOpenManualStart}
                                disabled={!selectedCategory}
                                className="btn btn-query"
                                style={{
                                    background: '#8e44ad', fontSize: 13,
                                    display: 'inline-flex', alignItems: 'center', gap: 5,
                                    opacity: !selectedCategory ? 0.5 : 1,
                                    cursor: !selectedCategory ? 'not-allowed' : 'pointer',
                                }}
                            >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3" /></svg>
                                {language === 'th' ? 'Manual Start' : 'Manual Start'}
                            </button>
                            <button
                                onClick={handleSyncFromRaceTiger}
                                disabled={syncing || !selectedCategory}
                                title={language === 'th'
                                    ? 'ดึงเฉพาะ Checkpoint ของระยะที่เลือก ระยะอื่นไม่ถูกแตะ'
                                    : 'Pulls checkpoints for the selected distance only — other distances are untouched'}
                                className="btn btn-query"
                                style={{
                                    background: '#f39c12', marginLeft: 'auto', fontSize: 13,
                                    display: 'inline-flex', alignItems: 'center', gap: 5,
                                    opacity: (syncing || !selectedCategory) ? 0.7 : 1,
                                    cursor: (syncing || !selectedCategory) ? 'not-allowed' : 'pointer',
                                }}
                            >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" /></svg>
                                {syncing
                                    ? (language === 'th' ? 'กำลัง Sync...' : 'Syncing...')
                                    : (language === 'th'
                                        ? `Sync Checkpoint ${selectedCategory || ''}`.trim()
                                        : `Sync Checkpoints${selectedCategory ? ` — ${selectedCategory}` : ''}`)
                                }
                            </button>
                            <button
                                onClick={handleSaveAll}
                                disabled={saving || !hasUnsavedChanges || dirtyIds.size === 0}
                                style={{
                                    padding: '6px 14px', borderRadius: 3, border: 'none',
                                    background: (hasUnsavedChanges && dirtyIds.size > 0) ? '#00a65a' : '#aaa', color: '#fff ',
                                    cursor: (hasUnsavedChanges && dirtyIds.size > 0 && !saving) ? 'pointer' : 'not-allowed', fontSize: 13,
                                    display: 'inline-flex', alignItems: 'center', gap: 5,
                                    opacity: saving ? 0.7 : 1,
                                }}
                            >
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                                    <polyline points="17 21 17 13 7 13 7 21" />
                                    <polyline points="7 3 7 8 15 8" />
                                </svg>
                                {saving
                                    ? (language === 'th' ? 'กำลังบันทึก...' : 'Saving...')
                                    : (language === 'th' ? 'บันทึกแก้ไขทั้งหมด' : 'Save All Changes')
                                }
                                {hasUnsavedChanges && !saving && (
                                    <span style={{
                                        background: '#fff', color: '#00a65a', borderRadius: '50%',
                                        width: 18, height: 18, fontSize: 11, fontWeight: 700,
                                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                    }}>{dirtyIds.size}</span>
                                )}
                            </button>
                        </div>


                        {/* Table */}
                        {loadingCps ? (
                            <div style={{ textAlign: 'center', padding: 30, color: '#999' }}>Loading...</div>
                        ) : checkpoints.length === 0 ? (
                            <div style={{ textAlign: 'center', padding: 40 }}>
                                <p style={{ fontSize: 48, marginBottom: 12 }}>📍</p>
                                <p style={{ color: '#999' }}>
                                    {language === 'th' ? 'ยังไม่มีจุด Checkpoint สำหรับกิจกรรมนี้' : 'No checkpoints for this event'}
                                </p>
                                <button onClick={handleManageInventory} style={{
                                    display: 'inline-block', marginTop: 12, padding: '8px 20px',
                                    borderRadius: 6, background: '#3c8dbc', color: '#fff', border: 'none',
                                    fontWeight: 600, cursor: 'pointer',
                                }}>
                                    {language === 'th' ? 'ไปเพิ่มจุด Checkpoint' : 'Add Checkpoints'}
                                </button>
                            </div>
                        ) : visibleCheckpoints.length === 0 ? (
                            <div style={{ textAlign: 'center', padding: 40 }}>
                                <p style={{ fontSize: 48, marginBottom: 12 }}>🧭</p>
                                <p style={{ color: '#999', marginBottom: 8 }}>
                                    {language === 'th'
                                        ? 'ระยะนี้ยังไม่ได้ดึงจุด Checkpoint มาใช้งาน'
                                        : 'No checkpoints selected from inventory for this distance yet.'}
                                </p>
                                <button
                                    onClick={handleOpenPicker}
                                    style={{
                                        display: 'inline-block',
                                        marginTop: 4,
                                        padding: '8px 20px',
                                        borderRadius: 6,
                                        background: '#3c8dbc',
                                        color: '#fff',
                                        border: 'none',
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                    }}
                                >
                                    {language === 'th' ? 'ดึงจุด Checkpoint' : 'Pull checkpoints'}
                                </button>
                            </div>
                        ) : (
                            <table className="data-table" style={{ tableLayout: 'fixed', width: '100%' }}>
                                <thead>
                                    <tr>
                                        <th style={{ width: 30 }}></th>
                                        <th style={{ width: 50 }}>{language === 'th' ? 'ลำดับ' : 'Order'}</th>
                                        <th
                                            style={{
                                                textAlign: 'left',
                                                width: 260,
                                                maxWidth: 260,
                                            }}
                                        >
                                            {language === 'th' ? 'ชื่อจุด (Checkpoint Name)' : 'Checkpoint Name'}
                                        </th>
                                        <th style={{ width: 90 }}>{language === 'th' ? 'KM สะสม' : 'Cumul. KM'}</th>
                                        <th style={{ width: 190 }}>{language === 'th' ? 'Timing Method / Reader ID' : 'Timing Method / Reader ID'}</th>
                                        <th style={{ width: 170 }}>Cut-off</th>
                                        <th style={{ width: 60 }}>{language === 'th' ? 'ใช้งาน' : 'Active'}</th>
                                        <th style={{ width: 45 }}>{language === 'th' ? 'ลบ' : 'Del'}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {visibleCheckpoints
                                        .slice()
                                        .sort((a, b) => a.orderNum - b.orderNum)
                                        .map((cp, idx) => {
                                            const isDirty = dirtyIds.has(cp._id);
                                            const isStart = cp.type === 'start';
                                            const isFinish = cp.type === 'finish';
                                            const cutoffForCategory = selectedCategory
                                                ? (cp.cutoffTimes?.[selectedCategory] ?? '')
                                                : '';
                                            // Backward compat: if no per-category cutoffTimes entries exist at all,
                                            // surface the legacy cutoffTime so existing data is editable. As soon as
                                            // a user sets a per-distance value, the legacy field is ignored.
                                            const hasAnyPerCategoryCutoff = !!cp.cutoffTimes && Object.values(cp.cutoffTimes).some(v => !!v && v !== '-');
                                            const legacyCutoff = cp.cutoffTime && cp.cutoffTime !== '-' ? cp.cutoffTime : '';
                                            const effectiveCutoff = cutoffForCategory || (hasAnyPerCategoryCutoff ? '' : legacyCutoff);
                                            const hasCutoff = effectiveCutoff && effectiveCutoff !== '-' && effectiveCutoff !== '';
                                            const kmForCategory = selectedCategory
                                                ? cp.kmCumulativeByDistance?.[selectedCategory]
                                                : undefined;
                                            // Backward compat: if no per-category km entries exist at all,
                                            // surface the legacy shared kmCumulative so existing data is editable.
                                            // As soon as a user sets a per-distance value, the legacy field is ignored.
                                            const hasAnyPerCategoryKm = !!cp.kmCumulativeByDistance && Object.keys(cp.kmCumulativeByDistance).length > 0;
                                            const effectiveKm = kmForCategory ?? (hasAnyPerCategoryKm ? 0 : (cp.kmCumulative ?? 0));
                                            const kmHasValue = effectiveKm !== undefined && effectiveKm !== null && effectiveKm > 0;
                                            const mode: 'rfid' | 'manual' =
                                                (cp.description === 'manual' || cp.description === 'rfid') ? cp.description : 'rfid';
                                            const badge = getModeBadgeStyle(mode);

                                            return (
                                                <tr
                                                    key={cp._id}
                                                    draggable
                                                    onDragStart={() => handleDragStart(idx)}
                                                    onDragOver={(e) => handleDragOver(e, idx)}
                                                    onDrop={() => handleDrop(idx)}
                                                    onDragEnd={handleDragEnd}
                                                    style={{
                                                        ...(isDirty ? { background: '#fffbeb' } : {}),
                                                        ...(overIdx === idx && dragIdx !== null && dragIdx !== idx
                                                            ? { borderTop: '2px solid #3b82f6' }
                                                            : {}),
                                                        opacity: dragIdx === idx ? 0.5 : 1,
                                                        transition: 'opacity 0.15s',
                                                    }}
                                                >
                                                    <td style={{ textAlign: 'center', cursor: 'grab', userSelect: 'none', width: 30 }} title={language === 'th' ? 'คลิกค้างเพื่อย้ายลำดับ' : 'Hold to drag & reorder'}>
                                                        <svg width="12" height="18" viewBox="0 0 12 18" fill="#999">
                                                            <circle cx="3" cy="3" r="1.5" />
                                                            <circle cx="9" cy="3" r="1.5" />
                                                            <circle cx="3" cy="9" r="1.5" />
                                                            <circle cx="9" cy="9" r="1.5" />
                                                            <circle cx="3" cy="15" r="1.5" />
                                                            <circle cx="9" cy="15" r="1.5" />
                                                        </svg>
                                                    </td>
                                                    <td style={{ textAlign: 'center' }}>{cp.orderNum}</td>
                                                    <td
                                                        style={{
                                                            textAlign: 'left',
                                                            maxWidth: 260,
                                                            whiteSpace: 'nowrap',
                                                            overflow: 'hidden',
                                                            textOverflow: 'ellipsis',
                                                        }}
                                                        title={cp.name}
                                                    >
                                                        {cp.name}
                                                    </td>
                                                    <td>
                                                        <input
                                                            type="number"
                                                            step="0.1"
                                                            className="table-input"
                                                            defaultValue={effectiveKm}
                                                            key={`km-${cp._id}-${selectedCategory}-${effectiveKm}`}
                                                            onChange={e => {
                                                                const val = parseFloat(e.target.value) || 0;
                                                                if (!selectedCategory) return;
                                                                updateCheckpoint(cp._id, {
                                                                    kmCumulativeByDistance: { ...(cp.kmCumulativeByDistance || {}), [selectedCategory]: val },
                                                                });
                                                            }}
                                                            style={{
                                                                width: '100%', padding: '4px 8px', border: '1px solid #ddd',
                                                                borderRadius: 3, fontFamily: 'inherit', fontSize: 13,
                                                                textAlign: 'center',
                                                                color: kmHasValue ? '#3c8dbc' : undefined,
                                                                fontWeight: kmHasValue ? 600 : undefined,
                                                            }}
                                                        />
                                                    </td>
                                                    <td>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                                            <select
                                                                value={mode}
                                                                onChange={e => {
                                                                    const newMode = e.target.value as 'rfid' | 'manual';
                                                                    updateCheckpoint(cp._id, {
                                                                        description: newMode,
                                                                        readerId: newMode === 'manual' ? '' : (cp.readerId || ''),
                                                                    });
                                                                }}
                                                                style={{
                                                                    padding: '4px 8px',
                                                                    borderRadius: 6,
                                                                    border: `1px solid ${badge.border}`,
                                                                    background: badge.bg,
                                                                    color: badge.text,
                                                                    fontSize: 12,
                                                                    fontWeight: 600,
                                                                    cursor: 'pointer',
                                                                    minWidth: 80,
                                                                }}
                                                            >
                                                                <option value="rfid">RFID</option>
                                                                <option value="manual">Manual</option>
                                                            </select>
                                                            <input
                                                                type="text"
                                                                placeholder="Reader ID"
                                                                value={cp.readerId || ''}
                                                                onChange={e => updateCheckpoint(cp._id, { readerId: e.target.value })}
                                                                disabled={mode === 'manual'}
                                                                style={{
                                                                    width: 100,
                                                                    padding: '4px 8px',
                                                                    borderRadius: 4,
                                                                    border: '1px solid #d1d5db',
                                                                    fontSize: 12,
                                                                    background: mode === 'manual' ? '#f5f5f5' : '#fff',
                                                                    opacity: mode === 'manual' ? 0.5 : 1,
                                                                }}
                                                            />
                                                        </div>
                                                    </td>
                                                    <td>
                                                        <button
                                                            type="button"
                                                            draggable={false}
                                                            onDragStart={e => e.stopPropagation()}
                                                            onMouseDown={e => e.stopPropagation()}
                                                            onClick={e => {
                                                                setCutoffPickerCpId(cp._id);
                                                                setCutoffPickerAnchor(e.currentTarget.getBoundingClientRect());
                                                            }}
                                                            title={isStart
                                                                ? (language === 'th' ? 'ถ้าเกินเวลานี้ นักวิ่งที่ยังไม่เริ่ม → DNS' : 'After this time, not-started runners → DNS')
                                                                : (language === 'th' ? 'ถ้าเกินเวลานี้ นักวิ่งที่ยังวิ่งไม่ถึง → DNF' : 'After this time, runners not reached → DNF')
                                                            }
                                                            style={{
                                                                width: '100%', padding: '4px 8px', border: '1px solid #ddd',
                                                                borderRadius: 4, fontFamily: 'inherit', fontSize: 12,
                                                                cursor: 'pointer', textAlign: 'left',
                                                                background: hasCutoff ? '#fff8f7' : '#fff',
                                                                color: hasCutoff ? '#dd4b39' : '#999',
                                                                fontWeight: hasCutoff ? 600 : 400,
                                                                display: 'flex', alignItems: 'center', gap: 6,
                                                            }}
                                                        >
                                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={hasCutoff ? '#dd4b39' : '#bbb'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                                                                <line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" />
                                                                <line x1="3" y1="10" x2="21" y2="10" />
                                                                <circle cx="16" cy="16" r="2" />
                                                            </svg>
                                                            {hasCutoff
                                                                ? `${parseCutoffDate(effectiveCutoff)}  ${parseCutoffTime(effectiveCutoff)}`
                                                                : (language === 'th' ? 'ตั้งเวลา...' : 'Set cutoff...')
                                                            }
                                                        </button>
                                                        {cutoffPickerCpId === cp._id && (
                                                            <CutoffDateTimePicker
                                                                value={effectiveCutoff}
                                                                anchorRect={cutoffPickerAnchor}
                                                                onChange={val => {
                                                                    if (!selectedCategory) return;
                                                                    // The legacy shared cutoffTime counts for every distance only
                                                                    // while the per-distance map is empty. Hand it over to each
                                                                    // distance on the first per-distance edit, then drop it — else
                                                                    // setting 5K silently removed it from 10K, and clearing the only
                                                                    // per-distance value brought the old one straight back.
                                                                    const nextMap = hasAnyPerCategoryCutoff
                                                                        ? { ...(cp.cutoffTimes || {}) }
                                                                        : Object.fromEntries(
                                                                            legacyCutoff
                                                                                ? [...new Set([...distancesUsing(cp), selectedCategory])].map(name => [name, legacyCutoff])
                                                                                : []
                                                                        ) as Record<string, string>;
                                                                    if (val) {
                                                                        nextMap[selectedCategory] = val;
                                                                    } else {
                                                                        delete nextMap[selectedCategory];
                                                                    }
                                                                    updateCheckpoint(cp._id, legacyCutoff
                                                                        ? { cutoffTimes: nextMap, cutoffTime: '' }
                                                                        : { cutoffTimes: nextMap });
                                                                }}
                                                                onClose={() => setCutoffPickerCpId(null)}
                                                            />
                                                        )}
                                                    </td>
                                                    <td style={{ textAlign: 'center' }}>
                                                        <div
                                                            className={`toggle-sim ${cp.active ? 'on' : ''}`}
                                                            onClick={() => handleToggle(cp)}
                                                            style={{ cursor: 'pointer' }}
                                                        />
                                                    </td>
                                                    <td style={{ textAlign: 'center' }}>
                                                        {(isStart || isFinish) ? (
                                                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ccc" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                <circle cx="12" cy="12" r="10" />
                                                                <line x1="15" y1="9" x2="9" y2="15" />
                                                                <line x1="9" y1="9" x2="15" y2="15" />
                                                            </svg>
                                                        ) : (
                                                            <button
                                                                onClick={() => handleDeleteClick(cp)}
                                                                style={{
                                                                    background: 'none', border: 'none', cursor: 'pointer',
                                                                    color: '#dd4b39', padding: 4,
                                                                }}
                                                                title={language === 'th' ? 'ลบ' : 'Delete'}
                                                            >
                                                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                    <polyline points="3 6 5 6 21 6" />
                                                                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                                                </svg>
                                                            </button>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                </tbody>
                            </table>
                        )}

                        {/* Info box */}
                        <div style={{
                            marginTop: 15, padding: 15, background: '#fcfcfc',
                            border: '1px dashed #d2d6de', borderRadius: 3,
                        }}>
                            <h4 style={{ fontSize: 12, marginBottom: 8, color: '#3c8dbc', display: 'flex', alignItems: 'center', gap: 6 }}>
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 1 4 12.9V17a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1v-2.1A7 7 0 0 1 12 2z" /></svg>
                                {language === 'th' ? 'วิธีตั้งค่า Checkpoint Mapping' : 'How Checkpoint Mapping Works'}
                            </h4>
                            <ul style={{ fontSize: 11, color: '#666', marginLeft: 20, lineHeight: 1.6 }}>
                                <li><strong>KM {language === 'th' ? 'สะสม' : 'Cumulative'}:</strong> {language === 'th' ? 'ระบุระยะทางจริงที่นักวิ่งของระยะนี้ต้องวิ่งถึงจุดตรวจนั้น ๆ' : 'Specify the actual distance runners in this category must cover to reach this checkpoint.'}</li>
                                <li><strong>{language === 'th' ? 'Timing Method / Reader ID' : 'Timing Method / Reader ID'}:</strong> {language === 'th' ? 'เลือกวิธีจับเวลา (RFID / Manual) และกำหนด Reader ID สำหรับแต่ละจุด' : 'Choose timing method (RFID / Manual) and set Reader ID for each checkpoint.'}</li>
                                <li><strong>Cut-off:</strong> {language === 'th' ? 'กำหนดเวลาตัดตัวนักกีฬา หากเกินเวลานี้สถานะนักกีฬาจะถูกเปลี่ยนเป็น DNF/OTL อัตโนมัติ' : 'Set the cutoff time. Athletes exceeding this time will be automatically marked DNF/OTL.'}</li>
                                <li><strong>{language === 'th' ? 'ดึงจุด Checkpoint' : 'Pull checkpoints'}:</strong> {language === 'th' ? 'เลือกระยะทางด้านบน แล้วกดปุ่ม "ดึงจุด Checkpoint" เพื่อเลือกจุดที่ต้องการใช้ในระยะนั้น จากนั้นจึงบันทึกแผนที่เส้นทาง' : 'Select a distance above, click "Pull checkpoints" to choose which checkpoints to use for that distance, then save the route map.'}</li>
                            </ul>
                        </div>
                    </>
                )}
            </div>
        </AdminLayout>
    );
}
