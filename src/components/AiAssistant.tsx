// AI Assistant — tombol mengambang + panel chat (karakter: avatar KomBO v3).
// Maskot: <Mascot> (src/components/Mascot.tsx) — still v3
// (/assistant-avatar.webp) + overlay animasi CSS/SVG (mata berkedip +
// spark listrik pipi). File v3 TIDAK diubah isinya.
// Video idle/working karakter LAMA (tanpa helm) sudah tidak dipakai sejak
// v2 — file mp4 masih ada di public/ tapi tidak lagi direferensikan
// (push-files tidak bisa menghapus file; hapus via web UI bila perlu).
// Inkubasi 1: panel pemandu "Apa saja yang bisa ditanyakan?" (tombol "?"),
// saran dinamis dari konteks halaman, jawaban tak-terjawab yang mengarahkan,
// memori perangkat (localStorage) + FAQ terverifikasi (faq-assistant.json).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Bot, Download, FileText, HelpCircle, Image as ImageIcon, Send, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { askAssistant, askImage, cannedGreeting, cannedIdentity, cannedThanks, canRequestImage, ChatMsg, dynamicSuggestions, fetchServerPopular, gambarCountToday, getAssistantContext, hasAssistantData, hasPageData, hydrateGlobalSnapshot, IMAGE_CHIP_LABEL, IMAGE_DAILY_LIMIT, IMAGE_LIMIT_MESSAGE, isGeneralAnswer, isGreetingOnly, isIdentityOnly, isImageRequest, isThanksOnly, PAGE_CAPABILITIES, recordImageMade, routeToPage, sendVote, setPreloadContext, stripGeneralMarker, subscribeAssistantContext, todayId } from '../lib/assistant';
import { ALL_SOURCE_KEYS, buildGaleriContext, buildPentanahanContext, buildSyncPreloadContexts, buildUltgContext } from '../lib/assistant-global';
import type { PreloadSources } from '../lib/assistant-global';
import { useData } from '../lib/data';
import AssistantShareSheet from '../lib/assistantShare';
import type { ShareEntry } from '../lib/assistantShare';
import { clearMemory, clearVisitorName, detectNameSet, isForgetName, loadMemory, loadVisitorName, popularQuestions, recordQA, saveVisitorName } from '../lib/assistant-memory';
import type { MemoryEntry } from '../lib/assistant-memory';
import Mascot from './Mascot';
import AssistantGuide from './AssistantGuide';

/** Render jawaban: dukung **tebal** (model sering membalas dengan markdown). */
function renderRich(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((p, i) => (p.startsWith('**') && p.endsWith('**') && p.length > 4
    ? <b key={i}>{p.slice(2, -2)}</b>
    : <span key={i}>{p}</span>));
}

function ProviderBadge({ provider, providerLabel }: { provider?: string; providerLabel?: string }) {
  if (!provider || provider === 'none') return null;
  const name = providerLabel || 'AI';
  return (
    <span className="ml-2 text-[10px] t-muted" title={`Dijawab oleh ${name}`}>
      Powered by {name}
    </span>
  );
}

