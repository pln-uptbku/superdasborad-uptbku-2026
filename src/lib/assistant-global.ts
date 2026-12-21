// Ringkasan global SEMUA halaman — preload + snapshot tersimpan (PR #31,
// opsi A+B pilihan user 15 Des 2026).
//
// Masalah (batas Fase 1 PR #25, terbukti di produksi 15 Des 2026): ringkasan
// lintas halaman hanya berisi halaman yang SUDAH dikunjungi di sesi itu —
// tanya data Pentanahan/Penebangan/Kerawanan dari Beranda tanpa mampir dulu
// dijawab "Tidak ada di data dashboard".
//
// A (preload): saat panel Bot-BISA dibuka, semua sumber data dimuat di latar
// belakang (AiAssistant memanggil ensure() 9 SourceKey), lalu builder murni
// di file ini membangun konteks headline tiap halaman LANGSUNG dari data
// sumber — tanpa komponen halaman, dengan filter default halaman itu
// (bulan/tahun terbaru, semua filter "Semua"). Angka dari parser/loader yang
// SAMA dengan yang dirender halaman; agregasi kecil yang tinggal di komponen
// halaman (statusCounts, sumJml, sliceTarget, dst.) direplikasi persis di
// sini — mengimpor modul halaman akan menarik recharts + membatalkan lazy
// loading halaman, jadi replikasi adalah pilihan yang disengaja. Tiap
// replikasi ditandai komentar asal file-nya; bila rumus halaman berubah,
// ubah juga di sini (unit test fix31 menjaga angkanya).
//
// B (snapshot): ringkasan headline per halaman disimpan di localStorage
// perangkat (kunci berversi, kedaluwarsa 7 hari per entri) supaya lintas
// halaman langsung bisa sesudah reload, sebelum preload selesai. Hanya
// ringkasan headline + sumber + tanggal akses + tahun — TANPA nilai filter,
// TANPA nama pengunjung, tanpa PII. Pola penyimpanan mengikuti
// assistant-memory.ts (try/catch, abaikan bila localStorage tidak tersedia).
//
// Presedensi gabungan ada di assistant.ts (buildGlobalSummary):
// halaman yang sudah dikunjungi (filter aktif) > preload live > snapshot.
import { fetchGrid, listTabs, MONTHS_LONG, MONTHS_SHORT, pentanahanTabs, SHEETS } from './sheets';
import { buildPentanahanYear, cuiDefaultYear, cuiHeadline, cuiTargetOf, hiHeadline, pctOf, summarizeCui, summarizeThermovisi, TEG_STATUSES, thermovisiDefaultYear, thermovisiHeadline } from './parsers';
import type {
  GangguanRow, KerawananRow, NkoMonth, NkoRow, PenebanganRow,
  CuiData, HiTransmisiData, PentanahanTower, ThermovisiData, PentanahanYearData, TegakanRow,
} from './parsers';
import { parseAset, parseRekap } from './ultg';
import type { Ultg as UltgName } from './ultg';
import type {
  GaleriData, GaleriPhoto, GangguanData, KerawananData, NkoData,
  PenebanganData, PentanahanData, SourceKey, TegakanData,
} from './data';
import type { AssistantContext } from './assistant';

type Page = AssistantContext['page'];

/** Semua sumber DataProvider — di-ensure() saat panel bot dibuka (A). */
export const ALL_SOURCE_KEYS: SourceKey[] = [
  'nko', 'tegakan', 'penebangan', 'kerawanan', 'kerawananMap',
  'gangguan', 'rekapGangguan', 'galeri', 'pentanahan', 'hiTransmisi', 'cui', 'thermovisi',
];

/** Data sumber yang sudah termuat (status ok) — bahan builder sinkron. */
export interface PreloadSources {
  nko?: NkoData;
  tegakan?: TegakanData;
  penebangan?: PenebanganData;
  kerawanan?: KerawananData;
  kerawananMap?: KerawananData;
  gangguan?: GangguanData;
  pentanahan?: PentanahanData;
  hiTransmisi?: HiTransmisiData;
  cui?: CuiData;
  thermovisi?: ThermovisiData;
  galeri?: GaleriData;
}

// Sama dengan todayId() di assistant.ts — diduplikasi 1 baris supaya modul
// ini tidak mengimpor runtime assistant.ts (assistant.ts mengimpor snapshot
// dari sini; impor dua arah runtime = siklus).
const todayId = (): string => new Date().toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* Replikasi agregasi halaman (persis; lihat catatan kepala file)      */
/* ------------------------------------------------------------------ */

// Asal: src/pages/Kinerja.tsx (indicatorsOf/statusCounts/lowestProblem).
const indicatorsOf = (m: NkoMonth) => m.rows.filter((r) => r.kind === 'indicator');
function statusCounts(m: NkoMonth) {
  const ind = indicatorsOf(m).filter((r) => !r.penalty);
  return { BAIK: ind.filter((r) => r.status === 'BAIK').length, MASALAH: ind.filter((r) => r.status === 'MASALAH').length, 'HATI-HATI': ind.filter((r) => r.status === 'HATI-HATI').length };
}
function lowestProblem(m: NkoMonth): NkoRow | null {
  const bad = indicatorsOf(m).filter((r) => r.status === 'MASALAH' || r.status === 'HATI-HATI');
  if (!bad.length) return null;
  return bad.sort((a, b) => (pctOf(a) ?? 0) - (pctOf(b) ?? 0))[0];
}
const statusKpiOf = (m: NkoMonth) => {
  const c = statusCounts(m);
  return { BAIK: c.BAIK ?? 0, MASALAH: c.MASALAH ?? 0, HATI_HATI: c['HATI-HATI'] ?? 0 };
};

