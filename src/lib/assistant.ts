// AI Assistant demo — client + registry konteks (browser).
// Konteks dibangun oleh halaman dari data yang SUDAH dimuat & dirender
// (angka konteks = angka yang tampil di halaman, termasuk filter aktif),
// lalu didaftarkan ke registry ini. Widget membaca registry saat kirim.
//
// PR #31 (opsi A+B): ringkasan lintas halaman tidak lagi terbatas halaman
// yang sudah dikunjungi. Tiga lapisan, presedensi menurun:
//   1. lastKnown    — halaman yang sudah dikunjungi sesi ini (filter aktif)
//   2. preloadKnown — dibangun dari semua sumber data saat panel dibuka
//                     (assistant-global.ts, filter default tiap halaman)
//   3. snapshotKnown— ringkasan headline tersimpan di perangkat (7 hari),
//                     supaya lintas halaman langsung bisa sesudah reload
// Lapisan 1 menang karena mencerminkan filter yang sedang dilihat pengguna;
// lapisan 2 menimpa snapshot dengan data live begitu preload selesai.
import { loadVisitorName } from './assistant-memory';
import { loadSnapshot, saveSnapshotEntries } from './assistant-global';
import type { SnapshotEntry } from './assistant-global';

export interface AssistantContext {
  page: 'dashboard' | 'pentanahan' | 'beranda' | 'kinerja' | 'tegakan' | 'penebangan' | 'kerawanan' | 'gangguan' | 'ultg' | 'galeri' | 'hi-transmisi' | 'cui' | 'thermovisi';
  tahun?: number;
  filter?: Record<string, string>;
  ringkasan: Record<string, unknown>;
  sumber: string[];
  diakses: string; // YYYY-MM-DD
}

const registry = new Map<string, AssistantContext>();
/** Snapshot terakhir tiap halaman — bahan ringkasan global (Fase 1).
 *  BERBEDA dari registry: entri di sini TIDAK dihapus saat pindah halaman
 *  (halaman memanggil setAssistantContext(page, null) saat unmount — bila
 *  ringkasan global membaca registry, isinya selalu hanya halaman aktif
 *  dan lintas halaman tidak pernah bisa). Hanya diperbarui saat konteks
 *  non-null masuk; hidup selama sesi (refresh = hilang). Tiap entri
 *  membawa `diakses` supaya model bisa menyebut tanggal snapshot-nya. */
const lastKnown = new Map<string, AssistantContext>();
/** Konteks preload (PR #31 A) — dibangun assistant-global.ts dari semua
 *  sumber data saat panel bot dibuka, filter default tiap halaman. Mengisi
 *  halaman yang belum dikunjungi; kalah dari lastKnown (filter aktif). */
const preloadKnown = new Map<string, AssistantContext>();
/** Konteks snapshot perangkat (PR #31 B) — headline tersimpan localStorage
 *  (maks. 7 hari), di-hydrate sekali saat app/widget pertama jalan. Lapisan
 *  terakhir: ditimpa preload live begitu sumber selesai dimuat. */
const snapshotKnown = new Map<string, AssistantContext>();
let snapshotHydrated = false;
const listeners = new Set<(page: string) => void>();

/** Penanda jawaban umum — HARUS sama persis dengan GENERAL_MARKER di
 *  api/assistant.js. Server mengawali jawaban umum dengan string ini;
 *  klien menampilkannya sebagai chip, bukan teks polos. */
export const GENERAL_MARKER = '[Jawaban umum — bukan data dashboard]';

/** Apakah teks jawaban ini jawaban umum (berpenanda)? */
export function isGeneralAnswer(text: string): boolean {
  return text.startsWith(GENERAL_MARKER);
}

/** Buang penanda umum dari teks jawaban untuk tampilan (penanda ditampilkan
 *  sebagai chip). Teks ASLI (berpenanda) tetap disimpan di ChatMsg supaya
 *  ikut ke vote/log/share sebagai jejak. */
export function stripGeneralMarker(text: string): string {
  return isGeneralAnswer(text) ? text.slice(GENERAL_MARKER.length).trimStart() : text;
}

/**
 * Ringkasan global lintas halaman — angka utama halaman lain, dikirim
 * bersama konteks halaman aktif supaya bot bisa menjawab pertanyaan lintas
 * halaman (mis. Pentanahan saat berada di Beranda). Fase 1 (PR #25) hanya
 * membaca `lastKnown` (halaman yang sudah dikunjungi sesi ini); PR #31
 * menambah lapisan preload (semua sumber dimuat saat panel dibuka) dan
 * snapshot perangkat (7 hari) dengan presedensi visited > preload >
 * snapshot — satu entri per halaman. Hanya kunci headline per halaman yang
 * dikirim (bukan ringkasan utuh) supaya total konteks tetap ≤16 KB. Tiap
 * entri membawa `diakses` (tanggal snapshot) supaya model bisa menyebut
 * tanggal datanya. Urutan entri = prioritas: halaman data operasional dulu,
 * galeri paling akhir — logika trim di askAssistant membuang dari ekor,
 * jadi galeri yang terpotong duluan bila konteks melewati budget.
 */
export interface GlobalSummaryEntry {
  halaman: string;
  tahun?: number;
  ringkasan: Record<string, unknown>;
  sumber: string[];
  diakses: string;
}

