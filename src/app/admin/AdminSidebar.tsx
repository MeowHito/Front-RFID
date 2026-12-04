'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useLanguage } from '@/lib/language-context';
import { ROUTE_TO_MODULE, isAdminRole } from '@/lib/permissions';

const SIDEBAR_SCROLL_KEY = 'admin_sidebar_scroll_top';
const SIDEBAR_COLLAPSED_KEY = 'admin_sidebar_collapsed_sections';

interface MenuItem {
    href: string;
    label: string;
    labelEn: string;
    icon: string;
    iconColor?: string;
    badge?: string;
}

interface MenuSection {
    header: string;
    headerEn: string;
    items: MenuItem[];
    /** Start collapsed until the user opens it (e.g. rarely-used menus). */
    defaultCollapsed?: boolean;
}

const menuSections: MenuSection[] = [
    {
        header: 'MAIN NAVIGATION',
        headerEn: 'MAIN NAVIGATION',
        items: [
            { href: '/admin/events', label: 'จัดการอีเวนต์', labelEn: 'Manage Events', icon: 'calendar-check', iconColor: '' },
            { href: '/admin/events/create', label: 'สร้างกิจกรรมใหม่', labelEn: 'Create New Event', icon: 'circle-plus', iconColor: '#00a65a' },
        ]
    },
    {
        header: 'RACE CONFIG (ตั้งค่าสนาม)',
        headerEn: 'RACE CONFIG',
        items: [
            { href: '/admin/checkpoints', label: 'สร้างจุด Checkpoint', labelEn: 'Manage Checkpoints', icon: 'map-location-dot' },
            { href: '/admin/checkpoints/create', label: 'Checkpoint & Mapping', labelEn: 'Route & Mapping', icon: 'route', iconColor: '#00a65a' },
        ]
    },
    {
        header: 'PARTICIPANTS (นักกีฬา)',
        headerEn: 'PARTICIPANTS',
        items: [
            { href: '/admin/participants', label: 'นำเข้าข้อมูลจาก Racetiger', labelEn: 'Import from RaceTiger', icon: 'file-import' },
            { href: '/admin/applicants-import', label: 'นำเข้ารายชื่อผู้สมัคร (Excel)', labelEn: 'Import Applicants (Excel)', icon: 'file-import', iconColor: '#0ea5e9' },
            { href: '/admin/categories', label: 'ประเภทกลุ่มอายุ', labelEn: 'Age Groups', icon: 'layer-group' },
            { href: '/admin/bib-check', label: 'เช็คบิบ', labelEn: 'Check BIB', icon: 'magnifying-glass' },
            { href: '/admin/bib-check-2', label: 'เช็คบิบ2', labelEn: 'Checkbib2', icon: 'paint-brush', iconColor: '#0ea5e9' },
            { href: '/admin/finish-time', label: 'สแกนโชว์เวลา (Gun Time)', labelEn: 'Finish Time Display', icon: 'stopwatch', iconColor: '#eab308' },
        ]
    },
    {
        header: 'ID CARD IMPORT (นำเข้าด้วยบัตร)',
        headerEn: 'ID CARD IMPORT',
        items: [
            { href: '/admin/id-card-import', label: 'นำเข้าด้วยบัตรประชาชน', labelEn: 'Import via ID Card', icon: 'credit-card', iconColor: '#8b5cf6' },
        ]
    },
    {
        header: 'RFID & TIMING (ระบบจับเวลา)',
        headerEn: 'RFID & TIMING',
        items: [
            { href: '/admin/live-monitor', label: 'MC Ai', labelEn: 'MC Ai', icon: 'desktop', iconColor: '#00c0ef' },
            { href: '/admin/checkpoint-monitor', label: 'Checkpoint Monitor', labelEn: 'Checkpoint Monitor', icon: 'map-location-dot', iconColor: '#f97316' },
            // Hidden from sidebar for now (page still exists) — re-enable later:
            // { href: '/admin/scan', label: 'สแกน QR/บาร์โค้ด', labelEn: 'QR/Barcode Scan', icon: 'qrcode', iconColor: '#2563eb' },
        ]
    },
    {
        header: 'CCTV MONITOR (กล้องวงจรปิด)',
        headerEn: 'CCTV MONITOR',
        items: [
            { href: '/admin/cctv-live', label: 'ดูกล้องสด', labelEn: 'Live Feeds', icon: 'signal', iconColor: '#16a34a' },
            { href: '/admin/cctv-recordings', label: 'พื้นที่จัดเก็บวิดีโอ', labelEn: 'Video Storage', icon: 'database', iconColor: '#7c3aed' },
            { href: '/admin/cctv-settings', label: 'ตั้งค่า CCTV', labelEn: 'CCTV Settings', icon: 'gear', iconColor: '#6366f1' },
        ]
    },
    {
        header: 'CCTV BETA (Larix → EC2)',
        headerEn: 'CCTV BETA (Larix → EC2)',
        items: [
            { href: '/admin/cctv-beta-live', label: 'ดูสด (Beta)', labelEn: 'Live Feeds (Beta)', icon: 'signal', iconColor: '#f59e0b', badge: 'BETA' },
            { href: '/admin/cctv-beta-recordings', label: 'การบันทึก (Beta)', labelEn: 'Recordings (Beta)', icon: 'database', iconColor: '#f59e0b', badge: 'BETA' },
            { href: '/admin/cctv-beta-cameras', label: 'จัดการกล้อง (Beta)', labelEn: 'Manage Cameras (Beta)', icon: 'video', iconColor: '#f59e0b', badge: 'BETA' },
        ]
    },
    {
        header: 'RESULTS & REPORTS (รายงาน)',
        headerEn: 'RESULTS & REPORTS',
        items: [
            { href: '/admin/results', label: 'ผลการแข่งขัน', labelEn: 'Results', icon: 'trophy', iconColor: '#f39c12' },
            { href: '/admin/general-chart', label: 'กราฟสถิติ', labelEn: 'General Chart', icon: 'bar-chart', iconColor: '#0ea5e9' },
            { href: '/admin/display', label: 'การแสดงผล', labelEn: 'Display Settings', icon: 'desktop' },
            { href: '/admin/award-builder', label: 'สร้างรายการรางวัล', labelEn: 'Award Builder', icon: 'ranking-star', iconColor: '#b91c1c' },
            { href: '/admin/certificates', label: 'ใบประกาศ', labelEn: 'Certificates', icon: 'print' },
            { href: '/admin/eslip', label: 'E-Slip', labelEn: 'E-Slip', icon: 'id-card' },
            { href: '/admin/eslip-scan', label: 'สแกน E-Slip (จอ)', labelEn: 'E-Slip Scan Display', icon: 'qrcode', iconColor: '#16a34a' },
            { href: '/admin/eslip2', label: 'E-Slip 2 Editor', labelEn: 'E-Slip 2 Editor', icon: 'paint-brush', iconColor: '#8b5cf6' },
            { href: '/admin/links', label: 'ลิงก์แชร์', labelEn: 'Share Links', icon: 'route' },
            { href: '/admin/export', label: 'ส่งออกข้อมูล', labelEn: 'Export Data', icon: 'file-excel' },
        ]
    },
    {
        header: 'SYSTEM',
        headerEn: 'SYSTEM',
        items: [
            { href: '/admin/users', label: 'จัดการผู้ใช้งาน', labelEn: 'Manage Users', icon: 'users' },
            { href: '/admin/edit-history', label: 'ประวัติการแก้ไขข้อมูล', labelEn: 'Edit History', icon: 'history', iconColor: '#dc2626' },
            { href: '/admin/settings', label: 'ตั้งค่าระบบ', labelEn: 'System Settings', icon: 'gear' },
        ]
    },
    {
        // Older award/ranking pages — superseded by "สร้างรายการรางวัล" (Award Builder)
        // but kept reachable. Starts collapsed so it doesn't clutter the sidebar.
        header: 'เมนูอื่นๆ (ใช้ไม่บ่อย)',
        headerEn: 'MORE TOOLS (RARELY USED)',
        defaultCollapsed: true,
        items: [
            { href: '/admin/age-group-ranking', label: 'อันดับกลุ่มอายุ', labelEn: 'Age Group Ranking', icon: 'ranking-star' },
            { href: '/admin/top-overall', label: 'Top Runners', labelEn: 'Top Runners', icon: 'trophy', iconColor: '#ee6b6e' },
            { href: '/admin/best-of-province', label: 'Best of จังหวัด', labelEn: 'Best of Province', icon: 'pin-star', iconColor: '#0d9488' },
            { href: '/admin/target-time-ranking', label: 'อันดับเวลาตามเป้าหมาย', labelEn: 'Target Time Ranking', icon: 'stopwatch' },
        ]
    },
];