// Asal: src/components/ui.tsx (groupSum/uniq).
function groupSum<T>(rows: T[], key: (r: T) => string, val: (r: T) => number = () => 1) {
  const m = new Map<string, number>();
  for (const r of rows) { const k = key(r) || '-'; m.set(k, (m.get(k) ?? 0) + val(r)); }
  return [...m.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
}
const uniq = (arr: string[]) => [...new Set(arr.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'id', { numeric: true }));

// Asal: src/pages/Tegakan.tsx (sumJml/majorityUltg).
const sumJml = (rows: TegakanRow[], status?: string) => rows.reduce((a, r) => a + (!status || r.status === status ? r.jml : 0), 0);
function majorityUltg(rows: TegakanRow[]): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = counts.get(r.pht) ?? new Map<string, number>();
    m.set(r.ultg, (m.get(r.ultg) ?? 0) + 1);
    counts.set(r.pht, m);
  }
  const out = new Map<string, string>();
  for (const [pht, m] of counts) {
    let best = '', bestN = -1;
    for (const [u, n] of m) if (n > bestN) { best = u; bestN = n; }
    out.set(pht, best);
  }
  return out;
}

// Asal: src/pages/Penebangan.tsx (penebanganYear).
function penebanganYear(rows: PenebanganRow[], year: number) {
  const r = rows.filter((x) => x.tahun === year);
  const sum = (f: (x: PenebanganRow) => boolean) => r.filter(f).reduce((a, x) => a + x.jumlah, 0);
  return { total: sum(() => true), tebang: sum((x) => x.tindakan.includes('TEBANG')), pangkas: sum((x) => x.tindakan.includes('PANGKAS')), records: r.length, kritis: sum((x) => x.status.includes('KRITIS')) };
}

// Asal: src/pages/Kerawanan.tsx (subset kunci K + has).
const KER = {
  petir: 'DATA GANGGUAN|PETIR', temuanPetir: 'DATA GANGGUAN|TEMUAN PETIR',
  hewan: 'DATA GANGGUAN|HEWAN', pohon: 'DATA GANGGUAN|POHON',
  rawan: 'PETA KERAWANAN|ADA / TIDAK', stTower: 'ANOMALI DARI NEW SRINTAMI|STATUS TOWER',
};
const kerHas = (v: string) => !!v && !v.startsWith('#') && v !== '-' && v.toUpperCase() !== 'FALSE' && v !== '0';

// Asal: src/pages/Pentanahan.tsx (sliceTarget).
function sliceTarget(y: PentanahanYearData, ultg: string, pht: string) {
  const inSlice = (t: PentanahanTower) =>
    (ultg === 'Semua' || t.ultg === ultg) && (pht === 'Semua' || t.pht === pht);
  const measured = y.towers.filter(inSlice).length;
  const perPht = new Map<string, { tot: number; in: number }>();
  for (const t of y.towers) {
    const o = perPht.get(t.phtKey) ?? { tot: 0, in: 0 };
    o.tot += 1;
    if (inSlice(t)) o.in += 1;
    perPht.set(t.phtKey, o);
  }
  let target = 0;
  let unalloc = 0;
  const unallocPht: string[] = [];
  for (const r of y.rekap) {
    const o = perPht.get(r.phtKey);
    const mTot = o?.tot ?? 0;
    const mIn = o?.in ?? 0;
    if (mTot > 0) target += (r.target * mIn) / mTot;
    else if (pht === 'Semua' || r.pht === pht) {
      if (ultg === 'Semua') target += r.target;
      else { unalloc += r.target; unallocPht.push(r.pht); }
    }
  }
  const targetR = Math.round(target);
  return { target: targetR, measured, belum: Math.max(0, targetR - measured), pct: targetR ? (measured / targetR) * 100 : 0, unalloc, unallocPht };
}

// Asal: src/pages/Galeri.tsx (BULAN/monthLabel/title/cap).
const GAL_BULAN = ['', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const galMonthLabel = (n: string) => { const m = n.match(/^(\d{4})\.(\d{2})/); return m ? `${GAL_BULAN[+m[2]]} ${m[1]}` : n; };
const galTitle = (n: string) => n.replace(/\.[a-z0-9]+$/i, '').replace(/\s+/g, ' ').trim();
const galCap = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\b(K3|Pdkb|Ultg|Keu)\b/gi, (w) => w.toUpperCase());

// Asal: src/pages/Ultg.tsx (LONG).
const ULTG_LONG = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

/* ------------------------------------------------------------------ */
/* Builder sinkron dari data sumber (filter default tiap halaman)      */
/* ------------------------------------------------------------------ */

