// Endpoint gambar sederhana Bot-BISA — POST /api/gambar { prompt }
//   -> { image: "data:image/png;base64,...", model, ms }
// GET  /api/gambar -> { ok, configured, model }
//
// Model: agnes-image-2.5-flash (GRATIS di TeraRouter, Rp0/gambar —
// SATU-SATUNYA model gambar gratis, dipelajari dari halaman Image Tool
// https://app.terarouter.xyz/image-tool, 4 Des 2026; syaratnya saldo
// wallet >= Rp10.000. Model sebelumnya qwen-image-3:venice (Rp540/
// gambar) diganti 4 Des 2026 karena kunci LLM_API_KEY_TERA ditolak
// untuk venice: HTTP 403 "access denied: this API key is not permitted
// to use image generation". Kunci itu juga ditolak untuk agnes (23:16 WIB
// 4 Des 2026) — kunci chat TIDAK PUNYA scope images. Sejak malam 4 Des
// 2026, kunci gambar TERPISAH: LLM_API_KEY_GAMBAR (kunci "GAMBAR" di
// TeraRouter, Allowed models kosong = semua model; diset user di Vercel,
// Production + Preview, Secret). Base URL sama:
// LLM_BASE_URL_TERA (default https://api.terarouter.xyz/v1).
// Endpoint mengikuti standar OpenAI: POST /v1/images/generations
// { model, prompt, size, n, response_format } -> data[0].b64_json
// (atau url sementara) — lihat app.terarouter.xyz/docs#images.
// PENGAMAN BIAYA (bagian dari spesifikasi, bukan tambahan): hanya
// dipanggil untuk permintaan gambar eksplisit (deteksi di klien —
// src/lib/assistant.ts isImageRequest); 1 gambar per permintaan (n: 1,
// TANPA retry, TANPA cadangan — model gambar gagal = jawaban gagal,
// bukan panggilan kedua); rate limit 5/menit + 20/jam per IP + maks.
// 20 gambar/hari per IP (server); klien membatasi 5/hari per perangkat
// (localStorage). Tanpa log Sheet (di luar scope PR #28) — pemakaian
// terlihat di halaman usage TeraRouter. Kunci TIDAK PERNAH ada di
// kode/repo/bundle — hanya env var Vercel.

const IMAGE_MODEL = 'agnes-image-2.5-flash'; // Rp0/gambar (gratis)
const IMAGE_SIZE = '1024x1024';
const MAX_PROMPT = 500; // sama seperti pertanyaan teks
const IMAGE_TIMEOUT_MS = 50000; // 1 percobaan, 50 dtk — di bawah maxDuration 60 (vercel.json)

const RATE_MIN = 5; // per IP per menit
const RATE_HOUR = 20; // per IP per jam
const DAILY_PER_IP = 20; // per IP per hari (server; klien lebih ketat: 5/hari)

const ipHits = new Map(); // ip -> number[] (epoch ms)
let dayCount = new Map(); // ip -> { date, count }

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function rateLimited(ip) {
  const now = Date.now();
  const arr = (ipHits.get(ip) || []).filter((t) => now - t < 3600_000);
  const lastMin = arr.filter((t) => now - t < 60_000).length;
  const lastHour = arr.length;
  if (lastMin >= RATE_MIN || lastHour >= RATE_HOUR) return true;
  const d = todayStr();
  const day = dayCount.get(ip);
  if (!day || day.date !== d) dayCount.set(ip, { date: d, count: 0 });
  if (dayCount.get(ip).count >= DAILY_PER_IP) return true;
  arr.push(now);
  ipHits.set(ip, arr);
  dayCount.get(ip).count += 1;
  if (ipHits.size > 5000) {
    for (const [k, v] of ipHits) if (!v.some((t) => now - t < 3600_000)) ipHits.delete(k);
  }
  return false;
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      try { return JSON.parse(req.body); } catch { return null; }
    }
    return req.body;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** Satu panggilan ke TeraRouter images — TANPA retry (biaya per gambar). */
