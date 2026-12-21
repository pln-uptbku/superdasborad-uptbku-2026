import React, { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ClipboardCheck } from 'lucide-react';
import { useData, usePageSources, useSource } from '../lib/data';
import { setAssistantContext, todayId } from '../lib/assistant';
import { cuiDefaultYear, cuiHeadline, cuiTargetOf, CuiData, CuiRow, CuiStatus, summarizeCui } from '../lib/parsers';
import { fmtDate, fmtNum, MONTHS_SHORT } from '../lib/sheets';
import { Badge, C, Card, ChartCard, Col, Gate, PageHeader, Select, SortableTable, StatCard, useChartTheme } from '../components/ui';
import { SimplePie } from '../components/charts';
import { ExportSheet, XKpis, XNote, XSection, XTable } from '../lib/export';

/**
 * CUI (NEW SRINTAMI) — Climb Up Inspection 5 tahunan.
 *
 * Sumber: sheet "REKAP REALISASI CUI UPT BENGKULU" tab TARIKAN CUI
 * NS YYYY (hasil inspeksi per bay) + REKAP CUI (target vs realisasi
 * per penghantar). Status apa adanya dari sheet (AMAN/WASPADA/
 * KRITIS ↔ NILAI 9/6/1; "-" = Belum dinilai, ditampilkan eksplisit).
 * Bay terinspeksi dihitung per baris inspeksi (bay yang sama bisa
 * terinspeksi lebih dari sekali setahun). Target kartu dari REKAP
 * CUI; CHECKLIST tidak ditampilkan v1. Default rencana §5.5–§5.7.
 * Kartu mengikuti filter struktural (tahun/ULTG/penghantar/jenis
 * bay); filter Status hanya menyaring tabel inspeksi (pola
 * Pentanahan: filter hasil tidak mengubah kartu ringkasan).
 */
export default function Cui() {
  usePageSources(['cui']);
  const s = useSource('cui');
  const { refresh } = useData();
  return <Gate sources={[s]} onRetry={() => refresh(['cui'])} text="Memuat data CUI…">{() => <Body data={s.data!} />}</Gate>;
}

const pct = (v: number | null | undefined) => (v == null ? '—' : `${fmtNum(v, 2)}%`);
const shortPht = (pht: string) => pht.replace(/^TRS\s+\d+\s*KV\s+/i, '').replace(/^(TOWER\s+)?SUT[ET]\s+\d+\s*KV\s+/i, '');
const STATUS_COLOR: Record<CuiStatus, string> = { AMAN: C.ok, WASPADA: C.warn, KRITIS: C.crit, 'BELUM DINILAI': C.blue };

interface PhtAgg {
  phtKey: string; penghantar: string; ultg: string;
  total: number; aman: number; waspada: number; kritis: number; belumDinilai: number; anomali: number;
  target: number | null; realisasi: number | null; pctTarget: number | null;
}