function buildBeranda(src: PreloadSources): AssistantContext | null {
  const months = src.nko?.months ?? [];
  const m = months[months.length - 1];
  if (!m) return null;
  const year = new Date().getFullYear();
  const gRows = src.gangguan?.rows ?? [];
  const counts = statusCounts(m);
  const lowProb = lowestProblem(m);
  return {
    page: 'beranda',
    tahun: year,
    filter: { bulan: `${MONTHS_LONG[m.monthNo - 1]} ${year}` },
    ringkasan: {
      bulan: MONTHS_LONG[m.monthNo - 1],
      nko110: m.total110 != null ? Math.min(110, m.total110) : null,
      nko100: m.total100 ?? null,
      statusKpi: statusKpiOf(m),
      totalIndikator: counts.BAIK + counts.MASALAH + counts['HATI-HATI'],
      kinerjaTerendah: lowProb ? { nama: lowProb.name, nilai110: lowProb.pct110, status: lowProb.status } : null,
      gangguanTotal: gRows.length,
      gangguanOpenUpt: gRows.filter((r) => r.statusUpt === 'OPEN').length,
      aset: { garduInduk: 15, sirkit: 33, trafo: '34 unit / 2.475 MVA', ultg: ['LAHAT', 'PEKALONGAN'], tower: '2.424 buah / 1.582,72 kms', pegawai: '90 pegawai + 247 TAD' },
    },
    sumber: [`NKO ${m.tab}`, 'UPTBKU (gangguan)'],
    diakses: todayId(),
  };
}

function buildDashboard(src: PreloadSources): AssistantContext | null {
  const months = src.nko?.months ?? [];
  const m = months[months.length - 1];
  if (!m) return null;
  const year = new Date().getFullYear();
  const rows: GangguanRow[] = src.gangguan?.rows ?? [];
  const p = src.penebangan ? penebanganYear(src.penebangan.rows, year) : null;
  const tRows = src.tegakan?.rows;
  const low = lowestProblem(m);
  return {
    page: 'dashboard',
    tahun: year,
    filter: { bulan: `${MONTHS_LONG[m.monthNo - 1]} ${year}` },
    ringkasan: {
      bulan: MONTHS_LONG[m.monthNo - 1],
      nko110: m.total110 != null ? Math.min(110, m.total110) : null,
      nko100: m.total100 ?? null,
      statusKpi: statusKpiOf(m),
      totalGangguan: rows.length,
      gangguanTahunBerjalan: rows.filter((r) => (r.tahun || String(r.tanggal?.getFullYear() ?? '')).trim() === String(year)).length,
      gangguanOpenUpt: rows.filter((r) => r.statusUpt === 'OPEN').length,
      gangguanOverdue: rows.filter((r) => r.overdueUpt || r.overdueFois).length,
      penebangan: p ? { total: p.total, tebang: p.tebang, pangkas: p.pangkas, record: p.records } : null,
      tegakanKritis: tRows ? sumJml(tRows, 'KRITIS') : null,
      tegakanTotal: tRows ? sumJml(tRows) : null,
      kinerjaTerendah: low ? { nama: low.name, nilai: pctOf(low), status: low.status } : null,
    },
    sumber: [`NKO ${m.monthNo}.${MONTHS_SHORT[m.monthNo - 1]}`, 'UPTBKU (gangguan)', 'TARIKAN NEW SRINTAMI (tegakan)'],
    diakses: todayId(),
  };
}

function buildKinerja(src: PreloadSources): AssistantContext | null {
  const months = src.nko?.months ?? [];
  const m = months[months.length - 1];
  if (!m) return null;
  const year = new Date().getFullYear();
  const ind = indicatorsOf(m).filter((r) => !r.penalty);
  const nonBaik = ind.filter((r) => r.status !== 'BAIK');
  const low = lowestProblem(m);
  return {
    page: 'kinerja',
    tahun: year,
    filter: { bulan: `${MONTHS_LONG[m.monthNo - 1]} ${year}` },
    ringkasan: {
      bulan: MONTHS_LONG[m.monthNo - 1],
      nko110: m.total110 != null ? Math.min(110, m.total110) : null,
      nko100: m.total100 ?? null,
      statusKpi: statusKpiOf(m),
      indikatorBermasalah: nonBaik.map((r) => ({ nama: r.name, persen110: r.pct110, nilai110: r.nilai110, status: r.status })),
      kinerjaMerah: m.merah.map((r) => ({ indikator: r.indikator, penyebab: r.penyebab, status: r.status, tindakLanjut: r.lastProgress })),
      kinerjaTerendah: low ? { nama: low.name, nilai110: low.pct110, status: low.status } : null,
      trenNko110: months.map((x) => ({ bulan: MONTHS_SHORT[x.monthNo - 1], nilai: x.total110 != null ? Math.min(110, x.total110) : null })),
    },
    sumber: [`NKO ${m.tab}`],
    diakses: todayId(),
  };
}

