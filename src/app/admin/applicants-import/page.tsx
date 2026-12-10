'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { useLanguage } from '@/lib/language-context';
import { categoryDistanceLabel, findRunnerCategory } from '@/lib/category-distance';
import AdminLayout from '../AdminLayout';
import '../admin.css';

interface Campaign {
    _id: string;
    name: string;
    nameTh?: string;
    nameEn?: string;
    slug?: string;
    categories?: { name?: string; distance?: string }[];
}

interface ApplicantRow {
    idCard: string;
    bib: string;
    firstName: string;
    lastName: string;
    fullName: string;
    firstNameEn: string;
    lastNameEn: string;
    fullNameEn: string;
    phone: string;
    age: string;
    gender: string;
    ageGroup: string;
    shirtSize: string;
    category: string;
    team: string;
    challenge: string;
    birthDate: string;
    chipCode: string;
    printingCode: string;
    bloodType: string;
    wave: string;
    nationality: string;
    extra: Record<string, string>;
}

type FieldKey = keyof Omit<ApplicantRow, 'extra'>;

interface ExistingApplicant extends ApplicantRow {
    _id: string;
}

// Markers that flag a column as the English-language spelling of a name
// (rosters use "(ภาษาอังกฤษ)", "(Eng)", "Name EN", …).
const EN_MARKER_RE = /ภาษาอังกฤษ|อังกฤษ|english|\ben\b|\beng\b/i;

// English-name columns, checked before everything else when the header carries
// an English marker.
const EN_HEADER_MAP: { field: FieldKey; keywords: string[] }[] = [
    { field: 'fullNameEn', keywords: ['ชื่อ-นามสกุล', 'ชื่อ - นามสกุล', 'ชื่อ นามสกุล', 'ชื่อสกุล', 'ชื่อ-สกุล', 'fullname', 'full name'] },
    { field: 'lastNameEn', keywords: ['นามสกุล', 'สกุล', 'lastname', 'last name', 'surname'] },
    { field: 'firstNameEn', keywords: ['ชื่อจริง', 'ชื่อ', 'firstname', 'first name', 'name'] },
];
const EN_NAME_EXCLUDE = ['ทีม', 'team', 'club', 'อีเว้นท์', 'อีเวนท์', 'event', 'อีเมล', 'email'];
const THAI_CHAR_RE = /[\u0E00-\u0E7F]/;
// Latin-only name headers ("First Name", "Last Name", "Full Name") are the
// English spelling columns — the Thai ones are always labelled in Thai.
// A bare "Name" is left to the normal map, it's too generic to claim.
const LATIN_EN_NAME_KEYWORDS = ['firstname', 'first name', 'lastname', 'last name', 'surname', 'fullname', 'full name'];

// Header keyword → field. Checked in order, so more specific entries come first.
// `exclude` lets a field bow out for look-alike headers (e.g. "หมายเลขออเดอร์"
// is an order number, not a BIB; "ชื่อทีม"/"ชื่ออีเว้นท์" are not a person's name).
const HEADER_MAP: { field: FieldKey; keywords: string[]; exclude?: string[] }[] = [
    { field: 'challenge', keywords: ['challenge', 'เลือกเวลาในการลงแข่งขัน'] },
    // RaceTiger columns — ahead of idCard ("national" ⊂ "nationality"), the name
    // fields ("name" ⊂ "WAVENAME"), bib ("number" ⊂ "chip number") and team ("กลุ่ม").
    { field: 'printingCode', keywords: ['printcode', 'print code', 'printingcode', 'printing code'] },
    { field: 'chipCode', keywords: ['chipcode', 'chip code', 'chip', 'ชิป'] },
    { field: 'bloodType', keywords: ['blood', 'กรุ๊ปเลือด', 'หมู่เลือด', 'เลือด'] },
    { field: 'wave', keywords: ['wavename', 'wave', 'กลุ่มปล่อยตัว', 'รอบปล่อยตัว', 'start box', 'block start', 'start block', 'blockstart', 'block', 'บล็อก', 'บล๊อก'] },
    { field: 'nationality', keywords: ['countryregion', 'country', 'nationality', 'สัญชาติ', 'ประเทศ'] },
    { field: 'birthDate', keywords: ['birthdate', 'birth date', 'date of birth', 'birthday', 'dob', 'วันเกิด', 'วัน/เดือน/ปีเกิด', 'วันเดือนปีเกิด'] },
    { field: 'idCard', keywords: ['เลขบัตร', 'บัตรประชาชน', 'ประชาชน', 'เลขประจำตัว', 'idcard', 'id card', 'citizen', 'cid', 'national'] },
    { field: 'fullName', keywords: ['ชื่อ-นามสกุล', 'ชื่อ - นามสกุล', 'ชื่อ นามสกุล', 'ชื่อสกุล', 'ชื่อ-สกุล', 'fullname', 'full name'], exclude: ['อังกฤษ', 'english'] },
    { field: 'lastName', keywords: ['นามสกุล', 'สกุล', 'lastname', 'last name', 'surname'], exclude: ['อังกฤษ', 'english'] },
    { field: 'firstName', keywords: ['ชื่อจริง', 'ชื่อ', 'firstname', 'first name', 'name'], exclude: ['ทีม', 'team', 'อีเว้นท์', 'อีเวนท์', 'event', 'อีเมล', 'อังกฤษ', 'english'] },
    { field: 'bib', keywords: ['bib', 'บิบ', 'หมายเลข', 'เลขวิ่ง', 'เบอร์วิ่ง', 'เบอร์เสื้อ', 'number', 'no.'], exclude: ['ออเดอร์', 'order', 'โทร'] },
    { field: 'phone', keywords: ['เบอร์โทร', 'เบอร์', 'โทรศัพท์', 'โทร', 'phone', 'mobile', 'tel'], exclude: ['ฉุกเฉิน', 'ติดต่อฉุกเฉิน'] },
    { field: 'ageGroup', keywords: ['กลุ่มอายุ', 'รุ่นอายุ', 'age group', 'agegroup', 'รุ่น'] },
    { field: 'age', keywords: ['อายุ', 'age'] },
    { field: 'gender', keywords: ['เพศ', 'gender', 'sex'] },
    { field: 'shirtSize', keywords: ['ขนาดเสื้อ', 'ไซส์เสื้อ', 'เสื้อ', 'ขนาด', 'shirt', 'size'], exclude: ['ประเภท', 'type'] },
    { field: 'category', keywords: ['ประเภท', 'ระยะ', 'category', 'distance'], exclude: ['เสื้อ', 'shirt'] },
    { field: 'team', keywords: ['ทีม', 'กลุ่ม', 'team', 'club'] },
];

function detectField(header: string): FieldKey | null {
    const h = header.toLowerCase().replace(/\s+/g, ' ').trim();
    // A header marked as English maps to the *En name fields when it names a
    // person; otherwise it falls through to the normal map.
    const looksEnglishName =
        EN_MARKER_RE.test(h) ||
        (!THAI_CHAR_RE.test(h) && LATIN_EN_NAME_KEYWORDS.some(k => h.includes(k)));
    if (looksEnglishName && !EN_NAME_EXCLUDE.some(k => h.includes(k))) {
        for (const { field, keywords } of EN_HEADER_MAP) {
            if (keywords.some(k => h.includes(k.toLowerCase()))) return field;
        }
    }
    for (const { field, keywords, exclude } of HEADER_MAP) {
        if (exclude && exclude.some(k => h.includes(k.toLowerCase()))) continue;
        if (keywords.some(k => h.includes(k.toLowerCase()))) return field;
    }
    return null;
}

