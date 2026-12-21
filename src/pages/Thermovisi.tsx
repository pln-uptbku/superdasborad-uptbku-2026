import React, { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Thermometer } from 'lucide-react';
import { useData, usePageSources, useSource } from '../lib/data';
import { setAssistantContext, todayId } from '../lib/assistant';
import {
  summarizeThermovisi, thermovisiDefaultYear, thermovisiHeadline,
  ThermovisiData, ThermovisiKondisi, ThermovisiRow,
} from '../lib/parsers';
import { fmtDate, fmtNum, MONTHS_SHORT } from '../lib/sheets';
import { C, Card, ChartCard, Col, Gate, PageHeader, Select, SortableTable, StatCard, useChartTheme } from '../components/ui';
import { SimplePie } from '../components/charts';
import { ExportSheet, XKpis, XNote, XSection, XTable } from '../lib/export';

/**
 * Thermovisi (NEW SRINTAMI) — pengukuran suhu titik sambungan
 * jaringan (dead end/clamp C1, midspan joint MJ, repair sleeve RS).
 *
 * Sumber: sheet "REKAP THERMOVISI JARINGAN UPT BENGKULU" tab
 * ASESMEN THERMOVISI YYYY (satu baris = satu titik ukur). Kondisi
 * dipakai apa adanya dari sheet — ambang SKDIR tidak ada di sheet
 * (tab PERHITUNGAN SKDIR kosong), tidak dihitung ulang (default
 * rencana §5.1). Tanpa % realisasi/target: tab TARGET DAN
 * REALISASI layout-nya multi-tabel rapuh (default §5.2); halaman
 * menampilkan titik terukur + kondisi apa adanya. Kartu mengikuti
 * filter struktural (tahun/ULTG/penghantar/jenis titik); filter
 * Kondisi hanya menyaring tabel titik bermasalah (pola Pentanahan).
 * Tabel titik tidak memuat 15 ribu baris ke DOM: hanya non-BAIK,
 * terurut urgensi, paginasi 50.
 */
export default function Thermovisi() {
  usePageSources(['thermovisi']);
  const s = useSource('thermovisi');
  const { refresh } = useData();
  return <Gate sources={[s]} onRetry={() => refresh(['thermovisi'])} text="Memuat data Thermovisi…">{() => <Body data={s.data!} />}</Gate>;
}

const shortPht = (pht: string) => pht.replace(/^TRS\s+\d+\s*KV\s+/i, '').replace(/^(TOWER\s+)?SUT[ET]\s+\d+\s*KV\s+/i, '');
const KONDISI_COLOR: Record<ThermovisiKondisi, string> = {
  BAIK: C.ok, 'PERIKSA SAAT HAR': C.warn, 'PERBAIKI < 3 BLN': C.alert,
  'PERBAIKI < 1 BLN': '#FF6B35', DARURAT: C.crit, 'NO DATA': C.blue,
};
const URGENCY: Record<ThermovisiKondisi, number> = {
  DARURAT: 0, 'PERBAIKI < 1 BLN': 1, 'PERBAIKI < 3 BLN': 2, 'PERIKSA SAAT HAR': 3, 'NO DATA': 4, BAIK: 5,
};
const fmtSuhu = (v: number | null) => (v == null ? '—' : fmtNum(v, 1));

interface PhtAgg {
  penghantar: string; ultg: string; total: number;
  baik: number; periksa: number; perbaiki: number; darurat: number; noData: number;
}