function Body({ data }: { data: CuiData }) {
  const [tahun, setTahun] = useState(() => cuiDefaultYear(data));
  const [ultg, setUltg] = useState('Semua');
  const [pht, setPht] = useState('Semua');
  const [jenis, setJenis] = useState('Semua');
  const [status, setStatus] = useState('Semua');
  const yearRows = useMemo(() => data.rowsByYear[tahun] ?? [], [data, tahun]);
  const phtOptions = useMemo(
    () => [...new Set(yearRows.map((r) => r.penghantar))].sort(),
    [yearRows],
  );
  // Filter struktural: kartu + chart + tabel per PHT mengikuti ini.
  const rows = useMemo(() => yearRows.filter((r) =>
    (ultg === 'Semua' || r.ultg === ultg)
    && (pht === 'Semua' || r.penghantar === pht)
    && (jenis === 'Semua' || r.jenis === jenis)), [yearRows, ultg, pht, jenis]);
  const sum = useMemo(() => summarizeCui(rows), [rows]);
  const tableRows = useMemo(
    () => rows.filter((r) => status === 'Semua' || r.status === status)
      .sort((a, b) => b.anomali - a.anomali || (b.tanggal?.getTime() ?? 0) - (a.tanggal?.getTime() ?? 0)),
    [rows, status],
  );

  // Target REKAP CUI mengikuti filter penghantar; filter ULTG dipetakan
  // lewat ULTG mayoritas baris TARIKAN penghantar itu (REKAP tidak
  // punya kolom ULTG). Tanpa filter: baris TOTAL sheet apa adanya.
  const targetAgg = useMemo(() => {
    if (ultg === 'Semua' && pht === 'Semua' && data.targetTotal) {
      const t = cuiTargetOf(data.targetTotal, tahun);
      return { ...t, pct: t.target ? (t.realisasi ?? 0) / t.target * 100 : null };
    }
    const ultgOf = new Map<string, string>();
    for (const r of yearRows) if (!ultgOf.has(r.phtKey) && r.ultg) ultgOf.set(r.phtKey, r.ultg);
    let target = 0; let realisasi = 0; let ada = false;
    for (const t of data.targets) {
      if (pht !== 'Semua' && t.phtKey !== rows[0]?.phtKey && !yearRows.some((r) => r.penghantar === pht && r.phtKey === t.phtKey)) continue;
      if (ultg !== 'Semua' && ultgOf.get(t.phtKey) !== ultg) continue;
      const v = cuiTargetOf(t, tahun);
      if (v.target == null && v.realisasi == null) continue;
      ada = true; target += v.target ?? 0; realisasi += v.realisasi ?? 0;
    }
    return ada ? { target, realisasi, pct: target ? realisasi / target * 100 : null } : { target: null, realisasi: null, pct: null };
  }, [data, tahun, ultg, pht, rows, yearRows]);

  const perPht = useMemo<PhtAgg[]>(() => {
    const map = new Map<string, PhtAgg>();
    for (const r of rows) {
      let a = map.get(r.phtKey);
      if (!a) {
        a = { phtKey: r.phtKey, penghantar: r.penghantar, ultg: r.ultg, total: 0, aman: 0, waspada: 0, kritis: 0, belumDinilai: 0, anomali: 0, target: null, realisasi: null, pctTarget: null };
        map.set(r.phtKey, a);
      }
      a.total++; a.anomali += r.anomali;
      if (r.status === 'AMAN') a.aman++;
      else if (r.status === 'WASPADA') a.waspada++;
      else if (r.status === 'KRITIS') a.kritis++;
      else a.belumDinilai++;
    }
    for (const t of data.targets) {
      const v = cuiTargetOf(t, tahun);
      let a = map.get(t.phtKey);
      if (!a) {
        // Penghantar ber-target tapi belum ada inspeksi tahun ini tetap
        // tampil di chart/tabel target (mis. LAHAT-LBGAU 2026: 34/0),
        // kecuali sedang terfilter ULTG/penghantar/jenis lain.
        if (jenis !== 'Semua') continue;
        if (pht !== 'Semua') continue;
        if (ultg !== 'Semua') continue;
        if (!v.target && !v.realisasi) continue;
        a = { phtKey: t.phtKey, penghantar: t.penghantar, ultg: '', total: 0, aman: 0, waspada: 0, kritis: 0, belumDinilai: 0, anomali: 0, target: null, realisasi: null, pctTarget: null };
        map.set(t.phtKey, a);
      }
      a.target = v.target; a.realisasi = v.realisasi;
      a.pctTarget = v.target ? (v.realisasi ?? 0) / v.target * 100 : null;
    }
    return [...map.values()].sort((a, b) => b.total - a.total);
  }, [rows, data, tahun, ultg, pht, jenis]);

  const scope = [ultg !== 'Semua' ? `ULTG ${ultg}` : 'UPT Bengkulu', pht !== 'Semua' ? shortPht(pht) : '', jenis !== 'Semua' ? jenis : '']
    .filter(Boolean).join(' · ');

  // Konteks AI Assistant — angka yang sama dengan kartu di bawah.
  const ctx = useMemo(() => ({
    page: 'cui' as const,
    tahun,
    filter: {
      ...(ultg !== 'Semua' ? { ultg } : {}),
      ...(pht !== 'Semua' ? { penghantar: pht } : {}),
      ...(jenis !== 'Semua' ? { jenis } : {}),
      ...(status !== 'Semua' ? { status } : {}),
    } as Record<string, string>,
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
      target: targetAgg.target,
      realisasiTarget: targetAgg.realisasi,
      persenRealisasiTarget: targetAgg.pct != null ? Math.round(targetAgg.pct * 100) / 100 : null,
      perPhtTeratas: perPht.slice(0, 5).map((a) => ({ penghantar: a.penghantar, bay: a.total, kritis: a.kritis, anomali: a.anomali })),
      catatan: 'WAJIB kutip headline CUI lengkap apa adanya sebagai kalimat pertama jawaban (bay terinspeksi, AMAN/WASPADA/KRITIS/belum dinilai, total anomali, realisasi vs target) — jangan hanya menyebut target/realisasi. CUI = Climb Up Inspection 5 tahunan; bay terinspeksi dihitung per baris inspeksi (bay sama bisa lebih dari sekali). Target dari tab REKAP CUI. Angka kartu mengikuti filter aktif; headline adalah total tahun terpilih.',
    },
    sumber: [`TARIKAN CUI NS ${tahun}`, 'REKAP CUI'],
    diakses: todayId(),
  }), [data, tahun, sum, targetAgg, perPht, ultg, pht, jenis, status]);
  useEffect(() => {
    setAssistantContext('cui', ctx);
    return () => setAssistantContext('cui', null);
  }, [ctx]);

  return (
    <div className="space-y-5">
      <PageHeader
        title={<>CUI (NS)</>}
        subtitle={<>Climb Up Inspection 5 tahunan · sheet “REKAP REALISASI CUI UPT BENGKULU” tab TARIKAN CUI NS {tahun} + REKAP CUI · {scope}: <b className="t-accent">{fmtNum(sum.total)} bay</b> terinspeksi · {fmtNum(sum.aman)} AMAN · {fmtNum(sum.waspada)} WASPADA · {fmtNum(sum.kritis)} KRITIS · {fmtNum(sum.belumDinilai)} belum dinilai · {fmtNum(sum.anomali)} anomali</>}
        right={
          <div className="flex flex-wrap gap-3">
            <div className="w-[130px]"><Select label="Tahun" value={String(tahun)} onChange={(v) => { setTahun(+v); setPht('Semua'); }} options={data.years.map(String)} /></div>
            <div className="w-[170px]"><Select label="ULTG" value={ultg} onChange={setUltg} options={['Semua', 'PEKALONGAN', 'LAHAT']} /></div>
            <div className="w-[220px]"><Select label="Penghantar" value={pht} onChange={setPht} options={['Semua', ...phtOptions]} /></div>
            <div className="w-[140px]"><Select label="Jenis Bay" value={jenis} onChange={setJenis} options={['Semua', 'TOWER', 'SPAN']} /></div>
            <div className="w-[170px]"><Select label="Status (tabel)" value={status} onChange={setStatus} options={['Semua', 'AMAN', 'WASPADA', 'KRITIS', 'BELUM DINILAI']} /></div>
          </div>
        } />
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        <StatCard label={`Bay Terinspeksi ${tahun}`} value={fmtNum(sum.total)} color={C.cyan} icon={<ClipboardCheck />} sub={`Tower ${fmtNum(sum.tower)} · Span ${fmtNum(sum.span)} · ${fmtNum(sum.bayUnik)} bay unik`} />
        <StatCard label="AMAN" value={fmtNum(sum.aman)} color={C.ok} sub={sum.total ? `${fmtNum(sum.aman / sum.total * 100, 1)}% dari terinspeksi` : undefined} />
        <StatCard label="WASPADA" value={fmtNum(sum.waspada)} color={C.warn} sub={sum.total ? `${fmtNum(sum.waspada / sum.total * 100, 1)}% dari terinspeksi` : undefined} />
        <StatCard label="KRITIS" value={fmtNum(sum.kritis)} color={C.crit} sub={sum.total ? `${fmtNum(sum.kritis / sum.total * 100, 1)}% dari terinspeksi` : undefined} />
        <StatCard label="Belum Dinilai" value={fmtNum(sum.belumDinilai)} color={C.blue} sub="status “-” di sheet" />
        <StatCard label="Total Anomali" value={fmtNum(sum.anomali)} color={C.purple} sub={sum.total ? `rata-rata ${fmtNum(sum.anomali / sum.total, 2)} per bay` : undefined} />
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label={`Realisasi vs Target ${tahun}`} value={pct(targetAgg.pct)} color={targetAgg.pct != null && targetAgg.pct >= 100 ? C.ok : targetAgg.pct != null && targetAgg.pct >= 75 ? C.warn : C.crit} sub={targetAgg.target != null ? `${fmtNum(targetAgg.realisasi)} dari target ${fmtNum(targetAgg.target)} (REKAP CUI)` : 'target tidak ada di REKAP CUI'} />
        <StatCard label="Target" value={fmtNum(targetAgg.target)} color={C.gold} sub={`penghantar terpilih · ${tahun}`} />
        <StatCard label="Realisasi Target" value={fmtNum(targetAgg.realisasi)} color={C.ok} sub="menurut REKAP CUI" />
        <StatCard label="Penghantar Terinspeksi" value={fmtNum(perPht.filter((a) => a.total > 0).length)} color={C.cyan} sub={`dari ${fmtNum(data.targets.length)} penghantar di REKAP CUI`} />
      </div>
      <Charts rows={rows} perPht={perPht} sum={sum} tahun={tahun} />
      <PerPhtTable perPht={perPht} tahun={tahun} />
      <InspeksiTable rows={tableRows} status={status} />
      <Card>
        <div className="text-xs t-muted">
          Status dipakai apa adanya dari sheet (AMAN/WASPADA/KRITIS berpasangan NILAI 9/6/1; tab {tahun === 2025 ? '2025 tanpa kolom STATUS, status diturunkan dari NILAI dengan pemetaan yang sama; ' : ''}“Belum dinilai” adalah status “-” di sheet, tidak digabung ke AMAN).
          Bay terinspeksi dihitung per baris inspeksi — bay yang sama dapat terinspeksi lebih dari sekali dalam setahun
          ({fmtNum(sum.total)} inspeksi pada {fmtNum(sum.bayUnik)} bay unik untuk filter saat ini).
          Target dan realisasi target berasal dari tab REKAP CUI{tahun === 2025 ? ' (TARGET REKOMENDASI vs REALISASI REKOMENDASI 2025)' : ''};
          realisasi dapat melebihi target (nyata di data). Riwayat anomali 2015–2024 (tab RINCIAN CUI) dan checklist target
          5 tahunan per tower belum ditampilkan di versi ini.
        </div>
      </Card>
      <ExportSheetCui data={data} tahun={tahun} sum={sum} perPht={perPht} targetAgg={targetAgg} />
    </div>
  );
}