const GLOBAL_KEYS: Record<AssistantContext['page'], string[]> = {
  beranda: ['bulan', 'nko110', 'nko100', 'statusKpi', 'gangguanOpenUpt', 'gangguanTotal', 'kinerjaTerendah'],
  dashboard: ['bulan', 'nko110', 'nko100', 'statusKpi', 'gangguanOpenUpt', 'gangguanOverdue', 'tegakanKritis', 'kinerjaTerendah'],
  kinerja: ['bulan', 'nko110', 'nko100', 'statusKpi', 'kinerjaTerendah', 'trenNko110'],
  tegakan: ['totalTegakan', 'perStatus', 'teratasKritis'],
  penebangan: ['total', 'tebang', 'pangkas', 'kritis', 'perTahun', 'teratasSection'],
  kerawanan: ['totalTower', 'towerRawan', 'gangguanPetir', 'kritisMayor', 'perPhtTeratas'],
  gangguan: ['total', 'openUpt', 'overdue', 'perPenyebab'],
  pentanahan: ['totalDiukur', 'baik', 'buruk', 'persenRealisasi', 'belumDiukur', 'target', 'terburuk'],
  // 'catatan' wajib ikut: di situlah instruksi "kutip headline apa
  // adanya" berada. Tanpa kunci ini extractHeadline membuangnya dan
  // model menjawab sepotong (temuan preview PR #36: CUI hanya
  // menyebut realisasi/target, tanpa rincian bay/status/anomali).
  'hi-transmisi': ['headline', 'catatan', 'tanggalSnapshot', 'hiTower', 'hiSpan', 'kritis', 'waspada', 'aman', 'belumBerstatus', 'totalTower', 'kritisSpan', 'waspadaSpan', 'amanSpan', 'totalSpan', 'hiPekalongan', 'hiLahat', 'phtTerendah'],
  cui: ['headline', 'catatan', 'tahun', 'bayTerinspeksi', 'tower', 'span', 'bayUnik', 'aman', 'waspada', 'kritis', 'belumDinilai', 'totalAnomali', 'target', 'realisasiTarget', 'persenRealisasiTarget', 'perPhtTeratas'],
  thermovisi: ['headline', 'catatan', 'tahun', 'titikTerukur', 'c1', 'mj', 'rs', 'baik', 'persenBaik', 'periksaSaatHar', 'perbaiki3Bln', 'perbaiki1Bln', 'darurat', 'noData', 'perPhtTeratas'],
  ultg: ['bulan', 'totalGangguan', 'trip', 'reclose', 'penghantarTersering'],
  galeri: ['bulan', 'totalFoto', 'perBidang'],
};

/** Urutan prioritas entri global (galeri terakhir = terpotong duluan). */
const GLOBAL_ORDER: AssistantContext['page'][] = [
  'pentanahan', 'hi-transmisi', 'cui', 'thermovisi', 'penebangan', 'kerawanan', 'tegakan', 'gangguan',
  'ultg', 'kinerja', 'dashboard', 'beranda', 'galeri',
];

/** Ekstrak ringkasan headline satu konteks (kunci GLOBAL_KEYS saja). */
function extractHeadline(page: string, ctx: AssistantContext): GlobalSummaryEntry | null {
  if (!ctx || typeof ctx.ringkasan !== 'object') return null;
  const keys = GLOBAL_KEYS[page as AssistantContext['page']] ?? [];
  const ringkasan: Record<string, unknown> = {};
  for (const k of keys) {
    const v = (ctx.ringkasan as Record<string, unknown>)[k];
    if (v === null || v === undefined) continue;
    // Daftar dipotong ke 3 teratas (tren NKO: 3 bulan terakhir) — angka
    // utama saja, bukan tabel utuh.
    if (Array.isArray(v)) ringkasan[k] = k === 'trenNko110' ? v.slice(-3) : v.slice(0, 3);
    else ringkasan[k] = v;
  }
  if (Object.keys(ringkasan).length === 0) return null;
  return { halaman: page, ...(ctx.tahun ? { tahun: ctx.tahun } : {}), ringkasan, sumber: ctx.sumber ?? [], diakses: ctx.diakses };
}

/** Hydrate lapisan snapshot dari localStorage (sekali per sesi). Dipanggil
 *  widget saat mount; buildGlobalSummary/askAssistant juga memanggilnya
 *  sebagai pengaman supaya snapshot selalu siap sebelum kirim pertama. */
export function hydrateGlobalSnapshot(): void {
  if (snapshotHydrated) return;
  snapshotHydrated = true;
  const snap = loadSnapshot();
  for (const [page, e] of Object.entries(snap)) {
    snapshotKnown.set(page, {
      page: page as AssistantContext['page'],
      ...(e.tahun ? { tahun: e.tahun } : {}),
      ringkasan: e.ringkasan,
      sumber: e.sumber ?? [],
      diakses: e.diakses,
    });
  }
}

let lastPersistedJson = '';
/** Simpan headline lapisan live (visited + preload) ke snapshot perangkat.
 *  Lapisan snapshot sendiri TIDAK ditulis ulang — umurnya tidak boleh
 *  diperbarui oleh penulisan baru. Tanpa nilai filter/nama/PII. */
function persistSnapshot(): void {
  const entries: Record<string, SnapshotEntry> = {};
  const now = Date.now();
  for (const layer of [preloadKnown, lastKnown]) {
    for (const [page, ctx] of layer) {
      const h = extractHeadline(page, ctx);
      if (!h) continue;
      entries[page] = {
        ringkasan: h.ringkasan,
        sumber: h.sumber,
        diakses: h.diakses,
        ...(h.tahun ? { tahun: h.tahun } : {}),
        savedAt: now,
      };
    }
  }
  if (Object.keys(entries).length === 0) return;
  // Hindari tulis localStorage berulang saat filter halaman berubah tapi
  // headline-nya sama (savedAt dikecualikan dari perbandingan).
  const comparable = JSON.stringify(Object.fromEntries(
    Object.entries(entries).map(([p, e]) => [p, { ...e, savedAt: 0 }]),
  ));
  if (comparable === lastPersistedJson) return;
  lastPersistedJson = comparable;
  saveSnapshotEntries(entries, now);
}