function buildTegakan(src: PreloadSources): AssistantContext | null {
  const rows = src.tegakan?.rows;
  if (!rows) return null;
  const perStatus: Record<string, number> = {};
  for (const s of TEG_STATUSES) perStatus[s] = sumJml(rows, s);
  const ultgByPht = majorityUltg(rows);
  const mm = new Map<string, { ultg: string; NORMAL: number; BAHAYA_II: number; BAHAYA_I: number; KRITIS: number; total: number }>();
  for (const r of rows) {
    const o = mm.get(r.pht) ?? { ultg: ultgByPht.get(r.pht) ?? r.ultg, NORMAL: 0, BAHAYA_II: 0, BAHAYA_I: 0, KRITIS: 0, total: 0 };
    o[r.status as 'NORMAL' | 'BAHAYA_II' | 'BAHAYA_I' | 'KRITIS'] += r.jml;
    o.total += r.jml;
    mm.set(r.pht, o);
  }
  const perPht = [...mm.entries()].sort((a, b) => b[1].KRITIS - a[1].KRITIS || b[1].total - a[1].total);
  return {
    page: 'tegakan',
    filter: { ultg: 'Semua', status: 'Semua', tipe: 'Semua', posisi: 'Semua', penghantar: 'Semua', pencarian: '—' },
    ringkasan: {
      totalTegakan: sumJml(rows),
      record: rows.length,
      perStatus,
      teratasKritis: perPht.slice(0, 5).map(([pht, v]) => ({ penghantar: pht, ultg: v.ultg, kritis: v.KRITIS, total: v.total })),
    },
    sumber: ['TARIKAN NEW SRINTAMI'],
    diakses: todayId(),
  };
}

function buildPenebangan(src: PreloadSources): AssistantContext | null {
  const all = src.penebangan?.rows;
  if (!all) return null;
  // Default halaman: wilayah UPT, status Semua, tahun berjalan bila ada
  // datanya, kalau tidak tahun terakhir yang tersedia.
  const years = uniq(all.map((r) => String(r.tahun)));
  const curYear = String(new Date().getFullYear());
  const year = years.includes(curYear) ? curYear : years[years.length - 1] ?? 'Semua';
  const rows = all.filter((r) => year === 'Semua' || String(r.tahun) === year);
  // tt halaman: agregasi harian — hanya baris bertanggal; PANGKAS bila
  // tindakan mengandung PANGKAS, selain itu TEBANG.
  let tebang = 0;
  let pangkas = 0;
  for (const x of rows) {
    if (!x.tanggal) continue;
    if (x.tindakan.includes('PANGKAS')) pangkas += x.jumlah;
    else tebang += x.jumlah;
  }
  const perYear = years.map((y) => {
    const r = all.filter((x) => String(x.tahun) === y);
    return { tahun: y, PEKALONGAN: r.filter((x) => x.ultg === 'PEKALONGAN').reduce((a, x) => a + x.jumlah, 0), LAHAT: r.filter((x) => x.ultg === 'LAHAT').reduce((a, x) => a + x.jumlah, 0) };
  });
  const perSection = groupSum(rows, (r) => r.section, (r) => r.jumlah).slice(0, 15);
  const statusDist = groupSum(rows, (r) => r.status, (r) => r.jumlah);
  return {
    page: 'penebangan',
    filter: { wilayah: 'UPT', tahun: year, status: 'Semua' },
    ringkasan: {
      total: rows.reduce((a, x) => a + x.jumlah, 0),
      record: rows.length,
      tebang,
      pangkas,
      kritis: rows.filter((x) => x.status.includes('KRITIS')).reduce((a, x) => a + x.jumlah, 0),
      perTahun: perYear.map((y) => ({ tahun: y.tahun, pekalongan: y.PEKALONGAN, lahat: y.LAHAT })),
      teratasSection: perSection.slice(0, 5).map((d) => ({ section: d.name, jumlah: d.value })),
      distribusiStatus: statusDist.map((d) => ({ status: d.name, jumlah: d.value })),
    },
    sumber: ['ULTG PEKALONGAN 2024-2026', 'ULTG LAHAT 2024-2026'],
    diakses: todayId(),
  };
}

function buildKerawanan(src: PreloadSources): AssistantContext | null {
  // Sumber penuh kerawanan lambat sekali (htmlview ~14 dtk + export penuh
  // ~48 dtk, lihat komentar loader kerawananMap di data.tsx) — headline
  // dibangun dari kerawananMap (kolom A:AD, ~4 dtk) begitu siap, lalu
  // ditimpa sumber penuh bila sudah termuat. Semua kolom headline
  // (ADA/TIDAK, PETIR, TEMUAN PETIR, HEWAN, POHON, STATUS TOWER) berada
  // di dalam A:AD (terverifikasi 15 Des 2026), jadi angkanya identik
  // dengan halaman /kerawanan.
  const scoped: KerawananRow[] | undefined = src.kerawanan?.rows ?? src.kerawananMap?.rows;
  if (!scoped) return null;
  const rawan = scoped.filter((r) => r.get(KER.rawan).toUpperCase() === 'TRUE');
  const petir = scoped.filter((r) => kerHas(r.get(KER.petir)) || kerHas(r.get(KER.temuanPetir)));
  const hewan = scoped.filter((r) => kerHas(r.get(KER.hewan)));
  const pohon = scoped.filter((r) => kerHas(r.get(KER.pohon)));
  const kritis = scoped.filter((r) => r.get(KER.stTower) === 'KRITIS MAYOR');
  const perPht = groupSum(scoped, (r) => r.pht);
  return {
    page: 'kerawanan',
    filter: { ultg: 'Semua', penghantar: 'Semua', pencarian: '—', tab: 'gangguan' },
    ringkasan: {
      totalTower: scoped.length,
      towerRawan: rawan.length,
      gangguanPetir: petir.length,
      gangguanHewan: hewan.length,
      gangguanPohon: pohon.length,
      kritisMayor: kritis.length,
      towerKritisMayor: kritis.slice(0, 6).map((r) => ({ tower: r.tower.replace(/^TOWER\s+/i, ''), penghantar: r.pht, ultg: r.ultg })),
      perPhtTeratas: perPht.slice(0, 10).map((d) => ({ penghantar: d.name, tower: d.value })),
    },
    sumber: ['SELURUH DATA'],
    diakses: todayId(),
  };
}

