import React, { useState, useEffect, useMemo } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type Member } from "@/db";
import { Download, Plus, FileSpreadsheet, Edit2, Trash2, Share2, CheckCircle2, Search, Upload, Contact, Lock, History, Users } from "lucide-react";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/auth";

const isMemberAnalysisEligible = (m: Member): boolean =>
  m.group === 'Adult' || (m.group === 'Youth' && Boolean(m.contributionEligible));

const parseLocalDate = (dateStr?: string): Date | null => {
  if (!dateStr) return null;
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
};

const isEventPassed = (ev: { date?: string; endDate?: string }): boolean => {
  const start = parseLocalDate(ev.date);
  if (!start) return true;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const end = parseLocalDate(ev.endDate) || start;
  return today > end;
};

export function Members() {
  const { permissions } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const membersData = useLiveQuery(() => db.members.toArray()) || [];
  const churchSettings = useLiveQuery(() => db.settings_church.toCollection().last());
  const events = useLiveQuery(() => db.events.toArray()) || [];
  const transactions = useLiveQuery(() => db.transactions.toArray()) || [];

  const [showAddForm, setShowAddForm] = useState(false);
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [toast, setToast] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  
  const [form, setForm] = useState<Member>({
    fullName: "",
    position: "",
    gender: "Male",
    group: "Adult",
    phone: "",
    email: "",
    address: ""
  });

  // Quick Member Contribution & Event Target modal states (for Admin & Finance Secretary)
  const [showContributionModal, setShowContributionModal] = useState(false);
  const [contribForm, setContribForm] = useState<{
    memberId: string;
    eventId: string;
    customCategory: string;
    amount: string;
    date: string;
    notes: string;
  }>({
    memberId: "",
    eventId: "",
    customCategory: "Tithes",
    amount: "",
    date: new Date().toISOString().split("T")[0],
    notes: ""
  });
  const [editingTargetCol, setEditingTargetCol] = useState<{ eventId: number; name: string; target: string } | null>(null);
  const [showYouthSelectorModal, setShowYouthSelectorModal] = useState(false);
  const [youthSearch, setYouthSearch] = useState("");

  useEffect(() => {
    if (searchParams.get('add') === 'true') {
      if (permissions.canWriteMembers) {
        setShowAddForm(true);
      }
      // Clean up URL parameter
      setSearchParams({});
    }
  }, [searchParams, setSearchParams, permissions.canWriteMembers]);

  // Filter members dynamically
  const members = useMemo(() => {
    if (!searchTerm) return membersData;
    const lower = searchTerm.toLowerCase();
    return membersData.filter(m => 
      m.fullName.toLowerCase().includes(lower) || 
      (m.email && m.email.toLowerCase().includes(lower)) || 
      (m.position && m.position.toLowerCase().includes(lower))
    );
  }, [membersData, searchTerm]);

  const totalMembers = membersData.length;
  const totalMales = membersData.filter(m => m.gender === 'Male').length;
  const totalFemales = membersData.filter(m => m.gender === 'Female').length;

  const showToast = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(""), 3500);
  };

  const handleEditClick = (member: Member) => {
    if (!permissions.canWriteMembers) return;
    setEditingMember(member);
    setForm({
      fullName: member.fullName,
      position: member.position || "",
      gender: member.gender,
      group: member.group,
      phone: member.phone || "",
      email: member.email || "",
      address: member.address || ""
    });
    setShowAddForm(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteClick = async (member: Member) => {
    if (!permissions.canWriteMembers || !member.id) return;
    const confirmWipe = window.confirm(`Are you sure you want to remove ${member.fullName} from the register?`);
    if (confirmWipe) {
      try {
        await db.members.delete(member.id);
        showToast(`Successfully deleted ${member.fullName} from records.`);
      } catch (err) {
        console.error(err);
        showToast("Error removing member.");
      }
    }
  };

  const handleShareClick = async (member: Member) => {
    const text = `⛪ Church Member Record\n───────────────────\nFull Name: ${member.fullName}\nRole: ${member.position || 'Member'}\nGroup: ${member.group}\nGender: ${member.gender}\nAddress: ${member.address || 'N/A'}\nPhone: ${member.phone || 'N/A'}\nEmail: ${member.email || 'N/A'}`;
    
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Church Record - ${member.fullName}`,
          text: text
        });
      } catch (err) {
        console.error("Error sharing:", err);
      }
    } else {
      try {
        await navigator.clipboard.writeText(text);
        showToast(`Copied details of ${member.fullName} to clipboard!`);
      } catch (err) {
        console.error("Failed to copy:", err);
        showToast("Failed to copy details to clipboard.");
      }
    }
  };

  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const handleBulkImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!permissions.canWriteMembers) return;
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (evt) => {
      const text = evt.target?.result as string;
      const lines = text.split('\n').filter(l => l.trim() !== '');
      if (lines.length < 2) {
        showToast("CSV file must contain a header and at least one member row.");
        return;
      }
      
      const headers = lines[0].toLowerCase().split(',');
      const rows = lines.slice(1);
      
      let importedCount = 0;
      for (const row of rows) {
        const cols = row.split(',').map(c => c.trim().replace(/^"|"$/g, ''));
        const memberData: any = {};
        
        headers.forEach((headerRaw, idx) => {
          const header = headerRaw.trim().replace(/^"|"$/g, '');
          const val = cols[idx] || '';
          if (header.includes('name')) memberData.fullName = val;
          else if (header.includes('position') || header.includes('role')) memberData.position = val;
          else if (header.includes('gender')) memberData.gender = val;
          else if (header.includes('group')) memberData.group = val;
          else if (header.includes('phone')) memberData.phone = val;
          else if (header.includes('email')) memberData.email = val;
          else if (header.includes('address')) memberData.address = val;
          else if (header.includes('dob')) memberData.dob = val;
        });
        
        if (!memberData.fullName) continue; // skip if no name
        
        // Validation check for duplicates
        if (memberData.email || memberData.phone) {
           const existing = membersData.find(m => 
             (m.email && memberData.email && m.email.toLowerCase() === memberData.email.toLowerCase()) ||
             (m.phone && memberData.phone && m.phone === memberData.phone)
           );
           if (existing) continue; // Skip existing
        }
        
        await db.members.add({
          fullName: memberData.fullName,
          position: memberData.position || 'Member',
          gender: memberData.gender || 'Male',
          group: memberData.group || 'Adult',
          phone: memberData.phone || '',
          email: memberData.email || '',
          address: memberData.address || '',
          dob: memberData.dob || ''
        });
        importedCount++;
      }
      
      showToast(`Successfully imported ${importedCount} member(s).`);
      if (fileInputRef.current) fileInputRef.current.value = "";
    };
    reader.readAsText(file);
  };

  const handleImportContacts = async () => {
    if (!('contacts' in navigator && 'ContactsManager' in window)) {
      showToast('Contact Picker API is not supported in this browser.');
      return;
    }
    
    try {
      const properties = ['name', 'tel'];
      const options = { multiple: false };
      const contacts = await (navigator as any).contacts.select(properties, options);
      if (contacts && contacts.length > 0) {
        const contact = contacts[0];
        setForm(prev => ({
          ...prev,
          fullName: contact.name && contact.name.length > 0 ? contact.name[0] : prev.fullName,
          phone: contact.tel && contact.tel.length > 0 ? contact.tel[0] : prev.phone
        }));
        showToast('Contact selected! Please complete the form.');
      }
    } catch (ex) {
      console.error(ex);
      showToast('Failed to access contacts.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permissions.canWriteMembers) return;
    try {
      if (editingMember && editingMember.id) {
        await db.members.update(editingMember.id, form);
        showToast(`Successfully updated records for ${form.fullName}.`);
        setEditingMember(null);
      } else {
        await db.members.add(form);
        showToast(`Successfully registered ${form.fullName}.`);
      }
      setForm({ fullName: "", position: "", gender: "Male", group: "Adult", phone: "", email: "", address: "", dob: "" });
      setShowAddForm(false);
    } catch (error) {
      console.error(error);
      showToast('Failed to save member information.');
    }
  };

  const cancelForm = () => {
    setForm({ fullName: "", position: "", gender: "Male", group: "Adult", phone: "", email: "", address: "", dob: "" });
    setEditingMember(null);
    setShowAddForm(false);
  };

  const handleSaveAnalysisContribution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permissions.canWriteMemberAnalysis || !permissions.canWriteAccounting) return;

    const memberObj = membersData.find(m => String(m.id) === contribForm.memberId);
    const amountNum = Number(contribForm.amount);
    if (!memberObj?.id || !Number.isFinite(amountNum) || amountNum <= 0) {
      showToast("Please select a member and enter a valid positive contribution amount.");
      return;
    }
    if (!isMemberAnalysisEligible(memberObj)) {
      showToast("Only Adult members and approved Youth contributors can record here.");
      return;
    }

    const matchedEvent = contribForm.eventId
      ? activeEvents.find(ev => String(ev.id) === contribForm.eventId)
      : undefined;
    const finalCategory = matchedEvent
      ? `${matchedEvent.name} Contribution`
      : (contribForm.customCategory.trim() || "Tithes");

    try {
      await db.transactions.add({
        type: 'income',
        amount: amountNum,
        date: contribForm.date || new Date().toISOString().split('T')[0],
        category: finalCategory,
        memberId: memberObj.id,
        eventId: matchedEvent?.id,
        notes: contribForm.notes.trim() || `Recorded for ${memberObj.fullName}`
      });
      setShowContributionModal(false);
      setContribForm({
        memberId: "",
        eventId: "",
        customCategory: "Tithes",
        amount: "",
        date: new Date().toISOString().split("T")[0],
        notes: ""
      });
      showToast(`Recorded $${amountNum.toFixed(2)} contribution for ${memberObj.fullName}.`);
    } catch (err) {
      console.error(err);
      showToast("Failed to record member contribution.");
    }
  };

  const handleSaveEventTarget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTargetCol || !permissions.canWriteEvents || !permissions.canWriteMemberAnalysis) return;
    const numericTarget = Number(editingTargetCol.target);
    if (!Number.isFinite(numericTarget) || numericTarget < 0) {
      showToast("Enter a valid non-negative target amount.");
      return;
    }
    try {
      await db.events.update(editingTargetCol.eventId, { expectedContribution: numericTarget });
      showToast(`Updated contribution target for ${editingTargetCol.name} to $${numericTarget.toLocaleString()}.`);
      setEditingTargetCol(null);
    } catch (err) {
      console.error(err);
      showToast("Failed to update event contribution target.");
    }
  };

  const handleToggleYouthEligibility = async (member: Member) => {
    if (!permissions.canWriteMemberAnalysis || !member.id || member.group !== 'Youth') return;
    const nextVal = !Boolean(member.contributionEligible);
    try {
      await db.members.update(member.id, { contributionEligible: nextVal });
      showToast(
        nextVal
          ? `${member.fullName} (Youth) enabled for Member Contribution Analysis.`
          : `${member.fullName} removed from Member Contribution Analysis.`
      );
    } catch (err) {
      console.error(err);
      showToast("Failed to update Youth contributor permission.");
    }
  };

  const youthMembers = useMemo(
    () => membersData.filter(m => m.group === 'Youth').sort((a, b) => a.fullName.localeCompare(b.fullName)),
    [membersData]
  );
  const approvedYouthCount = useMemo(
    () => youthMembers.filter(m => Boolean(m.contributionEligible)).length,
    [youthMembers]
  );
  const eligibleAnalysisMembersAll = useMemo(
    () => membersData.filter(isMemberAnalysisEligible),
    [membersData]
  );
  const eligibleAnalysisMembers = useMemo(
    () => members.filter(isMemberAnalysisEligible),
    [members]
  );

  // --- Dynamic Contribution Categories for matrix ---
  // Include only active/upcoming events (passed events are archived in Accounts -> Transaction History)
  // plus non-event general income categories (e.g. Tithes, Sunday Collections, Building Fund).
  const activeEvents = useMemo(
    () => events.filter(ev => !isEventPassed(ev)),
    [events]
  );
  const passedEventsCount = events.length - activeEvents.length;

  const memberIncomes = transactions.filter(
    t => t.type === 'income' && (t.memberId != null || (Array.isArray(t.familyMemberIds) && t.familyMemberIds.length > 0))
  );
  const uniqueGeneralCategories = Array.from(
    new Set(memberIncomes.filter(t => t.eventId == null).map(t => t.category))
  );

  const analysisColumns: { key: string; name: string; target?: number; eventId?: number | null }[] = [];

  // Add only active/upcoming scheduled events
  activeEvents.forEach(ev => {
    analysisColumns.push({
      key: `event_${ev.id}`,
      name: ev.name,
      target: ev.expectedContribution,
      eventId: ev.id
    });
  });

  // Add other general income categories not represented by any event (active or passed)
  uniqueGeneralCategories.forEach(cat => {
    const isEventContribution = events.some(ev => `${ev.name} Contribution` === cat || ev.name === cat);
    if (!isEventContribution) {
      analysisColumns.push({
        key: `cat_${cat}`,
        name: cat,
        eventId: null
      });
    }
  });

  const doesTransactionMatchCol = (t: typeof transactions[number], col: { name: string; eventId?: number | null }) =>
    t.type === 'income' && (
      (col.eventId != null && t.eventId === col.eventId) ||
      (col.eventId == null && t.category === col.name) ||
      (col.eventId != null && t.category === `${col.name} Contribution`)
    );

  const getMemberColContribution = (memberId: number | undefined, col: { name: string; eventId?: number | null }) => {
    if (!memberId) return { amount: 0, includesFamily: false };
    let amount = 0;
    let includesFamily = false;
    for (const t of transactions) {
      if (!doesTransactionMatchCol(t, col)) continue;
      if (t.memberId === memberId) {
        amount += Number(t.amount) || 0;
      } else if (Array.isArray(t.familyMemberIds) && t.familyMemberIds.includes(memberId)) {
        const count = t.familyMemberIds.length || 1;
        amount += (Number(t.amount) || 0) / count;
        includesFamily = true;
      }
    }
    return { amount, includesFamily };
  };

  const generatePDF = () => {
    const doc = new jsPDF();
    let textStartX = 14;
    
    // Add Church Logo if exists
    if (churchSettings && churchSettings.logo) {
      try {
        doc.addImage(churchSettings.logo, 'JPEG', 14, 12, 18, 18);
        textStartX = 36;
      } catch (err) {
        console.error("Error inserting logo into PDF:", err);
      }
    }
    
    if (churchSettings) {
      doc.setFontSize(18);
      doc.text(churchSettings.name.toUpperCase(), textStartX, 20);
      doc.setFontSize(10);
      doc.text(`${churchSettings.branch || 'Main Branch'} • ${churchSettings.district || 'District'} • ${churchSettings.province || 'Province'}`, textStartX, 28);
    } else {
      doc.setFontSize(18);
      doc.text("Members Register", 14, 20);
    }
    
    doc.setFontSize(14);
    doc.text("Official Congregation Register", 14, 45);

    autoTable(doc, {
      startY: 50,
      head: [['Full Name', 'Position', 'Gender', 'Group', 'Address', 'Contact']],
      body: members.map(m => [
        m.fullName,
        m.position || 'Member',
        m.gender,
        m.group,
        m.address || 'N/A',
        m.phone || m.email || 'N/A'
      ]),
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42] }, // Slate midnight color
      styles: { fontSize: 9 }
    });

    doc.save('Members_Register.pdf');
  };

  const generateCSV = () => {
    let csvContent = "";
    
    if (churchSettings) {
      csvContent += `"${churchSettings.name.toUpperCase()}"\n`;
      csvContent += `"${churchSettings.branch || 'Main Branch'} • ${churchSettings.district || 'District'} • ${churchSettings.province || 'Province'}"\n`;
      if (churchSettings.logo) {
        csvContent += `"Church Logo Base64 Data","${churchSettings.logo}"\n`;
      }
      csvContent += "\n";
    } else {
      csvContent += "Members Register\n\n";
    }
    
    csvContent += "Full Name,Position,Gender,Group,Address,Phone,Email\n";
    
    members.forEach(m => {
      const row = [
        `"${m.fullName.replace(/"/g, '""')}"`,
        `"${(m.position || 'Member').replace(/"/g, '""')}"`,
        `"${m.gender}"`,
        `"${m.group}"`,
        `"${(m.address || '').replace(/"/g, '""')}"`,
        `"${(m.phone || '').replace(/"/g, '""')}"`,
        `"${(m.email || '').replace(/"/g, '""')}"`
      ];
      csvContent += row.join(",") + "\n";
    });
    
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "Members_Register.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // --- MEMBER CONTRIBUTION FRAMEWORK EXPORTS ---
  const generateAnalysisPDF = () => {
    const doc = new jsPDF({
      orientation: analysisColumns.length > 3 ? 'landscape' : 'portrait'
    });
    let textStartX = 14;
    
    if (churchSettings && churchSettings.logo) {
      try {
        doc.addImage(churchSettings.logo, 'JPEG', 14, 12, 18, 18);
        textStartX = 36;
      } catch (err) {
        console.error("Error inserting logo into PDF:", err);
      }
    }
    
    if (churchSettings) {
      doc.setFontSize(18);
      doc.text(churchSettings.name.toUpperCase(), textStartX, 20);
      doc.setFontSize(10);
      doc.text(`${churchSettings.branch} • ${churchSettings.district} • ${churchSettings.province}`, textStartX, 28);
    } else {
      doc.setFontSize(18);
      doc.text("Member Contribution Analysis", 14, 20);
    }
    
    doc.setFontSize(14);
    doc.text("Financial Contribution matrix", 14, 45);

    // Build headers
    const headers = ['Member Name', 'Group / Role', ...analysisColumns.map(col => col.name), 'Total Given'];
    
    // Build body (Adults + authorized Youth contributors only)
    const body: string[][] = eligibleAnalysisMembers.map(member => {
      let totalMemGiven = 0;
      const colContributions = analysisColumns.map(col => {
        const { amount: amt, includesFamily } = getMemberColContribution(member.id, col);
        totalMemGiven += amt;
        return amt > 0 ? `$${amt.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${includesFamily ? ' (Family)' : ''}` : '—';
      });

      return [
        member.fullName,
        `${member.group}${member.position ? ` • ${member.position}` : ''}`,
        ...colContributions,
        `$${totalMemGiven.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      ];
    });

    autoTable(doc, {
      startY: 50,
      head: [headers],
      body: body,
      theme: 'grid',
      headStyles: { fillColor: [24, 24, 27] }, // Dark style
      styles: { fontSize: 8 }
    });

    doc.save('Member_Contribution_Analysis.pdf');
  };

  const generateAnalysisCSV = () => {
    let csvContent = "";
    
    if (churchSettings) {
      csvContent += `"${churchSettings.name.toUpperCase()}"\n`;
      csvContent += `"${churchSettings.branch || 'Main Branch'} • ${churchSettings.district || 'District'} • ${churchSettings.province || 'Province'}"\n`;
      if (churchSettings.logo) {
        csvContent += `"Church Logo Base64 Data","${churchSettings.logo}"\n`;
      }
      csvContent += "\n";
    } else {
      csvContent += "Member Contribution Analysis Ledger\n\n";
    }
    
    // Headers list
    const headers = ['Member Name', 'Group', 'Position/Role', ...analysisColumns.map(col => col.name), 'Total Given'];
    csvContent += headers.map(h => `"${h.replace(/"/g, '""')}"`).join(",") + "\n";
    
    eligibleAnalysisMembers.forEach(member => {
      let totalMemGiven = 0;
      const values = [
        member.fullName,
        member.group,
        member.position || 'Member'
      ];
      
      analysisColumns.forEach(col => {
        const { amount: amt } = getMemberColContribution(member.id, col);
        totalMemGiven += amt;
        values.push(amt > 0 ? amt.toFixed(2) : "0");
      });
      
      values.push(totalMemGiven.toFixed(2));
      csvContent += values.map(v => `"${v.replace(/"/g, '""')}"`).join(",") + "\n";
    });
    
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "Member_Contribution_Analysis.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-4 md:space-y-8 pb-12">
      {/* Dynamic Toast System */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 bg-slate-900 border border-gold-500/30 text-gold-400 px-4 py-3 rounded-lg shadow-2xl flex items-center gap-2 animate-bounce">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-sm font-semibold">{toast}</span>
        </div>
      )}

      <div className="flex sm:items-center justify-between flex-col sm:flex-row gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl md:text-2xl font-display font-bold text-slate-100">Church Register</h2>
            {!permissions.canWriteMembers && (
              <span className="text-[10px] bg-slate-800 border border-slate-700 text-slate-400 px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1">
                <Lock className="w-2.5 h-2.5" /> Read-Only
              </span>
            )}
          </div>
          <p className="mt-1 text-xs md:text-sm text-slate-400">Manage member records, credentials, and contributions.</p>
        </div>
        <div className="flex flex-wrap gap-2 md:gap-2.5">
          {permissions.canWriteMembers && (
            <>
              <input
                type="file"
                accept=".csv"
                ref={fileInputRef}
                className="hidden"
                onChange={handleBulkImport}
              />
              <button
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 md:gap-2 bg-midnight-800 hover:bg-midnight-700 text-slate-200 px-3 py-1.5 md:px-4 md:py-2 rounded-md font-medium text-xs md:text-sm transition flex-1 sm:flex-none justify-center"
              >
                <Upload className="w-3.5 h-3.5 md:w-4 md:h-4 text-purple-400 shrink-0" />
                <span className="truncate">Bulk Import CSV</span>
              </button>
            </>
          )}
          <button
            onClick={generatePDF}
            className="inline-flex items-center gap-1.5 md:gap-2 bg-midnight-800 hover:bg-midnight-700 text-slate-200 px-3 py-1.5 md:px-4 md:py-2 rounded-md font-medium text-xs md:text-sm transition flex-1 sm:flex-none justify-center"
          >
            <Download className="w-3.5 h-3.5 md:w-4 md:h-4 text-blue-400 shrink-0" />
            <span className="truncate">Export PDF</span>
          </button>
          <button
            onClick={generateCSV}
            className="inline-flex items-center gap-1.5 md:gap-2 bg-midnight-800 hover:bg-midnight-700 text-slate-200 px-3 py-1.5 md:px-4 md:py-2 rounded-md font-medium text-xs md:text-sm transition flex-1 sm:flex-none justify-center"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 md:w-4 md:h-4 text-emerald-400 shrink-0" />
            <span className="truncate">Export CSV</span>
          </button>
          {permissions.canWriteMembers && (
            <button
              onClick={() => {
                setEditingMember(null);
                setForm({ fullName: "", position: "", gender: "Male", group: "Adult", phone: "", email: "", address: "" });
                setShowAddForm(!showAddForm);
              }}
              className="inline-flex items-center justify-center gap-1.5 md:gap-2 bg-gold-500 hover:bg-gold-600 text-midnight-950 px-3 py-1.5 md:px-4 md:py-2 rounded-md font-bold text-xs md:text-sm transition shadow-[0_0_15px_rgba(251,191,36,0.15)] col-span-2 sm:col-span-1 w-full sm:w-auto mt-2 sm:mt-0"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>{showAddForm && !editingMember ? "Close Form" : "Add Member"}</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 md:gap-6">
        <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 md:p-5 neon-glow col-span-2 md:col-span-1">
          <p className="text-[10px] md:text-xs font-bold text-slate-500 uppercase tracking-widest">Total Members</p>
          <p className="mt-1 md:mt-2 text-2xl md:text-3xl font-black font-display text-slate-100">{totalMembers}</p>
        </div>
        <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 md:p-5 neon-glow">
          <p className="text-[10px] md:text-xs font-bold text-slate-500 uppercase tracking-widest text-blue-400">Active Males</p>
          <p className="mt-1 md:mt-2 text-2xl md:text-3xl font-black font-display text-blue-500">{totalMales}</p>
        </div>
        <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 md:p-5 neon-glow">
          <p className="text-[10px] md:text-xs font-bold text-slate-500 uppercase tracking-widest text-pink-400">Active Females</p>
          <p className="mt-1 md:mt-2 text-2xl md:text-3xl font-black font-display text-pink-500">{totalFemales}</p>
        </div>
      </div>

      {showAddForm && permissions.canWriteMembers && (
        <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-4 md:p-6 neon-glow animate-in fade-in duration-200">
          <div className="flex justify-between items-center mb-4 md:mb-6">
            <h3 className="text-base md:text-lg font-bold text-white">
              {editingMember ? `📝 Edit Member: ${editingMember.fullName}` : "👤 New Member Registration"}
            </h3>
            {!editingMember && (
              <button
                type="button"
                onClick={handleImportContacts}
                className="inline-flex items-center gap-1.5 md:gap-2 bg-midnight-800 hover:bg-midnight-700 border border-midnight-700 text-blue-400 px-3 py-1.5 rounded-md font-medium text-xs md:text-sm transition"
              >
                <Contact className="w-3.5 h-3.5 md:w-4 md:h-4" />
                <span className="truncate">Import from Contacts</span>
              </button>
            )}
          </div>
          <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
             <div>
                <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wide mb-1.5 md:mb-2">Full Name *</label>
                <input required type="text" value={form.fullName} onChange={e => setForm({...form, fullName: e.target.value})} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" placeholder="Johnathan Doe" />
             </div>
             <div>
                <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wide mb-1.5 md:mb-2">Position / Office</label>
                <input type="text" value={form.position} onChange={e => setForm({...form, position: e.target.value})} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" placeholder="e.g. Deacon, Pastor, Elder, Choir Member" />
             </div>
             <div>
                <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wide mb-1.5 md:mb-2">Gender *</label>
                <select required value={form.gender} onChange={e => setForm({...form, gender: e.target.value})} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm">
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                </select>
             </div>
             <div>
                <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wide mb-1.5 md:mb-2">Department Group *</label>
                <select required value={form.group} onChange={e => setForm({...form, group: e.target.value})} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm">
                  <option value="Adult">Adult</option>
                  <option value="Youth">Youth</option>
                  <option value="Sunday School">Sunday School</option>
                </select>
             </div>
             <div>
                <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wide mb-1.5 md:mb-2">Phone</label>
                <input type="tel" value={form.phone} onChange={e => setForm({...form, phone: e.target.value})} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" placeholder="e.g. +263 77..." />
             </div>
             <div>
                <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wide mb-1.5 md:mb-2">Email Address</label>
                <input type="email" value={form.email} onChange={e => setForm({...form, email: e.target.value})} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" placeholder="member@domain.com" />
             </div>
             <div>
                <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wide mb-1.5 md:mb-2">Date of Birth</label>
                <input type="date" value={form.dob || ""} onChange={e => setForm({...form, dob: e.target.value})} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" />
             </div>
             <div className="md:col-span-2">
                <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wide mb-1.5 md:mb-2">Home Address</label>
                <input required type="text" value={form.address || ""} onChange={e => setForm({...form, address: e.target.value})} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" placeholder="Street Number, Surburb, City Name" />
             </div>
             <div className="md:col-span-2 flex justify-end gap-3 mt-4 pt-4 border-t border-midnight-800">
                <button type="button" onClick={cancelForm} className="px-4 py-2 text-xs md:text-sm font-semibold text-slate-400 hover:text-slate-100 transition">Cancel</button>
                <button type="submit" className="bg-gold-500 hover:bg-gold-600 text-midnight-950 font-bold px-4 py-2 md:px-5 rounded-md text-xs md:text-sm transition">
                  {editingMember ? "Save Changes" : "Save Member"}
                </button>
             </div>
          </form>
        </div>
      )}

      {/* Data Table Area */}
      <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
        {/* Search Bar Header */}
        <div className="p-4 border-b border-midnight-800 bg-midnight-950/30 flex items-center gap-2">
          <Search className="w-4 h-4 text-slate-500" />
          <input 
            type="text" 
            placeholder="Search members by name, email, or role..." 
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="bg-transparent border-none outline-none text-slate-200 text-sm w-full placeholder:text-slate-500"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs md:text-sm whitespace-nowrap">
            <thead className="bg-midnight-950 text-slate-400 font-semibold uppercase text-[9px] md:text-[10px] tracking-wider">
              <tr>
                <th className="px-6 py-4 border-b border-midnight-800">Full Name</th>
                <th className="px-6 py-4 border-b border-midnight-800">Position</th>
                <th className="px-6 py-4 border-b border-midnight-800">Gender</th>
                <th className="px-6 py-4 border-b border-midnight-800">Group</th>
                <th className="px-6 py-4 border-b border-midnight-800">Address</th>
                <th className="px-6 py-4 border-b border-midnight-800">Contact</th>
                <th className="px-6 py-4 border-b border-midnight-800 text-center">Manage Records</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-midnight-800 text-slate-300">
              {members.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-12 text-center text-slate-500 font-semibold italic">
                    No members registered in database records yet.
                  </td>
                </tr>
              ) : (
                members.map((member) => (
                  <tr key={member.id} className="hover:bg-midnight-800/40 transition">
                    <td className="px-6 py-4 font-bold text-white">{member.fullName}</td>
                    <td className="px-6 py-4 font-medium text-slate-300">{member.position || 'Member'}</td>
                    <td className="px-6 py-4">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        member.gender === 'Male' ? 'bg-blue-950 text-blue-400 border border-blue-800/30' : 'bg-pink-950 text-pink-400 border border-pink-800/30'
                      }`}>
                        {member.gender}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-xs font-semibold uppercase">{member.group}</td>
                    <td className="px-6 py-4 truncate max-w-[180px] text-slate-400 text-xs" title={member.address || '-'}>{member.address || '-'}</td>
                    <td className="px-6 py-4 text-xs font-mono">{member.phone || member.email || '-'}</td>
                    <td className="px-6 py-4 text-center">
                      <div className="flex items-center justify-center gap-2">
                        {permissions.canWriteMembers && (
                          <button
                            onClick={() => handleEditClick(member)}
                            className="p-1 px-2.5 rounded bg-midnight-950 hover:bg-blue-600/10 text-blue-400 hover:text-blue-300 border border-midnight-800 hover:border-blue-500/20 text-xs flex items-center gap-1 transition"
                            title="Edit Info"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                        )}
                        <button
                          onClick={() => handleShareClick(member)}
                          className="p-1 px-2.5 rounded bg-midnight-950 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-midnight-800 text-xs flex items-center gap-1 transition"
                          title="Share / Copy"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>Share</span>
                        </button>
                        {permissions.canWriteMembers && (
                          <button
                            onClick={() => handleDeleteClick(member)}
                            className="p-1 px-2.5 rounded bg-midnight-950 hover:bg-rose-650/10 text-rose-500 hover:text-rose-400 border border-midnight-800 hover:border-rose-500/25 text-xs flex items-center gap-1 transition"
                            title="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Member Contribution Analysis Subsection */}
      <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow mt-6 md:mt-8">
        <div className="px-4 md:px-6 py-4 md:py-5 border-b border-midnight-800 flex flex-col md:flex-row justify-between items-start md:items-center bg-midnight-950/20 gap-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base md:text-lg font-bold text-white">Member Contribution Analysis</h3>
              {!permissions.canWriteMemberAnalysis ? (
                <span className="text-[10px] bg-slate-800 border border-slate-700 text-slate-400 px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1">
                  <Lock className="w-2.5 h-2.5" /> Read-Only
                </span>
              ) : !permissions.canWriteMembers ? (
                <span className="text-[10px] bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 px-2 py-0.5 rounded-full font-bold">
                  Finance Secretary • Full Access
                </span>
              ) : null}
            </div>
            <p className="text-[10px] md:text-xs text-slate-400 mt-1">
              Adult members &amp; selected Youth contributors ({eligibleAnalysisMembers.length} active · Sunday School excluded).
            </p>
            {passedEventsCount > 0 && (
              <Link
                to="/accounting"
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-gold-400 hover:text-gold-300 mt-1.5 transition-colors"
              >
                <History className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {passedEventsCount} passed event{passedEventsCount === 1 ? '' : 's'} removed from matrix — view history in Accounts → Transaction History
                </span>
              </Link>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
            {permissions.canWriteMemberAnalysis && (
              <button
                type="button"
                onClick={() => {
                  setYouthSearch("");
                  setShowYouthSelectorModal(true);
                }}
                className="flex-1 md:flex-none justify-center inline-flex items-center gap-1.5 bg-midnight-950 hover:bg-slate-800 border border-gold-500/35 hover:border-gold-400 text-gold-300 px-3 py-2 md:py-1.5 rounded-md text-xs font-semibold transition shadow-sm whitespace-nowrap cursor-pointer"
                title="Select Youth members authorized to contribute"
              >
                <Users className="w-3.5 h-3.5 text-gold-400 shrink-0" />
                <span>Youth Contributors ({approvedYouthCount})</span>
              </button>
            )}
            {permissions.canWriteMemberAnalysis && permissions.canWriteAccounting && eligibleAnalysisMembersAll.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setContribForm(prev => ({
                    ...prev,
                    memberId: eligibleAnalysisMembersAll.some(m => String(m.id) === prev.memberId)
                      ? prev.memberId
                      : String(eligibleAnalysisMembersAll[0]?.id || ""),
                    eventId: activeEvents[0]?.id ? String(activeEvents[0].id) : ""
                  }));
                  setShowContributionModal(true);
                }}
                className="flex-1 md:flex-none justify-center inline-flex items-center gap-1.5 bg-gold-500 hover:bg-gold-600 text-midnight-950 px-3 py-2 md:py-1.5 rounded-md text-xs font-bold transition shadow-sm whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span>Record Contribution</span>
              </button>
            )}
            <button 
              disabled={eligibleAnalysisMembers.length === 0}
              onClick={generateAnalysisPDF}
              className="flex-1 md:flex-none justify-center inline-flex items-center gap-1.5 bg-midnight-950 hover:bg-slate-800 border border-midnight-800 hover:border-midnight-700 text-slate-300 px-3 py-2 md:py-1.5 rounded-md text-xs font-semibold transition disabled:opacity-50 shadow-sm whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span>Download PDF</span>
            </button>
            <button 
              disabled={eligibleAnalysisMembers.length === 0}
              onClick={generateAnalysisCSV}
              className="flex-1 md:flex-none justify-center inline-flex items-center gap-1.5 bg-midnight-950 hover:bg-slate-800 border border-midnight-800 hover:border-midnight-700 text-slate-300 px-3 py-2 md:py-1.5 rounded-md text-xs font-semibold transition disabled:opacity-50 shadow-sm whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Download CSV</span>
            </button>
          </div>
        </div>

        {/* Inline Target Editor Bar when active */}
        {editingTargetCol && permissions.canWriteEvents && permissions.canWriteMemberAnalysis && (
          <form onSubmit={handleSaveEventTarget} className="px-4 md:px-6 py-3 bg-gold-500/10 border-b border-gold-500/25 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs font-bold text-gold-300">
              Update Contribution Target for <span className="text-white">{editingTargetCol.name}</span>:
            </span>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min="0"
                step="0.01"
                required
                value={editingTargetCol.target}
                onChange={(e) => setEditingTargetCol({ ...editingTargetCol, target: e.target.value })}
                className="w-32 bg-midnight-950 border border-midnight-700 rounded px-2.5 py-1 text-xs text-white focus:outline-none focus:ring-1 focus:ring-gold-500"
              />
              <button type="submit" className="bg-gold-500 hover:bg-gold-600 text-midnight-950 px-3 py-1 rounded text-xs font-bold cursor-pointer">
                Save Target
              </button>
              <button type="button" onClick={() => setEditingTargetCol(null)} className="text-xs text-slate-400 hover:text-white px-2 py-1 cursor-pointer">
                Cancel
              </button>
            </div>
          </form>
        )}

        <div className="overflow-x-auto custom-scrollbar">
          {analysisColumns.length === 0 ? (
            <div className="px-4 md:px-6 py-8 md:py-10 text-center text-slate-500 text-xs md:text-sm font-semibold space-y-2">
              <p>No active events or general contribution categories to analyze right now.</p>
              {passedEventsCount > 0 && (
                <Link
                  to="/accounting"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-gold-400 hover:text-gold-300 transition-colors"
                >
                  <History className="w-3.5 h-3.5" />
                  View passed event contribution history in Accounts → Transaction History
                </Link>
              )}
            </div>
          ) : eligibleAnalysisMembers.length === 0 ? (
            <div className="px-4 md:px-6 py-8 md:py-10 text-center text-slate-500 text-xs md:text-sm font-semibold">
              No Adult members or approved Youth contributors match the current list.
            </div>
          ) : (
            <table className="w-full text-left text-[10px] md:text-sm whitespace-nowrap min-w-max">
              <thead className="bg-midnight-950 text-slate-400 font-semibold font-mono text-[9px] md:text-[10px] uppercase tracking-wider">
                <tr>
                  <th className="px-3 py-2 md:px-6 md:py-4 border-b border-midnight-800 sticky left-0 bg-midnight-950 z-20">Member Name</th>
                  {analysisColumns.map(col => (
                    <th key={col.key} className="px-3 py-2 md:px-6 md:py-4 border-b border-midnight-800 text-center min-w-[100px] md:min-w-[130px]">
                      <span className="block text-slate-200 font-bold max-w-[100px] md:max-w-[150px] truncate mx-auto" title={col.name}>{col.name}</span>
                      {col.eventId != null ? (
                        permissions.canWriteEvents && permissions.canWriteMemberAnalysis ? (
                          <button
                            type="button"
                            onClick={() => setEditingTargetCol({
                              eventId: col.eventId!,
                              name: col.name,
                              target: String(col.target || 0)
                            })}
                            className="inline-flex items-center gap-1 text-[8px] md:text-[9px] text-gold-400 hover:text-gold-300 normal-case font-bold mt-0.5 underline decoration-dotted cursor-pointer"
                            title="Click to edit event contribution target"
                          >
                            {col.target ? `Target: $${col.target.toLocaleString()}` : 'Set Target'}
                          </button>
                        ) : col.target ? (
                          <span className="block text-[8px] md:text-[9px] text-gold-500/80 normal-case font-bold mt-0.5">Target: ${col.target.toLocaleString()}</span>
                        ) : (
                          <span className="block text-[8px] md:text-[9px] text-slate-600 normal-case font-normal mt-0.5">Event Fund</span>
                        )
                      ) : (
                        <span className="block text-[8px] md:text-[9px] text-slate-600 normal-case font-normal mt-0.5">Custom Fund</span>
                      )}
                    </th>
                  ))}
                  <th className="px-3 py-2 md:px-6 md:py-4 border-b border-midnight-800 text-right text-gold-400 sticky right-0 bg-midnight-950 z-20 shadow-[-4px_0_10px_rgba(0,0,0,0.1)]">Total Given</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-midnight-800 text-slate-300">
                {eligibleAnalysisMembers.map(member => {
                  let totalMemberDonations = 0;
                  return (
                    <tr key={member.id} className="hover:bg-midnight-850 transition">
                      <td className="px-3 py-2 md:px-6 md:py-4 font-bold text-slate-200 sticky left-0 bg-midnight-900 border-r border-midnight-800/40 z-10 whitespace-nowrap max-w-[140px] md:max-w-none overflow-hidden truncate shadow-[4px_0_10px_rgba(0,0,0,0.1)]">
                        <span className="block truncate">{member.fullName}</span>
                        <span className="block text-[8px] md:text-[10px] text-slate-500 font-normal truncate">
                          {member.group === 'Youth'
                            ? `${member.position || 'Member'} · Youth Contributor`
                            : `${member.position || 'Member'} · Adult`}
                        </span>
                      </td>
                      {analysisColumns.map(col => {
                        const { amount: totalContributionForEvent, includesFamily } = getMemberColContribution(member.id, col);
                        totalMemberDonations += totalContributionForEvent;

                        return (
                          <td key={col.key} className="px-3 py-2 md:px-6 md:py-4 text-center tabular-nums">
                            {totalContributionForEvent > 0 ? (
                              <div className="inline-flex flex-col items-center">
                                <span className="inline-flex items-center px-1.5 md:px-2.5 py-0.5 rounded-full text-[9px] md:text-xs font-bold bg-emerald-950/70 text-emerald-400 border border-emerald-500/20 shadow-sm">
                                  ${totalContributionForEvent.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                                </span>
                                {includesFamily && (
                                  <span className="text-[8px] text-gold-400 font-semibold mt-0.5">incl. Per Family</span>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-600 font-mono text-[9px] md:text-xs">—</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2 md:px-6 md:py-4 text-right font-black text-gold-400 tabular-nums sticky right-0 bg-midnight-900 border-l border-midnight-800/40 z-10 shadow-[-4px_0_10px_rgba(0,0,0,0.1)]">
                        ${totalMemberDonations.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-midnight-950/80 border-t-2 border-midnight-800">
                <tr>
                  <td className="px-3 py-2 md:px-6 md:py-4 font-black uppercase text-gold-500 tracking-wider sticky left-0 bg-midnight-950 border-r border-midnight-800/40 z-10 text-[9px] md:text-xs shadow-[4px_0_10px_rgba(0,0,0,0.1)]">
                    Total per Event
                  </td>
                  {analysisColumns.map(col => {
                    const eligibleIds = new Set(eligibleAnalysisMembers.map(m => m.id).filter((id): id is number => typeof id === 'number'));
                    const seenTxKeys = new Set<string | number>();
                    let colTotal = 0;
                    for (const t of transactions) {
                      if (!doesTransactionMatchCol(t, col)) continue;
                      const txKey = t.id ?? t.syncId ?? `${t.date}-${t.amount}-${t.category}`;
                      if (seenTxKeys.has(txKey)) continue;
                      const matchesDirect = t.memberId != null && eligibleIds.has(t.memberId);
                      const matchesFamily = Array.isArray(t.familyMemberIds) && t.familyMemberIds.some(fid => eligibleIds.has(fid));
                      if (matchesDirect || matchesFamily) {
                        seenTxKeys.add(txKey);
                        colTotal += Number(t.amount) || 0;
                      }
                    }

                    return (
                      <td key={col.key} className="px-3 py-2 md:px-6 md:py-4 text-center tabular-nums">
                        {colTotal > 0 ? (
                          <span className="font-bold text-emerald-400 whitespace-nowrap text-[10px] md:text-sm">
                            ${colTotal.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                          </span>
                        ) : (
                          <span className="font-bold text-slate-500 text-[9px] md:text-xs">$0.00</span>
                        )}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2 md:px-6 md:py-4 text-center text-slate-500 sticky right-0 bg-midnight-950 border-l border-midnight-800/40 z-10 shadow-[-4px_0_10px_rgba(0,0,0,0.1)]">—</td>
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      </div>

      {/* Record Contribution Modal inside Member Contribution Analysis */}
      {showContributionModal && permissions.canWriteMemberAnalysis && permissions.canWriteAccounting && (
        <div className="fixed inset-0 z-[320] bg-midnight-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-midnight-900 border border-midnight-700 rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-midnight-800 bg-midnight-950/80 flex items-center justify-between">
              <h4 className="text-sm font-bold text-white">Record Member Contribution</h4>
              <button
                type="button"
                onClick={() => setShowContributionModal(false)}
                className="text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                Close
              </button>
            </div>
            <form onSubmit={handleSaveAnalysisContribution} className="p-5 space-y-3.5">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Contributor (Adults &amp; Approved Youth) *</label>
                <select
                  required
                  value={contribForm.memberId}
                  onChange={(e) => setContribForm({ ...contribForm, memberId: e.target.value })}
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                >
                  <option value="">-- Select Eligible Member --</option>
                  {eligibleAnalysisMembersAll.map(m => (
                    <option key={m.id} value={String(m.id)}>
                      {m.fullName} ({m.group} · {m.position || 'Member'})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Event / Fund *</label>
                <select
                  value={contribForm.eventId}
                  onChange={(e) => setContribForm({ ...contribForm, eventId: e.target.value })}
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                >
                  <option value="">General Fund / Custom Category</option>
                  {activeEvents.map(ev => (
                    <option key={ev.id} value={String(ev.id)}>{ev.name} ({ev.date})</option>
                  ))}
                </select>
              </div>
              {!contribForm.eventId && (
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Category *</label>
                  <input
                    required
                    type="text"
                    value={contribForm.customCategory}
                    onChange={(e) => setContribForm({ ...contribForm, customCategory: e.target.value })}
                    placeholder="e.g. Tithes, Charity Contributions"
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Amount ($) *</label>
                  <input
                    required
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={contribForm.amount}
                    onChange={(e) => setContribForm({ ...contribForm, amount: e.target.value })}
                    placeholder="0.00"
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Date *</label>
                  <input
                    required
                    type="date"
                    value={contribForm.date}
                    onChange={(e) => setContribForm({ ...contribForm, date: e.target.value })}
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Notes</label>
                <input
                  type="text"
                  value={contribForm.notes}
                  onChange={(e) => setContribForm({ ...contribForm, notes: e.target.value })}
                  placeholder="Optional reference or receipt note"
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-midnight-800">
                <button
                  type="button"
                  onClick={() => setShowContributionModal(false)}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-400 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-gold-500 hover:bg-gold-600 text-midnight-950 rounded-lg text-xs font-bold cursor-pointer"
                >
                  Save Contribution
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Select Youth Contributors Modal (Admin, Secretary & Finance Secretary) */}
      {showYouthSelectorModal && permissions.canWriteMemberAnalysis && (
        <div className="fixed inset-0 z-[320] bg-midnight-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-midnight-900 border border-midnight-700 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-midnight-800 bg-midnight-950/80 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-bold text-white">Authorize Youth Contributors</h4>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Adults are included automatically; Sunday School is excluded. Select Youth members allowed in Contribution Analysis.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowYouthSelectorModal(false)}
                className="text-xs font-semibold text-slate-400 hover:text-white px-2 py-1 cursor-pointer"
              >
                Done
              </button>
            </div>
            <div className="p-4 border-b border-midnight-800 bg-midnight-950/30">
              <div className="flex items-center gap-2 bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2">
                <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <input
                  type="text"
                  value={youthSearch}
                  onChange={(e) => setYouthSearch(e.target.value)}
                  placeholder="Search Youth members..."
                  className="bg-transparent border-none outline-none text-xs text-slate-100 w-full placeholder:text-slate-500"
                />
              </div>
            </div>
            <div className="overflow-y-auto p-4 space-y-2 flex-1">
              {youthMembers.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-8">
                  No members currently assigned to the Youth group.
                </p>
              ) : (
                youthMembers
                  .filter(ym => !youthSearch.trim() || ym.fullName.toLowerCase().includes(youthSearch.toLowerCase()))
                  .map(ym => {
                    const isChecked = Boolean(ym.contributionEligible);
                    return (
                      <label
                        key={ym.id}
                        className={`flex items-center justify-between gap-3 p-3 rounded-xl border transition cursor-pointer ${
                          isChecked
                            ? 'bg-emerald-950/35 border-emerald-500/40 text-white'
                            : 'bg-midnight-950/60 border-midnight-800 text-slate-300 hover:border-midnight-700'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => void handleToggleYouthEligibility(ym)}
                            className="w-4 h-4 accent-gold-500 rounded cursor-pointer shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-bold truncate">{ym.fullName}</p>
                            <p className="text-[10px] text-slate-400 truncate">
                              {ym.position || 'Member'} · Youth
                            </p>
                          </div>
                        </div>
                        <span className={`text-[10px] font-bold whitespace-nowrap ${isChecked ? 'text-emerald-400' : 'text-slate-500'}`}>
                          {isChecked ? 'Included' : 'Excluded'}
                        </span>
                      </label>
                    );
                  })
              )}
            </div>
            <div className="px-5 py-3 border-t border-midnight-800 bg-midnight-950/60 flex items-center justify-between">
              <span className="text-[11px] text-slate-400">
                {approvedYouthCount} of {youthMembers.length} Youth selected
              </span>
              <button
                type="button"
                onClick={() => setShowYouthSelectorModal(false)}
                className="px-4 py-1.5 bg-gold-500 hover:bg-gold-600 text-midnight-950 rounded-lg text-xs font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
