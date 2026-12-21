import React, { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { RadioTower } from 'lucide-react';
import { useData, usePageSources, useSource } from '../lib/data';
import { setAssistantContext, todayId } from '../lib/assistant';
import { hiHeadline, HiBlock, HiRow, HiTransmisiData } from '../lib/parsers';
import { fmtNum } from '../lib/sheets';
import { C, Card, ChartCard, Col, Gate, PageHeader, Select, SortableTable, StatCard, useChartTheme } from '../components/ui';
import { SimplePie } from '../components/charts';
import { ExportSheet, XKpis, XNote, XSection, XTable } from '../lib/export';

/**
 * HI Transmisi (NEW SRINTAMI) — Health Index jaringan per penghantar.
 *
 * Sumber: sheet "MONITORING HI TRANSMISI UPT BENGKULU" tab HI PER PHT,
 * snapshot harian (blok tanggal terbaru + 14 sebelumnya untuk tren).
 * HI% ditampilkan apa adanya dari sheet (tidak dihitung ulang — definisi
 * penyebutnya belum tertulis di sheet). "Belum berstatus" adalah turunan
 * selisih JML − (KRITIS+WASPADA+AMAN). Tanpa target HI (target 2026
 * belum ada di sheet). Detail per tower (tab HI PROKER) ditunda — v1
 * per penghantar. Default sesuai rencana NS §5.3/§5.4/§5.8.
 */
export default function HiTransmisi() {
  usePageSources(['hiTransmisi']);
  const s = useSource('hiTransmisi');
  const { refresh } = useData();
  return <Gate sources={[s]} onRetry={() => refresh(['hiTransmisi'])} text="Memuat data HI Transmisi…">{() => <Body data={s.data!} />}</Gate>;
}

const pct = (v: number | null | undefined) => (v == null ? '—' : `${fmtNum(v, 2)}%`);
const hiColor = (v: number | null | undefined) => (v == null ? C.blue : v >= 95 ? C.ok : v >= 90 ? C.warn : C.crit);
const shortPht = (pht: string) => pht.replace(/^TRS\s+\d+KV\s+/i, '');


function Body({ data }: { data: HiTransmisiData }) {
  const [ultg, setUltg] = useState('Semua');
  const tot = data.tower.total;
  const spanTot = data.span.total;
  const ultgHi = (name: string) => data.tower.ultgRows.find((u) => u.ultg === name);
  const pek = ultgHi('PEKALONGAN');
  const lah = ultgHi('LAHAT');
  const inUltg = (r: HiRow) => ultg === 'Semua' || r.ultg === ultg;
  // Kartu + donat mengikuti filter ULTG (pola Pentanahan: kartu mengikuti
  // filter struktural). Ringkasan terpilih = baris TOTAL sheet bila Semua,
  // baris subtotal ULTG sheet bila terfilter — bukan jumlah baris PHT.
  const sel = ultg === 'Semua' ? tot : data.tower.ultgRows.find((u) => u.ultg === ultg) ?? tot;
  const spanSel = ultg === 'Semua' ? spanTot : data.span.ultgRows.find((u) => u.ultg === ultg) ?? spanTot;
  const scope = ultg === 'Semua' ? 'UPT Bengkulu' : `ULTG ${ultg}`;
  const towerRows = useMemo(() => data.tower.rows.filter(inUltg), [data, ultg]); // eslint-disable-line
  const spanRows = useMemo(() => data.span.rows.filter(inUltg), [data, ultg]); // eslint-disable-line
  const terendah = useMemo(
    () => [...data.tower.rows].filter((r) => r.hi != null).sort((a, b) => (a.hi ?? 0) - (b.hi ?? 0)),
    [data],
  );
  const terendahSel = useMemo(
    () => terendah.filter(inUltg),
    [terendah, ultg], // eslint-disable-line
  );

  // Konteks AI Assistant — angka yang sama dengan kartu di bawah.
  const ctx = useMemo(() => ({
    page: 'hi-transmisi' as const,
    filter: (ultg !== 'Semua' ? { ultg } : {}) as Record<string, string>,
    ringkasan: {
      headline: hiHeadline(data),
      tanggalSnapshot: data.tanggal,
      hiTower: tot?.hi ?? null,
      hiSpan: spanTot?.hi ?? null,
      kritis: tot?.kritis ?? null,
      waspada: tot?.waspada ?? null,
      aman: tot?.aman ?? null,
      belumBerstatus: tot?.belumBerstatus ?? null,
      totalTower: tot?.jml ?? null,
      kritisSpan: spanTot?.kritis ?? null,
      waspadaSpan: spanTot?.waspada ?? null,
      amanSpan: spanTot?.aman ?? null,
      totalSpan: spanTot?.jml ?? null,
      hiPekalongan: pek?.hi ?? null,
      hiLahat: lah?.hi ?? null,
      phtTerendah: terendah.slice(0, 5).map((r) => ({ pht: r.pht, hi: r.hi, kritis: r.kritis })),
      catatan: 'Kutip headline apa adanya termasuk tanda % dan rincian KRITIS/WASPADA/AMAN/belum berstatus. HI% apa adanya dari sheet MONITORING HI TRANSMISI tab HI PER PHT (snapshot harian); belumBerstatus = JML sheet dikurangi KRITIS+WASPADA+AMAN.',
    },
    sumber: ['HI PER PHT (MONITORING HI TRANSMISI)'],
    diakses: todayId(),
  }), [data, tot, spanTot, pek, lah, terendah, ultg]);
  useEffect(() => {
    setAssistantContext('hi-transmisi', ctx);
    return () => setAssistantContext('hi-transmisi', null);
  }, [ctx]);

  return (
    <div className="space-y-5">
      <PageHeader
        title={<>HI Transmisi (NS)</>}
        subtitle={<>Sheet “MONITORING HI TRANSMISI UPT BENGKULU” tab HI PER PHT · snapshot <b className="t-accent">{data.tanggal}</b>{sel ? <> · {scope}: HI Tower <b className="t-accent">{pct(sel.hi)}</b> · {fmtNum(sel.kritis)} KRITIS · {fmtNum(sel.waspada)} WASPADA · {fmtNum(sel.aman)} AMAN · {fmtNum(sel.belumBerstatus)} belum berstatus dari {fmtNum(sel.jml)} tower</> : ''}</>}
        right={
          <div className="w-[200px]">
            <Select label="ULTG" value={ultg} onChange={setUltg} options={['Semua', 'PEKALONGAN', 'LAHAT']} />
          </div>
        } />
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        <StatCard label={`HI Tower — ${scope}`} value={pct(sel?.hi)} color={hiColor(sel?.hi)} icon={<RadioTower />} sub={`snapshot ${data.tanggal}`} />
        <StatCard label={`HI Span — ${scope}`} value={pct(spanSel?.hi)} color={hiColor(spanSel?.hi)} sub={spanSel ? `${fmtNum(spanSel.kritis)} KRITIS · ${fmtNum(spanSel.waspada)} WASPADA · dari ${fmtNum(spanSel.jml)} span` : undefined} />
        <StatCard label="KRITIS" value={fmtNum(sel?.kritis)} color={C.crit} sub={`tower ${scope}`} />
        <StatCard label="WASPADA" value={fmtNum(sel?.waspada)} color={C.warn} sub={`tower ${scope}`} />
        <StatCard label="AMAN" value={fmtNum(sel?.aman)} color={C.ok} sub={`tower ${scope}`} />
        <StatCard label="Belum Berstatus" value={fmtNum(sel?.belumBerstatus)} color={C.blue} sub={sel ? `dari ${fmtNum(sel.jml)} tower ${scope}` : undefined} />
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="HI ULTG Pekalongan" value={pct(pek?.hi)} color={hiColor(pek?.hi)} sub={pek ? `${fmtNum(pek.jml)} tower · ${fmtNum(pek.kritis)} KRITIS` : undefined} />
        <StatCard label="HI ULTG Lahat" value={pct(lah?.hi)} color={hiColor(lah?.hi)} sub={lah ? `${fmtNum(lah.jml)} tower · ${fmtNum(lah.kritis)} KRITIS` : undefined} />
        <StatCard label={`PHT HI Terendah — ${scope}`} value={pct(terendahSel[0]?.hi)} color={C.crit} sub={terendahSel[0]?.pht} />
        <StatCard label="Snapshot" value={data.tanggal} color={C.cyan} sub={data.tanggalPrev ? `sebelumnya ${data.tanggalPrev}` : undefined} />
      </div>
      <Charts data={data} rows={towerRows} sel={sel} ultg={ultg} scope={scope} />
      <BlockTable title={`HI Tower per Penghantar${ultg !== 'Semua' ? ` — ULTG ${ultg}` : ''}`} block={data.tower} rows={towerRows} ultg={ultg} />
      <BlockTable title={`HI Span per Penghantar${ultg !== 'Semua' ? ` — ULTG ${ultg}` : ''}`} block={data.span} rows={spanRows} ultg={ultg} />
      <Card>
        <div className="text-xs t-muted">
          HI% ditampilkan apa adanya dari sheet (tidak dihitung ulang). Belum Berstatus adalah turunan selisih
          JML baris TOTAL/subtotal sheet − (KRITIS+WASPADA+AMAN) — bukan jumlah baris penghantar. Baris PLTU-PBAAI
          menyumbang AMAN tanpa JML di sheet, sehingga pada blok Span jumlah berstatus bisa melebihi JML
          (belum berstatus negatif); selisih ini perlu dibaca sebagai indikator, bukan hitungan resmi.
          Target HI 2026 belum ada di sheet sehingga halaman
          ini tampil tanpa target. Detail per tower (tab HI PROKER) menyusul di fase berikutnya.
        </div>
      </Card>
      <ExportSheetHi data={data} />
    </div>
  );
}

function Charts({ data, rows, sel, ultg, scope }: { data: HiTransmisiData; rows: HiRow[]; sel: HiRow | null; ultg: string; scope: string }) {
  const t = useChartTheme();
  const axis = { tick: { fill: t.axis, fontSize: 10 } };
  const barHi = useMemo(
    () => [...rows].filter((r) => r.hi != null).sort((a, b) => (a.hi ?? 0) - (b.hi ?? 0))
      .map((r) => ({ pht: shortPht(r.pht), hi: r.hi })),
    [rows],
  );
  const stacked = useMemo(
    () => [...rows].sort((a, b) => (b.kritis ?? 0) - (a.kritis ?? 0))
      .map((r) => ({ pht: shortPht(r.pht), KRITIS: r.kritis ?? 0, WASPADA: r.waspada ?? 0, AMAN: r.aman ?? 0 })),
    [rows],
  );
  const tren = useMemo(
    () => data.tren.map((p) => ({ ...p, label: p.tanggal.replace(/\/\d{4}$/, '') })),
    [data],
  );
  const tot = sel;
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
      <ChartCard title={`1. Komposisi Tower — ${scope}`} height={300}>
        <SimplePie
          data={[
            { name: 'AMAN', value: tot?.aman ?? 0 },
            { name: 'WASPADA', value: tot?.waspada ?? 0 },
            { name: 'KRITIS', value: tot?.kritis ?? 0 },
            ...(tot && (tot.belumBerstatus ?? 0) > 0 ? [{ name: 'BELUM BERSTATUS', value: tot.belumBerstatus ?? 0 }] : []),
          ]}
          colors={{ AMAN: C.ok, WASPADA: C.warn, KRITIS: C.crit, 'BELUM BERSTATUS': C.blue }} />
      </ChartCard>
      <ChartCard title={`2. Tren HI% Snapshot Harian — ${scope}`} height={300}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={tren} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} vertical={false} />
            <XAxis dataKey="label" {...axis} />
            <YAxis {...axis} domain={['dataMin - 1', 100]} tickFormatter={(v: number) => `${fmtNum(v, 0)}%`} />
            <Tooltip {...t.tooltip} formatter={(v: number, n: string) => [pct(v), n]} />
            <Legend formatter={(v) => <span style={{ color: t.legend.color }}>{v}</span>} />
            {ultg === 'Semua' ? (<>
              <Line type="monotone" dataKey="tower" name="HI Tower UPT" stroke={C.cyan} strokeWidth={2.5} dot={false} />
              <Line type="monotone" dataKey="span" name="HI Span UPT" stroke={C.ok} strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="pekalongan" name="Pekalongan" stroke={C.warn} strokeWidth={1.5} dot={false} />
              <Line type="monotone" dataKey="lahat" name="Lahat" stroke={C.purple} strokeWidth={1.5} dot={false} />
            </>) : (<>
              <Line type="monotone" dataKey={ultg === 'PEKALONGAN' ? 'pekalongan' : 'lahat'} name={`HI Tower ${scope}`} stroke={C.cyan} strokeWidth={2.5} dot={false} />
              <Line type="monotone" dataKey="tower" name="HI Tower UPT (pembanding)" stroke={C.warn} strokeWidth={1.5} strokeDasharray="5 4" dot={false} />
            </>)}
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>
      <ChartCard title="3. HI% Tower per Penghantar (terendah dulu)" height={420} className="lg:col-span-2 xl:col-span-1">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={barHi} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} horizontal={false} />
            <XAxis type="number" domain={[0, 100]} {...axis} tickFormatter={(v: number) => `${v}%`} />
            <YAxis type="category" dataKey="pht" width={110} {...axis} />
            <Tooltip {...t.tooltip} formatter={(v: number) => [pct(v), 'HI Tower']} />
            <Bar dataKey="hi" radius={[0, 6, 6, 0]}>
              {barHi.map((d) => <Cell key={d.pht} fill={hiColor(d.hi)} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
      <ChartCard title="4. Komposisi KRITIS/WASPADA/AMAN per Penghantar" height={420} className="lg:col-span-2 xl:col-span-3">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={stacked} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} horizontal={false} />
            <XAxis type="number" {...axis} tickFormatter={(v: number) => fmtNum(v)} />
            <YAxis type="category" dataKey="pht" width={110} {...axis} />
            <Tooltip {...t.tooltip} formatter={(v: number, n: string) => [fmtNum(v), n]} />
            <Legend formatter={(v) => <span style={{ color: t.legend.color }}>{v}</span>} />
            <Bar dataKey="KRITIS" stackId="a" fill={C.crit} />
            <Bar dataKey="WASPADA" stackId="a" fill={C.warn} />
            <Bar dataKey="AMAN" stackId="a" fill={C.ok} radius={[0, 6, 6, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
    </div>
  );
}

function BlockTable({ title, block, rows, ultg }: { title: string; block: HiBlock; rows: HiRow[]; ultg: string }) {
  const unit = block.jenis === 'TOWER' ? 'TOWER' : 'SPAN';
  const summary = ultg === 'Semua' ? block.total : block.ultgRows.find((u) => u.ultg === ultg) ?? null;
  const cols: Col<HiRow>[] = [
    { key: 'pht', label: 'PENGHANTAR', value: (r) => r.pht },
    { key: 'ultg', label: 'ULTG', value: (r) => r.ultg || '—' },
    { key: 'jml', label: `JML ${unit}`, value: (r) => r.jml, render: (r) => fmtNum(r.jml), align: 'right' },
    { key: 'kritis', label: 'KRITIS', value: (r) => r.kritis, render: (r) => <span style={{ color: r.kritis ? C.crit : undefined, fontWeight: r.kritis ? 700 : 400 }}>{fmtNum(r.kritis)}</span>, align: 'right' },
    { key: 'waspada', label: 'WASPADA', value: (r) => r.waspada, render: (r) => <span style={{ color: r.waspada ? C.warn : undefined, fontWeight: r.waspada ? 700 : 400 }}>{fmtNum(r.waspada)}</span>, align: 'right' },
    { key: 'aman', label: 'AMAN', value: (r) => r.aman, render: (r) => <span style={{ color: C.ok, fontWeight: 700 }}>{fmtNum(r.aman)}</span>, align: 'right' },
    { key: 'belum', label: 'BELUM BERSTATUS', value: (r) => r.belumBerstatus, render: (r) => fmtNum(r.belumBerstatus), align: 'right' },
    { key: 'hi', label: `HI ${unit}`, value: (r) => r.hi, render: (r) => <b style={{ color: hiColor(r.hi) }}>{pct(r.hi)}</b>, align: 'right' },
    {
      key: 'selisih', label: 'SELISIH HI', value: (r) => r.selisihHi, align: 'right',
      render: (r) => (r.selisihHi == null ? '—' : (
        <span style={{ color: r.selisihHi > 0 ? C.ok : r.selisihHi < 0 ? C.crit : undefined, fontWeight: 700 }}>
          {r.selisihHi > 0 ? '+' : ''}{fmtNum(r.selisihHi, 2)}%
        </span>
      )),
    },
  ];
  return (
    <Card>
      <h3 className="h-section mb-3">{title}</h3>
      <SortableTable rows={rows} cols={cols} />
      {summary && (
        <div className="text-xs t-muted mt-3">
          {ultg === 'Semua' ? 'Total UPT Bengkulu (baris TOTAL sheet)' : `Subtotal ULTG ${ultg} (baris subtotal sheet)`}: JML {fmtNum(summary.jml)} {unit.toLowerCase()} ·
          KRITIS {fmtNum(summary.kritis)} · WASPADA {fmtNum(summary.waspada)} · AMAN {fmtNum(summary.aman)} ·
          BELUM BERSTATUS {fmtNum(summary.belumBerstatus)} ·
          HI {pct(summary.hi)}{summary.selisihHi != null ? <> (selisih {summary.selisihHi > 0 ? '+' : ''}{fmtNum(summary.selisihHi, 2)}% vs snapshot sebelumnya)</> : ''}.
        </div>
      )}
    </Card>
  );
}

function ExportSheetHi({ data }: { data: HiTransmisiData }) {
  const tot = data.tower.total;
  const spanTot = data.span.total;
  const pek = data.tower.ultgRows.find((u) => u.ultg === 'PEKALONGAN');
  const lah = data.tower.ultgRows.find((u) => u.ultg === 'LAHAT');
  const rows = [...data.tower.rows].sort((a, b) => (a.hi ?? 999) - (b.hi ?? 999));
  return (
    <ExportSheet meta={{
      title: 'HI Transmisi',
      subtitle: `Snapshot ${data.tanggal} · HI Tower ${pct(tot?.hi)} · ${fmtNum(tot?.kritis)} KRITIS · ${fmtNum(tot?.waspada)} WASPADA · ${fmtNum(tot?.aman)} AMAN dari ${fmtNum(tot?.jml)} tower`,
      fileBase: `HI_Transmisi_${data.tanggal.replace(/\//g, '-')}`,
    }}>
      <XKpis items={[
        { label: 'HI Tower', value: pct(tot?.hi), sub: `snapshot ${data.tanggal}`, color: hiColor(tot?.hi) },
        { label: 'HI Span', value: pct(spanTot?.hi), sub: `${fmtNum(spanTot?.kritis)} KRITIS span`, color: hiColor(spanTot?.hi) },
        { label: 'KRITIS', value: fmtNum(tot?.kritis), sub: 'tower', color: C.crit },
        { label: 'WASPADA', value: fmtNum(tot?.waspada), sub: 'tower', color: C.warn },
        { label: 'Belum Berstatus', value: fmtNum(tot?.belumBerstatus), sub: `dari ${fmtNum(tot?.jml)} tower`, color: C.blue },
      ]} />
      <XSection title="Komposisi Tower" height={160}>
        <SimplePie
          data={[
            { name: 'AMAN', value: tot?.aman ?? 0 },
            { name: 'WASPADA', value: tot?.waspada ?? 0 },
            { name: 'KRITIS', value: tot?.kritis ?? 0 },
          ]}
          colors={{ AMAN: C.ok, WASPADA: C.warn, KRITIS: C.crit }} />
      </XSection>
      <XTable title="HI Tower per Penghantar (terendah dulu)"
        headers={['PENGHANTAR', 'ULTG', 'JML', 'KRITIS', 'WASPADA', 'AMAN', 'HI']}
        aligns={['left', 'left', 'right', 'right', 'right', 'right', 'right']}
        rows={rows.map((r) => [r.pht, r.ultg || '—', fmtNum(r.jml), fmtNum(r.kritis), fmtNum(r.waspada), fmtNum(r.aman), pct(r.hi)])}
        maxRows={17} compact />
      <XNote>
        Sumber: sheet “MONITORING HI TRANSMISI UPT BENGKULU” tab HI PER PHT, snapshot {data.tanggal}.
        HI ULTG Pekalongan {pct(pek?.hi)} ({fmtNum(pek?.jml)} tower), ULTG Lahat {pct(lah?.hi)} ({fmtNum(lah?.jml)} tower);
        HI Span {pct(spanTot?.hi)}. HI% apa adanya dari sheet; Belum Berstatus adalah turunan selisih
        JML − (KRITIS+WASPADA+AMAN). Target HI 2026 belum ada di sheet.
      </XNote>
    </ExportSheet>
  );
}