function buildGangguan(src: PreloadSources): AssistantContext | null {
  const rows = src.gangguan?.rows;
  if (!rows) return null;
  const perYear = uniq(rows.map((r) => r.tahun)).map((y) => ({
    tahun: y,
    CLOSE: rows.filter((r) => r.tahun === y && r.statusUpt === 'CLOSE').length,
    OPEN: rows.filter((r) => r.tahun === y && r.statusUpt === 'OPEN').length,
  }));
  return {
    page: 'gangguan',
    filter: { tab: 'overview', tahun: 'Semua', penyebab: 'Semua', statusUpt: 'Semua', statusFois: 'Semua', pencarian: '—' },
    ringkasan: {
      total: rows.length,
      semuaTahun: rows.length,
      openUpt: rows.filter((r) => r.statusUpt === 'OPEN').length,
      openFois: rows.filter((r) => r.statusFois === 'OPEN').length,
      overdue: rows.filter((r) => r.overdueUpt || r.overdueFois).length,
      perPenyebab: groupSum(rows, (r) => r.penyebab).slice(0, 8).map((d) => ({ penyebab: d.name, jumlah: d.value })),
      perTahun: perYear,
    },
    sumber: ['UPTBKU (gangguan)', 'INPUT GGN PHT (rekap)'],
    diakses: todayId(),
  };
}

function buildPentanahan(src: PreloadSources): AssistantContext | null {
  const data = src.pentanahan;
  if (!data) return null;
  const nowY = new Date().getFullYear();
  const year = data.availableYears.includes(nowY) ? nowY : data.availableYears[0];
  const y = data.years[year] ?? null;
  const is2024 = year === 2024 && !y;
  if (!y && !(is2024 && data.data2024)) return null;
  if (is2024 && data.data2024) {
    const d = data.data2024;
    return {
      page: 'pentanahan',
      tahun: 2024,
      ringkasan: { target: d.target, sudahDiukurV: d.v, belumDiukurX: d.x, persenTerukur: d.pct },
      sumber: ['CHECKLIST 2024', 'REALISASI 2024'],
      diakses: todayId(),
    };
  }
  if (!y) return null;
  const filtered = y.towers;
  const baik = filtered.filter((t) => t.kondisi === 'BAIK').length;
  const slice = sliceTarget(y, 'Semua', 'Semua');
  const burukTop = [...filtered]
    .filter((t) => t.kondisi === 'BURUK')
    .sort((a, b) => (b.nilaiMax ?? 0) - (a.nilaiMax ?? 0))
    .slice(0, 5)
    .map((t) => ({ lokasi: t.lokasi, nilaiMax: t.nilaiMax }));
  return {
    page: 'pentanahan',
    tahun: year,
    filter: {},
    ringkasan: {
      totalDiukur: filtered.length,
      baik,
      buruk: filtered.length - baik,
      persenRealisasi: slice.target ? Math.round(slice.pct * 10) / 10 : null,
      belumDiukur: slice.target ? slice.belum : null,
      target: slice.target ? slice.target : null,
      cakupan: `tahun ${y.year}`,
      catatan: '% Realisasi & Belum Diukur mengikuti slice struktural (tahun + ULTG/Penghantar) — lihat cakupan; filter Kondisi/Alat/Rekomendasi/Terpasang/pencarian tidak mengubahnya.',
      terburuk: burukTop,
    },
    sumber: [`ASESMEN PENTANAHAN ${year}`, ...(y.hasRealisasi ? [`REALISASI ${year}`] : [])],
    diakses: todayId(),
  };
}