function Body({ data }: { data: ThermovisiData }) {
  const [tahun, setTahun] = useState(() => thermovisiDefaultYear(data));
  const [ultg, setUltg] = useState('Semua');
  const [pht, setPht] = useState('Semua');
  const [jenis, setJenis] = useState('Semua');
  const [kondisi, setKondisi] = useState('Semua');
  const yearRows = useMemo(() => data.rowsByYear[tahun] ?? [], [data, tahun]);
  const phtOptions = useMemo(
    () => [...new Set(yearRows.map((r) => r.penghantar))].sort(),
    [yearRows],
  );
  const jenisOptions = useMemo(
    () => [...new Set(yearRows.map((r) => r.pst).filter(Boolean))].sort(),
    [yearRows],
  );
  // Filter struktural: kartu + chart + tabel per penghantar mengikuti ini.
  const rows = useMemo(() => yearRows.filter((r) =>
    (ultg === 'Semua' || r.ultg === ultg)
    && (pht === 'Semua' || r.penghantar === pht)
    && (jenis === 'Semua' || r.pst === jenis)), [yearRows, ultg, pht, jenis]);
  const sum = useMemo(() => summarizeThermovisi(rows), [rows]);
  const problemRows = useMemo(
    () => rows.filter((r) => r.kondisi !== 'BAIK' && (kondisi === 'Semua' || r.kondisi === kondisi))
      .sort((a, b) => URGENCY[a.kondisi] - URGENCY[b.kondisi]
        || (b.delta ?? -Infinity) - (a.delta ?? -Infinity)
        || (b.tanggal?.getTime() ?? 0) - (a.tanggal?.getTime() ?? 0)),
    [rows, kondisi],
  );
  const perPht = useMemo<PhtAgg[]>(() => {
    const map = new Map<string, PhtAgg>();
    for (const r of rows) {
      let a = map.get(r.penghantar);
      if (!a) {
        a = { penghantar: r.penghantar, ultg: r.ultg, total: 0, baik: 0, periksa: 0, perbaiki: 0, darurat: 0, noData: 0 };
        map.set(r.penghantar, a);
      }
      a.total++;
      if (r.kondisi === 'BAIK') a.baik++;
      else if (r.kondisi === 'PERIKSA SAAT HAR') a.periksa++;
      else if (r.kondisi === 'DARURAT') a.darurat++;
      else if (r.kondisi === 'NO DATA') a.noData++;
      else a.perbaiki++;
    }
    return [...map.values()].sort((a, b) => b.total - a.total);
  }, [rows]);

  const scope = [ultg !== 'Semua' ? `ULTG ${ultg}` : 'UPT Bengkulu', pht !== 'Semua' ? shortPht(pht) : '', jenis !== 'Semua' ? jenis : '']
    .filter(Boolean).join(' · ');
  const pctBaik = sum.total ? sum.baik / sum.total * 100 : null;

  // Konteks AI Assistant — angka yang sama dengan kartu di bawah.
  const ctx = useMemo(() => ({
    page: 'thermovisi' as const,
    tahun,
    filter: {
      ...(ultg !== 'Semua' ? { ultg } : {}),
      ...(pht !== 'Semua' ? { penghantar: pht } : {}),
      ...(jenis !== 'Semua' ? { jenisTitik: jenis } : {}),
      ...(kondisi !== 'Semua' ? { kondisi } : {}),
    } as Record<string, string>,
    ringkasan: {
      headline: thermovisiHeadline(data, tahun),
      tahun,
      titikTerukur: sum.total,
      c1: sum.c1,
      mj: sum.mj,
      rs: sum.rs,
      baik: sum.baik,
      persenBaik: pctBaik != null ? Math.round(pctBaik * 100) / 100 : null,
      periksaSaatHar: sum.periksa,
      perbaiki3Bln: sum.perbaiki3,
      perbaiki1Bln: sum.perbaiki1,
      darurat: sum.darurat,
      noData: sum.noData,
      perPhtTeratas: perPht.slice(0, 5).map((a) => ({ penghantar: a.penghantar, titik: a.total, darurat: a.darurat, perbaiki: a.perbaiki })),
      catatan: 'WAJIB kutip headline Thermovisi lengkap apa adanya sebagai kalimat pertama jawaban (titik terukur, BAIK + %, PERIKSA SAAT HAR, PERBAIKI <3 BLN/<1 BLN, DARURAT, NO DATA) — jangan hanya menyebut satu kondisi. Kondisi apa adanya dari sheet ASESMEN THERMOVISI (tidak dihitung ulang; ambang SKDIR tidak ada di sheet). Tidak ada target/% realisasi thermovisi di dashboard. Angka kartu mengikuti filter aktif; headline adalah total tahun terpilih.',
    },
    sumber: [`ASESMEN THERMOVISI ${tahun} (REKAP THERMOVISI JARINGAN)`],
    diakses: todayId(),
  }), [data, tahun, sum, pctBaik, perPht, ultg, pht, jenis, kondisi]);
  useEffect(() => {
    setAssistantContext('thermovisi', ctx);
    return () => setAssistantContext('thermovisi', null);
  }, [ctx]);

  return (
    <div className="space-y-5">
      <PageHeader
        title={<>Thermovisi (NS)</>}
        subtitle={<>Pengukuran suhu titik sambungan jaringan · sheet “REKAP THERMOVISI JARINGAN UPT BENGKULU” tab ASESMEN THERMOVISI {tahun} · {scope}: <b className="t-accent">{fmtNum(sum.total)} titik</b> terukur · {fmtNum(sum.baik)} BAIK{pctBaik != null ? ` (${fmtNum(pctBaik, 2)}%)` : ''} · {fmtNum(sum.periksa)} PERIKSA SAAT HAR · {fmtNum(sum.perbaiki3 + sum.perbaiki1)} PERBAIKI · {fmtNum(sum.darurat)} DARURAT</>}
        right={
          <div className="flex flex-wrap gap-3">
            <div className="w-[130px]"><Select label="Tahun" value={String(tahun)} onChange={(v) => { setTahun(+v); setPht('Semua'); setJenis('Semua'); }} options={data.years.map(String)} /></div>
            <div className="w-[170px]"><Select label="ULTG" value={ultg} onChange={setUltg} options={['Semua', 'PEKALONGAN', 'LAHAT']} /></div>
            <div className="w-[220px]"><Select label="Penghantar" value={pht} onChange={setPht} options={['Semua', ...phtOptions]} /></div>
            <div className="w-[140px]"><Select label="Jenis Titik" value={jenis} onChange={setJenis} options={['Semua', ...jenisOptions]} /></div>
            <div className="w-[200px]"><Select label="Kondisi (tabel)" value={kondisi} onChange={setKondisi} options={['Semua', 'DARURAT', 'PERBAIKI < 1 BLN', 'PERBAIKI < 3 BLN', 'PERIKSA SAAT HAR', 'NO DATA']} /></div>
          </div>
        } />
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        <StatCard label={`Titik Terukur ${tahun}`} value={fmtNum(sum.total)} color={C.cyan} icon={<Thermometer />} sub={`C1 ${fmtNum(sum.c1)} · MJ ${fmtNum(sum.mj)} · RS ${fmtNum(sum.rs)}`} />
        <StatCard label="BAIK" value={fmtNum(sum.baik)} color={C.ok} sub={pctBaik != null ? `${fmtNum(pctBaik, 2)}% dari terukur` : undefined} />
        <StatCard label="PERIKSA SAAT HAR" value={fmtNum(sum.periksa)} color={C.warn} sub={sum.total ? `${fmtNum(sum.periksa / sum.total * 100, 1)}% dari terukur` : undefined} />
        <StatCard label="PERBAIKI < 3 BLN" value={fmtNum(sum.perbaiki3)} color={C.alert} sub={sum.total ? `${fmtNum(sum.perbaiki3 / sum.total * 100, 1)}% dari terukur` : undefined} />
        <StatCard label="PERBAIKI < 1 BLN" value={fmtNum(sum.perbaiki1)} color="#FF6B35" sub={sum.total ? `${fmtNum(sum.perbaiki1 / sum.total * 100, 2)}% dari terukur` : undefined} />
        <StatCard label="DARURAT" value={fmtNum(sum.darurat)} color={C.crit} sub="perbaiki < 3 hari" />
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="% BAIK" value={pctBaik != null ? `${fmtNum(pctBaik, 2)}%` : '—'} color={pctBaik != null && pctBaik >= 95 ? C.ok : pctBaik != null && pctBaik >= 85 ? C.warn : C.crit} sub={`${fmtNum(sum.baik)} dari ${fmtNum(sum.total)} titik`} />
        <StatCard label="Titik Non-BAIK" value={fmtNum(sum.nonBaik)} color={C.purple} sub="termasuk NO DATA" />
        <StatCard label="NO DATA" value={fmtNum(sum.noData)} color={C.blue} sub="kondisi NO DATA di sheet" />
        <StatCard label="Penghantar Terukur" value={fmtNum(perPht.length)} color={C.gold} sub={sum.bebanRendah ? `${fmtNum(sum.bebanRendah)} titik uji beban rendah` : `tahun ${tahun}`} />
      </div>
      <Charts rows={rows} perPht={perPht} sum={sum} tahun={tahun} />
      <PerPhtTable perPht={perPht} tahun={tahun} />
      <ProblemTable rows={problemRows} kondisi={kondisi} tahun={tahun} />
      <Card>
        <div className="text-xs t-muted">
          Kondisi dipakai apa adanya dari sheet (BAIK / PERIKSA SAAT HAR / PERBAIKI &lt; 3 BLN / PERBAIKI &lt; 1 BLN /
          DARURAT / NO DATA) — ambang delta/suhu SKDIR tidak ada di sheet (tab PERHITUNGAN SKDIR kosong),
          jadi dashboard tidak menghitung ulang kondisi. Halaman ini tidak menampilkan target/% realisasi:
          tab TARGET DAN REALISASI layout-nya multi-tabel dan belum aman dibaca otomatis; yang ditampilkan
          titik terukur + kondisi apa adanya{tahun === 2025 ? ' (data 2025 hanya Jul–Nov, struktur kolom berbeda, parser per nama header)' : ''}.
          {sum.suhuKawatEkstrem > 0 && <> Ada {fmtNum(sum.suhuKawatEkstrem)} titik dengan Suhu Kawat &gt;300 °C pada filter saat ini
          (dugaan salah ketik di sheet) — nilainya ditampilkan apa adanya di tabel dan tidak memengaruhi hitungan kartu.</>}
          {' '}Jenis titik: C1 = dead end/clamp, MJ = midspan joint, RS = repair sleeve.
        </div>
      </Card>
      <ExportSheetThermovisi data={data} tahun={tahun} sum={sum} perPht={perPht} pctBaik={pctBaik} />
    </div>
  );
}