/**
 * Find the row most likely to be the header. Exported rosters often put a title
 * row (e.g. "ชื่ออีเว้นท์ | 100K") above the real column headers, so we can't
 * blindly assume row 0 — pick the row whose cells map to the most known fields.
 */
function detectHeaderRow(aoa: unknown[][]): number {
    const scan = Math.min(aoa.length, 8);
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < scan; i++) {
        const cells = aoa[i] || [];
        let score = 0;
        for (const c of cells) {
            const s = String(c ?? '').trim();
            if (s && detectField(s)) score++;
        }
        if (score > bestScore) { bestScore = score; bestIdx = i; }
    }
    return bestIdx;
}

function blankRow(): ApplicantRow {
    return { idCard: '', bib: '', firstName: '', lastName: '', fullName: '', firstNameEn: '', lastNameEn: '', fullNameEn: '', phone: '', age: '', gender: '', ageGroup: '', shirtSize: '', category: '', team: '', challenge: '', birthDate: '', chipCode: '', printingCode: '', bloodType: '', wave: '', nationality: '', extra: {} };
}

const PREVIEW_COLS: { field: FieldKey; th: string; en: string }[] = [
    { field: 'bib', th: 'BIB', en: 'BIB' },
    { field: 'idCard', th: 'เลขบัตรประชาชน', en: 'ID Card' },
    { field: 'fullName', th: 'ชื่อ-นามสกุล (ไทย)', en: 'Full Name (TH)' },
    { field: 'fullNameEn', th: 'ชื่อ-นามสกุล (อังกฤษ)', en: 'Full Name (EN)' },
    { field: 'phone', th: 'เบอร์โทร', en: 'Phone' },
    { field: 'age', th: 'อายุ', en: 'Age' },
    { field: 'gender', th: 'เพศ', en: 'Gender' },
    { field: 'ageGroup', th: 'กลุ่มอายุ', en: 'Age Group' },
    { field: 'shirtSize', th: 'ขนาดเสื้อ', en: 'Shirt' },
    { field: 'team', th: 'ชื่อทีม', en: 'Team' },
    { field: 'challenge', th: 'Challenge', en: 'Challenge' },
    { field: 'birthDate', th: 'วันเกิด', en: 'Birth Date' },
    { field: 'chipCode', th: 'Chip Code', en: 'Chip Code' },
    { field: 'printingCode', th: 'Print Code', en: 'Print Code' },
    { field: 'bloodType', th: 'กรุ๊ปเลือด', en: 'Blood Type' },
    { field: 'wave', th: 'Wave', en: 'Wave' },
    { field: 'nationality', th: 'สัญชาติ', en: 'Nationality' },
];

// Columns written by "ดาวน์โหลดข้อมูลเดิม". Header names are the ones the
// importer detects, so an exported file re-imports cleanly after editing.
const EXPORT_COLS: { field: FieldKey; th: string; width: number }[] = [
    { field: 'idCard', th: 'เลขบัตรประชาชน', width: 18 },
    { field: 'bib', th: 'BIB', width: 10 },
    { field: 'firstName', th: 'ชื่อ', width: 18 },
    { field: 'lastName', th: 'นามสกุล', width: 18 },
    { field: 'firstNameEn', th: 'ชื่อ (ภาษาอังกฤษ)', width: 18 },
    { field: 'lastNameEn', th: 'นามสกุล (ภาษาอังกฤษ)', width: 18 },
    { field: 'phone', th: 'เบอร์โทร', width: 14 },
    { field: 'age', th: 'อายุ', width: 8 },
    { field: 'gender', th: 'เพศ', width: 8 },
    { field: 'ageGroup', th: 'กลุ่มอายุ', width: 16 },
    { field: 'shirtSize', th: 'ขนาดเสื้อ', width: 10 },
    { field: 'category', th: 'ประเภท', width: 12 },
    { field: 'team', th: 'ชื่อทีม', width: 20 },
    { field: 'challenge', th: 'Challenge', width: 16 },
    { field: 'birthDate', th: 'วันเกิด', width: 14 },
    { field: 'chipCode', th: 'Chip Code', width: 16 },
    { field: 'printingCode', th: 'Print Code', width: 16 },
    { field: 'bloodType', th: 'กรุ๊ปเลือด', width: 10 },
    { field: 'wave', th: 'Wave', width: 12 },
    { field: 'nationality', th: 'สัญชาติ', width: 10 },
];

// Cell text for export — null/undefined and a lone "-" placeholder count as empty.
function cellText(v: unknown): string {
    const s = v === null || v === undefined ? '' : String(v).trim();
    return s === '-' ? '' : s;
}

// RaceTiger's template spells gender in lowercase English.
function toRaceTigerGender(raw: unknown): string {
    const g = cellText(raw).toLowerCase();
    if (!g) return '';
    if (['m', 'male', 'man', 'ชาย'].includes(g)) return 'male';
    if (['f', 'female', 'woman', 'หญิง'].includes(g)) return 'female';
    return cellText(raw);
}

/**
 * Birthdates reach us as an Excel date serial, a real date cell, or text in any of
 * dd/mm/yyyy · yyyy-mm-dd · dd.mm.yyyy — RaceTiger (and our storage) wants
 * yyyy-mm-dd C.E., so everything is normalised on the way in. Thai rosters usually
 * write a Buddhist year (2539), which is shifted back 543 years. Day-first is
 * assumed for ambiguous text like 05/02/1996, the way Thai rosters write it.
 * Anything unparseable is kept as typed so the admin can see and fix it.
 */
