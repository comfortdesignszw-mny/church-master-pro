import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type BibleVersion } from '@/db';

export type BibleLanguageBucket = 'English' | 'Shona' | 'Ndebele';

export interface DailyBibleVerse {
  text: string;
  reference: string;
  book: string;
  chapter: number;
  verse: number;
  version: string;
  language: BibleLanguageBucket;
  dateKey: string;
  fromInstalledLibrary: boolean;
}

interface StoredDailyVerseRecord {
  dateKey: string;
  verse: DailyBibleVerse;
}

const DAILY_VERSE_STORAGE_PREFIX = 'cm_unified_daily_verse_';
const DAILY_VERSE_SYNC_EVENT = 'cm-unified-daily-verse-updated';

const FALLBACK_VERSES_BY_LANGUAGE: Record<
  BibleLanguageBucket,
  Array<Omit<DailyBibleVerse, 'dateKey' | 'fromInstalledLibrary'>>
> = {
  English: [
    { book: 'Genesis', chapter: 1, verse: 1, reference: 'Genesis 1:1', version: 'KJV', language: 'English', text: 'In the beginning God created the heaven and the earth.' },
    { book: 'Joshua', chapter: 1, verse: 9, reference: 'Joshua 1:9', version: 'KJV', language: 'English', text: 'Have not I commanded thee? Be strong and of a good courage; be not afraid, neither be thou dismayed: for the LORD thy God is with thee whithersoever thou goest.' },
    { book: 'Psalms', chapter: 23, verse: 1, reference: 'Psalms 23:1', version: 'KJV', language: 'English', text: 'The LORD is my shepherd; I shall not want.' },
    { book: 'Psalms', chapter: 46, verse: 1, reference: 'Psalms 46:1', version: 'KJV', language: 'English', text: 'God is our refuge and strength, a very present help in trouble.' },
    { book: 'Psalms', chapter: 119, verse: 105, reference: 'Psalms 119:105', version: 'KJV', language: 'English', text: 'Thy word is a lamp unto my feet, and a light unto my path.' },
    { book: 'Proverbs', chapter: 3, verse: 5, reference: 'Proverbs 3:5', version: 'KJV', language: 'English', text: 'Trust in the LORD with all thine heart; and lean not unto thine own understanding.' },
    { book: 'Isaiah', chapter: 40, verse: 31, reference: 'Isaiah 40:31', version: 'KJV', language: 'English', text: 'But they that wait upon the LORD shall renew their strength; they shall mount up with wings as eagles; they shall run, and not be weary; and they shall walk, and not faint.' },
    { book: 'Jeremiah', chapter: 29, verse: 11, reference: 'Jeremiah 29:11', version: 'KJV', language: 'English', text: 'For I know the thoughts that I think toward you, saith the LORD, thoughts of peace, and not of evil, to give you an expected end.' },
    { book: 'Matthew', chapter: 11, verse: 28, reference: 'Matthew 11:28', version: 'KJV', language: 'English', text: 'Come unto me, all ye that labour and are heavy laden, and I will give you rest.' },
    { book: 'John', chapter: 3, verse: 16, reference: 'John 3:16', version: 'KJV', language: 'English', text: 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.' },
    { book: 'Romans', chapter: 8, verse: 28, reference: 'Romans 8:28', version: 'KJV', language: 'English', text: 'And we know that all things work together for good to them that love God, to them who are the called according to his purpose.' },
    { book: 'Philippians', chapter: 4, verse: 13, reference: 'Philippians 4:13', version: 'KJV', language: 'English', text: 'I can do all things through Christ which strengtheneth me.' },
    { book: 'Hebrews', chapter: 11, verse: 1, reference: 'Hebrews 11:1', version: 'KJV', language: 'English', text: 'Now faith is the substance of things hoped for, the evidence of things not seen.' },
    { book: 'Revelation', chapter: 21, verse: 4, reference: 'Revelation 21:4', version: 'KJV', language: 'English', text: 'And God shall wipe away all tears from their eyes; and there shall be no more death, neither sorrow, nor crying, neither shall there be any more pain.' }
  ],
  Shona: [
    { book: 'Genesis', chapter: 1, verse: 1, reference: 'Genesisi 1:1', version: 'SHONA', language: 'Shona', text: 'Pakutanga Mwari wakasika denga nenyika.' },
    { book: 'Joshua', chapter: 1, verse: 9, reference: 'Joshua 1:9', version: 'SHONA', language: 'Shona', text: 'Handina kukurayira here? Simba, utsunge mwoyo; usatya kana kupera simba, nokuti Jehovha Mwari wako unewe kwose kwaunoenda.' },
    { book: 'Psalms', chapter: 23, verse: 1, reference: 'Mapisarema 23:1', version: 'SHONA', language: 'Shona', text: 'Jehovha ndiye mufudzi wangu; handingashayi.' },
    { book: 'Psalms', chapter: 46, verse: 1, reference: 'Mapisarema 46:1', version: 'SHONA', language: 'Shona', text: 'Mwari ndiye utiziro hwedu nesimba redu, mubatsiri uripo chose pakutambudzika.' },
    { book: 'Psalms', chapter: 119, verse: 105, reference: 'Mapisarema 119:105', version: 'SHONA', language: 'Shona', text: 'Shoko renyu imwenje kutsoka dzangu, nechiedza panzira yangu.' },
    { book: 'Proverbs', chapter: 3, verse: 5, reference: 'Zvirevo 3:5', version: 'SHONA', language: 'Shona', text: 'Vimba naJehovha nomwoyo wako wose; urege kusendama panjere dzako.' },
    { book: 'Isaiah', chapter: 40, verse: 31, reference: 'Isaya 40:31', version: 'SHONA', language: 'Shona', text: 'Asi vanomirira Jehovha vachavandudzirwa simba ravo; vachabhururuka namapapiro samakondo; vachamhanya vasinganeti, vachafamba vasingaziye.' },
    { book: 'Jeremiah', chapter: 29, verse: 11, reference: 'Jeremia 29:11', version: 'SHONA', language: 'Shona', text: 'Nokuti ndinoziva ndangariro dzandinofunga pamusoro penyu, ndizvo zvinotaura Jehovha, ndangariro dzorugare, dzisati dziri dzokuitirwa zvakaipa, kuti ndikupei ramangwana netariro.' },
    { book: 'Matthew', chapter: 11, verse: 28, reference: 'Mateo 11:28', version: 'SHONA', language: 'Shona', text: 'Uyai kwandiri imi mose makaneta makaremerwa, uye ini ndichakuzorodzai.' },
    { book: 'John', chapter: 3, verse: 16, reference: 'Johane 3:16', version: 'SHONA', language: 'Shona', text: 'Nokuti Mwari wakada nyika nokudaro, kuti wakapa Mwanakomana wake wakaberekwa mumwe woga, kuti ani naani unotenda kwaari arege kufa, asi ave noupenyu hwusingaperi.' },
    { book: 'Romans', chapter: 8, verse: 28, reference: 'VaRoma 8:28', version: 'SHONA', language: 'Shona', text: 'Tinoziva kuti zvose zvinobatsirana kuitira zvakanaka avo vanoda Mwari, avo vakadanwa maererano nechinangwa chake.' },
    { book: 'Philippians', chapter: 4, verse: 13, reference: 'VaFiripi 4:13', version: 'SHONA', language: 'Shona', text: 'Ndinokwanisa kuita zvose muna Kristu unondisimbisa.' },
    { book: 'Revelation', chapter: 21, verse: 4, reference: 'Zvakazarurwa 21:4', version: 'SHONA', language: 'Shona', text: 'Uye achapisika misodzi yose pameso avo; rufu haruchazovipo, kana kuchema, kana kuridza mhere, kana kurwadziwa hakuchazovipo.' }
  ],
  Ndebele: [
    { book: 'Genesis', chapter: 1, verse: 1, reference: 'UGenesisi 1:1', version: 'NDEBELE', language: 'Ndebele', text: 'Ekuqaleni uNkulunkulu wadala izulu lomhlaba.' },
    { book: 'Joshua', chapter: 1, verse: 9, reference: 'UJoshuwa 1:9', version: 'NDEBELE', language: 'Ndebele', text: 'Angikulayanga yini? Qina ube lesibindi; ungathuthumeli ungapheli amandla, ngoba uJehova uNkulunkulu wakho ulawe loba ngaphi lapho oya khona.' },
    { book: 'Psalms', chapter: 23, verse: 1, reference: 'AmaHubo 23:1', version: 'NDEBELE', language: 'Ndebele', text: 'UJehova ungumalusi wami; angiyikuswela lutho.' },
    { book: 'Psalms', chapter: 46, verse: 1, reference: 'AmaHubo 46:1', version: 'NDEBELE', language: 'Ndebele', text: 'UNkulunkulu uyisiphephelo sethu lamandla ethu, ulusizo olukhona kakhulu ekuhluphekeni.' },
    { book: 'Psalms', chapter: 119, verse: 105, reference: 'AmaHubo 119:105', version: 'NDEBELE', language: 'Ndebele', text: 'Ilizwi lakho liyisibane ezinyaweni zami, lokukhanya endleleni yami.' },
    { book: 'Proverbs', chapter: 3, verse: 5, reference: 'IzAga 3:5', version: 'NDEBELE', language: 'Ndebele', text: 'Themba kuJehova ngenhliziyo yakho yonke, ungayami kokwakho ukuzwisisa.' },
    { book: 'Isaiah', chapter: 40, verse: 31, reference: 'U-Isaya 40:31', version: 'NDEBELE', language: 'Ndebele', text: 'Kodwa abalindela uJehova bazavuselelwa amandla abo; bazaphapha ngamaphiko njengenkozi; bazagijima bangadinwa, bazahamba bangapheli amandla.' },
    { book: 'Jeremiah', chapter: 29, verse: 11, reference: 'UJeremiya 29:11', version: 'NDEBELE', language: 'Ndebele', text: 'Ngoba ngiyayazi imicabango engiyicabangayo ngani, utsho uJehova, imicabango yokuthula kayisiyo eyokubi, ukuthi ngininike ikusasa lethemba.' },
    { book: 'Matthew', chapter: 11, verse: 28, reference: 'UMathewu 11:28', version: 'NDEBELE', language: 'Ndebele', text: 'Wozani kimi lina lonke elikhatheleyo lelisindwayo, mina ngizaliphumuza.' },
    { book: 'John', chapter: 3, verse: 16, reference: 'UJohane 3:16', version: 'NDEBELE', language: 'Ndebele', text: 'Ngoba uNkulunkulu walithanda ilizwe kangaka, waze wanikela ngeNdodana yakhe ezelwe yodwa, ukuba lowo okholwa kiyo angabhubhi, kodwa abe lokuphila okungapheliyo.' },
    { book: 'Romans', chapter: 8, verse: 28, reference: 'KwabaseRoma 8:28', version: 'NDEBELE', language: 'Ndebele', text: 'Siyazi ukuthi izinto zonke zisebenza ndawonye ukuze kube kuhle kulabo abathanda uNkulunkulu, ababiziweyo ngokwecebo lakhe.' },
    { book: 'Philippians', chapter: 4, verse: 13, reference: 'KwabaseFiliphi 4:13', version: 'NDEBELE', language: 'Ndebele', text: 'Ngingenza konke ngoKristu ongiqinisayo.' },
    { book: 'Revelation', chapter: 21, verse: 4, reference: 'ISambulo 21:4', version: 'NDEBELE', language: 'Ndebele', text: 'Uzasesula zonke inyembezi emehlweni abo; ukufa akusayikuba khona, loba ukulila, loba ukukhala, loba ubuhlungu akusayikuba khona.' }
  ]
};

export function getLocalTodayDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function randomInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return arr[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

function classifyLanguageBucket(version: BibleVersion): BibleLanguageBucket | null {
  const abbr = String(version.versionAbbreviation || '').trim().toUpperCase();
  const lang = String(version.language || '').trim().toLowerCase();
  if (abbr === 'SHONA' || lang.includes('shona')) return 'Shona';
  if (abbr === 'NDEBELE' || lang.includes('ndebele')) return 'Ndebele';
  if (
    lang === 'english' ||
    ['KJV', 'ASV', 'BBE', 'WEB', 'YLT'].includes(abbr)
  ) {
    return 'English';
  }
  return null;
}

function pickRandomVerseFromInstalledVersion(
  ver: BibleVersion,
  language: BibleLanguageBucket,
  dateKey: string
): DailyBibleVerse | null {
  const books = Object.keys(ver.booksData || {});
  if (books.length === 0) return null;

  for (let attempt = 0; attempt < 24; attempt++) {
    const book = books[randomInt(books.length)];
    const chaptersObj = ver.booksData[book];
    if (!chaptersObj) continue;
    const chapterKeys = Object.keys(chaptersObj);
    if (chapterKeys.length === 0) continue;

    const chapterKey = chapterKeys[randomInt(chapterKeys.length)];
    const versesArr = chaptersObj[chapterKey];
    if (!Array.isArray(versesArr) || versesArr.length === 0) continue;

    const verseIndex = randomInt(versesArr.length);
    const rawText = String(versesArr[verseIndex] || '').trim();
    if (rawText.length < 12) continue;

    const chapterNum = Number(chapterKey) || 1;
    const verseNum = verseIndex + 1;
    return {
      book,
      chapter: chapterNum,
      verse: verseNum,
      reference: `${book} ${chapterNum}:${verseNum}`,
      version: ver.versionAbbreviation || 'KJV',
      language,
      text: rawText,
      dateKey,
      fromInstalledLibrary: true
    };
  }
  return null;
}

function pickRandomDailyVerseOnce(
  installedVersions: BibleVersion[],
  dateKey: string
): DailyBibleVerse {
  const usable = (installedVersions || []).filter(
    v =>
      v &&
      v.versionAbbreviation !== 'SEED' &&
      v.booksData &&
      Object.keys(v.booksData).length > 0
  );

  const byLanguage: Record<BibleLanguageBucket, BibleVersion[]> = {
    English: [],
    Shona: [],
    Ndebele: []
  };

  for (const ver of usable) {
    const bucket = classifyLanguageBucket(ver);
    if (bucket) byLanguage[bucket].push(ver);
  }

  // Pick randomly across English, Shona, and Ndebele
  const languages: BibleLanguageBucket[] = ['English', 'Shona', 'Ndebele'];
  const chosenLanguage = languages[randomInt(languages.length)];

  const installedForLang = byLanguage[chosenLanguage];
  if (installedForLang.length > 0) {
    // Prefer full editions (10+ books) when available
    const fullEditions = installedForLang.filter(v => Object.keys(v.booksData || {}).length >= 10);
    const pool = fullEditions.length > 0 ? fullEditions : installedForLang;
    const chosenVersion = pool[randomInt(pool.length)];
    const picked = pickRandomVerseFromInstalledVersion(chosenVersion, chosenLanguage, dateKey);
    if (picked) return picked;
  }

  // Fallback for that chosen language (until that translation is downloaded into IndexedDB)
  const fallbackPool = FALLBACK_VERSES_BY_LANGUAGE[chosenLanguage];
  const fallbackItem = fallbackPool[randomInt(fallbackPool.length)] || FALLBACK_VERSES_BY_LANGUAGE.English[0];
  return {
    ...fallbackItem,
    dateKey,
    fromInstalledLibrary: false
  };
}

function readStoredDailyVerse(storageKey: string, todayKey: string): DailyBibleVerse | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDailyVerseRecord;
    if (parsed && parsed.dateKey === todayKey && parsed.verse && parsed.verse.text) {
      return parsed.verse;
    }
  } catch {
    // safe ignore
  }
  return null;
}

