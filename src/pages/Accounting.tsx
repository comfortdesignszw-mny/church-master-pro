import React, { useState, useEffect, useMemo } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type Member, type Transaction } from "@/db";
import { ArrowDownRight, ArrowUpRight, Plus, Wallet, Download, FileSpreadsheet, Lock, Users, Calendar, Filter, Building2, History, Search, Check } from "lucide-react";
import { format } from "date-fns";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { useSearchParams } from "react-router-dom";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { useAuth } from "@/lib/auth";

const DEFAULT_INCOME_CATEGORIES = [
  "Charity (for The Needy)",
  "Funeral Help (Chema)",
  "Health and Injuries (Urwere)",
  "Other",
  "Charity Contributions",
  "Church Rent",
  "Gifts",
  "Pledges",
  "Sunday Collections",
  "Fundraisings"
];

const DEFAULT_EXPENSE_CATEGORIES = [
  "Charity (for The Needy)",
  "Funeral Help (Chema)",
  "Health and Injuries (Urwere)",
  "Other",
  "Charity work",
  "Funeral",
  "Church Rent, Bills and Utilities",
  "Other Emergencies"
];

const MONTHS_LIST = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

const parseLocalDateSafe = (dateStr?: string): Date => {
  if (!dateStr) return new Date();
  const parts = dateStr.split('-').map(Number);
  if (parts.length === 3 && !parts.some(isNaN)) {
    return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  }
  const fallback = new Date(dateStr);
  return isNaN(fallback.getTime()) ? new Date() : fallback;
};

const detectImageFormat = (dataUri: string): 'PNG' | 'WEBP' | 'JPEG' => {
  const lower = dataUri.slice(0, 64).toLowerCase();
  if (lower.includes('image/png')) return 'PNG';
  if (lower.includes('image/webp')) return 'WEBP';
  return 'JPEG';
};

const getFamilyMemberIdsCount = (t: Transaction): number =>
  Math.max(
    Array.isArray(t.familyMemberIds) ? t.familyMemberIds.length : 0,
    Array.isArray(t.familyMemberSyncIds) ? t.familyMemberSyncIds.length : 0
  );

const isPerFamilyTransaction = (t: Transaction): boolean => getFamilyMemberIdsCount(t) > 1;

const resolveFamilyMembersForTx = (t: Transaction, allMembers: Member[]): Member[] => {
  const result: Member[] = [];
  const seen = new Set<number | string>();
  if (Array.isArray(t.familyMemberIds)) {
    for (const id of t.familyMemberIds) {
      const m = allMembers.find(mem => mem.id === id);
      if (m && !seen.has(m.id ?? id)) {
        seen.add(m.id ?? id);
        result.push(m);
      }
    }
  }
  if (result.length === 0 && Array.isArray(t.familyMemberSyncIds)) {
    for (const sid of t.familyMemberSyncIds) {
      const m = allMembers.find(mem => mem.syncId === sid);
      if (m && !seen.has(m.syncId ?? sid)) {
        seen.add(m.syncId ?? sid);
        result.push(m);
      }
    }
  }
  return result;
};

const formatContributorLabel = (t: Transaction, allMembers: Member[]): string => {
  if (isPerFamilyTransaction(t)) {
    const famMembers = resolveFamilyMembersForTx(t, allMembers);
    const count = getFamilyMemberIdsCount(t);
    const names = famMembers.length > 0 ? famMembers.map(m => m.fullName).join(', ') : `${count} adult members`;
    return t.familyLabel ? `Per Family (${t.familyLabel}) — ${names}` : `Per Family — ${names}`;
  }
  if (t.memberId === -1) return 'Collective Church Contribution';
  if (t.memberId) return allMembers.find(m => m.id === t.memberId)?.fullName || 'Unknown Member';
  return t.type === 'income' ? 'Anonymous Guest' : '—';
};