async function generateImage({ baseUrl, apiKey, model, prompt, signal }) {
  const r = await fetch(`${baseUrl.replace(/\/$/, '')}/images/generations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ model, prompt, size: IMAGE_SIZE, n: 1, response_format: 'b64_json' }),
    signal,
  });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw new Error(`HTTP ${r.status}: ${text.slice(0, 200)}`);
  }
  const data = await r.json();
  const item = Array.isArray(data?.data) ? data.data[0] : null;
  if (!item) throw new Error('Model tidak mengembalikan gambar');
  if (typeof item.b64_json === 'string' && item.b64_json) {
    return `data:image/png;base64,${item.b64_json}`;
  }
  if (typeof item.url === 'string' && item.url) {
    // Sebagian model mengembalikan url sementara, bukan base64 — unduh
    // di server (dalam anggaran timeout yang sama) supaya klien selalu
    // menerima data URL yang bisa diunduh kapan saja.
    const img = await fetch(item.url, { signal });
    if (!img.ok) throw new Error(`Gagal mengunduh gambar (${img.status})`);
    const buf = Buffer.from(await img.arrayBuffer());
    const mime = String(img.headers.get('content-type') || 'image/png').split(';')[0].trim() || 'image/png';
    return `data:${mime};base64,${buf.toString('base64')}`;
  }
  throw new Error('Model tidak mengembalikan gambar');
}

export default async function handler(req, res) {
  const t0 = Date.now();
  try {
    if (req.method === 'GET') {
      return res.status(200).json({
        ok: true,
        configured: Boolean(process.env.LLM_API_KEY_GAMBAR),
        model: process.env.LLM_IMAGE_MODEL_TERA || IMAGE_MODEL,
      });
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ error: 'Metode tidak didukung' });
    }
    const ip = clientIp(req);
    if (rateLimited(ip)) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ error: 'Terlalu banyak permintaan gambar — coba lagi sebentar lagi.' });
    }
    const body = await readBody(req);
    if (!body || typeof body !== 'object') return res.status(400).json({ error: 'Body JSON tidak valid' });
    const { prompt } = body;
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ error: 'Prompt gambar kosong' });
    }
    if (prompt.length > MAX_PROMPT) {
      return res.status(400).json({ error: `Prompt gambar maksimal ${MAX_PROMPT} karakter` });
    }
    const apiKey = process.env.LLM_API_KEY_GAMBAR;
    if (!apiKey) {
      return res.status(503).json({ error: 'Pembuatan gambar belum diaktifkan: kunci gambar (LLM_API_KEY_GAMBAR) belum dipasang.' });
    }
    const baseUrl = process.env.LLM_BASE_URL_TERA || 'https://api.terarouter.xyz/v1';
    const model = process.env.LLM_IMAGE_MODEL_TERA || IMAGE_MODEL;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), IMAGE_TIMEOUT_MS);
    try {
      const image = await generateImage({ baseUrl, apiKey, model, prompt: prompt.trim(), signal: ctrl.signal });
      return res.status(200).json({ image, model, ms: Date.now() - t0 });
    } catch (e) {
      if (e && e.name === 'AbortError') {
        return res.status(502).json({ error: 'Pembuatan gambar memakan waktu terlalu lama — coba lagi sebentar lagi.' });
      }
      console.error(`[gambar] gagal: ${String(e && e.message ? e.message : e).slice(0, 200)}`);
      return res.status(502).json({
        error: 'Gambar tidak bisa dibuat — coba lagi sebentar lagi.',
        detail: e ? String(e.message || e).slice(0, 200) : undefined,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    console.error(`[gambar] error: ${String(e && e.message ? e.message : e).slice(0, 200)}`);
    return res.status(500).json({ error: 'Terjadi kesalahan di server.' });
  }
}