export default function AiAssistant() {
  const { pathname } = useLocation();
  const page = routeToPage(pathname);
  const { state: dataState, ensure } = useData();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  // true bila yang sedang ditunggu adalah GAMBAR (teks status berbeda).
  const [loadingImage, setLoadingImage] = useState(false);
  // Teks status khusus (mis. "Memuat data semua halaman…" saat pertanyaan
  // data menunggu preload selesai) — null = teks bawaan.
  const [loadingText, setLoadingText] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    setTimeout(() => inputRef.current?.focus(), 50);
    return () => window.removeEventListener('keydown', onKey);
  }, [open ]);

  // Pemandu SELALU mulai TERTUTUP setiap kali panel dibuka (state showGuide
  // bertahan karena komponen terpasang sekali di App — tanpa reset ini
  // pemandu yang pernah dibuka tetap terbuka saat panel dibuka ulang).
  // Pindah halaman saat panel terbuka juga menutup pemandu.
  useEffect(() => { if (open) setShowGuide(false); }, [open]);
  useEffect(() => { setShowGuide(false); }, [pathname]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, loading]);

  useEffect(() => {
    if (!loading) { setElapsed(0); return; }
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [loading]);

  // Ganti halaman: konteks ikut berganti; riwayat sesi tetap (tidak dihapus).
  // Inkubasi 1 — memori perangkat + panel pemandu.
  const [showGuide, setShowGuide] = useState(false);
  const [memory, setMemory] = useState<MemoryEntry[]>(() => loadMemory());
  // Bot-BISA — nama panggilan pengunjung (Memory perangkat, PR #26).
  // Dimuat ulang tiap kali panel dibuka (nama bisa berubah di sesi ini).
  const [visitorName, setVisitorName] = useState<string | null>(() => loadVisitorName());
  // Nama yang sudah dilupakan: riwayat yang mengandungnya TIDAK dikirim
  // ke LLM lagi (lupa yang sebenarnya, bukan cuma hapus simpanan).
  const forgottenNames = useRef<Set<string>>(new Set());
  useEffect(() => { if (open) setVisitorName(loadVisitorName()); }, [open]);
  const [faqPola, setFaqPola] = useState<string[]>([]);
  const [faqLoaded, setFaqLoaded] = useState(false);
  const [ctxVersion, setCtxVersion] = useState(0);
  useEffect(() => subscribeAssistantContext(() => setCtxVersion((v) => v + 1)), []);
  useEffect(() => {
    if (!open || faqLoaded) return;
    setFaqLoaded(true);
    // Inkubasi 2 — "Pertanyaan populer" bersama (pola tab FAQ Sheet yang
    // sudah ditinjau admin) didahulukan bila server menyediakannya; bila
    // tidak, fallback Inkubasi 1 (pola FAQ statis + riwayat perangkat).
    Promise.all([
      fetchServerPopular(),
      fetch('/faq-assistant.json', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]).then(([pop, d]) => {
      if (pop.length > 0) { setFaqPola(pop); return; }
      const entri = Array.isArray(d?.entri) ? d.entri : [];
      setFaqPola(entri.slice(0, 3).map((e: any) => String(e?.pola?.[0] || '')).filter(Boolean));
    });
  }, [open, faqLoaded]);
  // PR #31 (A+B) — preload semua halaman + snapshot perangkat.
  // Snapshot di-hydrate sekali saat widget mount supaya lintas halaman
  // langsung bisa sesudah reload; preload live menimpanya begitu selesai.
  useEffect(() => { hydrateGlobalSnapshot(); }, []);
  const preloadStarted = useRef(false);
  const ultgStarted = useRef(false);
  const galeriStarted = useRef(false);
  const asyncPending = useRef({ ultg: false, galeri: false, pentanahan: false });
  const preloadPending = useRef(false);
  const builtSig = useRef('');
  const dataStateRef = useRef(dataState);
  dataStateRef.current = dataState;
  // Preload dianggap selesai bila semua sumber sudah settle (ok/error) dan
  // builder async (ULTG/Galeri) selesai — dihitung ulang di tiap perubahan
  // sumber DAN saat builder async selesai, supaya send() tidak menunggu
  // sia-sia sampai timeout.
  // Sumber yang memblokir "preload selesai": kerawanan penuh (~60 dtk)
  // dan rekapGangguan tetap di-ensure untuk menghangatkan cache halaman,
  // tapi tidak menahan kirim — headline kerawanan dibangun dari
  // kerawananMap (A:AD) yang jauh lebih cepat.
  // Thermovisi juga tidak memblokir: tab ASESMEN 2026 ~4 MB CSV,
        // pertanyaan thermovisi ditangani tunggu-topik di send().
        const BLOCKING_KEYS = ALL_SOURCE_KEYS.filter((k) => k !== 'kerawanan' && k !== 'rekapGangguan' && k !== 'thermovisi');
  const recomputePending = () => {
    preloadPending.current = preloadStarted.current && (
      BLOCKING_KEYS.some((k) => {
        const s = dataStateRef.current[k].status;
        return s === 'idle' || s === 'loading';
      })
      || asyncPending.current.ultg || asyncPending.current.galeri || asyncPending.current.pentanahan);
  };
  // Bangun konteks preload dari sumber yang sudah ok + mulai builder
  // Galeri begitu daftar foldernya siap (sekali per sesi). Dipanggil saat
  // panel dibuka DAN tiap sumber berubah — panggilan saat panel dibuka
  // penting bila semua sumber sudah termuat sebelum panel dibuka
  // (dataState tidak berubah lagi sesudah itu).
  const buildFromState = () => {
    const ds = dataStateRef.current;
    const sig = ALL_SOURCE_KEYS.map((k) => ds[k].updatedAt?.getTime() ?? ds[k].status).join('|');
    if (sig !== builtSig.current) {
      builtSig.current = sig;
      const src: PreloadSources = {
        nko: ds.nko.data, tegakan: ds.tegakan.data,
        penebangan: ds.penebangan.data, kerawanan: ds.kerawanan.data,
        kerawananMap: ds.kerawananMap.data,
        gangguan: ds.gangguan.data, pentanahan: ds.pentanahan.data, hiTransmisi: ds.hiTransmisi.data, cui: ds.cui.data, thermovisi: ds.thermovisi.data,
        galeri: ds.galeri.data,
      };
      const built = buildSyncPreloadContexts(src);
      for (const [p, ctx] of Object.entries(built)) {
        if (ctx) setPreloadContext(p, ctx);
      }
    }
    if (!galeriStarted.current && ds.galeri.status === 'ok' && ds.galeri.data) {
      galeriStarted.current = true;
      asyncPending.current.galeri = true;
      buildGaleriContext(ds.galeri.data)
        .then((ctx) => { if (ctx) setPreloadContext('galeri', ctx); })
        .catch(() => { /* Galeri gagal preload — halaman lain tetap jalan */ })
        .finally(() => { asyncPending.current.galeri = false; recomputePending(); });
    }
    recomputePending();
  };
  // Panel dibuka pertama kali: muat SEMUA sumber di latar belakang (sekali
  // per sesi; ensure() hanya memuat yang masih idle — yang sudah termuat
  // dari kunjungan halaman tidak di-fetch ulang) + builder async ULTG
  // (halaman ULTG memuat datanya sendiri di luar DataProvider).
  useEffect(() => {
    if (!open || preloadStarted.current) return;
    preloadStarted.current = true;
    preloadPending.current = true;
    // Sumber ringan/penentu headline dulu; sumber berat (export MB-an:
    // tegakan, kerawanan penuh, pentanahan penuh, rekapGangguan) menyusul
    // 4 dtk kemudian supaya badai ~30 request bersamaan ke Google Sheets
    // tidak memperlambat semuanya (export bersamaan terukur melambat
    // berkali lipat). Tetap sekali per sesi, tetap di latar belakang.
    const HEAVY_KEYS: typeof ALL_SOURCE_KEYS = ['tegakan', 'kerawanan', 'pentanahan', 'rekapGangguan', 'thermovisi'];
    for (const k of ALL_SOURCE_KEYS) if (!HEAVY_KEYS.includes(k)) ensure(k);
    setTimeout(() => { for (const k of HEAVY_KEYS) ensure(k); }, 4000);
    buildFromState();
    // Pentanahan jalur cepat (tab tahun default saja) — loader penuh
    // 3 fase bisa lewat batas tunggu kirim di bawah beban preload.
    if (!hasPageData('pentanahan')) {
      asyncPending.current.pentanahan = true;
      buildPentanahanContext()
        .then((ctx) => { if (ctx) setPreloadContext('pentanahan', ctx); })
        .catch(() => { /* jalur cepat gagal — builder sinkron menyusul */ })
        .finally(() => { asyncPending.current.pentanahan = false; recomputePending(); });
    }
    if (!ultgStarted.current) {
      ultgStarted.current = true;
      asyncPending.current.ultg = true;
      buildUltgContext()
        .then((ctx) => { if (ctx) setPreloadContext('ultg', ctx); })
        .catch(() => { /* ULTG gagal preload — halaman lain tetap jalan */ })
        .finally(() => { asyncPending.current.ultg = false; recomputePending(); });
    }
  }, [open, ensure]);
  // Sumber berubah sesudah preload mulai: bangun ulang konteks preload.
  // Tanda tangan updatedAt di buildFromState mencegah bangun ulang sia-sia.
  useEffect(() => {
    if (!preloadStarted.current) return;
    buildFromState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataState]);
  // Saran dinamis (Inkubasi 1, §5.2) — dibangkitkan dari konteks halaman
  // yang sedang dimuat; ctxVersion memaksa render ulang saat registry berubah.
  const ctx = getAssistantContext(page);
  const suggestions = useMemo(() => dynamicSuggestions(ctx, page), [ctx, ctxVersion, page]);
  // "Pertanyaan populer": FAQ kurasi dulu (lintas pengunjung), lalu riwayat perangkat.
  const popular = useMemo(() => popularQuestions(memory, faqPola, 3), [memory, faqPola]);

  async function send(text?: string) {
    const q = (text ?? input).trim();
    if (!q || loading) return;
    setInput('');
    // Bot-BISA — aksi lokal (tanpa LLM, tanpa konteks halaman): nama
    // pengunjung + sapaan/basa-basi dijawab langsung di perangkat.
    if (isForgetName(q)) {
      const old = loadVisitorName();
      clearVisitorName();
      if (old) forgottenNames.current.add(old);
      setVisitorName(null);
      setMessages((m) => [...m,
        { role: 'user', content: q },
        { role: 'assistant', content: 'Baik, namamu sudah saya lupakan. Lain kali kenalan lagi ya!', local: true }]);
      return;
    }
    // Bot-BISA — identitas dijawab lokal (tanpa LLM) supaya penandaannya
    // benar: chip jawaban umum tampil, tanpa baris "Sumber:" (bug PR #26:
    // jawaban identitas lewat LLM tanpa penanda umum). Dicek SEBELUM
    // detectNameSet supaya "Namamu siapa?" tidak disalahartikan sebagai
    // pemberian nama ("Siapa").
    if (isIdentityOnly(q)) {
      setMessages((m) => [...m,
        { role: 'user', content: q },
        { role: 'assistant', content: cannedIdentity(), isGeneral: true, local: true }]);
      return;
    }
    const newName = detectNameSet(q);
    if (newName) {
      saveVisitorName(newName);
      setVisitorName(newName);
      setMessages((m) => [...m,
        { role: 'user', content: q },
        { role: 'assistant', content: `Halo ${newName}! Senang berkenalan. Ada yang BISA saya bantu?`, local: true }]);
      return;
    }
    if (isGreetingOnly(q)) {
      setMessages((m) => [...m,
        { role: 'user', content: q },
        { role: 'assistant', content: cannedGreeting(loadVisitorName()), local: true }]);
      return;
    }
    if (isThanksOnly(q)) {
      setMessages((m) => [...m,
        { role: 'user', content: q },
        { role: 'assistant', content: cannedThanks(loadVisitorName()), local: true }]);
      return;
    }
    // Bot-BISA — gambar sederhana (PR #28): permintaan gambar eksplisit
    // TIDAK butuh konteks halaman (gambar dibuat model, bukan dari data
    // dashboard) — dicek SEBELUM guard konteks supaya gambar tetap bisa
    // dibuat saat data halaman belum dimuat. Batas harian dicek dulu di
    // perangkat: bila tercapai, jawab teks sopan TANPA memanggil API
    // (biaya $0,0300/gambar — jangan panggil bila pasti ditolak).
    // Kuota dicatat HANYA bila gambar berhasil dibuat (gagal/timeout
    // tidak memakan kuota).
    if (isImageRequest(q)) {
      if (!canRequestImage()) {
        setMessages((m) => [...m,
          { role: 'user', content: q },
          { role: 'assistant', content: IMAGE_LIMIT_MESSAGE, isGeneral: true, local: true }]);
        return;
      }
      setMessages((m) => [...m, { role: 'user', content: q }]);
      setLoading(true);
      setLoadingImage(true);
      try {
        const r = await askImage(q);
        recordImageMade();
        setMessages((m) => [...m, { role: 'assistant', content: '', image: r.image, isImage: true, isGeneral: true, provider: 'terarouter', providerLabel: 'Agnes', question: q }]);
        // Inkubasi 1 — catat di memori perangkat (teks ringkas saja).
        setMemory(recordQA({ q, a: 'Gambar dibuat AI.', page, answered: true, sources: [], providerLabel: 'Agnes' }));
      } catch (e) {
        setMessages((m) => [...m, { role: 'assistant', content: e instanceof Error ? e.message : 'Gagal membuat gambar.', error: true }]);
      } finally {
        setLoading(false);
        setLoadingImage(false);
      }
      return;
    }
    // PR #31 — pertanyaan data menunggu preload semua halaman selesai
    // (maks. 15 dtk) supaya ringkasan global lengkap sebelum dikirim;
    // sesudah itu kirim dengan yang sudah siap. Sapaan/identitas/gambar
    // sudah kembali di cabang lokal di atas dan TIDAK PERNAH menunggu;
    // pantun/lelucon (jawaban umum, tanpa konteks data) juga tidak menunggu.
    const needsData = !/pantun|lelucon|bercanda|jenaka/i.test(q);
    // Topik halaman yang ditanyakan (bila terdeteksi): tunggu hanya
    // sampai data halaman itu siap — bukan seluruh preload — dan tidak
    // menunggu sama sekali bila snapshot/preload topik itu sudah ada.
    const topicPage = /thermovisi|thermo/i.test(q) ? 'thermovisi'
      : /\bcui\b|climb up/i.test(q) ? 'cui'
      : /\bhi\b|health index|hi transmisi/i.test(q) ? 'hi-transmisi'
      : /pentanahan|grounding/i.test(q) ? 'pentanahan'
      : /penebangan|tebang|pangkas/i.test(q) ? 'penebangan'
      : /kerawanan|rawan/i.test(q) ? 'kerawanan'
      : /tegakan/i.test(q) ? 'tegakan'
      : /galeri|foto/i.test(q) ? 'galeri'
      : /ultg|lahat|pekalongan/i.test(q) ? 'ultg'
      : /gangguan|trip|reclose/i.test(q) ? 'gangguan'
      : /kinerja|nko|kpi/i.test(q) ? 'kinerja'
      : null;
    setMessages((m) => [...m, { role: 'user', content: q }]);
    setLoading(true);
    try {
      if (needsData && preloadPending.current && !(topicPage && hasPageData(topicPage))) {
        setLoadingText('Memuat data semua halaman…');
        const t0 = Date.now();
        while (preloadPending.current && !(topicPage && hasPageData(topicPage)) && Date.now() - t0 < 15000) {
          await new Promise((r) => setTimeout(r, 200));
        }
        setLoadingText(null);
      }
      if (!hasAssistantData(page)) {
        setMessages((m) => [...m,
          { role: 'assistant', content: 'Data halaman ini belum dimuat — coba tekan Refresh Data, lalu tanya lagi.', error: true }]);
        return;
      }
      // Riwayat yang dikirim ke LLM TIDAK memuat nama yang sudah dilupakan.
      const forgotten = [...forgottenNames.current];
      const hist = forgotten.length
        ? messages.filter((m) => !forgotten.some((n) => m.content.includes(n)))
        : messages;
      const r = await askAssistant(q, hist);
      setMessages((m) => [...m, { role: 'assistant', content: r.answer, sources: r.sources, provider: r.provider, providerLabel: r.providerLabel, fromFaq: r.fromFaq, isGeneral: r.isGeneral, question: q }]);
      // Inkubasi 1 — catat di memori perangkat (jawaban error tidak dicatat).
      setMemory(recordQA({ q, a: r.answer, page, answered: !r.answer.includes('Tidak ada di data dashboard'), sources: r.sources, providerLabel: r.providerLabel, fromFaq: r.fromFaq }));
    } catch (e) {
      setMessages((m) => [...m, { role: 'assistant', content: e instanceof Error ? e.message : 'Gagal menghubungi AI.', error: true }]);
    } finally {
      setLoading(false);
      setLoadingText(null);
    }
  }

  /** Tanya dari panel pemandu / riwayat: tutup pemandu, lalu kirim. */
  function askFromGuide(q: string) {
    setShowGuide(false);
    send(q);
  }

  // Fase 3 — lembar share untuk 1 jawaban (PDF/IMG).
  const [share, setShare] = useState<ShareEntry | null>(null);

  function filterText(): string {
    const c = getAssistantContext(page);
    if (!c) return 'Semua';
    const parts: string[] = [];
    if (c.tahun) parts.push(`Tahun ${c.tahun}`);
    for (const [k, v] of Object.entries(c.filter ?? {})) parts.push(`${k.toUpperCase()} ${v}`);
    return parts.length ? parts.join(' · ') : 'Semua';
  }

  function openShare(m: ChatMsg) {
    if (!m.question) return;
    setShare({
      question: m.question,
      answer: m.content,
      sources: m.sources ?? [],
      pageLabel: PAGE_CAPABILITIES.find((c) => c.page === page)?.label ?? page,
      filterText: filterText(),
      diakses: todayId(),
      fromFaq: m.fromFaq ?? false,
      isGeneral: m.isGeneral ?? isGeneralAnswer(m.content),
      providerLabel: m.providerLabel,
      ctx: getAssistantContext(page),
    });
  }

  /** Vote up/down untuk satu jawaban — Inkubasi 2 (optimistis; gagal kirim diam). */
  async function vote(i: number, v: 'up' | 'down') {
    const m = messages[i];
    if (!m || m.role !== 'assistant' || m.error || !m.question) return;
    const next = m.vote === v ? undefined : v;
    setMessages((ms) => ms.map((x, j) => (j === i ? { ...x, vote: next } : x)));
    if (!next) return;
    await sendVote({
      question: m.question,
      vote: next,
      page,
      answered: !m.content.includes('Tidak ada di data dashboard'),
      fromFaq: m.fromFaq,
      provider: m.provider,
      answer: m.content.slice(0, 300),
    });
  }

  // Tombol mengambang bisa DICIUTKAN (tombol ×) — pilihan tersimpan di
  // perangkat. Audit 2026-12-01: maskot 168px + pill menutupi kartu KPI
  // (kartu ULTG di Beranda hampir tertutup penuh), sel tabel, legenda
  // grafik, dan selector "Bandingkan dengan" — maskot diperkecil ke 56px
  // dan tombol bisa disembunyikan total (ikon kecil 40px untuk membuka lagi).
  // Tindak lanjut verifikasi produksi PR #22 (2026-12-03): pill
  // "Tanya Data UPT" + maskot masih ~230px lebar dan tetap mengambang
  // di atas konten pojok kanan bawah — pill dihapus, tombol kini
  // maskot saja (56px). PR #24 (2026-12-03, atas permintaan user):
  // maskot diperbesar sedikit ke 72px, ikon buka saat tersembunyi
  // diperbesar ke 56px; panel chat naik mengikuti (bottom 100px).
  const [hidden, setHidden] = useState<boolean>(() => {
    try { return localStorage.getItem('upt-assistant-hidden') === '1'; } catch { return false; }
  });
  const hideFab = () => { setHidden(true); try { localStorage.setItem('upt-assistant-hidden', '1'); } catch { /* abaikan */ } };
  const showFab = () => { setHidden(false); try { localStorage.removeItem('upt-assistant-hidden'); } catch { /* abaikan */ } };

  return (
    <>
      {/* Tombol mengambang — kanan bawah, maskot 72px, tidak menutupi konten. */}
      {hidden ? (
        <button
          type="button"
          onClick={showFab}
          aria-label="Tampilkan Bot-BISA"
          title="Tampilkan Bot-BISA — Tanya Data UPT"
          className="fixed bottom-4 right-4 z-40 inline-flex items-center justify-center w-14 h-14 rounded-full text-white shadow-lg"
          style={{ background: 'linear-gradient(135deg,#0072CE,#00AEEF)' }}
        >
          <Bot size={28} />
        </button>
      ) : (
        <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-label={open ? 'Tutup Bot-BISA' : 'Buka Bot-BISA — Tanya Data UPT'}
            title="Bot-BISA — Tanya Data UPT"
            className="flex items-center gap-2"
          >
            <span className="relative inline-flex rounded-full shadow-lg ring-2 ring-white/70" style={{ background: '#0B2340' }}>
              <Mascot size={72} working={loading} />
              <span className="absolute bottom-0.5 right-0.5 block w-3.5 h-3.5 rounded-full bg-green-500 ring-2 ring-white" title="Online (demo)" />
            </span>
          </button>
          <button
            type="button"
            onClick={hideFab}
            aria-label="Sembunyikan tombol asisten"
            title="Sembunyikan tombol — klik ikon AI di pojok untuk menampilkan lagi"
            className="absolute -top-2 -left-2 inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-bold shadow"
            style={{ background: 'var(--bg2)', border: '1px solid var(--card-border)', color: 'var(--text)' }}
          >
            ×
          </button>
        </div>
      )}

      {open && (
        <div
          role="dialog"
          aria-label="Bot-BISA"
          className="fixed z-[60] flex flex-col rounded-2xl shadow-2xl overflow-hidden"
          style={{
            right: 12, bottom: 100, width: 'min(430px, calc(100vw - 24px))', height: 'min(560px, calc(100vh - 120px))',
            background: 'var(--bg2)', border: '1px solid var(--card-border)',
          }}
        >
          {/* Header — maskot v3 beranimasi (mode working saat menunggu jawaban). */}
          <div className="flex items-center gap-3 px-4 py-3 text-white shrink-0"
            style={{ background: 'linear-gradient(135deg,#0B2340,#0072CE)' }}>
            <Mascot size={64} working={loading} />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="font-extrabold text-sm">Bot-BISA</div>
              <div className="text-[11px] opacity-80">
                {loading ? (loadingImage ? `Membuat gambar… ${elapsed} dtk` : loadingText ? `${loadingText} ${elapsed} dtk` : `Memikirkan jawaban… ${elapsed} dtk`) : 'Bot Assistant UPT Bengkulu · demo'}
              </div>
            </div>
            <button type="button" onClick={() => setShowGuide((v) => !v)} aria-label="Apa saja yang bisa ditanyakan?" title="Apa saja yang bisa ditanyakan?" className="p-1 rounded-lg hover:bg-white/20">
              <HelpCircle size={18} />
            </button>
            <button type="button" onClick={() => setOpen(false)} aria-label="Tutup" className="p-1 rounded-lg hover:bg-white/20">
              <X size={18} />
            </button>
          </div>

          {/* Isi chat — atau panel pemandu "Apa saja yang bisa ditanyakan?" */}
          {showGuide ? (
            <div className="flex-1 overflow-y-auto px-3 py-3">
              <AssistantGuide page={page} popular={popular} history={memory} onAsk={askFromGuide}
                onClearHistory={() => { clearMemory(); setMemory([]); }} />
            </div>
          ) : (
          <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
            {messages.length === 0 && (
              <div className="text-xs t-muted leading-relaxed">
                <p className="mb-2">
                  Halo{visitorName ? ` ${visitorName}` : ''}! Saya Bot-BISA, Bot Assistant UPT Bengkulu (demo).
                  Saya menjawab dari data yang tampil di halaman ini — lengkap dengan sumbernya — dan bisa juga
                  menjawab pertanyaan umum (ditandai jelas), bercanda, berpantun, bahkan membuat gambar sederhana.
                  Ketuk <b>?</b> di atas untuk melihat semua yang bisa ditanyakan.
                </p>
                {suggestions.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    {suggestions.map((s) => (
                      <button key={s} type="button" onClick={() => send(s)}
                        className="rounded-full px-3 py-1.5 text-[11px] font-semibold"
                        style={{ background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--accent)' }}>
                        {s}
                      </button>
                    ))}
                  </div>
                )}
                {popular.length > 0 && (
                  <div className="mt-3">
                    <div className="text-[11px] font-bold uppercase tracking-wide mb-1.5">Pertanyaan populer</div>
                    <div className="flex flex-wrap gap-2">
                      {popular.map((s) => (
                        <button key={s} type="button" onClick={() => send(s)}
                          className="rounded-full px-3 py-1.5 text-[11px] font-semibold"
                          style={{ background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--accent)' }}>
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {messages.map((m, i) => {
              // Jawaban umum: penanda di teks diganti chip yang mudah
              // terlihat; isi jawaban ditampilkan tanpa penanda mentahnya.
              const general = m.role === 'assistant' && !m.error && (m.isGeneral ?? isGeneralAnswer(m.content));
              // Balon gambar (PR #28): isi = gambar AI + chip penanda,
              // TANPA baris "Sumber:" (gambar bukan data dashboard) dan
              // tanpa vote/share teks — unduh lewat tombol sendiri.
              const isImage = m.role === 'assistant' && !m.error && !!m.image;
              return (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className="max-w-[85%] rounded-2xl px-3 py-2 text-sm leading-relaxed"
                  style={m.role === 'user'
                    ? { background: 'linear-gradient(135deg,#0072CE,#00AEEF)', color: '#fff' }
                    : m.error
                      ? { background: 'rgba(255,59,59,0.12)', border: '1px solid rgba(255,59,59,0.4)', color: 'var(--text)' }
                      : { background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--text)' }}>
                  {isImage
                    ? <img src={m.image} alt="Gambar dibuat Bot-BISA" className="mt-1 rounded-lg max-w-full" />
                    : <div style={{ whiteSpace: 'pre-wrap' }}>{m.role === 'assistant' ? renderRich(general ? stripGeneralMarker(m.content) : m.content) : m.content}</div>}
                  {m.role === 'assistant' && !m.error && (
                    <div className="mt-1.5 text-[11px] t-muted">
                      {isImage
                        ? <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold" style={{ background: 'rgba(232,147,12,0.16)', color: '#B45309', border: '1px solid rgba(232,147,12,0.45)' }} title="Gambar dibuat model AI dari permintaanmu — bukan data dashboard">{IMAGE_CHIP_LABEL}</span>
                        : general
                        ? <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold" style={{ background: 'rgba(232,147,12,0.16)', color: '#B45309', border: '1px solid rgba(232,147,12,0.45)' }} title="Jawaban dari pengetahuan umum model AI, bukan dari data dashboard">Jawaban umum — bukan data dashboard</span>
                        : <>{m.sources && m.sources.length > 0 && <>Sumber: {m.sources.join(' · ')}</>}</>}
                      {m.fromFaq
                        ? <span className="ml-2 text-[10px] font-bold" style={{ color: '#2E7D32' }} title="Jawaban terverifikasi admin (FAQ)">✓ dari FAQ terverifikasi</span>
                        : <ProviderBadge provider={m.provider} providerLabel={m.providerLabel} />}
                    </div>
                  )}
                  {isImage && (
                    <div className="mt-2 flex items-center gap-2">
                      <a href={m.image} download="bot-bisa-gambar.png" aria-label="Unduh gambar" title="Unduh gambar (PNG, 1024×1024)"
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                        style={{ background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--accent)' }}>
                        <Download size={13} /> Unduh gambar
                      </a>
                      <span className="text-[10px] t-muted">Sisa kuota hari ini: {Math.max(0, IMAGE_DAILY_LIMIT - gambarCountToday())} dari {IMAGE_DAILY_LIMIT}</span>
                    </div>
                  )}
                  {m.role === 'assistant' && !m.error && !isImage && (
                    <div className="mt-2 flex items-center gap-1.5">
                      <button type="button" onClick={() => vote(i, 'up')} aria-label="Suka jawaban ini" title="Suka — membantu bot belajar"
                        className="inline-flex items-center justify-center rounded-full w-7 h-7"
                        style={m.vote === 'up' ? { background: 'rgba(46,125,50,0.18)', color: '#2E7D32' } : { background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--text)' }}>
                        <ThumbsUp size={13} />
                      </button>
                      <button type="button" onClick={() => vote(i, 'down')} aria-label="Tidak suka jawaban ini" title="Tidak suka — jawaban ini masuk antrean koreksi"
                        className="inline-flex items-center justify-center rounded-full w-7 h-7"
                        style={m.vote === 'down' ? { background: 'rgba(220,38,38,0.14)', color: '#DC2626' } : { background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--text)' }}>
                        <ThumbsDown size={13} />
                      </button>
                      <span className="mx-0.5 text-[10px] t-muted">·</span>
                      <button type="button" onClick={() => openShare(m)} aria-label="Bagikan jawaban sebagai PDF" title="Bagikan jawaban ini sebagai PDF (1 halaman A4)"
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                        style={{ background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--accent)' }}>
                        <FileText size={13} /> PDF
                      </button>
                      <button type="button" onClick={() => openShare(m)} aria-label="Bagikan jawaban sebagai gambar" title="Bagikan jawaban ini sebagai gambar (PNG)"
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                        style={{ background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--accent)' }}>
                        <ImageIcon size={13} /> IMG
                      </button>
                    </div>
                  )}
                  {m.role === 'assistant' && !m.error && m.content.includes('Tidak ada di data dashboard') && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {dynamicSuggestions(ctx, page).map((s) => (
                        <button key={s} type="button" onClick={() => send(s)}
                          className="rounded-full px-3 py-1.5 text-[11px] font-semibold"
                          style={{ background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--accent)' }}>
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              );
            })}
            {loading && (
              <div className="flex justify-start">
                <div className="rounded-2xl px-3 py-2 text-sm t-muted"
                  style={{ background: 'var(--bg)', border: '1px solid var(--card-border)' }}>
                  <span className="inline-flex gap-1">
                    <span className="animate-bounce">•</span><span className="animate-bounce" style={{ animationDelay: '0.15s' }}>•</span><span className="animate-bounce" style={{ animationDelay: '0.3s' }}>•</span>
                  </span>
                  <span className="ml-2">{loadingImage ? 'Membuat gambar… (biasanya 10–30 dtk)' : loadingText ?? 'Mencari di data halaman…'}</span>
                </div>
              </div>
            )}
          </div>
          )}

          {/* Input */}
          <div className="shrink-0 flex items-center gap-2 px-3 py-3"
            style={{ borderTop: '1px solid var(--card-border)' }}>
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') send(); }}
              maxLength={500}
              placeholder="Tanya Bot-BISA — data halaman ini atau hal umum…"
              disabled={loading}
              className="flex-1 min-w-0 rounded-full px-3 py-2 text-sm outline-none"
              style={{ background: 'var(--bg)', border: '1px solid var(--card-border)', color: 'var(--text)' }}
            />
            <button type="button" onClick={() => send()} disabled={loading || !input.trim()}
              aria-label="Kirim pertanyaan"
              className="inline-flex items-center justify-center rounded-full w-10 h-10 text-white shrink-0 disabled:opacity-40"
              style={{ background: 'linear-gradient(135deg,#0072CE,#00AEEF)' }}>
              <Send size={17} />
            </button>
          </div>
          <div className="shrink-0 px-3 pb-2 text-[10px] t-muted text-center">
            Demo — jawaban dashboard bersumber dari data halaman; jawaban umum dan gambar AI ditandai jelas dan bisa salah.
            <br />Jangan mengetik data pribadi selain nama panggilan (nama hanya tersimpan di perangkat ini).
          </div>
        </div>
      )}
      {share && <AssistantShareSheet entry={share} onClose={() => setShare(null)} />}
    </>
  );
}