function Charts({ rows, perPht, sum, tahun }: { rows: CuiRow[]; perPht: PhtAgg[]; sum: ReturnType<typeof summarizeCui>; tahun: number }) {
  const t = useChartTheme();
  const axis = { tick: { fill: t.axis, fontSize: 10 } };
  const targetBar = useMemo(
    () => perPht.filter((a) => (a.target ?? 0) > 0 || (a.realisasi ?? 0) > 0)
      .sort((a, b) => (b.target ?? 0) - (a.target ?? 0))
      .map((a) => ({ pht: shortPht(a.penghantar), Target: a.target ?? 0, Realisasi: a.realisasi ?? 0 })),
    [perPht],
  );
  const anomaliBar = useMemo(
    () => [...perPht].filter((a) => a.total > 0).sort((a, b) => b.anomali - a.anomali)
      .map((a) => ({ pht: shortPht(a.penghantar), Anomali: a.anomali, KRITIS: a.kritis })),
    [perPht],
  );
  const perBulan = useMemo(() => {
    const counts = new Array(12).fill(0) as number[];
    for (const r of rows) if (r.tanggal) counts[r.tanggal.getMonth()]++;
    return counts.map((v, i) => ({ bulan: MONTHS_SHORT[i], Inspeksi: v })).filter((d) => d.Inspeksi > 0);
  }, [rows]);
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
      <ChartCard title={`1. Komposisi Status ${tahun}`} height={300}>
        <SimplePie
          data={[
            { name: 'AMAN', value: sum.aman },
            { name: 'WASPADA', value: sum.waspada },
            { name: 'KRITIS', value: sum.kritis },
            ...(sum.belumDinilai > 0 ? [{ name: 'BELUM DINILAI', value: sum.belumDinilai }] : []),
          ]}
          colors={{ AMAN: C.ok, WASPADA: C.warn, KRITIS: C.crit, 'BELUM DINILAI': C.blue }} />
      </ChartCard>
      <ChartCard title={`2. Inspeksi per Bulan ${tahun}`} height={300}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={perBulan} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} vertical={false} />
            <XAxis dataKey="bulan" {...axis} />
            <YAxis {...axis} tickFormatter={(v: number) => fmtNum(v)} />
            <Tooltip {...t.tooltip} formatter={(v: number) => [fmtNum(v), 'Bay terinspeksi']} />
            <Bar dataKey="Inspeksi" fill={C.cyan} radius={[6, 6, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
      <ChartCard title={`3. Anomali per Penghantar ${tahun}`} height={420} className="lg:col-span-2 xl:col-span-1">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={anomaliBar} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} horizontal={false} />
            <XAxis type="number" {...axis} tickFormatter={(v: number) => fmtNum(v)} />
            <YAxis type="category" dataKey="pht" width={110} {...axis} />
            <Tooltip {...t.tooltip} formatter={(v: number, n: string) => [fmtNum(v), n]} />
            <Bar dataKey="Anomali" fill={C.purple} radius={[0, 6, 6, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
      <ChartCard title={`4. Target vs Realisasi per Penghantar ${tahun} (REKAP CUI)`} height={420} className="lg:col-span-2 xl:col-span-3">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={targetBar} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} horizontal={false} />
            <XAxis type="number" {...axis} tickFormatter={(v: number) => fmtNum(v)} />
            <YAxis type="category" dataKey="pht" width={110} {...axis} />
            <Tooltip {...t.tooltip} formatter={(v: number, n: string) => [fmtNum(v), n]} />
            <Legend formatter={(v) => <span style={{ color: t.legend.color }}>{v}</span>} />
            <Bar dataKey="Target" fill={C.gold} radius={[0, 6, 6, 0]} />
            <Bar dataKey="Realisasi" fill={C.ok} radius={[0, 6, 6, 0]} />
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
    { key: 'total', label: 'BAY', value: (r) => r.total, render: (r) => fmtNum(r.total), align: 'right' },
    { key: 'aman', label: 'AMAN', value: (r) => r.aman, render: (r) => <span style={{ color: C.ok, fontWeight: 700 }}>{fmtNum(r.aman)}</span>, align: 'right' },
    { key: 'waspada', label: 'WASPADA', value: (r) => r.waspada, render: (r) => <span style={{ color: r.waspada ? C.warn : undefined, fontWeight: r.waspada ? 700 : 400 }}>{fmtNum(r.waspada)}</span>, align: 'right' },
    { key: 'kritis', label: 'KRITIS', value: (r) => r.kritis, render: (r) => <span style={{ color: r.kritis ? C.crit : undefined, fontWeight: r.kritis ? 700 : 400 }}>{fmtNum(r.kritis)}</span>, align: 'right' },
    { key: 'belum', label: 'BELUM DINILAI', value: (r) => r.belumDinilai, render: (r) => fmtNum(r.belumDinilai), align: 'right' },
    { key: 'anomali', label: 'ANOMALI', value: (r) => r.anomali, render: (r) => fmtNum(r.anomali), align: 'right' },
    { key: 'target', label: `TARGET ${tahun}`, value: (r) => r.target, render: (r) => fmtNum(r.target), align: 'right' },
    { key: 'realisasi', label: 'REALISASI', value: (r) => r.realisasi, render: (r) => fmtNum(r.realisasi), align: 'right' },
    { key: 'pctTarget', label: '% TARGET', value: (r) => r.pctTarget, render: (r) => <b style={{ color: r.pctTarget == null ? undefined : r.pctTarget >= 100 ? C.ok : r.pctTarget >= 75 ? C.warn : C.crit }}>{pct(r.pctTarget)}</b>, align: 'right' },
  ];
  return (
    <Card>
      <h3 className="h-section mb-3">CUI per Penghantar {tahun}</h3>
      <SortableTable rows={perPht} cols={cols} />
      <div className="text-xs t-muted mt-3">
        BAY/AMAN/WASPADA/KRITIS/BELUM DINILAI/ANOMALI dihitung dari tab TARIKAN CUI NS {tahun} mengikuti filter;
        TARGET/REALISASI/% dari tab REKAP CUI. Penghantar ber-target tanpa inspeksi {tahun} tetap tampil dengan BAY 0.
      </div>
    </Card>
  );
}