function buildHiTransmisi(src: PreloadSources): AssistantContext | null {
  const data = src.hiTransmisi;
  if (!data || !data.tower.total) return null;
  const tot = data.tower.total;
  const ultgHi = (name: string) => data.tower.ultgRows.find((u) => u.ultg === name)?.hi ?? null;
  const phtTerendah = [...data.tower.rows]
    .filter((r) => r.hi != null)
    .sort((a, b) => (a.hi ?? 0) - (b.hi ?? 0))
    .slice(0, 5)
    .map((r) => ({ pht: r.pht, hi: r.hi, kritis: r.kritis }));
  return {
    page: 'hi-transmisi',
    filter: {},
    ringkasan: {
      headline: hiHeadline(data),
      tanggalSnapshot: data.tanggal,
      hiTower: tot.hi,
      hiSpan: data.span.total?.hi ?? null,
      kritis: tot.kritis,
      waspada: tot.waspada,
      aman: tot.aman,
      belumBerstatus: tot.belumBerstatus,
      totalTower: tot.jml,
      kritisSpan: data.span.total?.kritis ?? null,
      waspadaSpan: data.span.total?.waspada ?? null,
      amanSpan: data.span.total?.aman ?? null,
      totalSpan: data.span.total?.jml ?? null,
      hiPekalongan: ultgHi('PEKALONGAN'),
      hiLahat: ultgHi('LAHAT'),
      phtTerendah,
      catatan: 'Kutip headline apa adanya termasuk tanda % dan rincian KRITIS/WASPADA/AMAN/belum berstatus. HI% apa adanya dari sheet MONITORING HI TRANSMISI tab HI PER PHT (snapshot harian); belumBerstatus = JML sheet dikurangi KRITIS+WASPADA+AMAN.',
    },
    sumber: ['HI PER PHT (MONITORING HI TRANSMISI)'],
    diakses: todayId(),
  };
}

function buildCui(src: PreloadSources): AssistantContext | null {
  const data = src.cui;
  if (!data) return null;
  const tahun = cuiDefaultYear(data);
  const rows = data.rowsByYear[tahun] ?? [];
  if (!rows.length) return null;
  const sum = summarizeCui(rows);
  const tot = data.targetTotal ? cuiTargetOf(data.targetTotal, tahun) : { target: null, realisasi: null };
  const perPht = new Map<string, { penghantar: string; bay: number; kritis: number; anomali: number }>();
  for (const r of rows) {
    let a = perPht.get(r.phtKey);
    if (!a) { a = { penghantar: r.penghantar, bay: 0, kritis: 0, anomali: 0 }; perPht.set(r.phtKey, a); }
    a.bay++; a.anomali += r.anomali;
    if (r.status === 'KRITIS') a.kritis++;
  }
  return {
    page: 'cui',
    tahun,
    filter: {},
    ringkasan: {
      headline: cuiHeadline(data, tahun),
      tahun,
      bayTerinspeksi: sum.total,
      tower: sum.tower,
      span: sum.span,
      bayUnik: sum.bayUnik,
      aman: sum.aman,
      waspada: sum.waspada,
      kritis: sum.kritis,
      belumDinilai: sum.belumDinilai,
      totalAnomali: sum.anomali,
      target: tot.target,
      realisasiTarget: tot.realisasi,
      persenRealisasiTarget: tot.target ? Math.round((tot.realisasi ?? 0) / tot.target * 10000) / 100 : null,
      perPhtTeratas: [...perPht.values()].sort((a, b) => b.bay - a.bay).slice(0, 5),
      catatan: 'WAJIB kutip headline CUI lengkap apa adanya sebagai kalimat pertama jawaban (bay terinspeksi, AMAN/WASPADA/KRITIS/belum dinilai, total anomali, realisasi vs target) — jangan hanya menyebut target/realisasi. CUI = Climb Up Inspection 5 tahunan; bay terinspeksi dihitung per baris inspeksi (bay sama bisa lebih dari sekali). Target dari tab REKAP CUI.',
    },
    sumber: [`TARIKAN CUI NS ${tahun}`, 'REKAP CUI'],
    diakses: todayId(),
  };
}


function buildThermovisi(src: PreloadSources): AssistantContext | null {
  const data = src.thermovisi;
  if (!data) return null;
  const tahun = thermovisiDefaultYear(data);
  const rows = data.rowsByYear[tahun] ?? [];
  if (!rows.length) return null;
  const sum = summarizeThermovisi(rows);
  const perPht = new Map<string, { penghantar: string; titik: number; darurat: number; perbaiki: number }>();
  for (const r of rows) {
    let a = perPht.get(r.penghantar);
    if (!a) { a = { penghantar: r.penghantar, titik: 0, darurat: 0, perbaiki: 0 }; perPht.set(r.penghantar, a); }
    a.titik++;
    if (r.kondisi === 'DARURAT') a.darurat++;
    else if (r.kondisi === 'PERBAIKI < 3 BLN' || r.kondisi === 'PERBAIKI < 1 BLN') a.perbaiki++;
  }
  return {
    page: 'thermovisi',
    tahun,
    filter: {},
    ringkasan: {
      headline: thermovisiHeadline(data, tahun),
      tahun,
      titikTerukur: sum.total,
      c1: sum.c1,
      mj: sum.mj,
      rs: sum.rs,
      baik: sum.baik,
      persenBaik: sum.total ? Math.round(sum.baik / sum.total * 10000) / 100 : null,
      periksaSaatHar: sum.periksa,
      perbaiki3Bln: sum.perbaiki3,
      perbaiki1Bln: sum.perbaiki1,
      darurat: sum.darurat,
      noData: sum.noData,
      perPhtTeratas: [...perPht.values()].sort((a, b) => b.titik - a.titik).slice(0, 5),
      catatan: 'WAJIB kutip headline Thermovisi lengkap apa adanya sebagai kalimat pertama jawaban (titik terukur, BAIK + %, PERIKSA SAAT HAR, PERBAIKI <3 BLN/<1 BLN, DARURAT, NO DATA) — jangan hanya menyebut satu kondisi. Kondisi apa adanya dari sheet ASESMEN THERMOVISI (tidak dihitung ulang; ambang SKDIR tidak ada di sheet). Tidak ada target/% realisasi thermovisi di dashboard.',
    },
    sumber: [`ASESMEN THERMOVISI ${tahun} (REKAP THERMOVISI JARINGAN)`],
    diakses: todayId(),
  };
}