// Simple SVG icons mapped by name
function SidebarIcon({ name, color }: { name: string; color?: string }) {
    const style = color ? { color } : {};
    const icons: Record<string, React.ReactElement> = {
        'calendar-check': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /><path d="M9 16l2 2 4-4" /></svg>,
        'circle-plus': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="16" /><line x1="8" y1="12" x2="16" y2="12" /></svg>,
        'layer-group': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="12 2 2 7 12 12 22 7 12 2" /><polyline points="2 17 12 22 22 17" /><polyline points="2 12 12 17 22 12" /></svg>,
        'map-location-dot': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" /></svg>,
        'pin-star': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><polygon points="12,6.5 12.9,9 15.5,9 13.4,10.6 14.2,13.1 12,11.6 9.8,13.1 10.6,10.6 8.5,9 11.1,9" /></svg>,
        'route': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="6" cy="19" r="3" /><circle cx="18" cy="5" r="3" /><path d="M12 19h4.5a3.5 3.5 0 0 0 0-7h-9a3.5 3.5 0 0 1 0-7H12" /></svg>,
        'users': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg>,
        'history': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 3v5h5" /><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" /><path d="M12 7v5l4 2" /></svg>,
        'user-plus': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="8.5" cy="7" r="4" /><line x1="20" y1="8" x2="20" y2="14" /><line x1="23" y1="11" x2="17" y2="11" /></svg>,
        'file-import': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="12" y1="18" x2="12" y2="12" /><polyline points="9 15 12 12 15 15" /></svg>,
        'magnifying-glass': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>,
        'desktop': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="14" rx="2" /><line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" /></svg>,
        'server': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="2" width="20" height="8" rx="2" /><rect x="2" y="14" width="20" height="8" rx="2" /><line x1="6" y1="6" x2="6.01" y2="6" /><line x1="6" y1="18" x2="6.01" y2="18" /></svg>,
        'id-card': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="5" width="20" height="14" rx="2" /><line x1="2" y1="10" x2="22" y2="10" /></svg>,
        'database': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" /><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" /></svg>,
        'trophy': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" /><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" /><path d="M4 22h16" /><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 19.24 7 20h10c0-.76-.85-1.25-2.03-1.79C14.47 17.98 14 17.55 14 17v-2.34" /><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" /></svg>,
        'print': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="6 9 6 2 18 2 18 9" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" /></svg>,
        'file-excel': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="10" y1="12" x2="14" y2="18" /><line x1="14" y1="12" x2="10" y2="18" /></svg>,
        'gear': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>,
        'credit-card': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="1" y="4" width="22" height="16" rx="2" /><line x1="1" y1="10" x2="23" y2="10" /><line x1="5" y1="15" x2="9" y2="15" /><line x1="13" y1="15" x2="15" y2="15" /></svg>,
        'qrcode': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><line x1="14" y1="14" x2="14" y2="17" /><line x1="14" y1="21" x2="17" y2="21" /><line x1="21" y1="14" x2="21" y2="21" /><line x1="17" y1="17" x2="21" y2="17" /></svg>,
        'paint-brush': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18.37 2.63 14 7l3 3 4.37-4.37a2.12 2.12 0 1 0-3-3Z" /><path d="M9 8c-2 0-3 1.5-3 3.5 0 1.5.5 2.5-1 4-1 1-2 1-2 1 1.5 1.5 3 2 4.5 2 2.5 0 4.5-2 4.5-4.5C12 11.5 11 8 9 8Z" /><path d="M14.5 7.5 17 10" /></svg>,
        'ranking-star': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2l2.09 6.26L20 9.27l-4.91 3.82L16.18 20 12 16.77 7.82 20l1.09-6.91L4 9.27l5.91-1.01L12 2z" /></svg>,
        'bar-chart': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="12" width="4" height="9" rx="1" /><rect x="10" y="7" width="4" height="14" rx="1" /><rect x="17" y="3" width="4" height="18" rx="1" /></svg>,
        'stopwatch': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="10" y1="2" x2="14" y2="2" /><circle cx="12" cy="14" r="8" /><line x1="12" y1="14" x2="12" y2="10" /><line x1="18.5" y1="7.5" x2="20" y2="6" /></svg>,
        'video': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="23 7 16 12 23 17 23 7" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" /></svg>,
        'signal': <svg style={style} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M2 12a10 10 0 0 1 20 0" /><path d="M5 12a7 7 0 0 1 14 0" /><path d="M8 12a4 4 0 0 1 8 0" /><circle cx="12" cy="16" r="1" fill="currentColor" /></svg>,
    };
    return icons[name] || <span>•</span>;
}