function InspeksiTable({ rows, status }: { rows: CuiRow[]; status: string }) {
  const cols: Col<CuiRow>[] = [
    { key: 'bay', label: 'BAY', value: (r) => r.bay },
    { key: 'penghantar', label: 'PENGHANTAR', value: (r) => r.penghantar },
    { key: 'ultg', label: 'ULTG', value: (r) => r.ultg || '—' },
    { key: 'tanggal', label: 'TANGGAL', value: (r) => r.tanggal, render: (r) => fmtDate(r.tanggal), align: 'right' },
    { key: 'anomali', label: 'ANOMALI', value: (r) => r.anomali, render: (r) => <span style={{ fontWeight: r.anomali ? 700 : 400 }}>{fmtNum(r.anomali)}</span>, align: 'right' },
    { key: 'nilai', label: 'NILAI', value: (r) => r.nilai, render: (r) => fmtNum(r.nilai), align: 'right' },
    { key: 'status', label: 'STATUS', value: (r) => r.status, render: (r) => (r.status === 'BELUM DINILAI' ? <span style={{ color: C.blue, fontWeight: 700 }}>BELUM DINILAI</span> : <Badge status={r.status} />) },
    { key: 'petugas', label: 'PETUGAS', value: (r) => r.petugas || '—' },
  ];
  return (
    <Card>
      <h3 className="h-section mb-3">Inspeksi CUI{status !== 'Semua' ? ` — ${status}` : ''} ({fmtNum(rows.length)} bay, anomali terbanyak dulu)</h3>
      <SortableTable rows={rows} cols={cols} pageSize={50} maxHeight={620} />
    </Card>
  );
}

