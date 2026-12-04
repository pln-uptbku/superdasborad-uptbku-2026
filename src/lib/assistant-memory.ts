// Memori perangkat AI Assistant — Inkubasi 1 (rencana-inkubasi-ai-agent.md §3 Opsi A).
// Riwayat Q&A + pertanyaan tak terjawab disimpan di localStorage perangkat
// pengunjung saja — TIDAK PERNAH dikirim ke server, tanpa ID pelacak.
// Keputusan yang dipakai: retensi 90 hari; log bersama maks 10.000 baris
// (Inkubasi 2, Sheet); perangkat dibatasi 1.000 entri agar muat localStorage.
// Pertanyaan yang mengandung data pribadi (email/HP) tidak disimpan teksnya:
// hanya penanda "dibersihkan" yang tercatat (§2.2).

export interface MemoryEntry {
  q: string; // teks pertanyaan ('' + pii:true bila dibersihkan)
  a: string; // jawaban (ringkas, maks 500 karakter)
  page: string;
  answered: boolean; // false = dijawab "Tidak ada di data dashboard"
  sources: string[];
  providerLabel?: string;
  fromFaq?: boolean;
  pii?: boolean;
  ts: number; // epoch ms
}

const KEY = 'upt-assistant-memory-v1';
const MAX_ENTRIES = 1000; // batas perangkat (lihat catatan di atas)
const RETENTION_MS = 90 * 24 * 3600 * 1000; // 90 hari
export const DISPLAY_HISTORY = 20;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /(\+?62|0)8\d{7,11}/;

/** true bila pertanyaan mengandung email / nomor HP yang jelas. */
export function containsPii(q: string): boolean {
  return EMAIL_RE.test(q) || PHONE_RE.test(q);
}

function prune(entries: MemoryEntry[]): MemoryEntry[] {
  const cut = Date.now() - RETENTION_MS;
  return entries.filter((e) => e && typeof e.ts === 'number' && e.ts >= cut).slice(0, MAX_ENTRIES);
}

export function loadMemory(): MemoryEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return prune(parsed as MemoryEntry[]);
  } catch {
    return [];
  }
}

function saveMemory(entries: MemoryEntry[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prune(entries)));
  } catch {
    // Kuota penuh: buang separuh entri terlama, coba sekali lagi.
    try {
      localStorage.setItem(KEY, JSON.stringify(prune(entries).slice(0, Math.floor(MAX_ENTRIES / 2))));
    } catch {
      // localStorage tidak tersedia (mode privat) — riwayat sekadar tidak tersimpan.
    }
  }
}

/** Catat satu pasangan Q&A (jawaban error TIDAK dicatat — bukan celah data). */
export function recordQA(entry: Omit<MemoryEntry, 'ts' | 'pii'> & { ts?: number }): MemoryEntry[] {
  const pii = containsPii(entry.q);
  const full: MemoryEntry = {
    ...entry,
    q: pii ? '[pertanyaan dibersihkan — mengandung data pribadi]' : entry.q,
    a: entry.a.slice(0, 500),
    pii: pii || undefined,
    ts: entry.ts ?? Date.now(),
  };
  const next = [full, ...loadMemory()];
  saveMemory(next);
  return prune(next);
}

export function clearMemory(): void {
  try { localStorage.removeItem(KEY); } catch { /* abaikan */ }
}

/** Nama panggilan pengunjung — Memory perangkat (PR #26, Soul Bot-BISA).
 *  PENGECUALIAN yang disengaja atas "tanpa data pribadi" di
 *  rencana-inkubasi-ai-agent.md §2.2: nama HANYA disimpan bila pengunjung
 *  menyampaikannya sendiri ("nama saya Budi"), HANYA di localStorage
 *  perangkat ini, dan bisa dihapus kapan saja ("lupakan nama saya").
 *  Nama TIDAK PERNAH dikirim ke server sebagai field tersendiri dan TIDAK
 *  masuk ke log Sheet Inkubasi 2 sebagai kolom — nama hanya dipakai untuk
 *  menyapa: (a) sapaan lokal di perangkat, (b) field "namaPengunjung" di
 *  konteks yang dikirim ke LLM, sama seperti teks pertanyaan yang diketik
 *  pengunjung sendiri. Retensi 90 hari, sama seperti riwayat perangkat.
 *  TIDAK ADA data pribadi lain yang disimpan oleh fitur ini. */