/** Bangun konteks preload sinkron untuk halaman yang sumbernya sudah siap. */
export function buildSyncPreloadContexts(src: PreloadSources): Partial<Record<Page, AssistantContext>> {
  const out: Partial<Record<Page, AssistantContext>> = {};
  const put = (page: Page, ctx: AssistantContext | null) => { if (ctx) out[page] = ctx; };
  put('beranda', buildBeranda(src));
  put('dashboard', buildDashboard(src));
  put('kinerja', buildKinerja(src));
  put('tegakan', buildTegakan(src));
  put('penebangan', buildPenebangan(src));
  put('kerawanan', buildKerawanan(src));
  put('gangguan', buildGangguan(src));
  put('pentanahan', buildPentanahan(src));
  put('hi-transmisi', buildHiTransmisi(src));
  put('cui', buildCui(src));
  put('thermovisi', buildThermovisi(src));
  return out;
}

/**
 * Pentanahan jalur cepat: loader penuh memuat SEMUA tahun + jadwal +
 * checklist 2024 dalam 3 fase sekuensial — di bawah beban preload 9
 * sumber, headline-nya bisa lewat dari batas tunggu kirim 15 dtk.
 * Builder ini hanya mengambil tab tahun default (ASESMEN + REALISASI,
 * parser buildPentanahanYear yang sama dengan loader) supaya headline
 * siap dalam 2 fetch paralel; konteks dari sumber penuh menimpanya
 * begitu termuat (angkanya identik). Tahun default mengikuti halaman:
 * tahun berjalan bila tabnya ada, selain itu tahun ASESMEN terbaru.
 * Bila hanya ada data 2024 (checklist), kembalikan null — builder
 * sinkron dari sumber penuh yang mengisi.
 */
export async function buildPentanahanContext(): Promise<AssistantContext | null> {
  const found = pentanahanTabs(await listTabs(SHEETS.pentanahan));
  if (!found.asesmen.length) return null;
  const nowY = new Date().getFullYear();
  const pick = found.asesmen.find((a) => a.year === nowY) ?? found.asesmen[0];
  const real = found.realisasi.get(pick.year);
  const [ases, realGrid] = await Promise.all([
    fetchGrid(SHEETS.pentanahan, pick.gid),
    real ? fetchGrid(SHEETS.pentanahan, real.gid) : Promise.resolve(null),
  ]);
  const data: PentanahanData = {
    years: { [pick.year]: buildPentanahanYear(pick.year, ases, realGrid) },
    availableYears: [pick.year],
    jadwal: [], jadwalYears: [], jadwalWarnings: [], data2024: null,
  };
  return buildPentanahan({ pentanahan: data });
}

/* ------------------------------------------------------------------ */
/* Builder async: Pentanahan ringan + ULTG + Galeri                    */
/* ------------------------------------------------------------------ */

/**
 * Konteks ULTG dari kolom REKAP GANGGUAN tab bulan terbaru sheet NKO +
 * tab ASET — persis jalur muat halaman Ultg.tsx (listTabs -> tab bulan
 * terakhir -> fetchGrid bulan + ASET -> parseAset/parseRekap).
 */
export async function buildUltgContext(): Promise<AssistantContext | null> {
  const all = await listTabs(SHEETS.nko);
  const tabs = all.map((x) => ({ ...x, no: Number((x.name.match(/^(\d{1,2})\./) || [])[1]) }))
    .filter((x) => x.no >= 1 && x.no <= 12).sort((a, b) => a.no - b.no);
  const tab = tabs[tabs.length - 1];
  if (!tab) return null;
  const sel = tab.no;
  const aset = all.find((x) => /^ASET$/i.test(x.name.trim())) ?? { gid: '1950971114' };
  const [g, a] = await Promise.all([fetchGrid(SHEETS.nko, tab.gid), fetchGrid(SHEETS.nko, aset.gid)]);
  const map = parseAset(a);
  const r = parseRekap(g, map);
  const data = { ...r, unmapped: r.events.filter((e) => !e.ultg) };
  const bulan = ULTG_LONG[sel - 1] ?? '';
  const byUltg = (u: UltgName) => {
    const ev = data.events.filter((e) => e.ultg === u);
    return { total: ev.length, reclose: ev.filter((e) => e.type === 'Reclose').length, trip: ev.filter((e) => e.type === 'Trip').length, masukKinerja: data.kinerja.filter((e) => e.ultg === u).length };
  };
  const terbaru = [...data.events].sort((x, z) => `${z.date} ${z.time}`.localeCompare(`${x.date} ${x.time}`)).slice(0, 5)
    .map((e) => ({ tanggal: e.date, penghantar: e.line, jenis: e.type, penyebab: e.cause }));
  const perPht = new Map<string, number>();
  for (const e of data.events) perPht.set(e.line, (perPht.get(e.line) ?? 0) + 1);
  return {
    page: 'ultg',
    filter: { bulan: `${bulan} ${new Date().getFullYear()}` },
    ringkasan: {
      bulan,
      totalGangguan: data.events.length,
      reclose: data.events.filter((e) => e.type === 'Reclose').length,
      trip: data.events.filter((e) => e.type === 'Trip').length,
      masukKinerja: data.kinerja.length,
      belumTerpetakan: data.unmapped.length,
      perUltg: { PEKALONGAN: byUltg('PEKALONGAN'), LAHAT: byUltg('LAHAT') },
      gangguanTerbaru: terbaru,
      penghantarTersering: [...perPht.entries()].sort((x, z) => z[1] - x[1]).slice(0, 5).map(([pht, n]) => ({ penghantar: pht, kejadian: n })),
    },
    sumber: [`NKO ${sel} (REKAP GANGGUAN)`, 'ASET'],
    diakses: todayId(),
  };
}