function ExportSheetCui({ data, tahun, sum, perPht, targetAgg }: {
  data: CuiData; tahun: number; sum: ReturnType<typeof summarizeCui>; perPht: PhtAgg[];
  targetAgg: { target: number | null; realisasi: number | null; pct: number | null };
}) {
  return (
    <ExportSheet meta={{
      title: `CUI ${tahun}`,
      subtitle: `${fmtNum(sum.total)} bay terinspeksi · ${fmtNum(sum.aman)} AMAN · ${fmtNum(sum.waspada)} WASPADA · ${fmtNum(sum.kritis)} KRITIS · ${fmtNum(sum.belumDinilai)} belum dinilai · ${fmtNum(sum.anomali)} anomali`,
      fileBase: `CUI_${tahun}`,
    }}>
      <XKpis items={[
        { label: 'Bay Terinspeksi', value: fmtNum(sum.total), sub: `Tower ${fmtNum(sum.tower)} · Span ${fmtNum(sum.span)}`, color: C.cyan },
        { label: 'AMAN', value: fmtNum(sum.aman), sub: sum.total ? `${fmtNum(sum.aman / sum.total * 100, 1)}%` : undefined, color: C.ok },
        { label: 'WASPADA', value: fmtNum(sum.waspada), sub: sum.total ? `${fmtNum(sum.waspada / sum.total * 100, 1)}%` : undefined, color: C.warn },
        { label: 'KRITIS', value: fmtNum(sum.kritis), sub: sum.total ? `${fmtNum(sum.kritis / sum.total * 100, 1)}%` : undefined, color: C.crit },
        { label: 'Realisasi vs Target', value: pct(targetAgg.pct), sub: `${fmtNum(targetAgg.realisasi)} dari ${fmtNum(targetAgg.target)}`, color: C.gold },
      ]} />
      <XSection title="Komposisi Status" height={160}>
        <SimplePie
          data={[
            { name: 'AMAN', value: sum.aman },
            { name: 'WASPADA', value: sum.waspada },
            { name: 'KRITIS', value: sum.kritis },
            ...(sum.belumDinilai > 0 ? [{ name: 'BELUM DINILAI', value: sum.belumDinilai }] : []),
          ]}
          colors={{ AMAN: C.ok, WASPADA: C.warn, KRITIS: C.crit, 'BELUM DINILAI': C.blue }} />
      </XSection>
      <XTable title={`CUI per Penghantar ${tahun}`}
        headers={['PENGHANTAR', 'BAY', 'AMAN', 'WASPADA', 'KRITIS', 'ANOMALI', 'TARGET', '%']}
        aligns={['left', 'right', 'right', 'right', 'right', 'right', 'right', 'right']}
        rows={perPht.map((a) => [shortPht(a.penghantar), fmtNum(a.total), fmtNum(a.aman), fmtNum(a.waspada), fmtNum(a.kritis), fmtNum(a.anomali), fmtNum(a.target), pct(a.pctTarget)])}
        maxRows={17} compact />
      <XNote>
        Sumber: sheet “REKAP REALISASI CUI UPT BENGKULU” tab TARIKAN CUI NS {tahun} + REKAP CUI.
        CUI = Climb Up Inspection 5 tahunan; status apa adanya dari sheet (NILAI 9/6/1),
        belum dinilai {fmtNum(sum.belumDinilai)} bay. Bay terinspeksi dihitung per baris inspeksi
        ({fmtNum(sum.bayUnik)} bay unik). Headline: {cuiHeadline(data, tahun)}
      </XNote>
    </ExportSheet>
  );
}