function normalizeBirthDate(raw: unknown): string {
    if (raw === null || raw === undefined) return '';
    const iso = (y: number, m: number, d: number): string => {
        const year = y >= 2400 ? y - 543 : y;
        if (!(year > 1900 && year < 2200) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return '';
        return `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    };
    if (raw instanceof Date) {
        return isNaN(raw.getTime()) ? '' : iso(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
    }
    const s = String(raw).trim();
    if (!s || s === '-') return '';
    // A bare number is an Excel date serial (days since 1899-12-30) — but a lone
    // 4-digit value is a year, not a serial, so it is left alone.
    if (/^\d{1,6}(\.\d+)?$/.test(s) && !/^\d{4}$/.test(s)) {
        const n = Number(s);
        if (n > 0 && n < 80000) {
            const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000);
            return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) || s;
        }
    }
    const parts = s.split(/[^0-9]+/).filter(Boolean).map(Number);
    if (parts.length === 3) {
        const [a, b, c] = parts;
        const out = a > 31 ? iso(a, b, c) : iso(c, b, a);
        if (out) return out;
    }
    return s;
}

// RaceTiger wants a 3-letter country code (THA). Codes pass through upper-cased;
// the common ways rosters write Thai nationality become THA; anything else stays as typed.
function toRaceTigerCountry(raw: unknown): string {
    const s = cellText(raw);
    if (/^[a-z]{3}$/i.test(s)) return s.toUpperCase();
    if (/^(ไทย|สัญชาติไทย|thai|thailand|th)$/i.test(s)) return 'THA';
    return s;
}

// Plain positive integers go out as numbers (like the template); anything else
// — leading zeros, "BUM 44" — stays text so nothing is mangled.
function numberish(s: string): string | number {
    return /^[1-9]\d{0,14}$/.test(s) ? Number(s) : s;
}

const RACETIGER_SHEET_NAME = '运动员导入表';

// Columns of RaceTiger's athlete import template (Athlete-import-template-en.xlsx),
// in the template's order and spelling — " NAME" really has a leading space.
// There is one name column, the template's own " NAME", and it carries the ENGLISH
// spelling; it falls back to the Thai name for anyone with no English spelling on
// file rather than exporting them nameless.
// Columns empty for every runner in the chosen distance are dropped on export;
// RACENO is always filled.
type RaceTigerValue = string | number;
const RACETIGER_COLS: { header: string; width: number; value: (r: ApplicantRow, i: number) => RaceTigerValue }[] = [
    { header: 'RACENO', width: 8, value: (_r, i) => i + 1 },
    { header: 'BIB', width: 10, value: r => numberish(cellText(r.bib)) },
    { header: ' NAME', width: 28, value: r => cellText(r.fullNameEn) || cellText(`${r.firstNameEn || ''} ${r.lastNameEn || ''}`) || cellText(r.fullName) || cellText(`${r.firstName || ''} ${r.lastName || ''}`) },
    { header: 'CHIPCODE1', width: 16, value: r => cellText(r.chipCode) },
    { header: 'PRINTCODE1', width: 16, value: r => cellText(r.printingCode) },
    { header: 'ATHLETETYPE', width: 14, value: () => '' },
    { header: 'CERIFTYPE', width: 12, value: () => '' },
    { header: 'GENDER', width: 9, value: r => toRaceTigerGender(r.gender) },
    { header: 'PHONE', width: 14, value: r => cellText(r.phone) },
    { header: 'IDTYPE', width: 10, value: () => '' },
    { header: 'IDNUMBER', width: 18, value: r => cellText(r.idCard) },
    { header: 'BIRTHDATE', width: 12, value: r => normalizeBirthDate(r.birthDate) },
    { header: 'AGE', width: 6, value: r => numberish(cellText(r.age)) },
    { header: 'BLOOD_TYPE', width: 11, value: r => cellText(r.bloodType) },
    { header: 'WAVENAME', width: 12, value: r => cellText(r.wave) },
    { header: 'TSHIRT', width: 9, value: r => cellText(r.shirtSize) },
    { header: 'CATEGORYNAME', width: 24, value: r => cellText(r.ageGroup) },
    { header: 'CATEGORY2NAME', width: 16, value: () => '' },
    { header: 'TEAMNAME', width: 20, value: r => cellText(r.team) },
    { header: 'COUNTRYREGION', width: 14, value: r => toRaceTigerCountry(r.nationality) },
    { header: 'PROVINCE', width: 14, value: () => '' },
    { header: 'CITY', width: 14, value: () => '' },
    { header: 'CLUBNAME', width: 16, value: () => '' },
];

// Distance bucket for applicants whose category matches none of the campaign's distances.
const UNMATCHED_DISTANCE = '__unmatched__';

// Sheet that "ดาวน์โหลดข้อมูลเดิม" gives applicants matching no distance. Its name is
// not a distance, so re-importing the file must not copy it into `category`.
const UNMATCHED_SHEET_LABEL = { th: 'ไม่ตรงระยะไหน', en: 'No matching distance' };
const UNMATCHED_SHEET_NAMES = new Set(Object.values(UNMATCHED_SHEET_LABEL).map(v => v.toLowerCase()));

// Excel sheet names: max 31 chars, none of \ / ? * [ ] :, unique (case-insensitive), not blank.
function uniqueSheetName(label: string, used: Set<string>): string {
    const base = (label.replace(/[\\/?*[\]:]/g, '-').replace(/^'+|'+$/g, '').trim() || 'Sheet').slice(0, 31);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
        const suffix = ` (${n})`;
        name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    }
    used.add(name.toLowerCase());
    return name;
}

export default function ApplicantsImportPage() {
    const { language } = useLanguage();
    const [campaign, setCampaign] = useState<Campaign | null>(null);
    const [loading, setLoading] = useState(true);
    const [existingCount, setExistingCount] = useState<number | null>(null);
    const [existingRows, setExistingRows] = useState<ExistingApplicant[]>([]);
    const [existingLoading, setExistingLoading] = useState(false);
    const [existingSearch, setExistingSearch] = useState('');
    const [existingPage, setExistingPage] = useState(0);
    const [existingPageSize, setExistingPageSize] = useState<number | 'all'>(50);
    const [editingCell, setEditingCell] = useState<{ id: string; field: FieldKey } | null>(null);
    const [editingValue, setEditingValue] = useState('');
    const [savingCellId, setSavingCellId] = useState<string | null>(null);
    const [fileName, setFileName] = useState('');
    const [rows, setRows] = useState<ApplicantRow[]>([]);
    const [detectedHeaders, setDetectedHeaders] = useState<{ raw: string; field: FieldKey | null }[]>([]);
    const [mode, setMode] = useState<'replace' | 'append'>('replace');
    const [saving, setSaving] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const showToast = (message: string, type: 'success' | 'error') => {
        setToast({ message, type });
        setTimeout(() => setToast(null), type === 'error' ? 6000 : 3000);
    };

    const authHeaders = useCallback((): Record<string, string> => {
        const token = typeof window !== 'undefined' ? localStorage.getItem('auth_token') : null;
        const h: Record<string, string> = { 'Content-Type': 'application/json' };
        if (token) h['Authorization'] = `Bearer ${token}`;
        return h;
    }, []);

    const loadCount = useCallback(async (campaignId: string) => {
        try {
            const res = await fetch(`/api/applicants?campaignId=${campaignId}&limit=1`, { headers: authHeaders(), cache: 'no-store' });
            if (res.ok) {
                const data = await res.json();
                setExistingCount(data.total ?? 0);
            }
        } catch { /* */ }
    }, [authHeaders]);

    const loadExisting = useCallback(async (campaignId: string) => {
        setExistingLoading(true);
        try {
            const res = await fetch(`/api/applicants?campaignId=${campaignId}`, { headers: authHeaders(), cache: 'no-store' });
            if (res.ok) {
                const data = await res.json();
                setExistingRows(data.data || []);
                setExistingCount(data.total ?? (data.data || []).length);
            }
        } catch { /* */ }
        finally { setExistingLoading(false); }
    }, [authHeaders]);

    useEffect(() => {
        (async () => {
            try {
                const res = await fetch('/api/campaigns/featured', { cache: 'no-store', headers: authHeaders() });
                if (res.ok) {
                    const data = await res.json();
                    if (data?._id) {
                        setCampaign(data);
                        loadCount(data._id);
                        loadExisting(data._id);
                    }
                }
            } catch { /* */ }
            finally { setLoading(false); }
        })();
    }, [authHeaders, loadCount, loadExisting]);

    // Parse every sheet in the workbook (rosters often split distances across
    // sheets, e.g. 100K / 50K / 25K / 10K) and merge them into one roster.
    // Returns the number of parsed rows so the caller can flag empty files.
    const parseWorkbook = useCallback((workbook: XLSX.WorkBook): number => {
        const allRows: ApplicantRow[] = [];
        const multiSheet = workbook.SheetNames.length > 1;
        let displayMapping: { raw: string; field: FieldKey | null }[] | null = null;

        for (const sheetName of workbook.SheetNames) {
            const sheet = workbook.Sheets[sheetName];
            if (!sheet) continue;
            const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
            if (aoa.length === 0) continue;

            const headerIdx = detectHeaderRow(aoa);
            const headers = (aoa[headerIdx] || []).map(h => String(h ?? '').trim());
            const mapping = headers.map(h => ({ raw: h, field: h ? detectField(h) : null }));
            if (!displayMapping) displayMapping = mapping.filter(m => m.raw);

            for (let r = headerIdx + 1; r < aoa.length; r++) {
                const cells = aoa[r] || [];
                if (cells.every(c => String(c ?? '').trim() === '')) continue;
                const row = blankRow();
                headers.forEach((h, ci) => {
                    const field = mapping[ci].field;
                    if (!field) return; // unmapped columns are ignored — we only keep displayed data
                    const str = field === 'birthDate'
                        ? normalizeBirthDate(cells[ci])
                        : String(cells[ci] ?? '').trim();
                    if (!str) return;
                    // Don't clobber an already-filled field with a second matching column
                    if (!row[field]) (row[field] as string) = str;
                });
                // In multi-sheet exports the sheet name is the distance/category
                if (!row.category && multiSheet && !UNMATCHED_SHEET_NAMES.has(sheetName.trim().toLowerCase())) row.category = sheetName.trim();
                // Compose fullName / split if needed
                if (!row.fullName && (row.firstName || row.lastName)) {
                    row.fullName = `${row.firstName} ${row.lastName}`.trim();
                }
                if (row.fullName && !row.firstName && !row.lastName) {
                    const parts = row.fullName.split(/\s+/);
                    row.firstName = parts.shift() || '';
                    row.lastName = parts.join(' ');
                }
                if (!row.fullNameEn && (row.firstNameEn || row.lastNameEn)) {
                    row.fullNameEn = `${row.firstNameEn} ${row.lastNameEn}`.trim();
                }
                if (row.fullNameEn && !row.firstNameEn && !row.lastNameEn) {
                    const partsEn = row.fullNameEn.split(/\s+/);
                    row.firstNameEn = partsEn.shift() || '';
                    row.lastNameEn = partsEn.join(' ');
                }
                if (row.fullName || row.fullNameEn || row.idCard || row.bib || row.phone) allRows.push(row);
            }
        }

        setDetectedHeaders(displayMapping || []);
        setRows(allRows);
        return allRows.length;
    }, []);

    const processFile = useCallback((file: File) => {
        const name = file.name;
        setFileName(name);
        const reader = new FileReader();
        reader.onload = (ev) => {
            try {
                const data = new Uint8Array(ev.target?.result as ArrayBuffer);
                const workbook = XLSX.read(data, { type: 'array' });
                const count = parseWorkbook(workbook);
                if (count === 0) {
                    showToast(language === 'th' ? 'ไฟล์ว่างเปล่า' : 'Empty file', 'error');
                }
            } catch {
                showToast(language === 'th' ? 'ไม่สามารถอ่านไฟล์ได้' : 'Cannot read file', 'error');
            }
        };
        reader.readAsArrayBuffer(file);
    }, [language, parseWorkbook]);

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) processFile(file);
        if (fileInputRef.current) fileInputRef.current.value = '';
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault(); e.stopPropagation();
        setDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (!file) return;
        const ext = file.name.toLowerCase();
        if (!ext.endsWith('.csv') && !ext.endsWith('.xlsx') && !ext.endsWith('.xls')) {
            showToast(language === 'th' ? 'รองรับเฉพาะไฟล์ Excel / CSV' : 'Only Excel / CSV files', 'error');
            return;
        }
        processFile(file);
    };

    const handleUpload = async () => {
        if (!campaign?._id || rows.length === 0) return;
        setSaving(true);
        try {
            // Send only the fields we actually store/display — never the bulky `extra`
            // (addresses, emails, emergency contacts, etc.). A full roster's extra
            // columns push the payload past the reverse-proxy body limit → HTTP 413.
            const slim = rows.map(r => ({
                idCard: r.idCard, bib: r.bib, firstName: r.firstName, lastName: r.lastName,
                fullName: r.fullName, firstNameEn: r.firstNameEn, lastNameEn: r.lastNameEn,
                fullNameEn: r.fullNameEn, phone: r.phone, age: r.age, gender: r.gender,
                ageGroup: r.ageGroup, shirtSize: r.shirtSize, category: r.category,
                team: r.team, challenge: r.challenge,
                birthDate: r.birthDate,
                chipCode: r.chipCode, printingCode: r.printingCode, bloodType: r.bloodType,
                wave: r.wave, nationality: r.nationality,
            }));

            // Upload in batches so very large rosters stay well under the proxy's
            // request-size limit. The first batch honours the chosen mode; the rest
            // append so we never wipe what we just inserted.
            const BATCH = 500;
            let inserted = 0;
            for (let i = 0; i < slim.length; i += BATCH) {
                const chunk = slim.slice(i, i + BATCH);
                const res = await fetch('/api/applicants/bulk', {
                    method: 'POST',
                    headers: authHeaders(),
                    body: JSON.stringify({
                        campaignId: campaign._id,
                        mode: i === 0 ? mode : 'append',
                        rows: chunk,
                    }),
                });
                if (!res.ok) {
                    const err = await res.json().catch(() => ({}));
                    throw new Error(err?.message || err?.error || `HTTP ${res.status}`);
                }
                const data = await res.json();
                inserted += data.inserted ?? chunk.length;
            }
            showToast(language === 'th' ? `บันทึกสำเร็จ ${inserted} รายการ` : `Imported ${inserted} rows`, 'success');
            setRows([]);
            setFileName('');
            setDetectedHeaders([]);
            loadExisting(campaign._id);
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : 'Unknown error';
            showToast(language === 'th' ? `บันทึกไม่สำเร็จ: ${msg}` : `Failed: ${msg}`, 'error');
        } finally {
            setSaving(false);
        }
    };

    const handleClear = async () => {
        if (!campaign?._id) return;
        if (!confirm(language === 'th' ? 'ลบรายชื่อทั้งหมดของกิจกรรมนี้?' : 'Delete all applicants for this campaign?')) return;
        try {
            const res = await fetch(`/api/applicants?campaignId=${campaign._id}`, { method: 'DELETE', headers: authHeaders() });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            showToast(language === 'th' ? `ลบแล้ว ${data.deleted} รายการ` : `Deleted ${data.deleted} rows`, 'success');
            loadExisting(campaign._id);
        } catch {
            showToast(language === 'th' ? 'ลบไม่สำเร็จ' : 'Delete failed', 'error');
        }
    };

    // ─── Inline edit / delete on the already-uploaded roster ─────────

    const startEdit = (row: ExistingApplicant, field: FieldKey) => {
        setEditingCell({ id: row._id, field });
        setEditingValue(row[field] || '');
    };

    const cancelEdit = () => { setEditingCell(null); setEditingValue(''); };

    const commitEdit = async () => {
        if (!editingCell) return;
        const { id, field } = editingCell;
        const prevRow = existingRows.find(r => r._id === id);
        const prevValue = prevRow ? prevRow[field] : '';
        if (prevValue === editingValue) { cancelEdit(); return; }
        setSavingCellId(id);
        setExistingRows(rs => rs.map(r => (r._id === id ? { ...r, [field]: editingValue } : r)));
        setEditingCell(null);
        try {
            const res = await fetch(`/api/applicants/${id}`, {
                method: 'PATCH',
                headers: authHeaders(),
                body: JSON.stringify({ [field]: editingValue }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const updated = await res.json();
            setExistingRows(rs => rs.map(r => (r._id === id ? { ...r, ...updated } : r)));
        } catch {
            showToast(language === 'th' ? 'บันทึกไม่สำเร็จ' : 'Save failed', 'error');
            if (prevRow) setExistingRows(rs => rs.map(r => (r._id === id ? prevRow : r)));
        } finally {
            setSavingCellId(null);
            setEditingValue('');
        }
    };

    const deleteExistingRow = async (row: ExistingApplicant) => {
        if (!confirm(language === 'th' ? `ลบ ${row.fullName || row.bib || 'รายการนี้'}?` : `Delete ${row.fullName || row.bib || 'this row'}?`)) return;
        const prev = existingRows;
        setExistingRows(rs => rs.filter(r => r._id !== row._id));
        try {
            const res = await fetch(`/api/applicants/${row._id}`, { method: 'DELETE', headers: authHeaders() });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            setExistingCount(c => (c !== null ? Math.max(0, c - 1) : c));
        } catch {
            showToast(language === 'th' ? 'ลบไม่สำเร็จ' : 'Delete failed', 'error');
            setExistingRows(prev);
        }
    };

    // ─── Distances ───────────────────────────────────────────────────
    // Buttons come from the campaign's own distances (same labels as /event);
    // each applicant is matched to one by its raw `category`. Without campaign
    // distances we fall back to the distinct raw categories in the roster.
    const [selectedDistance, setSelectedDistance] = useState<string | null>(null);
    const { distanceGroups, distanceKeyById } = useMemo(() => {
        const cats = (campaign?.categories || []).filter(c => c && (c.name || c.distance));
        const catKey = (c: { name?: string; distance?: string }) => c.name || c.distance || '';
        const keyById = new Map<string, string>();
        const counts = new Map<string, number>();
        for (const r of existingRows) {
            let key: string;
            if (cats.length) {
                const m = findRunnerCategory(r.category, cats);
                key = m ? catKey(m) : UNMATCHED_DISTANCE;
            } else {
                key = cellText(r.category) || UNMATCHED_DISTANCE;
            }
            keyById.set(r._id, key);
            counts.set(key, (counts.get(key) || 0) + 1);
        }
        const groups: { key: string; label: string; count: number }[] = [];
        const seen = new Set<string>();
        if (cats.length) {
            for (const c of cats) {
                const key = catKey(c);
                if (seen.has(key)) continue;
                seen.add(key);
                // Category name first, same as the /event tabs — two categories can share one distance ("5 KM").
                groups.push({ key, label: String(c.name || '').trim() || categoryDistanceLabel(c), count: counts.get(key) || 0 });
            }
        } else {
            [...counts.keys()]
                .filter(k => k !== UNMATCHED_DISTANCE)
                .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
                .forEach(k => groups.push({ key: k, label: k, count: counts.get(k) || 0 }));
        }
        const unmatched = counts.get(UNMATCHED_DISTANCE) || 0;
        if (unmatched) groups.push({ key: UNMATCHED_DISTANCE, label: '', count: unmatched });
        return { distanceGroups: groups, distanceKeyById: keyById };
    }, [campaign?.categories, existingRows]);

    const distanceLabel = (g: { key: string; label: string }) =>
        g.key === UNMATCHED_DISTANCE ? (language === 'th' ? 'ไม่ตรงระยะไหน' : 'No matching distance') : g.label;
    const selectedGroup = distanceGroups.find(g => g.key === selectedDistance) || null;

    // Drop the selection if that distance disappears (e.g. roster cleared).
    useEffect(() => {
        if (selectedDistance && !distanceGroups.some(g => g.key === selectedDistance)) setSelectedDistance(null);
    }, [distanceGroups, selectedDistance]);

    // Export the chosen distance as a RaceTiger athlete import file.
    const exportRaceTiger = () => {
        if (!campaign || !selectedGroup) return;
        const list = existingRows
            .filter(r => distanceKeyById.get(r._id) === selectedGroup.key)
            .sort((a, b) => cellText(a.bib).localeCompare(cellText(b.bib), undefined, { numeric: true }));
        if (list.length === 0) {
            showToast(language === 'th' ? 'ระยะนี้ยังไม่มีรายชื่อ' : 'No applicants in this distance', 'error');
            return;
        }
        const matrix = list.map((r, i) => RACETIGER_COLS.map(c => c.value(r, i)));
        const keep = RACETIGER_COLS.map((_, ci) => matrix.some(row => row[ci] !== ''));
        const cols = RACETIGER_COLS.filter((_, ci) => keep[ci]);
        const body = matrix.map(row => row.filter((_, ci) => keep[ci]));
        const ws = XLSX.utils.aoa_to_sheet([cols.map(c => c.header), ...body]);
        ws['!cols'] = cols.map(c => ({ wch: c.width }));
        const label = distanceLabel(selectedGroup);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, RACETIGER_SHEET_NAME);
        const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '-').trim();
        const campaignName = safe(campaign.nameTh || campaign.nameEn || campaign.name || 'campaign');
        XLSX.writeFile(wb, `Athlete-import-${campaignName}-${safe(label)}-${list.length}.xlsx`);
        showToast(language === 'th'
            ? `ส่งออก ${label} ${list.length.toLocaleString()} รายการ`
            : `Exported ${label}: ${list.length.toLocaleString()} rows`, 'success');
    };

    const distanceFiltered = selectedDistance
        ? existingRows.filter(r => distanceKeyById.get(r._id) === selectedDistance)
        : existingRows;
    const filteredExisting = existingSearch.trim()
        ? distanceFiltered.filter(r => {
            const q = existingSearch.trim().toLowerCase();
            return [r.bib, r.idCard, r.fullName, r.fullNameEn, r.phone].some(v => (v || '').toLowerCase().includes(q));
        })
        : distanceFiltered;
    // 'all' shows the whole (filtered) roster on one page.
    const existingPageSizeNum = existingPageSize === 'all' ? Math.max(1, filteredExisting.length) : existingPageSize;
    const existingPageCount = Math.max(1, Math.ceil(filteredExisting.length / existingPageSizeNum));
    const existingPageClamped = Math.min(existingPage, existingPageCount - 1);
    const existingFrom = existingPageClamped * existingPageSizeNum;
    const pagedExisting = filteredExisting.slice(existingFrom, existingFrom + existingPageSizeNum);

    // Wave and Team only exist for some events — hide each column when no row has one.
    const existingCols = useMemo(() => {
        const hasWave = existingRows.some(r => cellText(r.wave));
        const hasTeam = existingRows.some(r => cellText(r.team));
        return PREVIEW_COLS.filter(c => (c.field !== 'wave' || hasWave) && (c.field !== 'team' || hasTeam));
    }, [existingRows]);
    const previewCols = useMemo(() => {
        const hasWave = rows.some(r => cellText(r.wave));
        const hasTeam = rows.some(r => cellText(r.team));
        return PREVIEW_COLS.filter(c => (c.field !== 'wave' || hasWave) && (c.field !== 'team' || hasTeam));
    }, [rows]);

    const downloadTemplate = () => {
        const ws = XLSX.utils.aoa_to_sheet([
            ['เลขบัตรประชาชน', 'BIB', 'ชื่อ', 'นามสกุล', 'First Name', 'Last Name', 'เบอร์โทร', 'อายุ', 'เพศ', 'กลุ่มอายุ', 'ขนาดเสื้อ', 'ประเภท', 'ชื่อทีม', 'วันเกิด', 'Chip Code', 'Print Code', 'กรุ๊ปเลือด', 'Wave', 'สัญชาติ'],
            ['1234567890123', '001', 'ดีใจ', 'ใจดี', 'Deejai', 'Jaidee', '0812345678', '38', 'ชาย', '35-39 ปี', '2XL', '10K', 'Action Running Club', '1988-05-02', '', 'BZ73532', 'O', 'A', 'THA'],
        ]);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Applicants');
        XLSX.writeFile(wb, 'applicants-template.xlsx');
    };

    // Export the roster that is already in the system back to .xlsx, using the
    // exact header names the importer detects — so the admin can download it,
    // edit it, and upload the same file straight back.
    const [exporting, setExporting] = useState(false);
    const downloadExisting = async () => {
        if (!campaign?._id || exporting) return;
        setExporting(true);
        try {
            const res = await fetch(`/api/applicants?campaignId=${campaign._id}`, { headers: authHeaders(), cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            const list: Record<string, unknown>[] = data?.data || [];
            if (list.length === 0) {
                showToast(language === 'th' ? 'ยังไม่มีข้อมูลในระบบ' : 'No data to export', 'error');
                return;
            }
            // One sheet per distance (same buckets as the distance chips below), in the
            // campaign's distance order; applicants matching no distance get their own sheet.
            // The importer reads every sheet back, so the file still re-imports as-is.
            const cats = (campaign.categories || []).filter(c => c && (c.name || c.distance));
            const catKey = (c: { name?: string; distance?: string }) => c.name || c.distance || '';
            const buckets = new Map<string, Record<string, unknown>[]>();
            for (const r of list) {
                let key: string;
                if (cats.length) {
                    const m = findRunnerCategory(cellText(r.category), cats);
                    key = m ? catKey(m) : UNMATCHED_DISTANCE;
                } else {
                    key = cellText(r.category) || UNMATCHED_DISTANCE;
                }
                const bucket = buckets.get(key);
                if (bucket) bucket.push(r); else buckets.set(key, [r]);
            }
            const order = cats.length
                ? [...new Set(cats.map(catKey))]
                : [...buckets.keys()].filter(k => k !== UNMATCHED_DISTANCE).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            order.push(UNMATCHED_DISTANCE);

            const header = EXPORT_COLS.map(c => c.th);
            const wb = XLSX.utils.book_new();
            const usedNames = new Set<string>();
            for (const key of order) {
                const rowsOfDistance = buckets.get(key);
                if (!rowsOfDistance?.length) continue;
                const body = rowsOfDistance.map(r => EXPORT_COLS.map(c => {
                    const v = r[c.field];
                    return v === null || v === undefined ? '' : String(v);
                }));
                const ws = XLSX.utils.aoa_to_sheet([header, ...body]);
                ws['!cols'] = EXPORT_COLS.map(c => ({ wch: c.width }));
                const label = key === UNMATCHED_DISTANCE ? (language === 'th' ? UNMATCHED_SHEET_LABEL.th : UNMATCHED_SHEET_LABEL.en) : key;
                XLSX.utils.book_append_sheet(wb, ws, uniqueSheetName(label, usedNames));
            }
            const safeName = (campaign.nameTh || campaign.nameEn || campaign.name || 'campaign').replace(/[\\/:*?"<>|]/g, '-').trim();
            XLSX.writeFile(wb, `applicants-${safeName}-${list.length}.xlsx`);
            showToast(language === 'th' ? `ดาวน์โหลด ${list.length.toLocaleString()} รายการ` : `Exported ${list.length.toLocaleString()} rows`, 'success');
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : 'Unknown error';
            showToast(language === 'th' ? `ดาวน์โหลดไม่สำเร็จ: ${msg}` : `Export failed: ${msg}`, 'error');
        } finally {
            setExporting(false);
        }
    };

    useEffect(() => { setExistingPage(0); }, [existingSearch, selectedDistance, existingPageSize]);

    const publicUrl = campaign
        ? `${typeof window !== 'undefined' ? window.location.origin : ''}/applicant-status/${campaign.slug || campaign._id}`
        : '';

    return (
        <AdminLayout breadcrumbItems={[{ label: 'นำเข้ารายชื่อผู้สมัคร', labelEn: 'Import Applicants' }]}>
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

            {loading ? (
                <div className="content-box" style={{ padding: 30, textAlign: 'center', color: '#999' }}>
                    {language === 'th' ? 'กำลังโหลด...' : 'Loading...'}
                </div>
            ) : !campaign ? (
                <div className="content-box" style={{ padding: 24 }}>
                    <p style={{ color: '#666', marginBottom: 8, fontSize: 14 }}>
                        {language === 'th'
                            ? 'ยังไม่ได้เลือกกิจกรรมหลัก กรุณาไปที่หน้าอีเวนต์แล้วกดดาวที่กิจกรรมที่ต้องการ'
                            : 'No featured event. Please go to Events and star a campaign.'}
                    </p>
                    <a href="/admin/events" style={{ display: 'inline-block', marginTop: 4, padding: '6px 16px', borderRadius: 6, background: '#3b82f6', color: '#fff', fontWeight: 600, textDecoration: 'none', fontSize: 13 }}>
                        {language === 'th' ? 'ไปหน้าจัดการอีเวนต์' : 'Go to Events'}
                    </a>
                </div>
            ) : (
                <>
                    {/* Header */}
                    <div className="content-box" style={{ padding: '16px 20px', marginBottom: 16 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                            <div>
                                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#1e293b' }}>
                                    📋 {language === 'th' ? 'นำเข้ารายชื่อผู้สมัคร (Excel)' : 'Import Applicants (Excel)'}
                                </h2>
                                <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
                                    {language === 'th' ? 'กิจกรรม: ' : 'Campaign: '}
                                    <strong>{campaign.nameTh || campaign.nameEn || campaign.name}</strong>
                                    {existingCount !== null && (
                                        <span style={{ marginLeft: 8, color: '#0ea5e9', fontWeight: 600 }}>
                                            ({language === 'th' ? 'มีอยู่แล้ว ' : 'existing '}{existingCount.toLocaleString()})
                                        </span>
                                    )}
                                </p>
                            </div>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button onClick={downloadTemplate} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 600, color: '#475569' }}>
                                    ⬇️ {language === 'th' ? 'เทมเพลต' : 'Template'}
                                </button>
                                {existingCount ? (
                                    <button onClick={downloadExisting} disabled={exporting} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #bae6fd', background: '#f0f9ff', cursor: exporting ? 'wait' : 'pointer', fontSize: 13, fontWeight: 600, color: '#0369a1' }}>
                                        📥 {exporting
                                            ? (language === 'th' ? 'กำลังดาวน์โหลด...' : 'Exporting...')
                                            : (language === 'th' ? 'ดาวน์โหลดข้อมูลเดิม' : 'Export current data')}
                                    </button>
                                ) : null}
                                {existingCount ? (
                                    <button onClick={handleClear} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #fecaca', background: '#fef2f2', cursor: 'pointer', fontSize: 13, fontWeight: 600, color: '#dc2626' }}>
                                        🗑️ {language === 'th' ? 'ล้างทั้งหมด' : 'Clear all'}
                                    </button>
                                ) : null}
                            </div>
                        </div>
                    </div>

                    {/* Public link */}
                    <div className="content-box" style={{ padding: '14px 20px', marginBottom: 16, background: '#f0f9ff', border: '1px solid #bae6fd' }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: '#0369a1', marginBottom: 6 }}>
                            🔗 {language === 'th' ? 'ลิงก์หน้าค้นหาสำหรับผู้สมัคร (สาธารณะ)' : 'Public applicant search link'}
                        </div>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                            <code style={{ flex: 1, minWidth: 240, fontSize: 12, fontFamily: 'monospace', background: '#fff', border: '1px solid #bae6fd', borderRadius: 6, padding: '8px 10px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {publicUrl}
                            </code>
                            <button onClick={() => { navigator.clipboard?.writeText(publicUrl); showToast('Copied!', 'success'); }} style={{ padding: '8px 14px', borderRadius: 6, border: 'none', background: '#0ea5e9', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>
                                📋 Copy
                            </button>
                            <a href={publicUrl} target="_blank" rel="noopener noreferrer" style={{ padding: '8px 14px', borderRadius: 6, border: '1px solid #bae6fd', background: '#fff', color: '#0369a1', textDecoration: 'none', fontSize: 13, fontWeight: 600 }}>
                                ↗ {language === 'th' ? 'เปิด' : 'Open'}
                            </a>
                        </div>
                    </div>

                    {/* Drop zone — compact, this is a rarely-used fallback */}
                    <div className="content-box" style={{ padding: 12, marginBottom: 16 }}>
                        <div
                            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                            onDragLeave={() => setDragging(false)}
                            onDrop={handleDrop}
                            onClick={() => fileInputRef.current?.click()}
                            style={{
                                border: `2px dashed ${dragging ? '#3b82f6' : '#cbd5e1'}`,
                                borderRadius: 10, padding: '10px 16px', textAlign: 'left',
                                cursor: 'pointer', background: dragging ? '#eff6ff' : '#f8fafc',
                                transition: 'all 0.15s', display: 'flex', alignItems: 'center', gap: 12,
                            }}
                        >
                            <div style={{ fontSize: 22 }}>📂</div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 13, fontWeight: 700, color: '#334155' }}>
                                    {fileName || (language === 'th' ? 'ลากไฟล์ Excel มาวาง หรือคลิกเพื่อเลือกไฟล์' : 'Drag an Excel file here or click to choose')}
                                </div>
                                <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                                    {language === 'th' ? 'รองรับ .xlsx .xls .csv' : 'Supports .xlsx .xls .csv'}
                                </div>
                            </div>
                            <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleFileChange} style={{ display: 'none' }} />
                        </div>

                        {/* Detected header mapping */}
                        {detectedHeaders.length > 0 && (
                            <div style={{ marginTop: 12, fontSize: 12, color: '#475569' }}>
                                <strong>{language === 'th' ? 'จับคู่คอลัมน์:' : 'Detected columns:'}</strong>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                                    {detectedHeaders.map((h, i) => (
                                        <span key={i} style={{
                                            padding: '3px 10px', borderRadius: 20, fontSize: 11, fontWeight: 600,
                                            background: h.field ? '#dcfce7' : '#f1f5f9',
                                            color: h.field ? '#166534' : '#94a3b8',
                                            border: `1px solid ${h.field ? '#bbf7d0' : '#e2e8f0'}`,
                                        }}>
                                            {h.raw} {h.field ? `→ ${h.field}` : `→ (${language === 'th' ? 'ข้อมูลเพิ่มเติม' : 'extra'})`}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Existing roster — editable in place, no need to re-upload for small updates */}
                    <div className="content-box" style={{ padding: 20, marginBottom: 16 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
                            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: '#1e293b' }}>
                                📑 {language === 'th' ? `รายชื่อที่มีอยู่แล้ว (${existingCount ?? 0})` : `Existing roster (${existingCount ?? 0})`}
                            </h3>
                            <input
                                type="text"
                                value={existingSearch}
                                onChange={(e) => setExistingSearch(e.target.value)}
                                placeholder={language === 'th' ? 'ค้นหา BIB, ชื่อ, เบอร์โทร...' : 'Search BIB, name, phone...'}
                                style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: 13, minWidth: 220 }}
                            />
                        </div>
                        {/* Distance picker — the roster is split per distance; pick one to export for RaceTiger */}
                        {!existingLoading && existingRows.length > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12, padding: '10px 12px', borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                    <span style={{ fontSize: 12, fontWeight: 700, color: '#475569', marginRight: 2 }}>
                                        🏁 {language === 'th' ? 'ระยะ:' : 'Distance:'}
                                    </span>
                                    {[{ key: '', label: language === 'th' ? 'ทั้งหมด' : 'All', count: existingRows.length }, ...distanceGroups].map(g => {
                                        const active = (selectedDistance || '') === g.key;
                                        const unmatched = g.key === UNMATCHED_DISTANCE;
                                        return (
                                            <button
                                                key={g.key || '__all__'}
                                                onClick={() => setSelectedDistance(g.key || null)}
                                                style={{
                                                    padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                                                    border: `1px solid ${active ? (unmatched ? '#f59e0b' : '#2563eb') : (unmatched ? '#fde68a' : '#cbd5e1')}`,
                                                    background: active ? (unmatched ? '#f59e0b' : '#2563eb') : (unmatched ? '#fffbeb' : '#fff'),
                                                    color: active ? '#fff' : (unmatched ? '#b45309' : '#334155'),
                                                }}
                                            >
                                                {g.key ? distanceLabel(g) : g.label}
                                                <span style={{ marginLeft: 6, fontWeight: 600, opacity: 0.75 }}>{g.count.toLocaleString()}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                                <button
                                    onClick={exportRaceTiger}
                                    disabled={!selectedGroup || selectedGroup.count === 0}
                                    title={!selectedGroup ? (language === 'th' ? 'เลือกระยะก่อนส่งออก' : 'Pick a distance first') : undefined}
                                    style={{
                                        padding: '8px 14px', borderRadius: 8, fontSize: 13, fontWeight: 700,
                                        border: '1px solid', borderColor: selectedGroup && selectedGroup.count > 0 ? '#16a34a' : '#e2e8f0',
                                        background: selectedGroup && selectedGroup.count > 0 ? '#16a34a' : '#f1f5f9',
                                        color: selectedGroup && selectedGroup.count > 0 ? '#fff' : '#94a3b8',
                                        cursor: selectedGroup && selectedGroup.count > 0 ? 'pointer' : 'not-allowed',
                                    }}
                                >
                                    📤 {selectedGroup
                                        ? (language === 'th' ? `ส่งออก RaceTiger (${distanceLabel(selectedGroup)})` : `Export RaceTiger (${distanceLabel(selectedGroup)})`)
                                        : (language === 'th' ? 'เลือกระยะก่อนส่งออก RaceTiger' : 'Pick a distance to export')}
                                </button>
                            </div>
                        )}
                        {existingLoading ? (
                            <div style={{ padding: 30, textAlign: 'center', color: '#999', fontSize: 13 }}>
                                {language === 'th' ? 'กำลังโหลด...' : 'Loading...'}
                            </div>
                        ) : existingRows.length === 0 ? (
                            <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>
                                {language === 'th' ? 'ยังไม่มีรายชื่อในระบบ อัพโหลดไฟล์ด้านบนเพื่อเริ่มต้น' : 'No applicants yet. Upload a file above to get started.'}
                            </div>
                        ) : (
                            <>
                                <div style={{ overflow: 'auto', maxHeight: 560 }}>
                                    <table className="data-table" style={{ width: '100%', fontSize: 13, borderCollapse: 'separate', borderSpacing: 0 }}>
                                        <thead>
                                            <tr>
                                                <th style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f1f5f9' }}>#</th>
                                                {existingCols.map(c => (
                                                    <th key={c.field} style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f1f5f9' }}>
                                                        {language === 'th' ? c.th : c.en}
                                                    </th>
                                                ))}
                                                <th style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f1f5f9' }}></th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {pagedExisting.map((r, idx) => (
                                                <tr key={r._id}>
                                                    <td>{existingFrom + idx + 1}</td>
                                                    {existingCols.map(c => {
                                                        const isEditing = editingCell?.id === r._id && editingCell.field === c.field;
                                                        return (
                                                            <td
                                                                key={c.field}
                                                                onClick={() => !isEditing && startEdit(r, c.field)}
                                                                style={{
                                                                    cursor: 'pointer',
                                                                    fontWeight: c.field === 'bib' ? 700 : undefined,
                                                                    color: c.field === 'bib' && !isEditing ? '#2563eb' : undefined,
                                                                    opacity: savingCellId === r._id ? 0.6 : 1,
                                                                    minWidth: 70,
                                                                }}
                                                                title={language === 'th' ? 'คลิกเพื่อแก้ไข' : 'Click to edit'}
                                                            >
                                                                {isEditing ? (
                                                                    <input
                                                                        autoFocus
                                                                        value={editingValue}
                                                                        onChange={(e) => setEditingValue(e.target.value)}
                                                                        onBlur={commitEdit}
                                                                        onKeyDown={(e) => {
                                                                            if (e.key === 'Enter') commitEdit();
                                                                            if (e.key === 'Escape') cancelEdit();
                                                                        }}
                                                                        style={{ width: '100%', minWidth: 70, padding: '2px 6px', fontSize: 13, border: '1px solid #3b82f6', borderRadius: 4 }}
                                                                    />
                                                                ) : (
                                                                    r[c.field] || '-'
                                                                )}
                                                            </td>
                                                        );
                                                    })}
                                                    <td>
                                                        <button
                                                            onClick={() => deleteExistingRow(r)}
                                                            title={language === 'th' ? 'ลบ' : 'Delete'}
                                                            style={{ border: 'none', background: 'transparent', color: '#dc2626', cursor: 'pointer', fontSize: 14 }}
                                                        >
                                                            🗑️
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                {/* Footer: how many rows are shown, the page-size picker, and the pager */}
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#64748b' }}>
                                        <span>
                                            {language === 'th'
                                                ? `แสดง ${filteredExisting.length === 0 ? 0 : (existingFrom + 1).toLocaleString()} ถึง ${Math.min(existingFrom + existingPageSizeNum, filteredExisting.length).toLocaleString()} จาก ${filteredExisting.length.toLocaleString()} แถว`
                                                : `Showing ${filteredExisting.length === 0 ? 0 : (existingFrom + 1).toLocaleString()} to ${Math.min(existingFrom + existingPageSizeNum, filteredExisting.length).toLocaleString()} of ${filteredExisting.length.toLocaleString()} rows`}
                                        </span>
                                        <select
                                            value={String(existingPageSize)}
                                            onChange={(e) => setExistingPageSize(e.target.value === 'all' ? 'all' : Number(e.target.value))}
                                            style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', fontSize: 13, fontWeight: 600, color: '#334155', cursor: 'pointer' }}
                                        >
                                            {[25, 50, 100, 200].map(n => <option key={n} value={n}>{n}</option>)}
                                            <option value="all">{language === 'th' ? 'ทั้งหมด' : 'All'}</option>
                                        </select>
                                        <span>{language === 'th' ? 'แถวต่อหน้า' : 'rows per page'}</span>
                                    </div>
                                    {existingPageCount > 1 && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                            <button
                                                onClick={() => setExistingPage(p => Math.max(0, p - 1))}
                                                disabled={existingPageClamped === 0}
                                                style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', cursor: existingPageClamped === 0 ? 'not-allowed' : 'pointer', fontSize: 13 }}
                                            >
                                                ‹ {language === 'th' ? 'ก่อนหน้า' : 'Prev'}
                                            </button>
                                            <span style={{ fontSize: 13, color: '#64748b' }}>
                                                {existingPageClamped + 1} / {existingPageCount}
                                            </span>
                                            <button
                                                onClick={() => setExistingPage(p => Math.min(existingPageCount - 1, p + 1))}
                                                disabled={existingPageClamped >= existingPageCount - 1}
                                                style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', cursor: existingPageClamped >= existingPageCount - 1 ? 'not-allowed' : 'pointer', fontSize: 13 }}
                                            >
                                                {language === 'th' ? 'ถัดไป' : 'Next'} ›
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </>
                        )}
                    </div>

                    {/* Preview + actions */}
                    {rows.length > 0 && (
                        <div className="content-box" style={{ padding: 20 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
                                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: '#1e293b' }}>
                                    {language === 'th' ? `ตัวอย่างข้อมูล ${rows.length.toLocaleString()} รายการ` : `Preview ${rows.length.toLocaleString()} rows`}
                                </h3>
                                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#475569', cursor: 'pointer' }}>
                                        <input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} />
                                        {language === 'th' ? 'แทนที่ทั้งหมด' : 'Replace all'}
                                    </label>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#475569', cursor: 'pointer' }}>
                                        <input type="radio" checked={mode === 'append'} onChange={() => setMode('append')} />
                                        {language === 'th' ? 'เพิ่มต่อ' : 'Append'}
                                    </label>
                                    <button onClick={handleUpload} disabled={saving} style={{
                                        padding: '10px 22px', borderRadius: 8, border: 'none',
                                        background: saving ? '#94a3b8' : 'linear-gradient(135deg, #22c55e, #16a34a)',
                                        color: '#fff', fontWeight: 800, fontSize: 15,
                                        cursor: saving ? 'not-allowed' : 'pointer',
                                    }}>
                                        {saving ? (language === 'th' ? 'กำลังบันทึก...' : 'Saving...') : (language === 'th' ? '💾 บันทึกเข้าระบบ' : '💾 Import')}
                                    </button>
                                </div>
                            </div>
                            <div style={{ overflowX: 'auto' }}>
                                <table className="data-table" style={{ width: '100%', fontSize: 13 }}>
                                    <thead>
                                        <tr>
                                            <th>#</th>
                                            {previewCols.map(c => <th key={c.field}>{language === 'th' ? c.th : c.en}</th>)}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {rows.slice(0, 50).map((r, idx) => (
                                            <tr key={idx}>
                                                <td>{idx + 1}</td>
                                                {previewCols.map(c => (
                                                    <td key={c.field} style={c.field === 'bib' ? { fontWeight: 700, color: '#2563eb' } : undefined}>
                                                        {r[c.field] || '-'}
                                                    </td>
                                                ))}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {rows.length > 50 && (
                                <p style={{ fontSize: 12, color: '#94a3b8', marginTop: 8 }}>
                                    {language === 'th' ? `แสดง 50 รายการแรกจากทั้งหมด ${rows.length.toLocaleString()} รายการ` : `Showing first 50 of ${rows.length.toLocaleString()} rows`}
                                </p>
                            )}
                        </div>
                    )}
                </>
            )}
        </AdminLayout>
    );
}