function Charts({ rows, perPht, sum, tahun }: {
  rows: ThermovisiRow[]; perPht: PhtAgg[];
  sum: ReturnType<typeof summarizeThermovisi>; tahun: number;
}) {
  const t = useChartTheme();
  const axis = { tick: { fill: t.axis, fontSize: 10 } };
  const perBulan = useMemo(() => {
    const baik = new Array(12).fill(0) as number[];
    const nonBaik = new Array(12).fill(0) as number[];
    for (const r of rows) {
      if (!r.tanggal) continue;
      if (r.kondisi === 'BAIK') baik[r.tanggal.getMonth()]++;
      else nonBaik[r.tanggal.getMonth()]++;
    }
    return baik.map((v, i) => ({ bulan: MONTHS_SHORT[i], BAIK: v, 'Non-BAIK': nonBaik[i] }))
      .filter((d) => d.BAIK + d['Non-BAIK'] > 0);
  }, [rows]);
  const kondisiPht = useMemo(
    () => perPht.map((a) => ({
      pht: shortPht(a.penghantar), BAIK: a.baik, 'PERIKSA SAAT HAR': a.periksa,
      PERBAIKI: a.perbaiki, DARURAT: a.darurat,
    })),
    [perPht],
  );
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
      <ChartCard title={`1. Komposisi Kondisi ${tahun}`} height={300}>
        <SimplePie
          data={[
            { name: 'BAIK', value: sum.baik },
            { name: 'PERIKSA SAAT HAR', value: sum.periksa },
            { name: 'PERBAIKI < 3 BLN', value: sum.perbaiki3 },
            { name: 'PERBAIKI < 1 BLN', value: sum.perbaiki1 },
            { name: 'DARURAT', value: sum.darurat },
            ...(sum.noData > 0 ? [{ name: 'NO DATA', value: sum.noData }] : []),
          ]}
          colors={KONDISI_COLOR} />
      </ChartCard>
      <ChartCard title={`2. Titik Terukur per Bulan ${tahun}`} height={300} className="lg:col-span-1 xl:col-span-2">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={perBulan} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} vertical={false} />
            <XAxis dataKey="bulan" {...axis} />
            <YAxis {...axis} tickFormatter={(v: number) => fmtNum(v)} />
            <Tooltip {...t.tooltip} formatter={(v: number, n: string) => [fmtNum(v), n]} />
            <Legend formatter={(v) => <span style={{ color: t.legend.color }}>{v}</span>} />
            <Bar dataKey="BAIK" stackId="titik" fill={C.ok} />
            <Bar dataKey="Non-BAIK" stackId="titik" fill={C.warn} radius={[6, 6, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
      <ChartCard title={`3. Kondisi per Penghantar ${tahun}`} height={460} className="lg:col-span-2 xl:col-span-3">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={kondisiPht} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} horizontal={false} />
            <XAxis type="number" {...axis} tickFormatter={(v: number) => fmtNum(v)} />
            <YAxis type="category" dataKey="pht" width={110} {...axis} />
            <Tooltip {...t.tooltip} formatter={(v: number, n: string) => [fmtNum(v), n]} />
            <Legend formatter={(v) => <span style={{ color: t.legend.color }}>{v}</span>} />
            <Bar dataKey="BAIK" stackId="kondisi" fill={C.ok} />
            <Bar dataKey="PERIKSA SAAT HAR" stackId="kondisi" fill={C.warn} />
            <Bar dataKey="PERBAIKI" stackId="kondisi" fill={C.alert} />
            <Bar dataKey="DARURAT" stackId="kondisi" fill={C.crit} radius={[0, 6, 6, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
    </div>
  );
}

function PerPhtTable({ perPht, tahun }: { perPht: PhtAgg[]; tahun: number }) {
  const cols: Col<PhtAgg>[] = [
    { key: 'penghantar', label: 'PENGHANTAR', value: (r) => r.penghantar },
    { key: 'ultg', label: 'ULTG', value: (r) => r.ultg || '—' },
    { key: 'total', label: 'TITIK', value: (r) => r.total, render: (r) => fmtNum(r.total), align: 'right' },
    { key: 'baik', label: 'BAIK', value: (r) => r.baik, render: (r) => <span style={{ color: C.ok, fontWeight: 700 }}>{fmtNum(r.baik)}</span>, align: 'right' },
    { key: 'pctBaik', label: '% BAIK', value: (r) => (r.total ? r.baik / r.total * 100 : null), render: (r) => <b>{r.total ? `${fmtNum(r.baik / r.total * 100, 1)}%` : '—'}</b>, align: 'right' },
    { key: 'periksa', label: 'PERIKSA SAAT HAR', value: (r) => r.periksa, render: (r) => <span style={{ color: r.periksa ? C.warn : undefined, fontWeight: r.periksa ? 700 : 400 }}>{fmtNum(r.periksa)}</span>, align: 'right' },
    { key: 'perbaiki', label: 'PERBAIKI', value: (r) => r.perbaiki, render: (r) => <span style={{ color: r.perbaiki ? C.alert : undefined, fontWeight: r.perbaiki ? 700 : 400 }}>{fmtNum(r.perbaiki)}</span>, align: 'right' },
    { key: 'darurat', label: 'DARURAT', value: (r) => r.darurat, render: (r) => <span style={{ color: r.darurat ? C.crit : undefined, fontWeight: r.darurat ? 700 : 400 }}>{fmtNum(r.darurat)}</span>, align: 'right' },
    { key: 'noData', label: 'NO DATA', value: (r) => r.noData, render: (r) => fmtNum(r.noData), align: 'right' },
  ];
  return (
    <Card>
      <h3 className="h-section mb-3">Thermovisi per Penghantar {tahun}</h3>
      <SortableTable rows={perPht} cols={cols} />
      <div className="text-xs t-muted mt-3">
        Dihitung dari tab ASESMEN THERMOVISI {tahun} mengikuti filter; PERBAIKI = PERBAIKI &lt; 3 BLN + PERBAIKI &lt; 1 BLN.
      </div>
    </Card>
  );
}

function ProblemTable({ rows, kondisi, tahun }: { rows: ThermovisiRow[]; kondisi: string; tahun: number }) {
  const cols: Col<ThermovisiRow>[] = [
    { key: 'kondisi', label: 'KONDISI', value: (r) => URGENCY[r.kondisi], render: (r) => <span style={{ color: KONDISI_COLOR[r.kondisi], fontWeight: 700 }}>{r.kondisi}</span> },
    { key: 'lokasi', label: 'LOKASI', value: (r) => r.lokasi },
    { key: 'penghantar', label: 'PENGHANTAR', value: (r) => r.penghantar },
    { key: 'ultg', label: 'ULTG', value: (r) => r.ultg || '—' },
    { key: 'pst', label: 'JENIS', value: (r) => r.pst || '—' },
    { key: 'alat', label: 'ALAT', value: (r) => r.alat || '—' },
    { key: 'tanggal', label: 'TANGGAL', value: (r) => r.tanggal, render: (r) => fmtDate(r.tanggal), align: 'right' },
    { key: 'suhuObjek', label: 'SUHU OBJEK °C', value: (r) => r.suhuObjek, render: (r) => fmtSuhu(r.suhuObjek), align: 'right' },
    { key: 'suhuKawat', label: 'SUHU KAWAT °C', value: (r) => r.suhuKawat, render: (r) => fmtSuhu(r.suhuKawat), align: 'right' },
    { key: 'delta', label: tahun === 2025 ? 'DELTA' : 'DELTA I MAX', value: (r) => r.delta, render: (r) => (r.delta == null ? '—' : fmtNum(r.delta, 2)), align: 'right' },
  ];
  return (
    <Card>
      <h3 className="h-section mb-3">Titik Bermasalah{kondisi !== 'Semua' ? ` — ${kondisi}` : ''} ({fmtNum(rows.length)} titik, urgensi tertinggi dulu)</h3>
      <SortableTable rows={rows} cols={cols} pageSize={50} maxHeight={620} />
      <div className="text-xs t-muted mt-3">
        Hanya titik non-BAIK yang ditampilkan (DARURAT dulu, lalu PERBAIKI &lt; 1 BLN, PERBAIKI &lt; 3 BLN,
        PERIKSA SAAT HAR, NO DATA; dalam kondisi yang sama Delta terbesar dulu). Nilai suhu/delta apa adanya
        dari sheet, termasuk outlier dugaan salah ketik.
      </div>
    </Card>
  );
}

function ExportSheetThermovisi({ data, tahun, sum, perPht, pctBaik }: {
  data: ThermovisiData; tahun: number;
  sum: ReturnType<typeof summarizeThermovisi>; perPht: PhtAgg[]; pctBaik: number | null;
}) {
  return (
    <ExportSheet meta={{
      title: `Thermovisi ${tahun}`,
      subtitle: `${fmtNum(sum.total)} titik terukur · ${fmtNum(sum.baik)} BAIK${pctBaik != null ? ` (${fmtNum(pctBaik, 2)}%)` : ''} · ${fmtNum(sum.periksa)} PERIKSA SAAT HAR · ${fmtNum(sum.perbaiki3 + sum.perbaiki1)} PERBAIKI · ${fmtNum(sum.darurat)} DARURAT`,
      fileBase: `Thermovisi_${tahun}`,
    }}>
      <XKpis items={[
        { label: 'Titik Terukur', value: fmtNum(sum.total), sub: `C1 ${fmtNum(sum.c1)} · MJ ${fmtNum(sum.mj)} · RS ${fmtNum(sum.rs)}`, color: C.cyan },
        { label: 'BAIK', value: fmtNum(sum.baik), sub: pctBaik != null ? `${fmtNum(pctBaik, 2)}%` : undefined, color: C.ok },
        { label: 'PERIKSA SAAT HAR', value: fmtNum(sum.periksa), color: C.warn },
        { label: 'PERBAIKI', value: fmtNum(sum.perbaiki3 + sum.perbaiki1), sub: `<3 BLN ${fmtNum(sum.perbaiki3)} · <1 BLN ${fmtNum(sum.perbaiki1)}`, color: C.alert },
        { label: 'DARURAT', value: fmtNum(sum.darurat), sub: 'perbaiki < 3 hari', color: C.crit },
      ]} />
      <XSection title="Komposisi Kondisi" height={160}>
        <SimplePie
          data={[
            { name: 'BAIK', value: sum.baik },
            { name: 'PERIKSA SAAT HAR', value: sum.periksa },
            { name: 'PERBAIKI < 3 BLN', value: sum.perbaiki3 },
            { name: 'PERBAIKI < 1 BLN', value: sum.perbaiki1 },
            { name: 'DARURAT', value: sum.darurat },
            ...(sum.noData > 0 ? [{ name: 'NO DATA', value: sum.noData }] : []),
          ]}
          colors={KONDISI_COLOR} />
      </XSection>
      <XTable title={`Thermovisi per Penghantar ${tahun}`}
        headers={['PENGHANTAR', 'TITIK', 'BAIK', '% BAIK', 'PERIKSA', 'PERBAIKI', 'DARURAT']}
        aligns={['left', 'right', 'right', 'right', 'right', 'right', 'right']}
        rows={perPht.map((a) => [shortPht(a.penghantar), fmtNum(a.total), fmtNum(a.baik),
          a.total ? `${fmtNum(a.baik / a.total * 100, 1)}%` : '—',
          fmtNum(a.periksa), fmtNum(a.perbaiki), fmtNum(a.darurat)])}
        maxRows={17} compact />
      <XNote>
        Sumber: sheet “REKAP THERMOVISI JARINGAN UPT BENGKULU” tab ASESMEN THERMOVISI {tahun}.
        Kondisi apa adanya dari sheet (ambang SKDIR tidak ada di sheet, tidak dihitung ulang);
        tanpa target/% realisasi. NO DATA {fmtNum(sum.noData)} titik.
        Headline: {thermovisiHeadline(data, tahun)}
      </XNote>
    </ExportSheet>
  );
}
