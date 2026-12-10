import React, { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/db";
import { Users, Wallet, Calendar as CalendarIcon, TrendingUp, Plus, UserPlus, FileText, Sparkles, BookOpen, CalendarPlus, ChevronLeft, ChevronRight } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Link } from "react-router-dom";
import { useAuth } from "@/lib/auth";

export function Dashboard() {
  const { permissions, tenant, isLocalSandbox, syncState } = useAuth();
  const [fabOpen, setFabOpen] = useState(false);
  const members = useLiveQuery(() => db.members.toArray()) || [];
  const events = useLiveQuery(() => db.events.toArray()) || [];
  const transactions = useLiveQuery(() => db.transactions.toArray()) || [];

  const totalMembers = members.length;
  const totalMales = members.filter(m => m.gender === 'Male').length;
  const totalFemales = members.filter(m => m.gender === 'Female').length;
  const totalYouth = members.filter(m => m.group === 'Youth').length;
  const totalSundaySchool = members.filter(m => m.group === 'Sunday School').length;

  const activeEventsCount = events.length; 

  const [activeEventSlide, setActiveEventSlide] = React.useState(0);

  // Verse of the Day Pre-sets (guaranteed 100% offline loaded from local storage / memory)
  const versesList = React.useMemo(() => [
    { book: "John", chapter: 1, verse: 1, text: "In the beginning was the Word, and the Word was with God, and the Word was God.", ref: "John 1:1" },
    { book: "John", chapter: 1, verse: 4, text: "In him was life; and the life was the light of men.", ref: "John 1:4" },
    { book: "John", chapter: 1, verse: 5, text: "And the light shineth in darkness; and the darkness comprehended it not.", ref: "John 1:5" },
    { book: "John", chapter: 1, verse: 12, text: "But as many as received him, to them gave he power to become the sons of God, even to them that believe on his name.", ref: "John 1:12" },
    { book: "Genesis", chapter: 1, verse: 1, text: "In the beginning God created the heaven and the earth.", ref: "Genesis 1:1" },
    { book: "Genesis", chapter: 1, verse: 3, text: "And God said, Let there be light: and there was light.", ref: "Genesis 1:3" },
    { book: "Genesis", chapter: 1, verse: 4, text: "And God saw the light, that it was good: and God divided the light from the darkness.", ref: "Genesis 1:4" },
    { book: "Genesis", chapter: 1, verse: 12, text: "And the earth brought forth grass, and herb yielding seed after his kind, and the tree yielding fruit, whose seed was in itself...", ref: "Genesis 1:12" },
    { book: "Psalms", chapter: 23, verse: 1, text: "The Lord is my shepherd; I shall not want. He maketh me to lie down in green pastures.", ref: "Psalms 23:1" },
    { book: "Romans", chapter: 12, verse: 2, text: "And be not conformed to this world: but be ye transformed by the renewing of your mind.", ref: "Romans 12:2" },
    { book: "John", chapter: 1, verse: 9, text: "That was the true Light, which lighteth every man that cometh into the world.", ref: "John 1:9" },
    { book: "John", chapter: 1, verse: 3, text: "All things were made by him; and without him was not any thing made that was made.", ref: "John 1:3" }
  ], []);

  // Zero HTTP handshake startup - reads strictly from local memory and localStorage
  const [activeVerse, setActiveVerse] = React.useState(() => {
    try {
      const saved = localStorage.getItem("church_master_daily_verse");
      if (saved) return JSON.parse(saved);
    } catch {
      // safe fallback
    }
    const today = new Date();
    const dayStr = today.getDate();
    return versesList[dayStr % versesList.length];
  });

  const [isFetchingOnlineVerse, setIsFetchingOnlineVerse] = React.useState(false);
  const [onlineVerseStatus, setOnlineVerseStatus] = React.useState<string>("");

  const handleFetchOnlineVerse = async () => {
    if (!navigator.onLine) {
      setOnlineVerseStatus("Offline: Internet connection required for online verse API");
      setTimeout(() => setOnlineVerseStatus(""), 4000);
      return;
    }

    setIsFetchingOnlineVerse(true);
    setOnlineVerseStatus("Requesting online verse...");
    try {
      const res = await fetch("https://labs.bible.org/api/?passage=votd&type=json");
      if (!res.ok) throw new Error("Server responded with error");
      const data = await res.json();
      if (data && data[0]) {
        const item = data[0];
        const newVerse = {
          book: item.bookname,
          chapter: Number(item.chapter) || 1,
          verse: Number(item.verse) || 1,
          text: item.text,
          ref: `${item.bookname} ${item.chapter}:${item.verse}`
        };
        setActiveVerse(newVerse);
        localStorage.setItem("church_master_daily_verse", JSON.stringify(newVerse));
        setOnlineVerseStatus("Online verse updated & saved locally!");
        setTimeout(() => setOnlineVerseStatus(""), 3500);
      }
    } catch (err: any) {
      setOnlineVerseStatus("Remote fetch failed. Continuing with local scriptures.");
      setTimeout(() => setOnlineVerseStatus(""), 3500);
    } finally {
      setIsFetchingOnlineVerse(false);
    }
  };

  const displayVerse = activeVerse;

  const totalIncome = transactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
  const totalExpense = transactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);
  const treasuryBalance = totalIncome - totalExpense;

  // Birthdays Logic
  const upcomingBirthdays = React.useMemo(() => {
    const now = new Date();
    const currentWeekEnd = new Date(now);
    currentWeekEnd.setDate(now.getDate() + 7);
    
    return members.filter(m => {
      if (!m.dob) return false;
      const dobArr = m.dob.split('-');
      if (dobArr.length !== 3) return false;
      const thisYearDob = new Date(now.getFullYear(), parseInt(dobArr[1]) - 1, parseInt(dobArr[2]));
      
      // If birthday has passed this year, check next year
      if (thisYearDob < new Date(now.getTime() - 24*60*60*1000)) {
        thisYearDob.setFullYear(now.getFullYear() + 1);
      }
      return thisYearDob >= new Date(now.getTime() - 24*60*60*1000) && thisYearDob <= currentWeekEnd;
    });
  }, [members]);

  // Parse YYYY-MM-DD strictly in local time to avoid UTC offset drift
  const parseLocalDay = (dateStr?: string) => {
    if (!dateStr) return null;
    const parts = dateStr.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return null;
    return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
  };

  // Upcoming events
  const upcomingEventsList = React.useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return events.filter(e => {
      const start = parseLocalDay(e.date);
      if (!start) return false;
      const end = parseLocalDay(e.endDate) || start;
      return today <= end; // Keep oncoming and happening
    }).sort((a, b) => {
      const da = parseLocalDay(a.date)?.getTime() || 0;
      const dbTime = parseLocalDay(b.date)?.getTime() || 0;
      return da - dbTime;
    });
  }, [events]);

  const safeEventSlide = upcomingEventsList.length > 0 ? activeEventSlide % upcomingEventsList.length : 0;

  React.useEffect(() => {
    if (upcomingEventsList.length <= 1) return;
    const timer = setInterval(() => {
      setActiveEventSlide(prev => (prev + 1) % upcomingEventsList.length);
    }, 8000);
    return () => clearInterval(timer);
  }, [upcomingEventsList.length]);

  // Chart Data preparation
  const passedEventsNames = React.useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return events.filter(e => {
      const start = parseLocalDay(e.date);
      if (!start) return true;
      const end = parseLocalDay(e.endDate) || start;
      return today > end; // passed
    }).map(e => `${e.name} Contribution`);
  }, [events]);

  const incomeCategoriesData = transactions
    .filter(t => t.type === 'income' && !passedEventsNames.includes(t.category))
    .reduce((acc, curr) => {
      acc[curr.category] = (acc[curr.category] || 0) + curr.amount;
      return acc;
    }, {} as Record<string, number>);

  const chartData = Object.keys(incomeCategoriesData).map(key => ({
    name: key.replace(' Contribution', ''), // Shorten names for chart
    amount: incomeCategoriesData[key]
  })).sort((a,b) => b.amount - a.amount).slice(0, 5); // Top 5

  return (
    <div className="space-y-4 md:space-y-6 relative">
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 md:gap-6">
        {/* Top Stats */}
        <div className="col-span-1 md:col-span-12 grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-6">
          <div className="bg-midnight-900 border border-midnight-800 hover:border-midnight-700 p-4 md:p-5 rounded-xl transition-colors relative overflow-hidden">
             <div className="absolute -right-3 -bottom-3 opacity-[0.07] pointer-events-none">
                <Users className="w-14 h-14 md:w-24 md:h-24 text-blue-400" />
             </div>
             <p className="text-[10px] md:text-xs text-slate-400 uppercase tracking-wider font-semibold mb-1.5 truncate">Total Congregation</p>
             <h3 className="text-2xl md:text-3xl font-extrabold text-white leading-none tabular-nums">{totalMembers}</h3>
             <div className="mt-3 md:mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] md:text-xs font-semibold tabular-nums">
                <span className="text-blue-400">{totalMales} <span className="hidden sm:inline">Male</span><span className="sm:hidden">M</span></span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="text-pink-400">{totalFemales} <span className="hidden sm:inline">Female</span><span className="sm:hidden">F</span></span>
             </div>
          </div>

          <div className="bg-midnight-900 border border-midnight-800 hover:border-midnight-700 p-4 md:p-5 rounded-xl transition-colors relative overflow-hidden">
             <p className="text-[10px] md:text-xs text-slate-400 uppercase tracking-wider font-semibold mb-1.5 truncate">Treasury</p>
             <h3 className="text-2xl md:text-3xl font-extrabold text-gold-400 leading-none truncate tabular-nums">${treasuryBalance.toLocaleString(undefined, {minimumFractionDigits: 2})}</h3>
             <p className="text-[10px] md:text-xs text-emerald-400 mt-3 md:mt-4 font-semibold flex items-center truncate tabular-nums"><TrendingUp className="w-3 h-3 mr-1 shrink-0"/> ${totalIncome.toLocaleString()} Inflow</p>
          </div>

          <div className="bg-midnight-900 border border-midnight-800 hover:border-midnight-700 p-4 md:p-5 rounded-xl transition-colors relative overflow-hidden">
             <p className="text-[10px] md:text-xs text-slate-400 uppercase tracking-wider font-semibold mb-1.5 truncate">Active Events</p>
             <h3 className="text-2xl md:text-3xl font-extrabold text-white leading-none tabular-nums">{(activeEventsCount).toString().padStart(2, '0')}</h3>
             <p className="text-[10px] md:text-xs text-slate-400 mt-3 md:mt-4 font-medium truncate">Scheduled Gatherings</p>
          </div>

          <div className="bg-midnight-900 border border-midnight-800 hover:border-midnight-700 p-4 md:p-5 rounded-xl transition-colors relative overflow-hidden">
             <p className="text-[10px] md:text-xs text-slate-400 uppercase tracking-wider font-semibold mb-1.5 truncate">Total Outflow</p>
             <h3 className="text-2xl md:text-3xl font-extrabold text-blue-400 leading-none truncate tabular-nums">${totalExpense.toLocaleString()}</h3>
             <p className="text-[10px] md:text-xs text-slate-400 mt-3 md:mt-4 font-medium truncate">Recorded Expenses</p>
          </div>
        </div>

        {/* Upcoming Events Carousel */}
        {upcomingEventsList.length > 0 && (
          <div className="col-span-1 md:col-span-12 relative overflow-hidden bg-gradient-to-br from-gold-400 via-gold-500 to-gold-600 rounded-xl border border-gold-400/50 shadow-lg">
            <div 
              className="flex transition-transform duration-500 ease-out" 
              style={{ transform: `translateX(-${safeEventSlide * 100}%)` }}
            >
              {upcomingEventsList.map(e => {
                const startDay = parseLocalDay(e.date);
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                const isTodayOrActive = startDay ? today >= startDay : false;
                return (
                  <Link 
                    key={e.id} 
                    to={`/events?eventId=${e.id}`} 
                    className="min-w-full flex-shrink-0 p-5 md:p-6 flex items-center justify-between hover:brightness-105 transition duration-150 cursor-pointer"
                  >
                    <div className="flex-1 min-w-0 sm:pl-6">
                      <p className="text-[10px] md:text-xs font-extrabold text-midnight-950/80 uppercase tracking-wider mb-1 flex items-center gap-1.5">
                         <CalendarIcon className="w-3.5 h-3.5 md:w-4 md:h-4 text-midnight-950" />
                         {isTodayOrActive ? 'Happening Today / Active Event' : 'Upcoming Event'}
                      </p>
                      <h3 className="text-xl md:text-2xl font-extrabold text-midnight-950 truncate leading-tight">{e.name}</h3>
                      <p className="text-midnight-950/80 text-xs font-semibold mt-1 max-w-sm xl:max-w-xl truncate tabular-nums">
                         {e.date}{e.endDate && e.endDate !== e.date ? ` — ${e.endDate}` : ''} {e.time ? `· ${e.time}` : ''} {e.venue ? `· ${e.venue}` : ''}
                      </p>
                    </div>
                    <div className="hidden md:flex ml-4 mr-6 bg-midnight-950 px-4 py-2.5 rounded-xl border border-gold-400/60 shadow-sm">
                       <div className="text-center">
                         <p className="text-[10px] font-bold uppercase text-gold-400 tracking-wider">Target</p>
                         <p className="text-lg font-extrabold text-white tabular-nums">${e.expectedContribution?.toLocaleString(undefined, { minimumFractionDigits: 2 }) || '0.00'}</p>
                       </div>
                    </div>
                  </Link>
                );
              })}
            </div>
            
            {/* Carousel Navigation & Pagination dots */}
            {upcomingEventsList.length > 1 && (
              <>
                <button
                  type="button"
                  aria-label="Previous event"
                  onClick={(ev) => {
                    ev.preventDefault();
                    setActiveEventSlide(prev => (prev - 1 + upcomingEventsList.length) % upcomingEventsList.length);
                  }}
                  className="hidden sm:flex absolute left-2 top-1/2 -translate-y-1/2 w-7 h-7 items-center justify-center rounded-full bg-midnight-950/25 hover:bg-midnight-950/50 text-midnight-950 hover:text-white transition"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Next event"
                  onClick={(ev) => {
                    ev.preventDefault();
                    setActiveEventSlide(prev => (prev + 1) % upcomingEventsList.length);
                  }}
                  className="hidden sm:flex absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 items-center justify-center rounded-full bg-midnight-950/25 hover:bg-midnight-950/50 text-midnight-950 hover:text-white transition"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <div className="absolute bottom-2 left-0 right-0 flex justify-center gap-1.5">
                  {upcomingEventsList.map((_, i) => (
                    <button 
                      key={i} 
                      onClick={() => setActiveEventSlide(i)}
                      className={`w-2 h-2 rounded-full transition-all ${i === safeEventSlide ? 'bg-midnight-950 scale-125' : 'bg-midnight-950/30'}`}
                    />
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* Main Section */}
        <div className="col-span-1 md:col-span-12 lg:col-span-8 bg-midnight-900 border border-midnight-800 rounded-xl flex flex-col">
          <div className="p-4 md:p-6 border-b border-midnight-800 flex justify-between items-center">
             <h3 className="text-white font-bold text-sm md:text-base">Top Income Categories</h3>
          </div>
          <div className="flex-1 p-4 md:p-6">
             {chartData.length > 0 ? (
               <div className="h-48 md:h-64 w-full">
                 <ResponsiveContainer width="100%" height="100%">
                   <BarChart data={chartData} margin={{ top: 20, right: 10, left: 0, bottom: 5 }}>
                     <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                     <XAxis dataKey="name" stroke="#64748b" fontSize={9} tickLine={false} axisLine={false} fontWeight="bold" />
                     <YAxis stroke="#64748b" fontSize={9} tickLine={false} axisLine={false} tickFormatter={(value) => `$${value}`} width={40} fontWeight="bold" />
                     <Tooltip 
                       cursor={{fill: '#020617'}}
                       contentStyle={{ backgroundColor: '#0A0F1D', borderColor: '#1e293b', color: '#f8fafc', borderRadius: '0.5rem', fontSize: '12px' }} 
                       itemStyle={{ color: '#fbbf24', fontWeight: 'bold' }}
                     />
                     <Bar dataKey="amount" fill="#3b82f6" radius={[4, 4, 0, 0]} maxBarSize={50} />
                   </BarChart>
                 </ResponsiveContainer>
               </div>
             ) : (
               <div className="h-48 md:h-64 flex items-center justify-center text-slate-500 text-xs md:text-sm font-bold">No contributions recorded yet</div>
             )}
          </div>
        </div>

        {/* Side Section */}
        <div className="col-span-1 md:col-span-12 lg:col-span-4 flex flex-col gap-4 md:gap-6">
          {/* Verse of the Day Card */}
          <div className="bg-gradient-to-br from-midnight-900 to-midnight-950 border border-midnight-800 hover:border-midnight-700 rounded-xl p-4 md:p-6 relative overflow-hidden group transition-colors">
            <div className="absolute top-0 right-0 p-3 opacity-10 group-hover:opacity-20 transition duration-300 pointer-events-none">
               <BookOpen className="w-20 h-20 text-gold-500/40 rotate-12" />
            </div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-gold-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">Verse of the Day</h3>
              </div>
              <button
                onClick={handleFetchOnlineVerse}
                disabled={isFetchingOnlineVerse}
                title="Fetch updated verse from online API (requires internet)"
                className="text-[10px] px-2.5 py-1 rounded-md bg-midnight-800 hover:bg-midnight-700 text-slate-300 hover:text-white border border-midnight-700 font-medium transition flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                {isFetchingOnlineVerse ? "Syncing..." : "Online Sync"}
              </button>
            </div>
            {onlineVerseStatus && (
              <div className="mb-2 px-2.5 py-1.5 text-[11px] rounded-md bg-midnight-950/90 border border-midnight-700 text-gold-400">
                {onlineVerseStatus}
              </div>
            )}
            <p className="text-slate-200 text-xs md:text-sm font-medium italic leading-relaxed text-left relative z-10">
              "{displayVerse.text}"
            </p>
            <div className="flex justify-between items-center mt-4 pt-3 border-t border-midnight-800 relative z-10">
              <span className="text-[11px] font-semibold text-slate-400 font-mono uppercase tracking-wider">
                {displayVerse.ref}
              </span>
              <Link 
                to={`/bible-study?book=${displayVerse.book}&chapter=${displayVerse.chapter}`}
                className="inline-flex items-center gap-1 bg-midnight-950 hover:bg-gold-500 hover:text-midnight-950 border border-midnight-700 text-slate-200 text-[11px] font-bold px-3 py-1.5 rounded-lg transition cursor-pointer"
              >
                Study Verse
              </Link>
            </div>
          </div>

          <div className="flex-1 bg-midnight-900 border border-midnight-800 hover:border-midnight-700 rounded-xl p-4 md:p-6 transition-colors">
             <div className="flex items-center justify-between mb-4">
               <h3 className="text-sm font-bold text-white">Member Distribution</h3>
             </div>
             <div className="space-y-4">
               <div className="space-y-1.5">
                 <div className="flex justify-between text-[10px] md:text-xs uppercase font-semibold text-slate-400">
                   <span>Adults</span>
                   <span className="text-white tabular-nums">{totalMembers - totalYouth - totalSundaySchool}</span>
                 </div>
                 <div className="h-1.5 w-full bg-midnight-950 rounded-full overflow-hidden">
                    <div className="h-full bg-blue-600 rounded-full transition-all duration-300" style={{width: `${totalMembers > 0 ? ((totalMembers - totalYouth - totalSundaySchool)/totalMembers)*100 : 0}%`}}></div>
                 </div>
               </div>
               <div className="space-y-1.5">
                 <div className="flex justify-between text-[10px] md:text-xs uppercase font-semibold text-slate-400">
                   <span>Youth</span>
                   <span className="text-white tabular-nums">{totalYouth}</span>
                 </div>
                 <div className="h-1.5 w-full bg-midnight-950 rounded-full overflow-hidden">
                    <div className="h-full bg-gold-500 rounded-full transition-all duration-300" style={{width: `${totalMembers > 0 ? (totalYouth/totalMembers)*100 : 0}%`}}></div>
                 </div>
               </div>
               <div className="space-y-1.5">
                 <div className="flex justify-between text-[10px] md:text-xs uppercase font-semibold text-slate-400">
                   <span>Sunday School</span>
                   <span className="text-white tabular-nums">{totalSundaySchool}</span>
                 </div>
                 <div className="h-1.5 w-full bg-midnight-950 rounded-full overflow-hidden">
                    <div className="h-full bg-emerald-500 rounded-full transition-all duration-300" style={{width: `${totalMembers > 0 ? (totalSundaySchool/totalMembers)*100 : 0}%`}}></div>
                 </div>
               </div>
             </div>
             <div className="mt-6 pt-4 border-t border-midnight-800">
               <p className="text-xs font-semibold text-gold-400 mb-1 flex items-center gap-2">
                 <Users className="w-3.5 h-3.5" />
                 Congregation Summary
               </p>
               <p className="text-[11px] text-slate-400 leading-relaxed">
                 Demographics breakdown across <span className="text-white font-bold tabular-nums">{totalMembers}</span> total members.
               </p>
             </div>
          </div>

          {/* Upcoming Birthdays widget */}
          <div className="bg-midnight-900 border border-midnight-800 hover:border-midnight-700 rounded-xl p-4 md:p-6 transition-colors relative overflow-hidden">
             <div className="flex items-center justify-between mb-3">
               <h3 className="text-sm font-bold text-white">Upcoming Birthdays</h3>
               {upcomingBirthdays.length > 0 && (
                 <span className="text-xs font-bold text-rose-400 tabular-nums">{upcomingBirthdays.length}</span>
               )}
             </div>
             <div className="divide-y divide-midnight-800/80 max-h-48 overflow-y-auto pr-1 custom-scrollbar">
               {upcomingBirthdays.length > 0 ? (
                 upcomingBirthdays.map(m => (
                   <div key={m.id} className="py-2.5 flex justify-between items-center gap-2">
                     <p className="text-xs font-semibold text-white truncate">{m.fullName}</p>
                     <p className="text-[11px] text-slate-400 shrink-0 tabular-nums">{m.group} · {m.dob}</p>
                   </div>
                 ))
               ) : (
                 <div className="text-center py-5 text-xs text-slate-500 font-medium border border-dashed border-midnight-800 rounded-lg">No birthdays this week</div>
               )}
             </div>
          </div>

          <div className="h-32 md:h-44 bg-gradient-to-br from-midnight-900 to-midnight-950 border border-midnight-800 rounded-xl p-4 md:p-6 relative overflow-hidden">
             <div className="relative z-10">
               <h3 className="text-white font-bold text-sm md:text-base">
                 {isLocalSandbox ? "Local Offline Core" : "Cloudflare D1 & Offline Core"}
               </h3>
               <p className="text-[11px] md:text-xs text-slate-400 mt-1.5 w-4/5 leading-relaxed">
                 {isLocalSandbox
                   ? "Running in local sandbox mode inside IndexedDB. Sign into a Church Workspace in Settings to sync across devices."
                   : `Isolated workspace ${tenant?.id || ""} stored locally in IndexedDB and synced with Cloudflare D1 (${syncState.status}).`}
               </p>
             </div>
             <Wallet className="absolute -right-4 -bottom-4 w-24 h-24 md:w-28 md:h-28 text-midnight-800 opacity-20 pointer-events-none" />
          </div>
        </div>
      </div>

      {(permissions.canWriteMembers || permissions.canWriteAccounting || permissions.canWriteEvents) && (
        <div className="fixed bottom-6 right-6 md:bottom-8 md:right-8 z-50 flex flex-col items-end gap-3">
          {fabOpen && (
            <div className="flex flex-col items-end gap-3 animate-in fade-in slide-in-from-bottom-5 duration-200">
              {permissions.canWriteMembers && (
                <Link
                  to="/members?add=true"
                  className="flex items-center gap-2 bg-midnight-800 hover:bg-midnight-700 text-white px-4 py-2 rounded-xl shadow-xl border border-midnight-700 transition cursor-pointer"
                  onClick={() => setFabOpen(false)}
                >
                  <span className="text-[10px] md:text-xs font-bold uppercase tracking-wider">Add Member</span>
                  <UserPlus className="w-4 h-4 text-blue-400" />
                </Link>
              )}
              {permissions.canWriteAccounting && (
                <Link
                  to="/accounting?add=true"
                  className="flex items-center gap-2 bg-midnight-800 hover:bg-midnight-700 text-white px-4 py-2 rounded-xl shadow-xl border border-midnight-700 transition cursor-pointer"
                  onClick={() => setFabOpen(false)}
                >
                  <span className="text-[10px] md:text-xs font-bold uppercase tracking-wider">Record Contribution/Transaction</span>
                  <FileText className="w-4 h-4 text-gold-400" />
                </Link>
              )}
              {permissions.canWriteEvents && (
                <Link
                  to="/events?add=true"
                  className="flex items-center gap-2 bg-midnight-800 hover:bg-midnight-700 text-white px-4 py-2 rounded-xl shadow-xl border border-midnight-700 transition cursor-pointer"
                  onClick={() => setFabOpen(false)}
                >
                  <span className="text-[10px] md:text-xs font-bold uppercase tracking-wider">Add Event</span>
                  <CalendarPlus className="w-4 h-4 text-emerald-400" />
                </Link>
              )}
            </div>
          )}
          <button
            onClick={() => setFabOpen(!fabOpen)}
            className={`bg-gold-500 hover:bg-gold-600 text-midnight-950 w-12 h-12 md:w-14 md:h-14 rounded-full flex items-center justify-center shadow-[0_0_20px_rgba(251,191,36,0.3)] transition-transform duration-300 ${fabOpen ? 'rotate-45' : ''}`}
          >
            <Plus className="w-6 h-6 md:w-7 md:h-7" />
          </button>
        </div>
      )}

    </div>
  );
}