function writeStoredDailyVerse(storageKey: string, verse: DailyBibleVerse): void {
  try {
    const record: StoredDailyVerseRecord = { dateKey: verse.dateKey, verse };
    localStorage.setItem(storageKey, JSON.stringify(record));
    window.dispatchEvent(new CustomEvent(DAILY_VERSE_SYNC_EVENT, { detail: { storageKey, verse } }));
  } catch {
    // safe ignore
  }
}

/**
 * Shared React hook used by BOTH Dashboard and Church Notice Board so they always
 * display the exact same Verse of the Day — picked once per day randomly across the
 * whole Bible from English, Shona, and Ndebele versions.
 */
export function useDailyBibleVerse(tenantId?: string | null): DailyBibleVerse {
  const storageKey = `${DAILY_VERSE_STORAGE_PREFIX}${tenantId || 'local'}`;
  const bibleVersions = useLiveQuery(() => db.bible_versions.toArray(), [tenantId]) || [];

  const [dailyVerse, setDailyVerse] = useState<DailyBibleVerse>(() => {
    const todayKey = getLocalTodayDateKey();
    const existing = readStoredDailyVerse(storageKey, todayKey);
    if (existing) return existing;
    const initial = pickRandomDailyVerseOnce([], todayKey);
    writeStoredDailyVerse(storageKey, initial);
    return initial;
  });

  const installedSignature = bibleVersions
    .filter(v => v.versionAbbreviation !== 'SEED' && Object.keys(v.booksData || {}).length > 0)
    .map(v => `${v.versionAbbreviation}:${Object.keys(v.booksData || {}).length}`)
    .join('|');

  useEffect(() => {
    const todayKey = getLocalTodayDateKey();
    const stored = readStoredDailyVerse(storageKey, todayKey);

    if (!stored || stored.dateKey !== todayKey) {
      const fresh = pickRandomDailyVerseOnce(bibleVersions, todayKey);
      writeStoredDailyVerse(storageKey, fresh);
      setDailyVerse(fresh);
      return;
    }

    // If today's initial pick happened milliseconds before IndexedDB Bibles loaded,
    // upgrade once if the chosen language now has a downloaded Bible in IndexedDB
    if (!stored.fromInstalledLibrary) {
      const hasInstalledForStoredLang = bibleVersions.some(
        v =>
          v.versionAbbreviation !== 'SEED' &&
          Object.keys(v.booksData || {}).length > 0 &&
          classifyLanguageBucket(v) === stored.language
      );
      if (hasInstalledForStoredLang) {
        const matching = bibleVersions.filter(
          v =>
            v.versionAbbreviation !== 'SEED' &&
            Object.keys(v.booksData || {}).length > 0 &&
            classifyLanguageBucket(v) === stored.language
        );
        const fullEditions = matching.filter(v => Object.keys(v.booksData || {}).length >= 10);
        const pool = fullEditions.length > 0 ? fullEditions : matching;
        const chosenVer = pool[randomInt(pool.length)];
        const upgraded = pickRandomVerseFromInstalledVersion(chosenVer, stored.language, todayKey);
        if (upgraded) {
          writeStoredDailyVerse(storageKey, upgraded);
          setDailyVerse(upgraded);
          return;
        }
      }
    }

    if (stored.text !== dailyVerse.text || stored.reference !== dailyVerse.reference) {
      setDailyVerse(stored);
    }
  }, [storageKey, installedSignature]);

  // Listen for cross-component / cross-tab updates + midnight calendar rollovers
  useEffect(() => {
    const handleCustomUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ storageKey?: string; verse?: DailyBibleVerse }>).detail;
      if (detail?.storageKey === storageKey && detail.verse) {
        setDailyVerse(detail.verse);
      }
    };

    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === storageKey) {
        const updated = readStoredDailyVerse(storageKey, getLocalTodayDateKey());
        if (updated) setDailyVerse(updated);
      }
    };

    const rolloverCheck = setInterval(() => {
      const todayKey = getLocalTodayDateKey();
      if (dailyVerse.dateKey !== todayKey) {
        const fresh = pickRandomDailyVerseOnce(bibleVersions, todayKey);
        writeStoredDailyVerse(storageKey, fresh);
        setDailyVerse(fresh);
      }
    }, 60 * 1000);

    window.addEventListener(DAILY_VERSE_SYNC_EVENT, handleCustomUpdate);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(DAILY_VERSE_SYNC_EVENT, handleCustomUpdate);
      window.removeEventListener('storage', handleStorage);
      clearInterval(rolloverCheck);
    };
  }, [storageKey, dailyVerse.dateKey, bibleVersions]);

  return dailyVerse;
}