/**
 * Konteks Galeri bulan terbaru (folder pertama daftar sumber galeri,
 * bidang Semua) — persis default halaman Galeri.tsx. Foto dimuat lewat
 * /api/galeri?month=<id> seperti halaman.
 */
export async function buildGaleriContext(galeri: GaleriData): Promise<AssistantContext | null> {
  const curMonth = galeri.months[0];
  if (!curMonth) return null;
  const res = await fetch(`/api/galeri?month=${curMonth.id}&_t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return null;
  const d = await res.json().catch(() => null);
  const photos: GaleriPhoto[] = Array.isArray(d?.photos) ? d.photos : [];
  const perBidangMap = new Map<string, number>();
  photos.forEach((ph) => perBidangMap.set(galCap(ph.bidang), (perBidangMap.get(galCap(ph.bidang)) || 0) + 1));
  const perBidang = [...perBidangMap.entries()].sort((a, b) => b[1] - a[1]);
  return {
    page: 'galeri',
    filter: { bulan: galMonthLabel(curMonth.name), bidang: 'Semua' },
    ringkasan: {
      bulan: galMonthLabel(curMonth.name),
      totalFoto: photos.length,
      jumlahBidang: perBidang.length,
      perBidang: perBidang.map(([b, n]) => ({ bidang: b, jumlah: n })),
      judulFoto: photos.slice(0, 10).map((p) => galTitle(p.name)),
    },
    sumber: ['Google Drive — Flyer Konten Publikasi UPTBKU'],
    diakses: todayId(),
  };
}

/* ------------------------------------------------------------------ */
/* Snapshot tersimpan di perangkat (B)                                 */
/* ------------------------------------------------------------------ */

export const SNAPSHOT_KEY = 'upt-assistant-global-snapshot-v1';
export const SNAPSHOT_TTL_MS = 7 * 24 * 3600 * 1000; // 7 hari per entri

export interface SnapshotEntry {
  ringkasan: Record<string, unknown>; // headline saja (kunci GLOBAL_KEYS)
  sumber: string[];
  diakses: string; // YYYY-MM-DD — tanggal data diambil
  tahun?: number;
  savedAt: number; // epoch ms — dasar kedaluwarsa 7 hari
}

interface SnapshotFile { v: 1; pages: Record<string, SnapshotEntry> }

function readSnapshotFile(): SnapshotFile {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return { v: 1, pages: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== 1 || typeof parsed.pages !== 'object' || !parsed.pages) return { v: 1, pages: {} };
    return parsed as SnapshotFile;
  } catch {
    return { v: 1, pages: {} };
  }
}

/** Baca snapshot; entri kedaluwarsa (>7 hari) dibuang. {} bila tidak ada. */
export function loadSnapshot(now: number = Date.now()): Record<string, SnapshotEntry> {
  const file = readSnapshotFile();
  const out: Record<string, SnapshotEntry> = {};
  for (const [page, e] of Object.entries(file.pages)) {
    if (!e || typeof e.savedAt !== 'number' || now - e.savedAt > SNAPSHOT_TTL_MS) continue;
    if (!e.ringkasan || typeof e.ringkasan !== 'object') continue;
    out[page] = e;
  }
  return out;
}

/**
 * Gabung entri live (visited/preload) ke snapshot tersimpan. Entri halaman
 * lain yang belum kedaluwarsa dipertahankan dengan savedAt aslinya — snapshot
 * lama TIDAK diperbarui umurnya oleh penulisan baru.
 */
export function saveSnapshotEntries(entries: Record<string, SnapshotEntry>, now: number = Date.now()): void {
  try {
    const merged: Record<string, SnapshotEntry> = { ...loadSnapshot(now), ...entries };
    const file: SnapshotFile = { v: 1, pages: merged };
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(file));
  } catch {
    // localStorage tidak tersedia / kuota penuh — snapshot sekadar tidak
    // tersimpan; preload live tetap jalan (pola assistant-memory.ts).
  }
}