const NAME_KEY = 'upt-assistant-visitor-name-v1';
// Kata yang tidak mungkin nama depan — dilewati saat mengekstrak nama
// ("nama saya adalah Budi" -> "Budi", bukan "adalah").
const NAME_STOP = new Set(['saya', 'aku', 'gue', 'adalah', 'yaitu', 'yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'aja', 'dong', 'ya', 'nih', 'kok', 'sih', 'bot', 'bisa']);

export function loadVisitorName(): string | null {
  try {
    const raw = localStorage.getItem(NAME_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.name !== 'string') return null;
    if (typeof parsed.ts === 'number' && Date.now() - parsed.ts > RETENTION_MS) {
      try { localStorage.removeItem(NAME_KEY); } catch { /* abaikan */ }
      return null;
    }
    return parsed.name;
  } catch {
    return null;
  }
}

export function saveVisitorName(name: string): void {
  try { localStorage.setItem(NAME_KEY, JSON.stringify({ name, ts: Date.now() })); } catch { /* abaikan */ }
}

export function clearVisitorName(): void {
  try { localStorage.removeItem(NAME_KEY); } catch { /* abaikan */ }
}

/** Ambil kata pertama yang layak jadi nama depan dari ekor kalimat
 *  setelah pemicu ("nama saya ..." / "panggil saya ..."). */
function firstNameFromTail(tail: string): string | null {
  const words = String(tail || '').split(/[^A-Za-zÀ-ÿ'’-]+/).filter(Boolean);
  for (const w of words) {
    if (NAME_STOP.has(w.toLowerCase())) continue;
    if (w.length < 2 || w.length > 20) continue;
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  }
  return null;
}

const NAME_SET_TRIGGERS = [
  /nama\s+(?:saya|aku|gue)\b/i,
  /\bnamaku\b/i,
  /nama\s+aku\b/i,
  /panggil\s+(?:saya|aku|gue)\b/i,
  /panggil\s+aja\b/i,
];

/** Deteksi "nama saya Budi" / "namaku Budi" / "panggil saya Budi" ->
 *  "Budi" (nama depan saja). null bila tidak ada nama yang valid. */
export function detectNameSet(q: string): string | null {
  const text = String(q || '');
  for (const re of NAME_SET_TRIGGERS) {
    const m = text.match(re);
    if (!m) continue;
    const n = firstNameFromTail(text.slice((m.index ?? 0) + m[0].length));
    if (n) return n;
  }
  return null;
}

/** Deteksi "lupakan nama saya" / "hapus nama saya" / "jangan ingat
 *  namaku" (dan varian sejenis). */
export function isForgetName(q: string): boolean {
  const text = String(q || '');
  return /(lupakan|hapus)\s+(nama|namaku)\b/i.test(text)
    || /jangan\s+ingat\s+(nama|namaku)\b/i.test(text);
}

/** Pertanyaan tak terjawab (emas inkubasi: celah data dashboard). */
export function unansweredEntries(entries: MemoryEntry[]): MemoryEntry[] {
  return entries.filter((e) => !e.answered && !e.pii);
}

/** Normalisasi ringan untuk agregat (huruf kecil, buang tanda baca). */
export function normalizeQuestion(q: string): string {
  return q.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * "Pertanyaan populer" perangkat ini: pertanyaan yang paling sering muncul
 * di riwayat perangkat (agregat anonim — tanpa identitas). FAQ kurasi
 * didahulukan (lintas pengunjung, karena dikurasi admin dari review).
 */
export function popularQuestions(entries: MemoryEntry[], faqPola: string[], limit = 3): string[] {
  const out: string[] = [];
  const push = (s: string) => {
    const t = (s || '').trim();
    if (t && !out.some((x) => normalizeQuestion(x) === normalizeQuestion(t))) out.push(t);
  };
  for (const p of faqPola) { if (out.length >= limit) break; push(p); }
  if (out.length < limit) {
    const counts = new Map<string, { q: string; n: number }>();
    for (const e of entries) {
      if (e.pii || !e.q) continue;
      const k = normalizeQuestion(e.q);
      if (k.length < 4) continue;
      const cur = counts.get(k) ?? { q: e.q, n: 0 };
      cur.n += 1;
      counts.set(k, cur);
    }
    for (const { q } of [...counts.values()].sort((a, b) => b.n - a.n)) {
      if (out.length >= limit) break;
      push(q);
    }
  }
  return out.slice(0, limit);
}