export function buildGlobalSummary(currentPage: string): GlobalSummaryEntry[] {
  hydrateGlobalSnapshot();
  const out: GlobalSummaryEntry[] = [];
  for (const page of GLOBAL_ORDER) {
    if (page === currentPage) continue;
    const ctx = lastKnown.get(page) ?? preloadKnown.get(page) ?? snapshotKnown.get(page);
    if (!ctx) continue;
    const entry = extractHeadline(page, ctx);
    if (entry) out.push(entry);
  }
  return out;
}

export function setAssistantContext(page: string, ctx: AssistantContext | null) {
  if (ctx) {
    registry.set(page, ctx);
    lastKnown.set(page, ctx);
    persistSnapshot();
  } else registry.delete(page);
  listeners.forEach((fn) => fn(page));
}

/** Daftarkan konteks preload satu halaman (PR #31 A, dari assistant-global). */
export function setPreloadContext(page: string, ctx: AssistantContext) {
  preloadKnown.set(page, ctx);
  persistSnapshot();
  listeners.forEach((fn) => fn(page));
}

/** Konteks preload/snapshot halaman ini (cadangan bila halaman aktif belum
 *  mendaftarkan konteksnya sendiri — mis. deep link, data masih loading). */
export function getPreloadContext(page: string): AssistantContext | null {
  hydrateGlobalSnapshot();
  return preloadKnown.get(page) ?? snapshotKnown.get(page) ?? null;
}

/** true bila bot punya data apa pun untuk menjawab: konteks halaman aktif,
 *  preload/snapshot halaman ini, atau ringkasan global halaman lain. */
export function hasAssistantData(page: string): boolean {
  return !!getAssistantContext(page) || !!getPreloadContext(page) || buildGlobalSummary(page).length > 0;
}

/** true bila data satu halaman tertentu sudah tersedia (visited, preload,
 *  atau snapshot) — dipakai send() untuk menunggu hanya topik yang
 *  ditanyakan, bukan seluruh preload. */
export function hasPageData(page: string): boolean {
  hydrateGlobalSnapshot();
  return lastKnown.has(page) || preloadKnown.has(page) || snapshotKnown.has(page);
}