export function Accounting() {
  const { permissions, tenant } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const transactions = useLiveQuery(() => db.transactions.orderBy('date').reverse().toArray()) || [];
  const events = useLiveQuery(() => db.events.toArray()) || [];
  const members = useLiveQuery(() => db.members.toArray()) || [];
  const churchSettings = useLiveQuery(() => db.settings_church.toCollection().last());

  const branding = useMemo(() => ({
    name: churchSettings?.name || tenant?.name || "Church Master Pro",
    branch: churchSettings?.branch || tenant?.branch || "",
    district: churchSettings?.district || tenant?.district || "",
    province: churchSettings?.province || tenant?.province || "",
    venue: churchSettings?.venue || tenant?.venue || "",
    address: churchSettings?.address || tenant?.address || "",
    phone: churchSettings?.phone || tenant?.phone || "",
    email: churchSettings?.email || tenant?.email || "",
    logo: churchSettings?.logo || tenant?.logo || ""
  }), [churchSettings, tenant]);

  const incomeCategories = useMemo(() => Array.from(new Set([
    ...DEFAULT_INCOME_CATEGORIES,
    ...events.map(e => `${e.name} Contribution`)
  ])), [events]);

  const expenseCategories = useMemo(() => Array.from(new Set([
    ...DEFAULT_EXPENSE_CATEGORIES,
    ...events.map(e => `${e.name} Outgoing funds`)
  ])), [events]);

  const [activeTab, setActiveTab] = useState<'income' | 'expense'>('income');
  const [showAddForm, setShowAddForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [form, setForm] = useState<Partial<Transaction>>({
    type: 'income',
    amount: 0,
    date: new Date().toISOString().split('T')[0],
    category: incomeCategories[0],
    notes: ""
  });

  const [memberOption, setMemberOption] = useState<string>("anonymous");
  const [newMemberName, setNewMemberName] = useState<string>("");
  const [selectedFamilyMemberIds, setSelectedFamilyMemberIds] = useState<number[]>([]);
  const [familyLabel, setFamilyLabel] = useState<string>("");
  const [familySearch, setFamilySearch] = useState<string>("");
  const [customCategoryText, setCustomCategoryText] = useState<string>("");

  const adultMembers = useMemo(
    () => members.filter(m => m.group === 'Adult').sort((a, b) => a.fullName.localeCompare(b.fullName)),
    [members]
  );

  const [viewMode, setViewMode] = useState<'ledger' | 'reports' | 'per-user'>('ledger');
  const [reportYear, setReportYear] = useState<number>(new Date().getFullYear());
  const [reportInterval, setReportInterval] = useState<'weekly' | 'monthly' | 'quarterly'>('quarterly');
  const [selectedWeeklyDate, setSelectedWeeklyDate] = useState<string>(new Date().toISOString().split('T')[0]);

  // Per-User Contributions Report Filters
  const [perUserYear, setPerUserYear] = useState<string>('all');
  const [perUserMonth, setPerUserMonth] = useState<string>('all');
  const [perUserEvent, setPerUserEvent] = useState<string>('all');
  const [perUserContributor, setPerUserContributor] = useState<string>('all');
  const [historyFilter, setHistoryFilter] = useState<string>('all');

  useEffect(() => {
    if (searchParams.get('add') === 'true') {
      if (permissions.canWriteAccounting) {
        setShowAddForm(true);
      }
      setSearchParams({});
    }
  }, [searchParams, setSearchParams, permissions.canWriteAccounting]);

  const totalIncome = transactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
  const totalExpense = transactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);
  const treasuryBalance = totalIncome - totalExpense;

  const resetContributorSelection = () => {
    setMemberOption("anonymous");
    setNewMemberName("");
    setSelectedFamilyMemberIds([]);
    setFamilyLabel("");
    setFamilySearch("");
    setCustomCategoryText("");
  };

  const handleTabChange = (type: 'income' | 'expense') => {
    setActiveTab(type);
    const nextCat = type === 'income' ? incomeCategories[0] : expenseCategories[0];
    setForm(prev => ({
      ...prev,
      type,
      category: nextCat,
    }));
    resetContributorSelection();
    if (type === 'income' && nextCat === 'Church Rent') {
      setMemberOption("family");
    }
  };

  const handleCategoryChange = (nextCategory: string) => {
    setForm(prev => ({ ...prev, category: nextCategory }));
    setFormError(null);
    if (nextCategory !== 'Other') {
      setCustomCategoryText("");
    }
    if (activeTab === 'income' && nextCategory === 'Church Rent') {
      setMemberOption('family');
    }
  };

  const toggleFamilyMember = (memberId: number) => {
    setSelectedFamilyMemberIds(prev =>
      prev.includes(memberId) ? prev.filter(id => id !== memberId) : [...prev, memberId]
    );
  };

  const drawPdfBrandingHeader = (doc: jsPDF, reportTitle: string, subtitle?: string): number => {
    let textStartX = 14;
    if (branding.logo) {
      try {
        doc.addImage(branding.logo, detectImageFormat(branding.logo), 14, 10, 20, 20);
        textStartX = 38;
      } catch (err) {
        console.error("Error inserting logo into PDF:", err);
      }
    }

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(branding.name.toUpperCase(), textStartX, 17);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);

    const orgLine = [
      branding.branch || 'Main Branch',
      branding.district,
      branding.province
    ].filter(Boolean).join(' • ');
    if (orgLine) {
      doc.text(orgLine, textStartX, 23);
    }

    const contactLine = [
      branding.venue || branding.address,
      branding.phone ? `Tel: ${branding.phone}` : '',
      branding.email
    ].filter(Boolean).join(' | ');
    if (contactLine) {
      doc.text(contactLine, textStartX, 28, { maxWidth: 196 - textStartX });
    }

    // Gold/Navy accent divider
    doc.setDrawColor(217, 119, 6);
    doc.setLineWidth(0.6);
    doc.line(14, 34, 196, 34);

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(reportTitle, 14, 42);

    let nextY = 48;
    if (subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(71, 85, 105);
      doc.text(subtitle, 14, 48, { maxWidth: 182 });
      nextY = 55;
    }

    doc.setTextColor(15, 23, 42);
    return nextY;
  };

  const generatePDF = () => {
    const doc = new jsPDF();
    const startY = drawPdfBrandingHeader(doc, "Treasury Flow Statement", `Generated ${format(new Date(), 'MMM dd, yyyy')}`);

    autoTable(doc, {
      startY,
      head: [['Date', 'Type', 'Category', 'Contributor', 'Notes', 'Amount']],
      body: transactions.map(t => [
        format(parseLocalDateSafe(t.date), 'yyyy-MM-dd'),
        t.type,
        t.category,
        formatContributorLabel(t, members),
        t.notes || '—',
        `$${t.amount.toLocaleString(undefined, {minimumFractionDigits: 2})}`
      ]),
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8 }
    });

    doc.save('Accounting_Ledger.pdf');
  };

  const generateCSV = () => {
    let csvContent = "Date,Type,Category,Contributor,Notes,Amount\n";
    transactions.forEach(t => {
      const memName = formatContributorLabel(t, members);
      const row = [
        `"${format(parseLocalDateSafe(t.date), 'yyyy-MM-dd')}"`,
        `"${t.type}"`,
        `"${t.category}"`,
        `"${memName.replace(/"/g, '""')}"`,
        `"${(t.notes || '').replace(/"/g, '""')}"`,
        `"${t.amount}"`
      ];
      csvContent += row.join(",") + "\n";
    });
    
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "Accounting_Ledger.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const generateQuarterlyReport = (quarter: number) => {
    const doc = new jsPDF();
    const quarterNames = ["Q1 (Jan - Mar)", "Q2 (Apr - Jun)", "Q3 (Jul - Sep)", "Q4 (Oct - Dec)"];
    const qName = quarterNames[quarter - 1];
    const yStart = drawPdfBrandingHeader(doc, `${reportYear} ${qName} Financial Report`);

    const startMonth = (quarter - 1) * 3;
    const qTransactions = transactions.filter(t => {
      const d = parseLocalDateSafe(t.date);
      return d.getFullYear() === reportYear && d.getMonth() >= startMonth && d.getMonth() < startMonth + 3;
    });

    const income = qTransactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
    const expense = qTransactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);

    doc.setFontSize(10.5);
    doc.text(`Total Income: $${income.toLocaleString(undefined, {minimumFractionDigits: 2})}`, 14, yStart + 2);
    doc.text(`Total Expenses: $${expense.toLocaleString(undefined, {minimumFractionDigits: 2})}`, 14, yStart + 9);
    doc.text(`Net Balance: $${(income - expense).toLocaleString(undefined, {minimumFractionDigits: 2})}`, 14, yStart + 16);

    autoTable(doc, {
      startY: yStart + 22,
      head: [['Date', 'Type', 'Category', 'Amount']],
      body: qTransactions.map(t => [
        format(parseLocalDateSafe(t.date), 'MMM dd, yyyy'),
        t.type.toUpperCase(),
        t.category,
        `$${t.amount.toLocaleString(undefined, {minimumFractionDigits: 2})}`
      ]),
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8 }
    });

    doc.save(`${reportYear}_Q${quarter}_Financial_Report.pdf`);
  };

  const generateMonthlyReport = (monthIndex: number) => {
    const doc = new jsPDF();
    const mName = MONTHS_LIST[monthIndex];
    const yStart = drawPdfBrandingHeader(doc, `${reportYear} ${mName} Financial Report`);

    const mTransactions = transactions.filter(t => {
      const d = parseLocalDateSafe(t.date);
      return d.getFullYear() === reportYear && d.getMonth() === monthIndex;
    });

    const income = mTransactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
    const expense = mTransactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);

    doc.setFontSize(10.5);
    doc.text(`Total Income: $${income.toLocaleString(undefined, {minimumFractionDigits: 2})}`, 14, yStart + 2);
    doc.text(`Total Expenses: $${expense.toLocaleString(undefined, {minimumFractionDigits: 2})}`, 14, yStart + 9);
    doc.text(`Net Balance: $${(income - expense).toLocaleString(undefined, {minimumFractionDigits: 2})}`, 14, yStart + 16);

    autoTable(doc, {
      startY: yStart + 22,
      head: [['Date', 'Type', 'Category', 'Amount']],
      body: mTransactions.map(t => [
        format(parseLocalDateSafe(t.date), 'MMM dd, yyyy'),
        t.type.toUpperCase(),
        t.category,
        `$${t.amount.toLocaleString(undefined, {minimumFractionDigits: 2})}`
      ]),
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8 }
    });

    doc.save(`${reportYear}_${mName}_Financial_Report.pdf`);
  };

  const generateWeeklyReport = (startDateStr: string) => {
    if (!startDateStr) return;
    const start = parseLocalDateSafe(startDateStr);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);

    const doc = new jsPDF();
    const dateRangeStr = `${format(start, 'MMM dd, yyyy')} — ${format(end, 'MMM dd, yyyy')}`;
    const yStart = drawPdfBrandingHeader(doc, `Weekly Financial Report`, `Period: ${dateRangeStr}`);

    const wTransactions = transactions.filter(t => {
      const d = parseLocalDateSafe(t.date);
      d.setHours(0,0,0,0);
      const s = new Date(start);
      const e = new Date(end);
      s.setHours(0,0,0,0);
      e.setHours(0,0,0,0);
      return d >= s && d <= e;
    });

    const income = wTransactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
    const expense = wTransactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);

    doc.setFontSize(10.5);
    doc.text(`Total Income: $${income.toLocaleString(undefined, {minimumFractionDigits: 2})}`, 14, yStart + 2);
    doc.text(`Total Expenses: $${expense.toLocaleString(undefined, {minimumFractionDigits: 2})}`, 14, yStart + 9);
    doc.text(`Net Balance: $${(income - expense).toLocaleString(undefined, {minimumFractionDigits: 2})}`, 14, yStart + 16);

    autoTable(doc, {
      startY: yStart + 22,
      head: [['Date', 'Type', 'Category', 'Amount']],
      body: wTransactions.map(t => [
        format(parseLocalDateSafe(t.date), 'MMM dd, yyyy'),
        t.type.toUpperCase(),
        t.category,
        `$${t.amount.toLocaleString(undefined, {minimumFractionDigits: 2})}`
      ]),
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8 }
    });

    doc.save(`Weekly_Report_${format(start, 'yyyyMMdd')}_to_${format(end, 'yyyyMMdd')}.pdf`);
  };

  // --- Per-User Contributions Report Computed Data ---
  const perUserData = useMemo(() => {
    const incomeEntries = transactions.filter(t => t.type === 'income');

    const normalized = incomeEntries.map(t => {
      const d = parseLocalDateSafe(t.date);
      const year = d.getFullYear();
      const monthIdx = d.getMonth();
      const monthName = MONTHS_LIST[monthIdx];
      const matchedMember = t.memberId && t.memberId > 0 ? members.find(m => m.id === t.memberId) : null;
      const matchedEvent = t.eventId
        ? events.find(e => e.id === t.eventId)
        : events.find(e => `${e.name} Contribution` === t.category);

      let userKey = 'anonymous';
      let userName = 'Visitor / Guest (Anonymous)';
      let userRole = 'Guest';
      let isPerFamily = false;
      let familyMemberIdsList: number[] = [];

      if (isPerFamilyTransaction(t)) {
        isPerFamily = true;
        const famMembers = resolveFamilyMembersForTx(t, members);
        const count = getFamilyMemberIdsCount(t);
        familyMemberIdsList = famMembers.map(m => m.id).filter((id): id is number => typeof id === 'number');
        const famKeyParts = familyMemberIdsList.length > 0
          ? [...familyMemberIdsList].sort((a, b) => a - b).map(String)
          : [...(t.familyMemberSyncIds || [])].sort();
        const labelSlug = (t.familyLabel || '').trim().toLowerCase();
        userKey = `family:${famKeyParts.join(',')}:${labelSlug}`;
        const namesText = famMembers.length > 0 ? famMembers.map(m => m.fullName).join(', ') : `${count} members`;
        userName = t.familyLabel ? `${t.familyLabel} (Per Family: ${namesText})` : `Per Family: ${namesText}`;
        userRole = `Per Family (${count} Members)`;
      } else if (t.memberId === -1) {
        userKey = 'collective';
        userName = 'Collective Church Contribution';
        userRole = 'Congregation';
      } else if (matchedMember) {
        userKey = `member:${matchedMember.id}`;
        userName = matchedMember.fullName;
        userRole = matchedMember.position || matchedMember.group || 'Member';
      } else if (t.memberId && t.memberId > 0) {
        userKey = `member:${t.memberId}`;
        userName = `Member #${t.memberId}`;
        userRole = 'Member';
      }

      const eventOrCategory = matchedEvent
        ? matchedEvent.name
        : t.category.endsWith(' Contribution')
        ? t.category.replace(/ Contribution$/, '')
        : t.category;

      return {
        id: t.id,
        date: format(d, 'yyyy-MM-dd'),
        displayDate: format(d, 'MMM dd, yyyy'),
        year,
        monthIdx,
        monthName,
        userKey,
        userName,
        userRole,
        isPerFamily,
        familyMemberIdsList,
        eventOrCategory,
        rawCategory: t.category,
        isEventLinked: Boolean(matchedEvent || t.category.endsWith(' Contribution')),
        amount: Number(t.amount) || 0,
        notes: t.notes || ''
      };
    });

    const availableYears = Array.from(new Set(normalized.map(r => r.year))).sort((a, b) => b - a);
    const availableEvents = Array.from(new Set([
      ...events.map(e => e.name),
      ...normalized.map(r => r.eventOrCategory)
    ])).sort((a, b) => a.localeCompare(b));

    const filtered = normalized.filter(r => {
      if (perUserYear !== 'all' && String(r.year) !== perUserYear) return false;
      if (perUserMonth !== 'all' && String(r.monthIdx) !== perUserMonth) return false;
      if (perUserEvent !== 'all' && r.eventOrCategory !== perUserEvent) return false;
      if (perUserContributor === 'per-family-all') {
        if (!r.isPerFamily) return false;
      } else if (perUserContributor.startsWith('member:')) {
        const selectedId = Number(perUserContributor.replace('member:', ''));
        const matchesIndividual = r.userKey === perUserContributor;
        const matchesFamilyMember = r.isPerFamily && r.familyMemberIdsList.includes(selectedId);
        if (!matchesIndividual && !matchesFamilyMember) return false;
      } else if (perUserContributor !== 'all' && r.userKey !== perUserContributor) {
        return false;
      }
      return true;
    });

    // Rollup 1: Per-User Summary
    const userSummaryMap = new Map<string, {
      userKey: string;
      userName: string;
      userRole: string;
      isPerFamily: boolean;
      totalAmount: number;
      entryCount: number;
      eventsSet: Set<string>;
      yearsSet: Set<number>;
    }>();

    // Rollup 2: Per-User x Year x Month x Event Breakdown
    const matrixMap = new Map<string, {
      year: number;
      monthIdx: number;
      monthName: string;
      userName: string;
      userRole: string;
      isPerFamily: boolean;
      eventOrCategory: string;
      entries: number;
      subtotal: number;
    }>();

    for (const row of filtered) {
      const existingUser = userSummaryMap.get(row.userKey);
      if (existingUser) {
        existingUser.totalAmount += row.amount;
        existingUser.entryCount += 1;
        existingUser.eventsSet.add(row.eventOrCategory);
        existingUser.yearsSet.add(row.year);
      } else {
        userSummaryMap.set(row.userKey, {
          userKey: row.userKey,
          userName: row.userName,
          userRole: row.userRole,
          isPerFamily: row.isPerFamily,
          totalAmount: row.amount,
          entryCount: 1,
          eventsSet: new Set([row.eventOrCategory]),
          yearsSet: new Set([row.year])
        });
      }

      const matrixKey = `${row.userKey}__${row.year}__${row.monthIdx}__${row.eventOrCategory}`;
      const existingMatrix = matrixMap.get(matrixKey);
      if (existingMatrix) {
        existingMatrix.entries += 1;
        existingMatrix.subtotal += row.amount;
      } else {
        matrixMap.set(matrixKey, {
          year: row.year,
          monthIdx: row.monthIdx,
          monthName: row.monthName,
          userName: row.userName,
          userRole: row.userRole,
          isPerFamily: row.isPerFamily,
          eventOrCategory: row.eventOrCategory,
          entries: 1,
          subtotal: row.amount
        });
      }
    }

    const userSummary = Array.from(userSummaryMap.values())
      .map(u => ({
        ...u,
        eventsList: Array.from(u.eventsSet),
        yearsList: Array.from(u.yearsSet).sort((a, b) => b - a)
      }))
      .sort((a, b) => b.totalAmount - a.totalAmount);

    const breakdown = Array.from(matrixMap.values()).sort((a, b) => {
      if (b.year !== a.year) return b.year - a.year;
      if (b.monthIdx !== a.monthIdx) return b.monthIdx - a.monthIdx;
      return b.subtotal - a.subtotal;
    });

    const totalFilteredAmount = filtered.reduce((sum, r) => sum + r.amount, 0);
    const activeEventCategoriesCount = new Set(filtered.map(r => r.eventOrCategory)).size;

    return {
      availableYears,
      availableEvents,
      filtered,
      userSummary,
      breakdown,
      totalFilteredAmount,
      activeEventCategoriesCount
    };
  }, [transactions, members, events, perUserYear, perUserMonth, perUserEvent, perUserContributor]);

  const getPerUserFilterSummary = () => {
    const yearLabel = perUserYear === 'all' ? 'All Years' : perUserYear;
    const monthLabel = perUserMonth === 'all' ? 'All Months' : MONTHS_LIST[Number(perUserMonth)];
    const eventLabel = perUserEvent === 'all' ? 'All Events & Categories' : perUserEvent;
    let contribLabel = 'All Contributors';
    if (perUserContributor === 'collective') contribLabel = 'Collective Church Contribution';
    else if (perUserContributor === 'anonymous') contribLabel = 'Visitor / Guest (Anonymous)';
    else if (perUserContributor === 'per-family-all') contribLabel = 'All Per Family Contributions';
    else if (perUserContributor.startsWith('member:')) {
      const mId = Number(perUserContributor.replace('member:', ''));
      contribLabel = members.find(m => m.id === mId)?.fullName || `Member #${mId}`;
    }
    return `Year: ${yearLabel} • Month: ${monthLabel} • Event: ${eventLabel} • Contributor: ${contribLabel}`;
  };

  const generatePerUserPDF = () => {
    const doc = new jsPDF();
    const filterSubtitle = getPerUserFilterSummary();
    const yStart = drawPdfBrandingHeader(
      doc,
      "Per-User Contributions & Event Report",
      `${filterSubtitle} | Generated ${format(new Date(), 'MMM dd, yyyy HH:mm')}`
    );

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(
      `Total Contributed: $${perUserData.totalFilteredAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}   |   Contributors: ${perUserData.userSummary.length}   |   Entries: ${perUserData.filtered.length}   |   Events/Categories: ${perUserData.activeEventCategoriesCount}`,
      14,
      yStart + 2,
      { maxWidth: 182 }
    );

    doc.setFontSize(11);
    doc.text("1. Per-User Summary Totals", 14, yStart + 12);
    autoTable(doc, {
      startY: yStart + 15,
      head: [['Contributor', 'Role / Group', 'Events & Categories Supported', 'Entries', 'Total ($)' ]],
      body: perUserData.userSummary.map(u => [
        u.userName,
        u.userRole,
        u.eventsList.join(', '),
        String(u.entryCount),
        `$${u.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
      ]),
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 8 }
    });

    const afterSummaryY = ((doc as any).lastAutoTable?.finalY || yStart + 40) + 10;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text("2. Contributions Per User / Month / Event / Year", 14, afterSummaryY);
    autoTable(doc, {
      startY: afterSummaryY + 3,
      head: [['Year', 'Month', 'Contributor', 'Event / Category', 'Entries', 'Subtotal ($)']],
      body: perUserData.breakdown.map(b => [
        String(b.year),
        b.monthName,
        b.userName,
        b.eventOrCategory,
        String(b.entries),
        `$${b.subtotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
      ]),
      theme: 'grid',
      headStyles: { fillColor: [30, 41, 59] },
      styles: { fontSize: 8 }
    });

    const afterMatrixY = ((doc as any).lastAutoTable?.finalY || afterSummaryY + 30) + 10;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text("3. Detailed Contribution Ledger", 14, afterMatrixY);
    autoTable(doc, {
      startY: afterMatrixY + 3,
      head: [['Date', 'Year', 'Month', 'Contributor', 'Event / Category', 'Notes', 'Amount ($)']],
      body: perUserData.filtered.map(r => [
        r.date,
        String(r.year),
        r.monthName,
        r.userName,
        r.eventOrCategory,
        r.notes || '—',
        `$${r.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
      ]),
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42] },
      styles: { fontSize: 7.5 }
    });

    // Add branded footer on all pages
    const pageCount = doc.getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(`${branding.name}${branding.branch ? ` (${branding.branch})` : ''} — Per-User Contributions Report`, 14, 288);
      doc.text(`Page ${i} of ${pageCount}`, 196, 288, { align: 'right' });
    }

    const fileSuffix = `${perUserYear === 'all' ? 'AllYears' : perUserYear}_${perUserMonth === 'all' ? 'AllMonths' : MONTHS_LIST[Number(perUserMonth)]}`;
    doc.save(`Per_User_Contributions_${fileSuffix}.pdf`);
  };

  const generatePerUserCSV = () => {
    const csvCell = (val: string | number) => `"${String(val).replace(/"/g, '""')}"`;
    const orgDetails = [branding.branch, branding.district, branding.province].filter(Boolean).join(' • ');
    const contactDetails = [branding.venue || branding.address, branding.phone, branding.email].filter(Boolean).join(' | ');

    const lines: string[] = [
      [csvCell('CHURCH NAME'), csvCell(branding.name)].join(','),
      [csvCell('BRANCH / DISTRICT / PROVINCE'), csvCell(orgDetails || 'Main Branch')].join(','),
      [csvCell('VENUE & CONTACT'), csvCell(contactDetails || 'N/A')].join(','),
      [csvCell('REPORT'), csvCell('Per-User Contributions & Event Report')].join(','),
      [csvCell('FILTERS APPLIED'), csvCell(getPerUserFilterSummary())].join(','),
      [csvCell('GENERATED AT'), csvCell(format(new Date(), 'yyyy-MM-dd HH:mm'))].join(','),
      [csvCell('TOTAL CONTRIBUTED'), csvCell(`$${perUserData.totalFilteredAmount.toFixed(2)}`)].join(','),
      '',
      csvCell('SECTION 1: PER-USER SUMMARY'),
      ['Contributor', 'Role / Group', 'Years', 'Events & Categories Supported', 'Entries', 'Total Contributed ($)'].map(csvCell).join(','),
      ...perUserData.userSummary.map(u => [
        u.userName,
        u.userRole,
        u.yearsList.join('; '),
        u.eventsList.join('; '),
        u.entryCount,
        u.totalAmount.toFixed(2)
      ].map(csvCell).join(',')),
      '',
      csvCell('SECTION 2: PER-USER / MONTH / EVENT / YEAR BREAKDOWN'),
      ['Year', 'Month', 'Contributor', 'Role / Group', 'Event / Category', 'Entries', 'Subtotal ($)'].map(csvCell).join(','),
      ...perUserData.breakdown.map(b => [
        b.year,
        b.monthName,
        b.userName,
        b.userRole,
        b.eventOrCategory,
        b.entries,
        b.subtotal.toFixed(2)
      ].map(csvCell).join(',')),
      '',
      csvCell('SECTION 3: DETAILED CONTRIBUTION ENTRIES'),
      ['Date', 'Year', 'Month', 'Contributor', 'Role / Group', 'Event / Category', 'Notes', 'Amount ($)'].map(csvCell).join(','),
      ...perUserData.filtered.map(r => [
        r.date,
        r.year,
        r.monthName,
        r.userName,
        r.userRole,
        r.eventOrCategory,
        r.notes,
        r.amount.toFixed(2)
      ].map(csvCell).join(','))
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const fileSuffix = `${perUserYear === 'all' ? 'AllYears' : perUserYear}_${perUserMonth === 'all' ? 'AllMonths' : MONTHS_LIST[Number(perUserMonth)]}`;
    link.download = `Per_User_Contributions_${fileSuffix}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permissions.canWriteAccounting) return;
    setFormError(null);
    try {
      let finalMemberId: number | null = null;
      let finalFamilyMemberIds: number[] = [];
      let finalIsFamily = false;
      let finalFamilyLabel = "";

      if (activeTab === 'income') {
        if (memberOption === 'family') {
          const validAdultIds = selectedFamilyMemberIds.filter(id =>
            adultMembers.some(am => am.id === id)
          );
          if (validAdultIds.length < 2) {
            setFormError('Please mark at least 2 Adult members from the register to group this contribution as Per Family.');
            return;
          }
          finalIsFamily = true;
          finalFamilyMemberIds = validAdultIds;
          finalFamilyLabel = familyLabel.trim();
        } else if (memberOption === 'new') {
          if (!newMemberName.trim()) {
            setFormError('Please provide a valid new member name.');
            return;
          }
          const addedId = await db.members.add({
            fullName: newMemberName.trim(),
            position: "Member",
            gender: "Male",
            group: "Adult",
            phone: "",
            email: "",
            address: ""
          });
          finalMemberId = addedId;
        } else if (memberOption === 'collective') {
          finalMemberId = -1;
        } else if (memberOption !== 'anonymous') {
          finalMemberId = Number(memberOption);
        }
      }

      let finalCategory = form.category as string;
      if (finalCategory === 'Other') {
        if (!customCategoryText.trim()) {
          setFormError('Please specify the custom category name below.');
          return;
        }
        finalCategory = customCategoryText.trim();
      }

      // Automatically map category to event ID if it matches
      let finalEventId: number | null = null;
      const matchedEvent = events.find(ev => `${ev.name} Contribution` === form.category);
      if (matchedEvent) {
        finalEventId = matchedEvent.id || null;
      }

      await db.transactions.add({
        type: form.type as 'income' | 'expense',
        amount: Number(form.amount),
        date: form.date as string,
        category: finalCategory,
        eventId: finalEventId,
        memberId: finalMemberId,
        isFamilyContribution: finalIsFamily,
        familyLabel: finalFamilyLabel,
        familyMemberIds: finalFamilyMemberIds,
        notes: form.notes || "",
      });

      setForm({
        ...form,
        category: activeTab === 'income' ? incomeCategories[0] : expenseCategories[0],
        amount: 0,
        notes: ""
      });
      resetContributorSelection();
      setFormError(null);
      setShowAddForm(false);
    } catch (error) {
      console.error(error);
      setFormError('Failed to save transaction. Please try again.');
    }
  };

  // Monthly Data Calculation
  const monthlyDataMap = transactions.reduce((acc, t) => {
    if (t.type !== 'income') return acc;
    const month = format(parseLocalDateSafe(t.date), 'MMM yyyy');
    if (!acc[month]) {
      acc[month] = { month, sundayCollections: 0, otherOfferings: 0, sortKey: t.date.substring(0, 7) };
    }
    if (t.category === 'Sunday Collections') {
      acc[month].sundayCollections += t.amount;
    } else {
      acc[month].otherOfferings += t.amount;
    }
    return acc;
  }, {} as Record<string, { month: string, sundayCollections: number, otherOfferings: number, sortKey: string }>);

  const chartData = Object.values(monthlyDataMap).sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  return (
    <div className="space-y-4 md:space-y-8 pb-12">
      <div className="flex sm:items-center justify-between flex-col sm:flex-row gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl md:text-2xl font-display font-bold text-slate-100">Accounting & Treasury</h2>
            {!permissions.canWriteAccounting && (
              <span className="text-[10px] bg-slate-800 border border-slate-700 text-slate-400 px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1">
                <Lock className="w-2.5 h-2.5" /> Read-Only
              </span>
            )}
          </div>
          <p className="mt-1 text-xs md:text-sm text-slate-400">Manage church funds, incoming offerings, member contributions, and branded reports.</p>
        </div>

        {viewMode === 'ledger' && (
          <div className="flex flex-wrap gap-2 md:gap-2.5">
            <button
              disabled={transactions.length === 0}
              onClick={generatePDF}
              className="inline-flex items-center gap-1.5 md:gap-2 bg-midnight-800 hover:bg-midnight-700 text-slate-200 px-3 py-1.5 md:px-4 md:py-2 rounded-md font-medium text-xs md:text-sm transition flex-1 sm:flex-none justify-center disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5 md:w-4 md:h-4 text-blue-400 shrink-0" />
              <span className="truncate">Export PDF</span>
            </button>
            <button
              disabled={transactions.length === 0}
              onClick={generateCSV}
              className="inline-flex items-center gap-1.5 md:gap-2 bg-midnight-800 hover:bg-midnight-700 text-slate-200 px-3 py-1.5 md:px-4 md:py-2 rounded-md font-medium text-xs md:text-sm transition flex-1 sm:flex-none justify-center disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 md:w-4 md:h-4 text-emerald-400 shrink-0" />
              <span className="truncate">Export CSV</span>
            </button>
            {permissions.canWriteAccounting && (
              <button
                onClick={() => { setFormError(null); setShowAddForm(!showAddForm); }}
                className="w-full sm:w-auto inline-flex justify-center items-center gap-1.5 md:gap-2 bg-gold-500 hover:bg-gold-600 text-midnight-950 px-3 py-1.5 md:px-4 md:py-2 rounded-md font-bold text-xs md:text-sm transition shadow-[0_0_15px_rgba(251,191,36,0.15)] col-span-2 mt-2 sm:mt-0"
              >
                <Plus className="w-3.5 h-3.5 md:w-4 md:h-4 shrink-0" />
                <span>{showAddForm ? 'Close Form' : 'New Transaction'}</span>
              </button>
            )}
          </div>
        )}

        {viewMode === 'per-user' && (
          <div className="flex flex-wrap gap-2 md:gap-2.5">
            <button
              disabled={perUserData.filtered.length === 0}
              onClick={generatePerUserPDF}
              className="inline-flex items-center gap-1.5 md:gap-2 bg-midnight-800 hover:bg-midnight-700 text-slate-200 px-3 py-1.5 md:px-4 md:py-2 rounded-md font-medium text-xs md:text-sm transition flex-1 sm:flex-none justify-center disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5 md:w-4 md:h-4 text-blue-400 shrink-0" />
              <span className="truncate">Export Branded PDF</span>
            </button>
            <button
              disabled={perUserData.filtered.length === 0}
              onClick={generatePerUserCSV}
              className="inline-flex items-center gap-1.5 md:gap-2 bg-midnight-800 hover:bg-midnight-700 text-slate-200 px-3 py-1.5 md:px-4 md:py-2 rounded-md font-medium text-xs md:text-sm transition flex-1 sm:flex-none justify-center disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 md:w-4 md:h-4 text-emerald-400 shrink-0" />
              <span className="truncate">Export Branded CSV</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex overflow-x-auto border-b border-midnight-800">
        <button
          onClick={() => setViewMode('ledger')}
          className={`px-4 xl:px-6 py-2.5 md:py-3 font-bold text-xs md:text-sm border-b-2 transition-colors whitespace-nowrap ${viewMode === 'ledger' ? 'border-gold-500 text-gold-500' : 'border-transparent text-slate-400 hover:text-slate-200 hover:border-midnight-700'}`}
        >
          Ledger & Transactions
        </button>
        <button
          onClick={() => setViewMode('reports')}
          className={`px-4 xl:px-6 py-2.5 md:py-3 font-bold text-xs md:text-sm border-b-2 transition-colors whitespace-nowrap ${viewMode === 'reports' ? 'border-gold-500 text-gold-500' : 'border-transparent text-slate-400 hover:text-slate-200 hover:border-midnight-700'}`}
        >
          Financial Reports
        </button>
        <button
          onClick={() => setViewMode('per-user')}
          className={`px-4 xl:px-6 py-2.5 md:py-3 font-bold text-xs md:text-sm border-b-2 transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${viewMode === 'per-user' ? 'border-gold-500 text-gold-500' : 'border-transparent text-slate-400 hover:text-slate-200 hover:border-midnight-700'}`}
        >
          <Users className="w-3.5 h-3.5" />
          <span>Per-User Contributions</span>
        </button>
      </div>

      {viewMode === 'reports' ? (
        <div className="space-y-6">
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-6 neon-glow">
             <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-4 border-b border-midnight-800">
               <div>
                 <h3 className="text-lg font-bold text-slate-200">Financial Reports Dispatcher</h3>
                 <p className="text-xs text-slate-400 mt-1">Generate comprehensive customized ledger summaries & PDF statements on demand.</p>
               </div>
               
               {/* Controls */}
               <div className="flex flex-wrap items-center gap-3">
                 {reportInterval !== 'weekly' && (
                   <div className="flex items-center gap-2">
                     <span className="text-xs text-slate-400 font-bold uppercase tracking-wider">Year:</span>
                     <select 
                       value={reportYear}
                       onChange={(e) => setReportYear(Number(e.target.value))}
                       className="bg-midnight-950 border border-midnight-700 rounded-md px-3 py-1.5 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs font-bold"
                     >
                       {Array.from(new Set(transactions.map(t => new Date(t.date).getFullYear()))).sort((a,b) => b-a).map(year => (
                         <option key={year} value={year}>{year}</option>
                       ))}
                       {!Array.from(new Set(transactions.map(t => new Date(t.date).getFullYear()))).includes(new Date().getFullYear()) && (
                         <option value={new Date().getFullYear()}>{new Date().getFullYear()}</option>
                       )}
                     </select>
                   </div>
                 )}

                 {/* Interval Mode Filter Tabs */}
                 <div className="inline-flex bg-midnight-950 p-1 rounded-lg border border-midnight-850">
                    {(['weekly', 'monthly', 'quarterly'] as const).map(interval => (
                      <button
                        key={interval}
                        type="button"
                        onClick={() => setReportInterval(interval)}
                        className={`px-3 py-1.5 rounded-md text-[10px] md:text-xs font-bold uppercase tracking-wider transition ${
                          reportInterval === interval 
                            ? 'bg-gold-500 text-midnight-950 shadow-sm shadow-gold-500/10' 
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {interval}
                      </button>
                    ))}
                 </div>
               </div>
             </div>

             {/* WEEKLY REPORTS */}
             {reportInterval === 'weekly' && (
               <div className="space-y-6">
                 <div className="max-w-md bg-midnight-950 border border-midnight-800 rounded-xl p-5 md:p-6 mx-auto text-center space-y-4">
                   <h4 className="text-sm font-black text-gold-400 uppercase tracking-widest">Weekly Ledger Compiler</h4>
                   <p className="text-xs text-slate-400">Choose any day to serve as the start date of this week cycle. The system will bundle a 7-day overview starting from that date.</p>
                   
                   <div className="space-y-1 text-left max-w-xs mx-auto">
                     <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wide">Week Starting Date</label>
                     <input 
                       type="date"
                       value={selectedWeeklyDate}
                       onChange={e => setSelectedWeeklyDate(e.target.value)}
                       className="w-full bg-midnight-900 border border-midnight-700 rounded-lg px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm font-semibold"
                     />
                   </div>

                   {(() => {
                     const start = selectedWeeklyDate ? new Date(selectedWeeklyDate) : new Date();
                     const end = new Date(start);
                     end.setDate(start.getDate() + 6);
                     const wTransactions = transactions.filter(t => {
                       const d = new Date(t.date);
                       d.setHours(0,0,0,0);
                       const s = new Date(start);
                       const e = new Date(end);
                       s.setHours(0,0,0,0);
                       e.setHours(0,0,0,0);
                       return d >= s && d <= e;
                     });
                     const income = wTransactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
                     const expense = wTransactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);
                     const net = income - expense;

                     return (
                       <div className="border border-midnight-800 rounded-xl p-4 bg-midnight-900/60 text-left max-w-xs mx-auto space-y-3 font-mono text-xs">
                         <div className="flex justify-between">
                           <span className="text-slate-400">Total Income:</span>
                           <span className="font-bold text-emerald-400">${income.toLocaleString(undefined, {minimumFractionDigits: 2})}</span>
                         </div>
                         <div className="flex justify-between">
                           <span className="text-slate-400">Total Expenses:</span>
                           <span className="font-bold text-rose-400">${expense.toLocaleString(undefined, {minimumFractionDigits: 2})}</span>
                         </div>
                         <div className="flex justify-between pt-2 border-t border-midnight-800/80">
                           <span className="font-bold text-slate-300">Net Return:</span>
                           <span className={`font-bold ${net >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>${net.toLocaleString(undefined, {minimumFractionDigits: 2})}</span>
                         </div>
                         <p className="text-[9px] text-center text-slate-500 pt-1">Includes {wTransactions.length} transaction entries</p>
                       </div>
                     );
                   })()}

                   <button
                     type="button"
                     onClick={() => generateWeeklyReport(selectedWeeklyDate)}
                     className="w-full max-w-xs inline-flex items-center justify-center gap-2 bg-gold-500 hover:bg-gold-600 active:scale-[0.98] text-midnight-950 px-5 py-2.5 rounded-lg text-xs font-black transition shadow-lg cursor-pointer"
                   >
                     <Download className="w-4 h-4 shrink-0" />
                     Generate Weekly Statement
                   </button>
                 </div>
               </div>
             )}

             {/* MONTHLY REPORTS */}
             {reportInterval === 'monthly' && (
               <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 animate-in fade-in duration-200">
                 {[
                   "January", "February", "March", "April", "May", "June",
                   "July", "August", "September", "October", "November", "December"
                 ].map((month, idx) => {
                   const mTransactions = transactions.filter(t => {
                     const d = new Date(t.date);
                     return d.getFullYear() === reportYear && d.getMonth() === idx;
                   });
                   const income = mTransactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
                   const expense = mTransactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);

                   return (
                     <div key={month} className="bg-midnight-950 border border-midnight-800 rounded-lg p-5 flex flex-col items-center text-center hover:border-midnight-600 transition">
                       <h4 className="font-bold text-sm text-gold-550 mb-1">{month}</h4>
                       <p className="text-[10px] text-slate-400 uppercase tracking-widest mb-4">{reportYear}</p>
                       
                       <div className="w-full space-y-2 mb-6 text-left">
                         <div className="flex justify-between text-xs font-mono">
                           <span className="text-slate-400">Income</span>
                           <span className="font-bold text-emerald-400">${income.toLocaleString(undefined, {minimumFractionDigits: 2})}</span>
                         </div>
                         <div className="flex justify-between text-xs font-mono">
                           <span className="text-slate-400">Expenses</span>
                           <span className="font-bold text-rose-400">${expense.toLocaleString(undefined, {minimumFractionDigits: 2})}</span>
                         </div>
                         <div className="flex justify-between text-xs font-mono pt-2 border-t border-midnight-800 font-bold">
                           <span className="text-slate-300">Net</span>
                           <span className={`font-bold ${(income - expense) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                             ${(income - expense).toLocaleString(undefined, {minimumFractionDigits: 2})}
                           </span>
                         </div>
                       </div>

                       <button 
                         type="button"
                         onClick={() => generateMonthlyReport(idx)}
                         className="w-full inline-flex items-center justify-center gap-1.5 bg-midnight-800 hover:bg-midnight-700 border border-midnight-700 text-slate-200 px-3 py-2 rounded text-xs font-semibold transition mt-auto cursor-pointer"
                       >
                         <Download className="w-3.5 h-3.5 text-blue-400" />
                         Download PDF
                       </button>
                     </div>
                   );
                 })}
               </div>
             )}

             {/* QUARTERLY REPORTS */}
             {reportInterval === 'quarterly' && (
               <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 animate-in fade-in duration-200">
                 {[1, 2, 3, 4].map(quarter => {
                   const startMonth = (quarter - 1) * 3;
                   const qTransactions = transactions.filter(t => {
                     const d = new Date(t.date);
                     return d.getFullYear() === reportYear && d.getMonth() >= startMonth && d.getMonth() < startMonth + 3;
                   });
                   const income = qTransactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
                   const expense = qTransactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);

                   return (
                     <div key={quarter} className="bg-midnight-950 border border-midnight-800 rounded-lg p-5 flex flex-col items-center text-center hover:border-midnight-600 transition">
                       <h4 className="font-bold text-sm text-gold-500 mb-1">Quarter {quarter}</h4>
                       <p className="text-[10px] text-slate-400 uppercase tracking-widest mb-4">
                         {quarter === 1 ? 'Jan - Mar' : quarter === 2 ? 'Apr - Jun' : quarter === 3 ? 'Jul - Sep' : 'Oct - Dec'}
                       </p>
                       
                       <div className="w-full space-y-2 mb-6 text-left">
                          <div className="flex justify-between text-xs font-mono">
                            <span className="text-slate-400">Income</span>
                            <span className="font-bold text-emerald-400">${income.toLocaleString(undefined, {minimumFractionDigits: 2})}</span>
                          </div>
                          <div className="flex justify-between text-xs font-mono">
                            <span className="text-slate-400">Expenses</span>
                            <span className="font-bold text-rose-400">${expense.toLocaleString(undefined, {minimumFractionDigits: 2})}</span>
                          </div>
                          <div className="flex justify-between text-xs font-mono pt-2 border-t border-midnight-800">
                            <span className="font-bold text-slate-300">Net</span>
                            <span className={`font-bold ${(income - expense) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              ${(income - expense).toLocaleString(undefined, {minimumFractionDigits: 2})}
                            </span>
                          </div>
                       </div>

                       <button 
                         type="button"
                         onClick={() => generateQuarterlyReport(quarter)}
                         className="w-full inline-flex items-center justify-center gap-1.5 bg-midnight-800 hover:bg-midnight-700 border border-midnight-700 text-slate-200 px-3 py-2 rounded text-xs font-semibold transition mt-auto cursor-pointer"
                       >
                         <Download className="w-3.5 h-3.5 text-blue-400" />
                         Download PDF
                       </button>
                     </div>
                   );
                 })}
               </div>
             )}
          </div>
        </div>
      ) : viewMode === 'per-user' ? (
        <div className="space-y-6">
          {/* Church Branding Header Preview */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 md:p-6 neon-glow flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              {branding.logo ? (
                <img
                  src={branding.logo}
                  alt={branding.name}
                  className="w-14 h-14 md:w-16 md:h-16 rounded-xl object-cover border border-gold-500/40 bg-midnight-950 shrink-0"
                />
              ) : (
                <div className="w-14 h-14 md:w-16 md:h-16 rounded-xl bg-midnight-950 border border-midnight-700 flex items-center justify-center shrink-0">
                  <Building2 className="w-7 h-7 text-gold-500" />
                </div>
              )}
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-widest text-gold-400">Church-Branded Contributions Statement</p>
                <h3 className="text-lg md:text-xl font-display font-bold text-white truncate">{branding.name}</h3>
                <p className="text-xs text-slate-400 truncate">
                  {[branding.branch || 'Main Branch', branding.district, branding.province].filter(Boolean).join(' • ')}
                </p>
                <p className="text-[11px] text-slate-500 truncate mt-0.5">
                  {[branding.venue || branding.address, branding.phone, branding.email].filter(Boolean).join(' | ') || 'Configure full church details in Settings for report headers'}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 w-full sm:w-auto shrink-0">
              <button
                type="button"
                disabled={perUserData.filtered.length === 0}
                onClick={generatePerUserPDF}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 bg-gold-500 hover:bg-gold-600 text-midnight-950 font-bold px-3.5 py-2 rounded-lg text-xs transition disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                PDF Report
              </button>
              <button
                type="button"
                disabled={perUserData.filtered.length === 0}
                onClick={generatePerUserCSV}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 bg-midnight-800 hover:bg-midnight-700 border border-midnight-700 text-emerald-400 font-bold px-3.5 py-2 rounded-lg text-xs transition disabled:opacity-50"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                CSV Export
              </button>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 md:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-widest text-slate-400 flex items-center gap-2">
                <Filter className="w-3.5 h-3.5 text-gold-500" />
                Filter Contributions (User / Month / Event / Year)
              </h4>
              {(perUserYear !== 'all' || perUserMonth !== 'all' || perUserEvent !== 'all' || perUserContributor !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setPerUserYear('all');
                    setPerUserMonth('all');
                    setPerUserEvent('all');
                    setPerUserContributor('all');
                  }}
                  className="text-[11px] font-bold text-gold-400 hover:text-gold-300 transition"
                >
                  Reset Filters
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Year</label>
                <select
                  value={perUserYear}
                  onChange={e => setPerUserYear(e.target.value)}
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 font-semibold"
                >
                  <option value="all">All Years</option>
                  {perUserData.availableYears.map(y => (
                    <option key={y} value={String(y)}>{y}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Month</label>
                <select
                  value={perUserMonth}
                  onChange={e => setPerUserMonth(e.target.value)}
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 font-semibold"
                >
                  <option value="all">All Months</option>
                  {MONTHS_LIST.map((m, idx) => (
                    <option key={m} value={String(idx)}>{m}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Event / Category</label>
                <select
                  value={perUserEvent}
                  onChange={e => setPerUserEvent(e.target.value)}
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 font-semibold"
                >
                  <option value="all">All Events &amp; Categories</option>
                  {perUserData.availableEvents.map(evName => (
                    <option key={evName} value={evName}>{evName}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Contributor / User</label>
                <select
                  value={perUserContributor}
                  onChange={e => setPerUserContributor(e.target.value)}
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 font-semibold"
                >
                  <option value="all">All Contributors</option>
                  <option value="per-family-all">All Per Family Contributions</option>
                  <option value="collective">Collective Church Contribution</option>
                  <option value="anonymous">Visitor / Guest (Anonymous)</option>
                  {members.map(m => (
                    <option key={m.id} value={`member:${m.id}`}>{m.fullName}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
            <div className="bg-midnight-900 border border-midnight-800 hover:border-midnight-700 transition-colors rounded-xl p-4">
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Filtered Total</p>
              <p className="mt-1 text-xl md:text-2xl font-black text-emerald-400 truncate tabular-nums">
                ${perUserData.totalFilteredAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </p>
            </div>
            <div className="bg-midnight-900 border border-midnight-800 hover:border-midnight-700 transition-colors rounded-xl p-4">
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Contributors</p>
              <p className="mt-1 text-xl md:text-2xl font-black text-white tabular-nums">{perUserData.userSummary.length}</p>
            </div>
            <div className="bg-midnight-900 border border-midnight-800 hover:border-midnight-700 transition-colors rounded-xl p-4">
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Events / Categories</p>
              <p className="mt-1 text-xl md:text-2xl font-black text-gold-400 tabular-nums">{perUserData.activeEventCategoriesCount}</p>
            </div>
            <div className="bg-midnight-900 border border-midnight-800 hover:border-midnight-700 transition-colors rounded-xl p-4">
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Contribution Entries</p>
              <p className="mt-1 text-xl md:text-2xl font-black text-blue-400 tabular-nums">{perUserData.filtered.length}</p>
            </div>
          </div>

          {/* 1. Per-User Summary Table */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
            <div className="px-4 md:px-6 py-4 border-b border-midnight-800 flex items-center justify-between">
              <h3 className="text-sm md:text-base font-bold text-slate-200 flex items-center gap-2">
                <Users className="w-4 h-4 text-gold-500" />
                Per-User Contribution Summary
              </h3>
              <span className="text-[10px] font-mono text-slate-500">{perUserData.userSummary.length} contributors</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs md:text-sm whitespace-nowrap">
                <thead className="bg-midnight-950 text-slate-400 font-semibold text-[10px] uppercase tracking-wider">
                  <tr>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Contributor</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Role / Group</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Events &amp; Categories Supported</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800 text-center">Entries</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800 text-right">Total Contributed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-midnight-800 text-slate-300">
                  {perUserData.userSummary.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-6 py-8 text-center text-slate-500">
                        No contributions match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    perUserData.userSummary.map(u => (
                      <tr key={u.userKey} className="hover:bg-midnight-800/40 transition">
                        <td className="px-5 py-3.5 font-bold text-white max-w-xs truncate" title={u.userName}>
                          {u.isPerFamily && (
                            <span className="inline-flex items-center px-1.5 py-0.5 mr-2 rounded bg-gold-500/15 border border-gold-500/30 text-gold-300 text-[10px] font-bold uppercase tracking-wider">
                              Per Family
                            </span>
                          )}
                          {u.userName}
                        </td>
                        <td className="px-5 py-3.5 text-slate-400">{u.userRole}</td>
                        <td className="px-5 py-3.5 max-w-md truncate text-slate-300" title={u.eventsList.join(', ')}>
                          {u.eventsList.join(', ')}
                        </td>
                        <td className="px-5 py-3.5 text-center font-mono text-slate-300 tabular-nums">{u.entryCount}</td>
                        <td className="px-5 py-3.5 text-right font-bold text-emerald-400 tabular-nums">
                          ${u.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 2. Per-User x Month x Event x Year Matrix */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
            <div className="px-4 md:px-6 py-4 border-b border-midnight-800 flex items-center justify-between">
              <h3 className="text-sm md:text-base font-bold text-slate-200 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-blue-400" />
                Breakdown Per User, Month, Event &amp; Year
              </h3>
              <span className="text-[10px] font-mono text-slate-500">{perUserData.breakdown.length} groupings</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs md:text-sm whitespace-nowrap">
                <thead className="bg-midnight-950 text-slate-400 font-semibold text-[10px] uppercase tracking-wider">
                  <tr>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Year</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Month</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Contributor</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Event / Category</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800 text-center">Entries</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-midnight-800 text-slate-300">
                  {perUserData.breakdown.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-8 text-center text-slate-500">
                        No monthly/event groupings match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    perUserData.breakdown.map((b, idx) => (
                      <tr key={`${b.year}-${b.monthIdx}-${b.userName}-${b.eventOrCategory}-${idx}`} className="hover:bg-midnight-800/40 transition">
                        <td className="px-5 py-3 font-mono text-slate-400">{b.year}</td>
                        <td className="px-5 py-3 font-medium text-slate-200">{b.monthName}</td>
                        <td className="px-5 py-3 font-bold text-white max-w-xs truncate" title={b.userName}>
                          {b.isPerFamily && (
                            <span className="inline-flex items-center px-1.5 py-0.5 mr-2 rounded bg-gold-500/15 border border-gold-500/30 text-gold-300 text-[10px] font-bold uppercase tracking-wider">
                              Per Family
                            </span>
                          )}
                          {b.userName}
                        </td>
                        <td className="px-5 py-3 text-gold-400 font-medium">{b.eventOrCategory}</td>
                        <td className="px-5 py-3 text-center font-mono text-slate-400 tabular-nums">{b.entries}</td>
                        <td className="px-5 py-3 text-right font-bold text-emerald-400 tabular-nums">
                          ${b.subtotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 3. Itemized Entries */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
            <div className="px-4 md:px-6 py-4 border-b border-midnight-800 flex items-center justify-between">
              <h3 className="text-sm md:text-base font-bold text-slate-200">Detailed Contribution Entries</h3>
              <span className="text-[10px] font-mono text-slate-500">{perUserData.filtered.length} records</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs md:text-sm whitespace-nowrap">
                <thead className="bg-midnight-950 text-slate-400 font-semibold text-[10px] uppercase tracking-wider">
                  <tr>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Date</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Contributor</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Event / Category</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800">Notes</th>
                    <th className="px-5 py-3.5 border-b border-midnight-800 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-midnight-800 text-slate-300">
                  {perUserData.filtered.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-6 py-8 text-center text-slate-500">
                        No detailed contribution entries recorded for this filter.
                      </td>
                    </tr>
                  ) : (
                    perUserData.filtered.map((r, idx) => (
                      <tr key={r.id ?? idx} className="hover:bg-midnight-800/40 transition">
                        <td className="px-5 py-3 text-slate-300 tabular-nums">{r.displayDate}</td>
                        <td className="px-5 py-3 font-medium text-white max-w-xs truncate" title={r.userName}>
                          {r.isPerFamily && (
                            <span className="inline-flex items-center px-1.5 py-0.5 mr-2 rounded bg-gold-500/15 border border-gold-500/30 text-gold-300 text-[10px] font-bold uppercase tracking-wider">
                              Per Family
                            </span>
                          )}
                          {r.userName}
                        </td>
                        <td className="px-5 py-3 text-slate-200">{r.eventOrCategory}</td>
                        <td className="px-5 py-3 text-slate-500">{r.notes || '—'}</td>
                        <td className="px-5 py-3 text-right font-bold text-emerald-400 tabular-nums">
                          +${r.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Financial Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-6">
        <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 md:p-6 relative overflow-hidden neon-glow">
          <div className="absolute top-0 right-0 p-4 opacity-10">
            <Wallet className="w-16 h-16 md:w-24 md:h-24" />
          </div>
          <p className="text-[10px] md:text-sm font-bold tracking-widest uppercase text-slate-400">Total Treasury</p>
          <p className="mt-1 md:mt-2 text-2xl md:text-3xl font-black font-display text-slate-100 truncate tabular-nums">${treasuryBalance.toLocaleString(undefined, {minimumFractionDigits: 2})}</p>
        </div>
        <div className="grid grid-cols-2 gap-3 md:hidden">
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 neon-glow">
            <p className="flex items-center gap-1 text-[9px] font-bold tracking-widest uppercase text-slate-400">
               <ArrowUpRight className="w-3 h-3 text-emerald-400 shrink-0" />
               Inflow
            </p>
            <p className="mt-1 text-xl font-black font-display text-emerald-400 truncate tabular-nums">${totalIncome.toLocaleString(undefined, {minimumFractionDigits: 1})}</p>
          </div>
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 neon-glow">
            <p className="flex items-center gap-1 text-[9px] font-bold tracking-widest uppercase text-slate-400">
               <ArrowDownRight className="w-3 h-3 text-rose-400 shrink-0" />
               Outflow
            </p>
            <p className="mt-1 text-xl font-black font-display text-rose-400 truncate tabular-nums">${totalExpense.toLocaleString(undefined, {minimumFractionDigits: 1})}</p>
          </div>
        </div>
        
        <div className="hidden md:block bg-midnight-900 border border-midnight-800 hover:border-midnight-700 transition-colors rounded-xl p-6 neon-glow">
          <p className="flex items-center gap-2 text-sm font-bold tracking-widest uppercase text-slate-400">
             <ArrowUpRight className="w-4 h-4 text-emerald-400 shrink-0" />
             Total Inflow
          </p>
          <p className="mt-2 text-3xl font-black font-display text-emerald-400 truncate tabular-nums">${totalIncome.toLocaleString(undefined, {minimumFractionDigits: 2})}</p>
        </div>
        <div className="hidden md:block bg-midnight-900 border border-midnight-800 hover:border-midnight-700 transition-colors rounded-xl p-6 neon-glow">
          <p className="flex items-center gap-2 text-sm font-bold tracking-widest uppercase text-slate-400">
             <ArrowDownRight className="w-4 h-4 text-rose-400 shrink-0" />
             Total Outflow
          </p>
          <p className="mt-2 text-3xl font-black font-display text-rose-400 truncate tabular-nums">${totalExpense.toLocaleString(undefined, {minimumFractionDigits: 2})}</p>
        </div>
      </div>

      <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 md:p-6 neon-glow">
        <h3 className="text-base md:text-lg font-bold text-slate-200 mb-4">Monthly Collections & Offerings</h3>
        <div className="h-[250px] md:h-[300px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
              <XAxis dataKey="month" stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
              <YAxis stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(val) => `$${val}`} />
              <Tooltip 
                cursor={{ fill: '#1e293b', opacity: 0.4 }}
                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b', color: '#f8fafc', borderRadius: '8px' }}
                itemStyle={{ color: '#f8fafc' }}
                formatter={(value: number) => [`$${value.toLocaleString(undefined, {minimumFractionDigits: 2})}`, undefined]}
              />
              <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }} />
              <Bar dataKey="sundayCollections" name="Sunday Collections" fill="#fbbf24" radius={[4, 4, 0, 0]} />
              <Bar dataKey="otherOfferings" name="Other Offerings" fill="#10b981" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {showAddForm && permissions.canWriteAccounting && (
        <div className="fixed inset-0 z-50 flex justify-center items-center p-4 bg-midnight-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-midnight-900 border border-midnight-700 rounded-xl overflow-hidden shadow-2xl relative w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <button 
              type="button"
              onClick={() => setShowAddForm(false)}
              className="absolute top-3 md:top-4 right-3 md:right-4 w-8 h-8 flex items-center justify-center bg-midnight-800 hover:bg-rose-500 hover:text-white text-slate-400 rounded-full transition-colors z-10"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 md:h-5 md:w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            <div className="flex border-b border-midnight-800">
              <button
                onClick={() => handleTabChange('income')}
                className={`flex-1 py-3 md:py-4 text-xs md:text-sm font-bold uppercase tracking-wider transition-colors ${activeTab === 'income' ? 'bg-midnight-800 text-emerald-400 border-b-2 border-emerald-400' : 'text-slate-500 hover:text-slate-300'}`}
              >
                Record Income
              </button>
              <button
                onClick={() => handleTabChange('expense')}
                className={`flex-1 py-3 md:py-4 text-xs md:text-sm font-bold uppercase tracking-wider transition-colors ${activeTab === 'expense' ? 'bg-midnight-800 text-rose-400 border-b-2 border-rose-400' : 'text-slate-500 hover:text-slate-300'}`}
              >
                Record Expense
              </button>
            </div>
            
            <form onSubmit={handleSubmit} className="p-4 md:p-6 grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
             {formError && (
               <div className="col-span-1 md:col-span-2 bg-rose-950/60 border border-rose-500/40 text-rose-300 px-3.5 py-2.5 rounded-lg text-xs font-semibold">
                 {formError}
               </div>
             )}

             <div className="col-span-1 md:col-span-2">
               <h4 className="text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">
                 1. Transaction Category &amp; Details
               </h4>
               <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
                 <div>
                   <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase mb-1.5">Category *</label>
                   <select
                     required
                     value={form.category}
                     onChange={e => handleCategoryChange(e.target.value)}
                     className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm"
                   >
                     {(activeTab === 'income' ? incomeCategories : expenseCategories).map(cat => (
                       <option key={cat} value={cat}>{cat}</option>
                     ))}
                   </select>
                   {activeTab === 'income' && form.category === 'Church Rent' && (
                     <p className="text-[11px] text-gold-400 font-semibold mt-1">
                       Church Rent automatically enables Per-Family grouping across Adult members.
                     </p>
                   )}
                 </div>
                 <div>
                   <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase mb-1.5">Amount *</label>
                   <div className="relative">
                     <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3">
                       <span className="text-slate-500 text-xs md:text-sm">$</span>
                     </div>
                     <input
                       required
                       type="number"
                       min="0.01"
                       step="0.01"
                       value={form.amount === 0 ? "" : form.amount}
                       onChange={e => setForm({...form, amount: e.target.value === "" ? 0 : Number(e.target.value)})}
                       placeholder="0.00"
                       className="w-full bg-midnight-950 border border-midnight-700 rounded-md py-2 pl-7 pr-3 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm"
                     />
                   </div>
                 </div>
                 <div>
                   <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase mb-1.5">Date *</label>
                   <input
                     required
                     type="date"
                     value={form.date}
                     onChange={e => setForm({...form, date: e.target.value})}
                     className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm"
                   />
                 </div>
                 <div>
                   <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase mb-1.5">Notes</label>
                   <input
                     type="text"
                     value={form.notes}
                     onChange={e => setForm({...form, notes: e.target.value})}
                     className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm"
                     placeholder="Optional notes..."
                   />
                 </div>
               </div>
             </div>

             {activeTab === 'income' && (
               <div className="col-span-1 md:col-span-2 p-3.5 md:p-4 bg-midnight-950/50 rounded-xl border border-midnight-800 space-y-3 md:space-y-4">
                 <div className="flex flex-wrap items-center justify-between gap-2">
                   <h4 className="text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-widest">
                     2. Member Contributing
                   </h4>
                   <button
                     type="button"
                     onClick={() => {
                       setMemberOption(memberOption === 'family' ? 'anonymous' : 'family');
                       setFormError(null);
                     }}
                     className={`text-[11px] font-bold px-2.5 py-1 rounded-md border transition cursor-pointer ${
                       memberOption === 'family'
                         ? 'bg-gold-500/15 border-gold-500/40 text-gold-300'
                         : 'bg-midnight-900 border-midnight-700 text-slate-300 hover:border-gold-500/40 hover:text-gold-300'
                     }`}
                   >
                     {memberOption === 'family' ? 'Per Family Mode Active' : 'Group Per Family (2+ Adults)'}
                   </button>
                 </div>

                 <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
                   <div>
                     <label className="block text-[10px] md:text-xs font-semibold text-slate-400 mb-1.5">Contribution Entry Mode *</label>
                     <select 
                       value={memberOption} 
                       onChange={e => {
                         setMemberOption(e.target.value);
                         setFormError(null);
                         if (e.target.value !== 'new') {
                           setNewMemberName("");
                         }
                       }} 
                       className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm"
                     >
                       <option value="anonymous">Visitor / Guest / General (Anonymous)</option>
                       <option value="collective">Collective Church Contribution</option>
                       <option value="family">Per Family (Group 2+ Adult Members)</option>
                       {members.map(m => (
                         <option key={m.id} value={String(m.id)}>{m.fullName} ({m.group} · {m.position || 'Member'})</option>
                       ))}
                       <option value="new">Create New Member Name...</option>
                     </select>
                   </div>
                   {memberOption === 'new' && (
                     <div className="animate-in fade-in duration-200">
                       <label className="block text-[10px] md:text-xs font-semibold text-slate-400 mb-1.5">New Member Full Name *</label>
                       <input 
                         required 
                         type="text" 
                         value={newMemberName} 
                         onChange={e => setNewMemberName(e.target.value)} 
                         placeholder="First Name & Last Name" 
                         className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" 
                       />
                     </div>
                   )}
                   {memberOption === 'family' && (
                     <div className="animate-in fade-in duration-200">
                       <label className="block text-[10px] md:text-xs font-semibold text-slate-400 mb-1.5">Family Group Label (Optional)</label>
                       <input
                         type="text"
                         value={familyLabel}
                         onChange={e => setFamilyLabel(e.target.value)}
                         placeholder="e.g. Moyo Family (or leave blank for 'Per Family')"
                         className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm"
                       />
                     </div>
                   )}
                 </div>

                 {memberOption === 'family' && (
                   <div className="border border-gold-500/25 bg-midnight-900/80 rounded-xl p-3 space-y-3 animate-in fade-in duration-200">
                     <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                       <div>
                         <p className="text-xs font-bold text-gold-300">
                           Select 2 or more Adult Members ({selectedFamilyMemberIds.length} marked)
                         </p>
                         <p className="text-[10px] text-slate-400">
                           Transactions with more than one marked Adult member are automatically saved &amp; tagged as Per Family.
                         </p>
                       </div>
                       {selectedFamilyMemberIds.length > 0 && (
                         <button
                           type="button"
                           onClick={() => setSelectedFamilyMemberIds([])}
                           className="text-[11px] font-semibold text-slate-400 hover:text-rose-400 self-start sm:self-center cursor-pointer"
                         >
                           Clear selection
                         </button>
                       )}
                     </div>

                     {selectedFamilyMemberIds.length > 0 && (
                       <div className="flex flex-wrap gap-1.5 pb-1">
                         {selectedFamilyMemberIds.map(id => {
                           const m = adultMembers.find(am => am.id === id);
                           if (!m) return null;
                           return (
                             <button
                               key={id}
                               type="button"
                               onClick={() => toggleFamilyMember(id)}
                               className="inline-flex items-center gap-1 bg-gold-500/15 border border-gold-500/35 text-gold-200 px-2 py-0.5 rounded-md text-[11px] font-semibold hover:bg-rose-500/20 hover:border-rose-500/40 hover:text-rose-200 transition cursor-pointer"
                               title="Click to remove from family group"
                             >
                               <span>{m.fullName}</span>
                               <span className="text-[10px] opacity-75">×</span>
                             </button>
                           );
                         })}
                       </div>
                     )}

                     <div className="flex items-center gap-2 bg-midnight-950 border border-midnight-700 rounded-lg px-2.5 py-1.5">
                       <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                       <input
                         type="text"
                         value={familySearch}
                         onChange={e => setFamilySearch(e.target.value)}
                         placeholder="Search Adult members register..."
                         className="bg-transparent border-none outline-none text-xs text-slate-200 w-full placeholder:text-slate-500"
                       />
                     </div>

                     <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1 custom-scrollbar">
                       {adultMembers.length === 0 ? (
                         <p className="text-xs text-slate-500 text-center py-4">
                           No Adult members found in the Members Register. Register Adult members first.
                         </p>
                       ) : (
                         adultMembers
                           .filter(m => !familySearch.trim() || m.fullName.toLowerCase().includes(familySearch.toLowerCase()))
                           .map(m => {
                             const mId = m.id;
                             if (mId == null) return null;
                             const checked = selectedFamilyMemberIds.includes(mId);
                             return (
                               <button
                                 key={mId}
                                 type="button"
                                 onClick={() => toggleFamilyMember(mId)}
                                 className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-left transition cursor-pointer ${
                                   checked
                                     ? 'bg-emerald-950/40 border-emerald-500/45 text-white'
                                     : 'bg-midnight-950/60 border-midnight-800 text-slate-300 hover:border-midnight-700'
                                 }`}
                               >
                                 <div className="flex items-center gap-2.5 min-w-0">
                                   <span className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                                     checked ? 'bg-gold-500 border-gold-400 text-midnight-950' : 'border-midnight-600 bg-midnight-900'
                                   }`}>
                                     {checked && <Check className="w-3 h-3 stroke-[3]" />}
                                   </span>
                                   <div className="min-w-0">
                                     <p className="text-xs font-bold truncate">{m.fullName}</p>
                                     <p className="text-[10px] text-slate-400 truncate">
                                       Adult{m.position ? ` · ${m.position}` : ''}{m.address ? ` · ${m.address}` : ''}
                                     </p>
                                   </div>
                                 </div>
                                 <span className={`text-[10px] font-bold whitespace-nowrap ${checked ? 'text-emerald-400' : 'text-slate-500'}`}>
                                   {checked ? 'Marked' : 'Select'}
                                 </span>
                               </button>
                             );
                           })
                       )}
                     </div>
                   </div>
                 )}
               </div>
             )}

             <div className="md:col-span-2 flex justify-end gap-3 mt-2 pt-4 border-t border-midnight-800">
                <button
                  type="button"
                  onClick={() => {
                    resetContributorSelection();
                    setFormError(null);
                    setShowAddForm(false);
                  }}
                  className="px-4 py-2 text-xs md:text-sm font-semibold text-slate-400 hover:text-slate-100 transition"
                >
                  Cancel
                </button>
                <button type="submit" className={`font-bold px-4 py-2 md:px-5 rounded-md text-xs md:text-sm transition shadow-lg ${activeTab === 'income' ? 'bg-emerald-500 hover:bg-emerald-600 text-midnight-950 shadow-emerald-500/20' : 'bg-rose-500 hover:bg-rose-600 text-slate-100 shadow-rose-500/20'}`}>
                  Save {activeTab === 'income' ? 'Income' : 'Expense'}
                </button>
             </div>
          </form>
        </div>
      </div>
    )}

      {/* Transaction History */}
      {(() => {
        const todayMidnight = new Date();
        todayMidnight.setHours(0, 0, 0, 0);
        const isEventPassedLocal = (ev?: { date?: string; endDate?: string }) => {
          if (!ev?.date) return false;
          const start = parseLocalDateSafe(ev.date);
          start.setHours(0, 0, 0, 0);
          const end = ev.endDate ? parseLocalDateSafe(ev.endDate) : start;
          end.setHours(0, 0, 0, 0);
          return todayMidnight > end;
        };

        const eventNameOptions = Array.from(new Set([
          ...events.map(e => e.name),
          ...transactions
            .filter(t => t.category.endsWith(' Contribution') || t.category.endsWith(' Outgoing funds'))
            .map(t => t.category.replace(/ (Contribution|Outgoing funds)$/, ''))
        ])).sort((a, b) => a.localeCompare(b));

        const filteredHistory = transactions.filter(t => {
          if (historyFilter === 'all') return true;
          const linkedEvent = t.eventId ? events.find(e => e.id === t.eventId) : events.find(e => t.category === `${e.name} Contribution` || t.category === `${e.name} Outgoing funds` || t.category === e.name);
          const isEventTx = Boolean(linkedEvent || t.category.endsWith(' Contribution') || t.category.endsWith(' Outgoing funds'));
          if (historyFilter === 'events-only') return isEventTx;
          if (historyFilter === 'passed-events') return Boolean(linkedEvent && isEventPassedLocal(linkedEvent));
          if (historyFilter.startsWith('event:')) {
            const targetName = historyFilter.slice(6);
            return linkedEvent?.name === targetName || t.category === `${targetName} Contribution` || t.category === `${targetName} Outgoing funds` || t.category === targetName;
          }
          return true;
        });

        return (
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
            <div className="px-4 md:px-6 py-4 md:py-5 border-b border-midnight-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base md:text-lg font-bold text-slate-200 flex items-center gap-2">
                  <History className="w-4 h-4 text-gold-500 shrink-0" />
                  <span>Transaction History</span>
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Complete financial &amp; event contribution archive (including all passed events).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={historyFilter}
                  onChange={e => setHistoryFilter(e.target.value)}
                  className="bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 font-semibold"
                >
                  <option value="all">All Transactions ({transactions.length})</option>
                  <option value="events-only">All Event Transactions</option>
                  <option value="passed-events">Passed Event History</option>
                  {eventNameOptions.map(evName => (
                    <option key={evName} value={`event:${evName}`}>Event: {evName}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setViewMode('per-user')}
                  className="inline-flex items-center gap-1.5 bg-midnight-950 hover:bg-midnight-800 border border-midnight-700 text-gold-400 px-3 py-1.5 rounded-lg text-xs font-semibold transition"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Per-User Event Analysis</span>
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs md:text-sm whitespace-nowrap">
                <thead className="bg-midnight-950 text-slate-400 font-semibold text-[9px] md:text-[10px] uppercase tracking-wider">
                  <tr>
                    <th className="px-6 py-4 border-b border-midnight-800">Date</th>
                    <th className="px-6 py-4 border-b border-midnight-800">Type</th>
                    <th className="px-6 py-4 border-b border-midnight-800">Category / Event</th>
                    <th className="px-6 py-4 border-b border-midnight-800">Contributor / Member</th>
                    <th className="px-6 py-4 border-b border-midnight-800 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-midnight-800 text-slate-300">
                  {filteredHistory.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-6 py-8 text-center text-slate-500">
                        {transactions.length === 0 ? 'No transactions recorded yet.' : 'No transactions match this history filter.'}
                      </td>
                    </tr>
                  ) : (
                    filteredHistory.map((t) => {
                      const matchedMember = t.memberId ? members.find(m => m.id === t.memberId) : null;
                      const isPerFamily = isPerFamilyTransaction(t);
                      const famMembers = isPerFamily ? resolveFamilyMembersForTx(t, members) : [];
                      const famCount = getFamilyMemberIdsCount(t);
                      const matchedEvent = t.eventId ? events.find(e => e.id === t.eventId) : events.find(e => t.category === `${e.name} Contribution` || t.category === `${e.name} Outgoing funds`);
                      const passedEvent = matchedEvent && isEventPassedLocal(matchedEvent);
                      return (
                        <tr key={t.id} className="hover:bg-midnight-800/50 transition">
                          <td className="px-6 py-4 tabular-nums">{format(parseLocalDateSafe(t.date), 'MMM dd, yyyy')}</td>
                          <td className="px-6 py-4">
                            <span className={`inline-flex items-center px-2 py-1 rounded text-xs font-medium ${
                              t.type === 'income' ? 'bg-emerald-900/40 text-emerald-400' : 'bg-rose-900/40 text-rose-400'
                            }`}>
                              {t.type}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <span>{t.category}</span>
                            {passedEvent && (
                              <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded bg-midnight-800 border border-midnight-700 text-[10px] font-semibold text-slate-400">
                                Passed Event
                              </span>
                            )}
                            {t.notes && <span className="ml-2 text-slate-500 text-xs">({t.notes})</span>}
                          </td>
                          <td className="px-6 py-4">
                            {isPerFamily ? (
                              <div className="flex flex-col gap-0.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-gold-500/15 border border-gold-500/35 text-gold-300 text-[10px] font-bold uppercase tracking-wider">
                                    Per Family
                                  </span>
                                  {t.familyLabel && (
                                    <span className="text-white font-semibold text-xs">{t.familyLabel}</span>
                                  )}
                                </div>
                                <span className="text-xs text-slate-300 truncate max-w-xs" title={famMembers.map(m => m.fullName).join(', ')}>
                                  {famMembers.length > 0 ? famMembers.map(m => m.fullName).join(', ') : `${famCount} adult members`}
                                </span>
                              </div>
                            ) : matchedMember ? (
                              <span className="text-white font-medium">{matchedMember.fullName}</span>
                            ) : t.memberId === -1 ? (
                              <span className="text-gold-400 font-medium">Collective Church Contribution</span>
                            ) : t.type === 'income' ? (
                              <span className="text-slate-500 italic">Anonymous Guest</span>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                          <td className={`px-6 py-4 text-right font-medium tabular-nums ${t.type === 'income' ? 'text-emerald-400' : 'text-rose-400'}`}>
                             {t.type === 'income' ? '+' : '-'}${t.amount.toLocaleString(undefined, {minimumFractionDigits:2})}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
      </>
      )}
    </div>
  );
}