export default function AdminSidebar() {
    const pathname = usePathname();
    const { user } = useAuth();
    const { language } = useLanguage();
    const sidebarRef = useRef<HTMLElement | null>(null);

    const admin = isAdminRole(user?.role);
    const perms = user?.modulePermissions || {};

    // Filter sections based on permissions
    const sections = admin ? menuSections : menuSections.map(section => {
        const filteredItems = section.items.filter(item => {
            const modKey = ROUTE_TO_MODULE[item.href];
            if (!modKey) return false;
            if (modKey === '_always') return true;
            if (modKey === '_admin_only') return false;
            return perms[modKey]?.view === true;
        });
        return { ...section, items: filteredItems };
    }).filter(section => section.items.length > 0);

    const normalizedPathname = pathname.split('?')[0];
    const allItemHrefs = sections.flatMap(section => section.items.map(item => item.href.split('?')[0]));
    const exactMatchHref = allItemHrefs.find(href => href === normalizedPathname);
    const bestPartialMatchHref = exactMatchHref || allItemHrefs
        .filter(href => normalizedPathname.startsWith(href + '/'))
        .sort((a, b) => b.length - a.length)[0];

    const isActive = (href: string) => href.split('?')[0] === bestPartialMatchHref;

    // ── Collapsible sections ──
    // Persist which section headers are collapsed so the user's choice sticks
    // across navigation and reloads. The section holding the active page is
    // always forced open so the current location never gets hidden.
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

    useEffect(() => {
        if (typeof window === 'undefined') return;
        try {
            const saved = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
            if (saved) setCollapsed(JSON.parse(saved));
        } catch { /* ignore malformed */ }
    }, []);

    const toggleSection = (key: string) => {
        setCollapsed(prev => {
            const current = prev[key] ?? !!sections.find(sec => sec.header === key)?.defaultCollapsed;
            const next = { ...prev, [key]: !current };
            try { window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, JSON.stringify(next)); } catch { /* ignore */ }
            return next;
        });
    };

    const activeSectionKey = sections.find(section =>
        section.items.some(item => isActive(item.href))
    )?.header;

    useEffect(() => {
        if (typeof window === 'undefined') return;

        const restoreScroll = () => {
            const saved = window.sessionStorage.getItem(SIDEBAR_SCROLL_KEY);
            const scrollTop = saved ? Number(saved) : 0;
            if (sidebarRef.current && Number.isFinite(scrollTop)) {
                sidebarRef.current.scrollTop = scrollTop;
            }
        };

        restoreScroll();
        const raf = window.requestAnimationFrame(restoreScroll);
        return () => window.cancelAnimationFrame(raf);
    }, [pathname]);

    useEffect(() => {
        const el = sidebarRef.current;
        if (!el || typeof window === 'undefined') return;

        const handleScroll = () => {
            window.sessionStorage.setItem(SIDEBAR_SCROLL_KEY, String(el.scrollTop));
        };

        el.addEventListener('scroll', handleScroll, { passive: true });
        return () => el.removeEventListener('scroll', handleScroll);
    }, []);

    return (
        <aside
            ref={sidebarRef}
            className="main-sidebar"
        >
            <ul className="sidebar-menu">
                {sections.map((section, sIdx) => {
                    const isSectionOpen = section.header === activeSectionKey || !(collapsed[section.header] ?? section.defaultCollapsed);
                    return (
                    <div key={sIdx} className="sidebar-section">
                        <button
                            type="button"
                            className={`sidebar-header${isSectionOpen ? '' : ' collapsed'}`}
                            onClick={() => toggleSection(section.header)}
                            aria-expanded={isSectionOpen}
                        >
                            <span className="sidebar-header-label">
                                {language === 'th' ? section.header : section.headerEn}
                            </span>
                            <svg className="sidebar-header-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="6 9 12 15 18 9" />
                            </svg>
                        </button>
                        <div className={`sidebar-items${isSectionOpen ? '' : ' collapsed'}`}>
                            <ul className="sidebar-items-inner">
                                {section.items.map((item) => (
                                    <li key={item.href} className={isActive(item.href) ? 'active' : ''}>
                                        <Link
                                            href={item.href}
                                            tabIndex={isSectionOpen ? 0 : -1}
                                            onClick={() => {
                                                if (typeof window !== 'undefined' && sidebarRef.current) {
                                                    window.sessionStorage.setItem(SIDEBAR_SCROLL_KEY, String(sidebarRef.current.scrollTop));
                                                }
                                            }}
                                        >
                                            <span className="sidebar-icon">
                                                <SidebarIcon name={item.icon} color={item.iconColor} />
                                            </span>
                                            <span className="sidebar-label">{language === 'th' ? item.label : item.labelEn}</span>
                                            {item.badge && (
                                                <span className="menu-badge">{item.badge}</span>
                                            )}
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </div>
                    );
                })}
            </ul>
        </aside>
    );
}