/** Berlangganan perubahan registry (widget me-render ulang saat konteks halaman berganti). */
export function subscribeAssistantContext(fn: (page: string) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function getAssistantContext(page: string): AssistantContext | null {
  return registry.get(page) ?? null;
}

export function todayId(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Route -> nama halaman konteks (semua halaman punya widget aktif). */
export function routeToPage(pathname: string): AssistantContext['page'] {
  if (pathname.startsWith('/pentanahan')) return 'pentanahan';
  if (pathname.startsWith('/hi-transmisi')) return 'hi-transmisi';
  if (pathname.startsWith('/cui')) return 'cui';
  if (pathname.startsWith('/thermovisi')) return 'thermovisi';
  if (pathname.startsWith('/kinerja')) return 'kinerja';
  if (pathname.startsWith('/tegakan')) return 'tegakan';
  if (pathname.startsWith('/penebangan')) return 'penebangan';
  if (pathname.startsWith('/kerawanan')) return 'kerawanan';
  if (pathname.startsWith('/gangguan')) return 'gangguan';
  if (pathname.startsWith('/ultg')) return 'ultg';
  if (pathname.startsWith('/galeri')) return 'galeri';
  if (pathname === '/' || pathname === '') return 'beranda';
  return 'dashboard';
}

export const SUGGESTED_QUESTIONS: Record<AssistantContext['page'], string[]> = {
  dashboard: [
    'NKO bulan ini berapa?',
    'KPI apa saja yang MASALAH?',
    'Berapa gangguan OPEN saat ini?',
  ],
  pentanahan: [
    'Berapa tower pentanahan yang BURUK tahun ini?',
    'Penghantar mana yang paling banyak BURUK?',
    'Berapa % realisasi pentanahan tahun ini?',
  ],
  beranda: [
    'NKO bulan ini berapa?',
    'Berapa gangguan yang masih OPEN?',
    'Indikator kinerja apa yang paling rendah bulan ini?',
  ],
  kinerja: [
    'NKO bulan ini berapa?',
    'Indikator apa saja yang berstatus MASALAH?',
    'Bagaimana tren NKO tahun ini?',
  ],
  tegakan: [
    'Berapa total tegakan KRITIS?',
    'Penghantar mana yang paling banyak tegakan KRITIS?',
    'Berapa total tegakan ULTG LAHAT?',
  ],
  penebangan: [
    'Berapa total penebangan tahun ini?',
    'Berapa pohon KRITIS yang belum ditebang?',
    'Section mana yang paling banyak penebangan?',
  ],
  kerawanan: [
    'Berapa tower rawan petir?',
    'Penghantar mana yang paling banyak tower rawan?',
    'Berapa tower berstatus Kritis Mayor?',
  ],
  gangguan: [
    'Berapa gangguan OPEN saat ini?',
    'Penyebab gangguan terbanyak apa?',
    'Tahun berapa gangguan terbanyak?',
  ],
  ultg: [
    'Berapa total gangguan bulan ini?',
    'Berapa gangguan Trip dan Reclose bulan ini?',
    'Penghantar mana yang paling sering gangguan bulan ini?',
  ],
  'hi-transmisi': [
    'HI Transmisi berapa persen?',
    'Penghantar mana yang HI-nya paling rendah?',
    'Berapa tower berstatus KRITIS?',
  ],
  cui: [
    'Berapa bay CUI yang KRITIS tahun ini?',
    'Berapa total anomali CUI tahun ini?',
    'Berapa % realisasi CUI vs target?',
  ],
  thermovisi: [
    'Berapa titik thermovisi yang DARURAT tahun ini?',
    'Berapa % titik thermovisi yang BAIK tahun ini?',
    'Berapa titik thermovisi yang harus diperbaiki?',
  ],
  galeri: [
    'Ada berapa foto bulan ini?',
    'Foto apa saja di bulan ini?',
    'Bidang apa yang paling banyak fotonya?',
  ],
};

export interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
  sources?: string[];
  provider?: string;
  providerLabel?: string;
  /** true bila jawaban berasal dari FAQ terverifikasi (tanpa LLM). */
  fromFaq?: boolean;
  /** true bila jawaban umum (pengetahuan model, bukan data dashboard). */
  isGeneral?: boolean;
  /** Data URL gambar AI (balon gambar PR #28) — bukan teks jawaban. */
  image?: string;
  /** true bila balon ini gambar AI (chip "Gambar dibuat AI", tanpa
   *  "Sumber:", tanpa vote/share teks — unduh lewat tombol sendiri). */
  isImage?: boolean;
  error?: boolean;
  /** true bila balon dijawab lokal di perangkat (tanpa LLM): sapaan,
   *  ucapan terima kasih, kenalan/lupa nama. Tidak masuk log server. */
  local?: boolean;
  /** Pertanyaan pengguna yang dijawab balon ini (untuk vote + share). */
  question?: string;
  /** Vote perangkat ini untuk jawaban ini (optimistis, sesi berjalan). */
  vote?: 'up' | 'down';
}

export interface AskResult {
  answer: string;
  sources: string[];
  provider: string;
  providerLabel?: string;
  fromFaq?: boolean;
  isGeneral?: boolean;
}

/** Ambil pesan galat sebagai string. Field error/detail dari respons BISA berupa
 *  objek (mis. galat gateway Vercel: {"error":{"code":...,"message":...}}) —
 *  bila dilempar mentah ke `new Error()`, pesannya jadi "[object Object]".
 *  Untuk objek, pakai .message bila ada, kalau tidak JSON-nya. */
function errorMessage(data: any, status: number): string {
  const raw = data && (data.error || data.detail);
  if (typeof raw === 'string' && raw) return raw;
  if (raw && typeof raw === 'object') {
    if (typeof (raw as any).message === 'string' && (raw as any).message) return (raw as any).message;
    try {
      const s = JSON.stringify(raw);
      if (s) return s;
    } catch { /* abaikan */ }
  }
  return `Gagal (${status})`;
}

/**
 * Batas tunggu klien untuk satu pertanyaan (59 dtk). Harus LEBIH BESAR dari
 * anggaran server terburuk (~52 dtk LLM + maks. 1,5 dtk tulis log + overhead
 * jaringan/cold start) supaya jawaban yang berhasil di percobaan kedua
 * server tidak dibatalkan klien, tapi tetap TERBATAS supaya fungsi yang
 * menggantung tidak memutar status "memikirkan jawaban" selamanya.
 * Sebelumnya: tanpa batas (fetch menunggu tanpa abort) — kegagalan ~60 dtk
 * yang terlihat sejauh ini adalah respons galat server, bukan abort klien.
 */
const ASK_TIMEOUT_MS = 59000;
const ASK_TIMEOUT_MESSAGE = 'AI sedang tidak bisa menjawab — coba lagi sebentar lagi.';

/**
 * Sapaan / basa-basi murni — dijawab lokal di perangkat (tanpa LLM, tanpa
 * konteks halaman), supaya "Halo" dibalas sapaan, bukan dump angka
 * dashboard (bug yang ditemukan tes diagnostik produksi 4 Des 2026).
 * Backstop server-side ada di api/assistant.js (ATURAN 0 + isGreetingLike).
 * Kata "bot"/"bisa" dihapus dulu dari daftar kata supaya "Halo Bot-BISA"
 * tetap dikenali sebagai sapaan.
 */
const GREETING_WORDS = new Set(['halo', 'hai', 'hi', 'hello', 'selamat', 'pagi', 'siang', 'sore', 'malam', 'apa', 'kabar', 'baik', 'assalamualaikum', 'permisi', 'datang', 'hei', 'hey', 'tes', 'test', 'ping']);
const THANKS_WORDS = new Set(['terima', 'kasih', 'makasih', 'thanks', 'thank', 'you', 'ya', 'dong']);

function normalizedWords(q: string): string[] {
  return String(q || '').toLowerCase().replace(/[^a-z0-9\s']/g, ' ').replace(/\s+/g, ' ').trim()
    .split(' ').filter(Boolean).filter((w) => w !== 'bot' && w !== 'bisa' && w !== 'bot-bisa');
}

/** true bila pesan HANYA sapaan/basa-basi (tanpa pertanyaan). */
export function isGreetingOnly(q: string): boolean {
  const words = normalizedWords(q);
  return words.length > 0 && words.length <= 5 && words.every((w) => GREETING_WORDS.has(w));
}

/** true bila pesan HANYA ucapan terima kasih. */
export function isThanksOnly(q: string): boolean {
  const words = normalizedWords(q);
  return words.length > 0 && words.length <= 4 && words.every((w) => THANKS_WORDS.has(w));
}

/** Sapaan lokal Bot-BISA (memakai nama pengunjung bila tersimpan). */
export function cannedGreeting(name: string | null): string {
  return name ? `Halo ${name}! Saya Bot-BISA. Ada yang BISA saya bantu?` : 'Halo! Saya Bot-BISA. Ada yang BISA saya bantu?';
}

/** Ucapan terima kasih lokal Bot-BISA. */
export function cannedThanks(name: string | null): string {
  return name ? `Sama-sama, ${name}! Ada lagi yang BISA saya bantu?` : 'Sama-sama! Ada lagi yang BISA saya bantu?';
}

/**
 * Kata kunci data dashboard — bila muncul, pertanyaan BUKAN identitas
 * (mis. "Siapa nama penghantar dengan tegakan KRITIS terbanyak?" adalah
 * pertanyaan data, bukan "siapa nama kamu?"). Daftar ini HARUS sama dengan
 * IDENTITY_DATA_WORDS di api/assistant.js (backstop server).
 */
const IDENTITY_DATA_WORDS = new Set(['penghantar', 'tegakan', 'pentanahan', 'tower', 'gangguan', 'nko', 'kpi', 'kinerja', 'ultg', 'gardu', 'foto', 'bulan', 'tahun', 'persen', 'total', 'berapa', 'target', 'kritis', 'listrik', 'pln', 'kv', 'ohm', 'data', 'dashboard', 'tren', 'indikator', 'bandingkan', 'jelaskan', 'bagaimana', 'kenapa', 'mengapa', 'trafo', 'kabel', 'petir', 'volt', 'watt', 'section', 'span', 'pohon', 'tebang', 'pangkas', 'rawan', 'lokasi', 'wilayah', 'unit', 'manager', 'pegawai', 'alamat', 'kontak', 'visi', 'misi', 'sejarah', 'berdiri', 'jumlah', 'kapan', 'dimana', 'dimanakah', 'meter', 'bay', 'git', 'sutet', 'sutt', 'pembangkit', 'pelanggan', 'tarif', 'token', 'pulsa', 'tagihan', 'pemadaman', 'jadwal', 'pemeliharaan', 'inspeksi', 'patroli']);

function identityWords(q: string): string[] {
  return String(q || '').toLowerCase().replace(/[^a-z0-9\s']/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
}

/**
 * true bila pesan HANYA pertanyaan identitas Bot-BISA ("Siapa nama kamu?",
 * "Kamu siapa?", "Nama kamu siapa?", "Perkenalkan dirimu", dan varian
 * sejenis). Dijawab lokal seperti sapaan (tanpa LLM) supaya penandaannya
 * benar: chip jawaban umum tampil, tanpa baris "Sumber:" — bug yang
 * ditemukan di preview + produksi PR #26 (jawaban identitas lewat LLM
 * tanpa penanda umum, malah membawa "Sumber: NKO 11.NOV"). Bukan
 * identitas bila mengandung kata data ("Siapa nama penghantar...") atau
 * menanyakan nama pengunjung sendiri ("Siapa nama saya?").
 */
export function isIdentityOnly(q: string): boolean {
  const words = identityWords(q);
  if (words.length === 0 || words.length > 8) return false;
  const has = (w: string) => words.includes(w);
  const nameWord = has('nama') || has('namanya') || has('namamu');
  const youWord = has('kamu') || has('anda') || has('dirimu');
  const anchor =
    has('perkenalkan') || has('kenalkan') || has('kenalin') ||
    (has('siapa') && (youWord || nameWord)) ||
    (nameWord && (youWord || has('bot') || has('mu')));
  if (!anchor) return false;
  if (words.some((w) => IDENTITY_DATA_WORDS.has(w))) return false;
  if ((has('saya') || has('aku') || has('gue') || has('ku')) && !youWord) return false;
  return true;
}

/** Jawaban identitas canned Bot-BISA — teks persis jawaban yang terbukti
 *  benar di produksi PR #26 (hanya penandaannya yang diperbaiki). */
export function cannedIdentity(): string {
  return 'Bot-BISA, asisten UPT Bengkulu — BISA = Berakhlak, Inovatif, Sinergi, Andal. Siap bantu soal data dashboard atau tanya umum.';
}

/**
 * Gambar sederhana Bot-BISA (PR #28) — deteksi permintaan gambar
 * EKSPLISIT saja. Pola kata kerja + kata benda gambar ("buatkan gambar
 * trafo", "gambarkan menara", "buatkan ilustrasi gardu"). Sengaja TIDAK
 * memakai bentuk telanjang "gambar X" di awal kalimat ("Gambar di galeri
 * ada berapa?") — itu pertanyaan data tentang galeri, bukan perintah
 * menggambar; salah klasifikasi di situ berarti pertanyaan data berubah
 * jadi gambar berbayar. Bila ragu, pertanyaan tetap jadi teks — pengguna
 * bisa mengulang dengan "buatkan gambar...".
 */
export const IMAGE_CHIP_LABEL = 'Gambar dibuat AI — bukan data dashboard';

const IMAGE_NOUN = '(gambar|ilustrasi|foto|lukisan|sketsa|diagram)(nya)?';
const IMAGE_PATTERNS: RegExp[] = [
  new RegExp(`buatkan\\s+(saya\\s+)?${IMAGE_NOUN}\\b`),
  new RegExp(`buat\\s+${IMAGE_NOUN}\\b`),
  new RegExp(`buatlah\\s+${IMAGE_NOUN}\\b`),
  /\bgambarkan\b/,
  new RegExp(`generate\\s+${IMAGE_NOUN}\\b`),
];

export function isImageRequest(q: string): boolean {
  const text = String(q || '').toLowerCase();
  return IMAGE_PATTERNS.some((re) => re.test(text));
}

/**
 * Batas harian gambar PER PERANGKAT (PR #28, pengaman biaya) — pola
 * localStorage yang sama seperti memori nama (assistant-memory.ts):
 * kunci `upt-assistant-gambar-harian-v1` berisi { date, count }.
 * Dihitung HANYA bila gambar berhasil dibuat (gagal/timeout tidak
 * memakan kuota — lihat recordImageMade, dipanggil setelah askImage
 * berhasil). Server membatasi terpisah (5/menit + 20/jam + 20/hari per
 * IP, lihat api/gambar.js) — batas perangkat ini yang utama.
 */
export const IMAGE_DAILY_LIMIT = 5;
const IMAGE_COUNT_KEY = 'upt-assistant-gambar-harian-v1';
export const IMAGE_LIMIT_MESSAGE = `Batas gambar hari ini (${IMAGE_DAILY_LIMIT} gambar) sudah tercapai. Coba lagi besok ya!`;

export function gambarCountToday(): number {
  try {
    const raw = localStorage.getItem(IMAGE_COUNT_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.date !== todayId() || typeof parsed.count !== 'number') return 0;
    return Math.max(0, parsed.count);
  } catch {
    return 0;
  }
}

export function canRequestImage(): boolean {
  return gambarCountToday() < IMAGE_DAILY_LIMIT;
}

/** Catat SATU gambar yang berhasil dibuat hari ini (hanya setelah sukses). */
export function recordImageMade(): void {
  try {
    const next = gambarCountToday() + 1;
    localStorage.setItem(IMAGE_COUNT_KEY, JSON.stringify({ date: todayId(), count: next }));
  } catch { /* abaikan — kuota sekadar tidak tercatat */ }
}

export interface ImageResult {
  image: string; // data URL (image/png atau image/jpeg, base64)
  model: string;
}

/** Pesan galat saat pembuatan gambar melewati batas tunggu klien. */
export const IMAGE_TIMEOUT_MESSAGE = 'Pembuatan gambar memakan waktu terlalu lama — coba lagi sebentar lagi.';

/** Minta 1 gambar ke /api/gambar — prompt dikirim apa adanya (maks.
 *  500 karakter, sudah dibatasi input + divalidasi server). Batas tunggu
 *  sama dengan pertanyaan teks (59 dtk) — server membatasi 50 dtk untuk
 *  1 percobaan, di bawah maxDuration 60 dtk. */
export async function askImage(prompt: string): Promise<ImageResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ASK_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch('/api/gambar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e && (e as any).name === 'AbortError') throw new Error(IMAGE_TIMEOUT_MESSAGE);
    throw e;
  }
  clearTimeout(timer);
  let data: any = null;
  try { data = await res.json(); } catch { /* abaikan */ }
  if (!res.ok) {
    throw new Error(errorMessage(data, res.status));
  }
  if (!data || typeof data.image !== 'string' || !data.image.startsWith('data:image/')) {
    throw new Error('Respons gambar tidak valid');
  }
  return { image: data.image, model: typeof data.model === 'string' ? data.model : '' };
}

/** Kirim pertanyaan + konteks halaman aktif + ringkasan global + riwayat (maks 6 pesan). */
export async function askAssistant(question: string, history: ChatMsg[]): Promise<AskResult> {
  const pathname = window.location.pathname;
  const page = routeToPage(pathname);
  // Konteks halaman aktif dari registry halaman; bila halaman belum
  // mendaftarkannya (deep link, data masih loading), pakai konteks
  // preload/snapshot halaman ini supaya pertanyaan tetap bisa dijawab
  // (server menolak konteks kosong tanpa memanggil LLM).
  const pageCtx = getAssistantContext(page) ?? getPreloadContext(page);
  // Konteks = halaman aktif (detail) + ringkasan global halaman lain
  // (visited > preload > snapshot, urutan prioritas GLOBAL_ORDER).
  // Bila total melewati batas server (16 KB), buang entri global dari
  // halaman terakhir dulu (galeri) — konteks halaman aktif tidak pernah
  // dipotong. Batas klien 15 KB memberi margin untuk perbedaan hitung
  // byte/karakter.
  // Nama pengunjung (bila tersimpan di perangkat) ikut sebagai field
  // "namaPengunjung" supaya model bisa menyapa dengan nama (lihat ATURAN 0
  // system prompt) — nama TIDAK dipakai untuk hal lain.
  const visitorName = loadVisitorName();
  const global = buildGlobalSummary(page);
  // Bila konteks halaman aktif belum ada sama sekali tapi ringkasan global
  // halaman lain sudah siap (preload/snapshot), kirim konteks minimal
  // halaman ini + global — server menolak konteks null tanpa memanggil
  // LLM, padahal jawabannya ada di global.
  const context: (AssistantContext & { global?: GlobalSummaryEntry[]; namaPengunjung?: string }) | null = pageCtx
    ? { ...pageCtx, global, ...(visitorName ? { namaPengunjung: visitorName } : {}) }
    : global.length > 0
      ? { page, ringkasan: {}, sumber: [], diakses: todayId(), global, ...(visitorName ? { namaPengunjung: visitorName } : {}) }
      : null;
  if (context) {
    while (JSON.stringify(context).length > 15 * 1024 && (context.global?.length ?? 0) > 0) {
      context.global!.pop();
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ASK_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch('/api/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        page: page ?? pathname,
        question,
        context,
        history: history
          .filter((m) => !m.error)
          .slice(-6)
          .map((m) => ({ role: m.role, content: m.content })),
      }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    // Abort klien (melewati 59 dtk) -> pesan galat yang sama dengan galat
    // server, bukan "AbortError" mentah. Galat jaringan lain diteruskan.
    if (e && (e as any).name === 'AbortError') throw new Error(ASK_TIMEOUT_MESSAGE);
    throw e;
  }
  clearTimeout(timer);
  let data: any = null;
  try { data = await res.json(); } catch { /* abaikan */ }
  if (!res.ok) {
    throw new Error(errorMessage(data, res.status));
  }
  if (data && typeof data.answer !== 'string') {
    // Jangan pernah menampilkan "[object Object]": jawaban non-string adalah
    // respons tak valid — tampilkan sebagai galat yang terbaca, bukan objek.
    throw new Error('Respons AI tidak valid');
  }
  return {
    answer: data.answer || '',
    sources: Array.isArray(data.sources) ? data.sources : [],
    provider: String(data.provider || ''),
    providerLabel: typeof data.providerLabel === 'string' ? data.providerLabel : undefined,
    fromFaq: data.fromFaq === true,
    // Flag server diutamakan; penanda di teks sebagai cadangan (mis. bila
    // respons lewat jalur lama tanpa flag).
    isGeneral: data.isGeneral === true || isGeneralAnswer(data.answer || ''),
  };
}

/**
 * Vote up/down untuk satu jawaban — Inkubasi 2. Dikirim lewat POST
 * /api/assistant yang sama (action:'vote', BUKAN endpoint baru); vote
 * dicatat server-side sebagai baris log (kolom vote). Mengembalikan false
 * bila gagal (UI sudah optimistis — kegagalan vote tidak mengganggu chat).
 * Vote TIDAK makan kuota tanya (server membatasinya terpisah: 10/menit/IP).
 */
export interface VoteMeta {
  question: string;
  vote: 'up' | 'down';
  page?: string;
  answered?: boolean;
  fromFaq?: boolean;
  provider?: string;
  answer?: string;
}

export async function sendVote(meta: VoteMeta): Promise<boolean> {
  try {
    const res = await fetch('/api/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'vote', ...meta }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * "Pertanyaan populer" bersama — Inkubasi 2. Dibaca dari GET /api/assistant
 * (pola tab FAQ Sheet yang sudah ditinjau admin, bila Sheet terkonfigurasi).
 * [] bila tidak ada -> widget memakai fallback Inkubasi 1 (pola FAQ statis
 * + frekuensi perangkat lokal).
 */
export async function fetchServerPopular(): Promise<string[]> {
  try {
    const res = await fetch('/api/assistant', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.popular)
      ? (data.popular as unknown[]).filter((s): s is string => typeof s === 'string').slice(0, 3)
      : [];
  } catch {
    return [];
  }
}

/**
 * Indeks kemampuan per halaman — Inkubasi 1, §5.1. Kontrak, bukan brosur:
 * status Live berarti context builder halaman itu ada; Galeri "Terbatas"
 * karena hanya berisi foto (tanpa angka kinerja).
 */
export interface PageCapability {
  page: AssistantContext['page'];
  label: string;
  route: string;
  bisa: string;
  contoh: string[];
  status: 'Live' | 'Terbatas';
}

export const PAGE_CAPABILITIES: PageCapability[] = [
  { page: 'beranda', label: 'Beranda', route: '/', bisa: 'NKO bulan berjalan, KPI utama, gangguan OPEN', contoh: ['NKO bulan ini berapa?', 'Berapa gangguan yang masih OPEN?'], status: 'Live' },
  { page: 'dashboard', label: 'Dashboard', route: '/dashboard', bisa: 'NKO + status KPI (BAIK/MASALAH), gangguan bulan ini', contoh: ['KPI apa saja yang MASALAH?', 'Berapa gangguan OPEN saat ini?'], status: 'Live' },
  { page: 'kinerja', label: 'Kinerja NKO', route: '/kinerja', bisa: 'NKO per KPI: nilai, target, %, status, tren', contoh: ['Indikator apa saja yang berstatus MASALAH?', 'Bagaimana tren NKO tahun ini?'], status: 'Live' },
  { page: 'tegakan', label: 'Tegakan (NS)', route: '/tegakan', bisa: 'Total tegakan per status, 5 penghantar teratas', contoh: ['Berapa total tegakan KRITIS?', 'Penghantar mana yang paling banyak tegakan KRITIS?'], status: 'Live' },
  { page: 'penebangan', label: 'Penebangan', route: '/penebangan', bisa: 'Rekap per ULTG/tahun, tebang/pangkas', contoh: ['Berapa total penebangan tahun ini?', 'Berapa pohon KRITIS yang belum ditebang?'], status: 'Live' },
  { page: 'kerawanan', label: 'Kerawanan', route: '/kerawanan', bisa: 'Titik rawan per jenis/ULTG, Kritis Mayor', contoh: ['Berapa tower rawan petir?', 'Berapa tower berstatus Kritis Mayor?'], status: 'Live' },
  { page: 'gangguan', label: 'Gangguan', route: '/gangguan', bisa: 'Rekap gangguan per bulan/penghantar/penyebab, OPEN/overdue', contoh: ['Berapa gangguan OPEN saat ini?', 'Penyebab gangguan terbanyak apa?'], status: 'Live' },
  { page: 'pentanahan', label: 'Pentanahan (NS)', route: '/pentanahan', bisa: 'BAIK/BURUK (SKDIR) per tahun/ULTG/penghantar, % realisasi, belum diukur', contoh: ['Berapa tower pentanahan yang BURUK tahun ini?', 'Berapa % realisasi pentanahan tahun ini?'], status: 'Live' },
  { page: 'hi-transmisi', label: 'HI Transmisi (NS)', route: '/hi-transmisi', bisa: 'HI Tower/Span per snapshot, KRITIS/WASPADA/AMAN per penghantar, tren HI', contoh: ['HI Transmisi berapa persen?', 'Penghantar mana yang HI-nya paling rendah?'], status: 'Live' },
  { page: 'cui', label: 'CUI (NS)', route: '/cui', bisa: 'Climb Up Inspection per tahun: bay AMAN/WASPADA/KRITIS, anomali, realisasi vs target per penghantar', contoh: ['Berapa bay CUI yang KRITIS tahun ini?', 'Berapa % realisasi CUI vs target?'], status: 'Live' },
  { page: 'thermovisi', label: 'Thermovisi (NS)', route: '/thermovisi', bisa: 'Titik ukur suhu per tahun: BAIK/PERIKSA SAAT HAR/PERBAIKI/DARURAT per penghantar', contoh: ['Berapa titik thermovisi yang DARURAT tahun ini?', 'Berapa % titik thermovisi yang BAIK tahun ini?'], status: 'Live' },
  { page: 'ultg', label: 'ULTG', route: '/ultg', bisa: 'Rekap gangguan per ULTG, event terbaru', contoh: ['Berapa total gangguan bulan ini?', 'Penghantar mana yang paling sering gangguan bulan ini?'], status: 'Live' },
  { page: 'galeri', label: 'Galeri', route: '/galeri', bisa: 'Hanya foto (judul + bidang)', contoh: ['Ada berapa foto bulan ini?', 'Bidang apa yang paling banyak fotonya?'], status: 'Terbatas' },
];

/**
 * Saran dinamis dari konteks halaman yang benar-benar dimuat — Inkubasi 1,
 * §5.2 + Lampiran C. Template deterministik (tanpa LLM, tidak mengarang):
 * aturan per halaman dari field ringkasan, lalu dilengkapi dari daftar
 * statis bila kurang dari 3. Tanpa konteks -> daftar statis.
 */
export function dynamicSuggestions(ctx: AssistantContext | null, page: AssistantContext['page']): string[] {
  const out: string[] = [];
  const push = (s: string) => { if (s && !out.includes(s)) out.push(s); };
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const has = (v: unknown): boolean => { const n = num(v); return n !== null && n > 0; };
  const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
  const r = ctx?.ringkasan ?? {};
  const f = ctx?.filter ?? {};
  if (ctx) {
    switch (page) {
      case 'dashboard':
      case 'beranda': {
        const st = (r.statusKpi ?? {}) as Record<string, unknown>;
        if (num(r.nko110) != null) push('NKO bulan ini berapa?');
        if (has(st.MASALAH)) push('KPI apa saja yang MASALAH bulan ini?');
        if (has(r.gangguanOpenUpt)) push('Berapa gangguan yang masih OPEN?');
        break;
      }
      case 'kinerja': {
        const st = (r.statusKpi ?? {}) as Record<string, unknown>;
        if (has(st.MASALAH)) push('Indikator apa saja yang berstatus MASALAH?');
        if (num(r.nko110) != null) push('NKO bulan ini berapa?');
        if (arr(r.trenNko110).length > 1) push('Bagaimana tren NKO tahun ini?');
        break;
      }
      case 'tegakan': {
        const top = arr(r.teratasKritis);
        if (top.length > 0) push('Penghantar mana yang paling banyak tegakan KRITIS?');
        if (top.length > 0 && typeof top[0]?.penghantar === 'string') push(`Berapa tegakan KRITIS di ${top[0].penghantar}?`);
        const ps = (r.perStatus ?? {}) as Record<string, unknown>;
        if (has(ps.KRITIS)) push('Berapa total tegakan KRITIS?');
        break;
      }
      case 'penebangan': {
        if (num(r.total) != null) push('Berapa total penebangan tahun ini?');
        if (has(r.kritis)) push('Berapa pohon KRITIS yang belum ditebang?');
        if (arr(r.teratasSection).length > 0) push('Section mana yang paling banyak penebangan?');
        break;
      }
      case 'kerawanan': {
        if (has(r.gangguanPetir)) push('Berapa tower rawan petir?');
        if (has(r.kritisMayor)) push('Berapa tower berstatus Kritis Mayor?');
        if (arr(r.perPhtTeratas).length > 0) push('Penghantar mana yang paling banyak tower rawan?');
        break;
      }
      case 'gangguan': {
        if (has(r.openUpt)) push('Berapa gangguan OPEN saat ini?');
        if (arr(r.perPenyebab).length > 0) push('Penyebab gangguan terbanyak apa?');
        if (arr(r.perTahun).length > 1) push('Tahun berapa gangguan terbanyak?');
        break;
      }
      case 'pentanahan': {
        const thn = ctx.tahun ? ` ${ctx.tahun}` : '';
        if (typeof f.ultg === 'string' && f.ultg) push(`Berapa % realisasi${thn} di ULTG ${f.ultg}?`);
        if (has(r.belumDiukur)) push('Berapa tower yang belum diukur tahun ini?');
        if (arr(r.terburuk).length > 0) push('Tower mana yang nilai pentanahannya paling tinggi?');
        if (has(r.buruk)) push('Berapa tower pentanahan yang BURUK tahun ini?');
        break;
      }
      case 'hi-transmisi': {
        if (num(r.hiTower) != null) push('HI Transmisi berapa persen?');
        if (arr(r.phtTerendah).length > 0) push('Penghantar mana yang HI-nya paling rendah?');
        if (has(r.kritis)) push('Berapa tower berstatus KRITIS?');
        break;
      }
      case 'cui': {
        if (has(r.kritis)) push('Berapa bay CUI yang KRITIS tahun ini?');
        if (has(r.totalAnomali)) push('Berapa total anomali CUI tahun ini?');
        if (num(r.persenRealisasiTarget) != null) push('Berapa % realisasi CUI vs target?');
        break;
      }
      case 'thermovisi': {
        if (has(r.darurat)) push('Berapa titik thermovisi yang DARURAT tahun ini?');
        if (num(r.persenBaik) != null) push('Berapa % titik thermovisi yang BAIK tahun ini?');
        if (has(r.perbaiki3Bln) || has(r.perbaiki1Bln)) push('Berapa titik thermovisi yang harus diperbaiki?');
        break;
      }
      case 'ultg': {
        if (num(r.totalGangguan) != null) push('Berapa total gangguan bulan ini?');
        if (num(r.trip) != null || num(r.reclose) != null) push('Berapa gangguan Trip dan Reclose bulan ini?');
        if (arr(r.penghantarTersering).length > 0) push('Penghantar mana yang paling sering gangguan bulan ini?');
        break;
      }
      case 'galeri': {
        if (num(r.totalFoto) != null) push('Ada berapa foto bulan ini?');
        if (arr(r.perBidang).length > 0) push('Bidang apa yang paling banyak fotonya?');
        break;
      }
    }
  }
  for (const s of SUGGESTED_QUESTIONS[page]) { if (out.length >= 3) break; push(s); }
  return out.slice(0, 3);
}
