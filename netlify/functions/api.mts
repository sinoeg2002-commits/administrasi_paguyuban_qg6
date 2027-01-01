// API backend for Administrasi Paguyuban QG6.
// Data: Google Sheet + photos in Google Drive (via Apps Script web app, env GAS_URL/GAS_SECRET),
// or, when those are not set, Netlify Database table `docs` (col, id, data) + Netlify Blobs store "foto".
// Accounts (table `users`) always stay in the Netlify Database.
// Roles: admin, pengurus (accounts in table `users`); anyone else = warga (read-only).
import type { Config, Context } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { getStore } from "@netlify/blobs";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const db = getDatabase();
const COOKIE = "qg6s";
const SESSION_DAYS = 30;
const COLS = new Set(["config", "warga", "iuran", "kas", "kegiatan", "pengurus", "ronda", "laporan", "jimpitan"]);
const PRIVATE_COLS = new Set(["warga"]); // never sent to warga (public)
const ADMIN_COLS = new Set<string>(); // collections only admin may write (none: pengurus may write all data)
const ID_RE = /^[A-Za-z0-9_.~:@+-]{1,200}$/;
const USER_RE = /^[a-z0-9._-]{3,40}$/;

const secret = () => {
  const s = Netlify.env.get("SESSION_SECRET");
  if (!s) throw new Error("SESSION_SECRET is not set");
  return s;
};
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const err = (status: number, message: string) => json({ error: message }, status);

function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const h = scryptSync(pw, salt, 32);
  return `scrypt$${salt.toString("hex")}$${h.toString("hex")}`;
}
function checkPassword(pw: string, stored: string) {
  const [, saltHex, hashHex] = stored.split("$");
  if (!saltHex || !hashHex) return false;
  const h = scryptSync(pw, Buffer.from(saltHex, "hex"), 32);
  const want = Buffer.from(hashHex, "hex");
  return want.length === h.length && timingSafeEqual(h, want);
}
function sign(payload: object) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", secret()).update(body).digest("base64url");
  return `${body}.${mac}`;
}
function verify(token: string | undefined): { u: string; exp: number } | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const want = createHmac("sha256", secret()).update(body).digest("base64url");
  if (want.length !== mac.length || !timingSafeEqual(Buffer.from(want), Buffer.from(mac))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    return p.exp > Date.now() ? p : null;
  } catch {
    return null;
  }
}
function sessionCookie(value: string, maxAge: number) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

type User = { username: string; nama: string; role: "admin" | "pengurus" | "ronda" };
// Shared ronda code: one code for all residents on night watch. Stored hashed in Blobs "settings".
const RONDA_USER = "@ronda";
const RONDA_COLS = new Set(["jimpitan", "laporan"]);
const settings = () => getStore({ name: "settings", consistency: "strong" });
const rondaHash = async (): Promise<string | null> => (await settings().get("rondaCode", { type: "text" })) ?? null;
const rondaVer = (h: string) => createHmac("sha256", secret()).update(h).digest("base64url").slice(0, 12);
async function currentUser(context: Context): Promise<User | null> {
  const p = verify(context.cookies.get(COOKIE)) as ({ u: string; exp: number; v?: string } | null);
  if (!p) return null;
  if (p.u === RONDA_USER) {
    const h = await rondaHash();
    return h && p.v === rondaVer(h) ? { username: RONDA_USER, nama: "Petugas ronda", role: "ronda" } : null;
  }
  const rows = await db.sql<User>`SELECT username, nama, role FROM users WHERE username = ${p.u}`;
  return rows[0] ?? null;
}
function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin fetches from some browsers omit it; cookie is SameSite=Lax
  return origin === new URL(req.url).origin;
}
const canWrite = (u: User | null, col: string) =>
  !!u && (u.role === "ronda" ? RONDA_COLS.has(col) : ADMIN_COLS.has(col) ? u.role === "admin" : true);
const isStaff = (u: User | null) => !!u && (u.role === "admin" || u.role === "pengurus");
const fotoStore = () => getStore({ name: "foto", consistency: "strong" });
const adartStore = () => getStore({ name: "adart", consistency: "strong" });
const usulanStore = () => getStore({ name: "usulan", consistency: "strong" });
const USUL_STATUS = ["baru", "dibahas", "diterima", "ditolak"];

// ---- Google storage (Sheet + Drive via Apps Script web app) ----
// GAS_URL + GAS_SECRET connect the Apps Script; GAS_ACTIVE=1 makes Google the live storage.
// Without GAS_ACTIVE, data and photos stay in Netlify (the connection can still be tested/migrated).
const gasUrl = () => Netlify.env.get("GAS_URL");
const gasReady = () => !!(gasUrl() && Netlify.env.get("GAS_SECRET"));
const useGoogle = () => gasReady() && Netlify.env.get("GAS_ACTIVE") === "1";
async function gas<T = any>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const r = await fetch(gasUrl()!, {
    method: "POST",
    headers: { "content-type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ secret: Netlify.env.get("GAS_SECRET"), action, ...body }),
    redirect: "follow",
  });
  const t = await r.text();
  let j: any;
  try { j = JSON.parse(t); } catch { throw new Error(`Google storage: unexpected response ${r.status} ${r.url.slice(0, 60)} ${(t.match(/<title>([^<]*)/i)?.[1] || "")} ${(t.match(/<body[^>]*>([\s\S]*)/i)?.[1] || t).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 200)}`); }
  if (j.error) throw new Error(`Google storage: ${j.error}`);
  return j as T;
}
type Doc = { col: string; id: string; data: unknown };
const store = {
  async list(includePrivate: boolean): Promise<Doc[]> {
    if (useGoogle()) return (await gas<{ docs: Doc[] }>("list", { exclude: includePrivate ? [] : [...PRIVATE_COLS] })).docs;
    return includePrivate
      ? await db.sql<Doc>`SELECT col, id, data FROM docs`
      : await db.sql<Doc>`SELECT col, id, data FROM docs WHERE col <> 'warga'`;
  },
  async put(col: string, id: string, data: object) {
    if (useGoogle()) return void (await gas("put", { col, id, data }));
    await db.sql`INSERT INTO docs (col, id, data, updated_at) VALUES (${col}, ${id}, ${JSON.stringify(data)}::jsonb, NOW())
      ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`;
  },
  async get(col: string, id: string): Promise<Record<string, unknown> | null> {
    if (useGoogle()) {
      const docs = (await gas<{ docs: Doc[] }>("list", { exclude: [...COLS].filter((c) => c !== col) })).docs;
      return (docs.find((d) => d.col === col && d.id === id)?.data as Record<string, unknown>) ?? null;
    }
    const r = await db.sql<{ data: Record<string, unknown> }>`SELECT data FROM docs WHERE col = ${col} AND id = ${id}`;
    return r[0]?.data ?? null;
  },
  async del(col: string, id: string) {
    if (useGoogle()) return void (await gas("del", { col, id }));
    await db.sql`DELETE FROM docs WHERE col = ${col} AND id = ${id}`;
  },
  async fotoPut(id: string, buf: ArrayBuffer, type: string, by: string) {
    if (useGoogle()) return void (await gas("fotoPut", { id, type, b64: Buffer.from(buf).toString("base64") }));
    await fotoStore().set(id, buf, { metadata: { type, by } });
  },
  async fotoGet(id: string): Promise<{ data: ArrayBuffer; type: string } | null> {
    if (useGoogle()) {
      const j = await gas<{ type?: string; b64?: string; error?: string }>("fotoGet", { id }).catch((e) => {
        if (String(e.message).includes("not found")) return null;
        throw e;
      });
      return j && j.b64 ? { data: new Uint8Array(Buffer.from(j.b64, "base64")).buffer, type: j.type || "image/jpeg" } : null;
    }
    const e = await fotoStore().getWithMetadata(id, { type: "arrayBuffer" });
    return e ? { data: e.data as ArrayBuffer, type: String(e.metadata.type || "image/jpeg") } : null;
  },
  async fotoDel(id: string) {
    if (useGoogle()) return void (await gas("fotoDel", { id }));
    await fotoStore().delete(id);
  },
};

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method;
  if (method !== "GET" && !sameOrigin(req)) return err(403, "origin");

  try {
    const [r0, r1, r2] = parts;

    // ---- session ----
    if (r0 === "me" && method === "GET") {
      const u = await currentUser(context);
      const n = await db.sql<{ n: number }>`SELECT COUNT(*)::int AS n FROM users`;
      return json({ user: u, needsSetup: n[0].n === 0 });
    }
    if (r0 === "login" && method === "POST") {
      const { username, password } = await req.json();
      const rows = await db.sql<{ username: string; pass_hash: string }>`SELECT username, pass_hash FROM users WHERE username = ${String(username || "").toLowerCase().trim()}`;
      if (!rows[0] || !checkPassword(String(password || ""), rows[0].pass_hash)) {
        await new Promise((r) => setTimeout(r, 800));
        return err(401, "Nama pengguna atau kata sandi salah.");
      }
      const tok = sign({ u: rows[0].username, exp: Date.now() + SESSION_DAYS * 864e5 });
      return json({ ok: true }, 200, { "set-cookie": sessionCookie(tok, SESSION_DAYS * 86400) });
    }
    if (r0 === "logout" && method === "POST") {
      return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
    }
    if (r0 === "ronda-login" && method === "POST") {
      const { code } = await req.json();
      const h = await rondaHash();
      if (!h || !checkPassword(String(code || "").trim(), h)) {
        await new Promise((r) => setTimeout(r, 800));
        return err(401, h ? "Kode ronda salah." : "Kode ronda belum diatur oleh admin.");
      }
      const tok = sign({ u: RONDA_USER, v: rondaVer(h), exp: Date.now() + SESSION_DAYS * 864e5 });
      return json({ ok: true }, 200, { "set-cookie": sessionCookie(tok, SESSION_DAYS * 86400) });
    }
    // First admin account, only while there are no users, with the setup code.
    if (r0 === "setup" && method === "POST") {
      const { code, username, nama, password } = await req.json();
      const want = Netlify.env.get("SETUP_CODE");
      if (!want || code !== want) return err(403, "Kode setup salah.");
      const n = await db.sql<{ n: number }>`SELECT COUNT(*)::int AS n FROM users`;
      if (n[0].n > 0) return err(409, "Akun admin sudah ada.");
      const un = String(username || "").toLowerCase().trim();
      if (!USER_RE.test(un) || String(password || "").length < 8 || !nama) return err(400, "Data tidak lengkap.");
      await db.sql`INSERT INTO users (username, nama, role, pass_hash) VALUES (${un}, ${String(nama)}, 'admin', ${hashPassword(String(password))})`;
      const tok = sign({ u: un, exp: Date.now() + SESSION_DAYS * 864e5 });
      return json({ ok: true }, 200, { "set-cookie": sessionCookie(tok, SESSION_DAYS * 86400) });
    }

    const user = await currentUser(context);

    // ---- data ----
    if (r0 === "data" && method === "GET") {
      if (isStaff(user)) return json({ docs: await store.list(true) });
      // Residents: no private warga data, only the blok numbers of occupied houses for the dues list.
      const all = await store.list(true);
      const docs = all.flatMap((d) => {
        if (!PRIVATE_COLS.has(d.col)) return [d];
        if (d.col !== "warga") return [];
        // Only occupied houses, and no occupancy field, so the public cannot see which houses are empty.
        const w = (d.data || {}) as Record<string, unknown>;
        if (w.huni === "Kosong") return [];
        return [{ col: "rumah", id: d.id, data: { blok: w.blok ?? "", ...(w.sapaan && w.sapaan !== "Bp." ? { sapaan: w.sapaan } : {}) } }];
      });
      return json({ docs });
    }
    if (r0 === "doc" && r1 && r2) {
      if (!COLS.has(r1) || !ID_RE.test(r2)) return err(400, "path");
      if (!canWrite(user, r1)) return err(403, "Tidak punya akses untuk mengubah data ini.");
      if (method === "PUT") {
        const data = await req.json();
        if (!data || typeof data !== "object" || Array.isArray(data)) return err(400, "body");
        const s = JSON.stringify(data);
        if (s.length > 256 * 1024) return err(413, "too large");
        await store.put(r1, r2, data);
        return json({ ok: true });
      }
      if (method === "DELETE") {
        if (!isStaff(user)) return err(403, "Tidak punya akses untuk menghapus.");
        await store.del(r1, r2);
        return json({ ok: true });
      }
    }

    // ---- one iuran tick: merged on the server so parallel ticks (same phone or two pengurus) never drop each other ----
    if (r0 === "iuran" && r1 && method === "POST") {
      if (!ID_RE.test(r1)) return err(400, "path");
      if (!canWrite(user, "iuran")) return err(403, "Tidak punya akses untuk mengubah data ini.");
      const b = (await req.json().catch(() => null)) as any;
      const K = b?.K, bulan = b?.bulan, p = b?.p;
      if (!["m", "k", "s"].includes(K) || !/^(0[1-9]|1[0-2])$/.test(String(bulan)) || !Number.isInteger(b?.tahun)) return err(400, "body");
      if (p !== null && !(p && typeof p === "object" && typeof p.n === "number" && p.n >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(p.tgl)))) return err(400, "body");
      const cur = (await store.get("iuran", r1)) || {};
      const mm = { ...((cur[K] as Record<string, unknown>) || {}) };
      if (p) mm[bulan] = { n: p.n, tgl: p.tgl }; else delete mm[bulan];
      const doc: Record<string, unknown> = { ...cur, warga: String(b.warga ?? cur.warga ?? ""), blok: String(b.blok ?? cur.blok ?? ""), tahun: b.tahun };
      for (const k of ["m", "k", "s"]) doc[k] = (cur[k] as object) || {};
      doc[K] = mm;
      await store.put("iuran", r1, doc);
      return json({ doc });
    }

    // ---- AD ART: text + PDF are kept in Blobs (never in the public repo); anyone may read, only admin may replace ----
    if (r0 === "adart") {
      if (!r1 && method === "GET") {
        const t = await adartStore().get("teks", { type: "json" });
        return json(t || { kosong: true });
      }
      if (r1 === "pdf" && method === "GET") {
        const e = await adartStore().getWithMetadata("pdf", { type: "arrayBuffer" });
        if (!e) return err(404, "Belum ada dokumen.");
        return new Response(e.data, { headers: { "content-type": "application/pdf", "content-disposition": 'inline; filename="AD-ART-Paguyuban-QG6.pdf"', "cache-control": "no-cache" } });
      }
      if (method === "PUT" && (r1 === "pdf" || r1 === "teks")) {
        if (!user || user.role !== "admin") return err(403, "Hanya admin yang bisa mengganti dokumen AD ART.");
        if (r1 === "pdf") {
          if ((req.headers.get("content-type") || "") !== "application/pdf") return err(415, "Gunakan file PDF.");
          const buf = await req.arrayBuffer();
          if (buf.byteLength > 8 * 1024 * 1024) return err(413, "File PDF terlalu besar (maks 8 MB).");
          if (new TextDecoder().decode(buf.slice(0, 5)) !== "%PDF-") return err(415, "File ini bukan PDF.");
          await adartStore().set("pdf", buf, { metadata: { by: user.username, at: new Date().toISOString() } });
          return json({ ok: true });
        }
        const t = await req.json().catch(() => null);
        if (!t || !Array.isArray(t.pasal) || !t.pasal.length || JSON.stringify(t).length > 512 * 1024) return err(400, "Isi AD ART tidak dikenali.");
        await adartStore().setJSON("teks", { ...t, diunggah: new Date().toISOString(), oleh: user.nama || user.username });
        return json({ ok: true });
      }
    }

    // ---- usulan perbaikan AD ART: anyone may send (with spam limits), only pengurus/admin may read ----
    if (r0 === "usulan") {
      if (!r1 && method === "POST") {
        const b = (await req.json().catch(() => null)) as any;
        if (!b || typeof b !== "object") return err(400, "body");
        if (b.web) return json({ ok: true }); // honeypot: bots fill the hidden field
        if (!(Number(b.t) >= 3000)) return err(400, "Tunggu sebentar sebelum mengirim.");
        const isi = String(b.isi ?? "").trim(), pasal = String(b.pasal ?? "").trim().slice(0, 60), nama = String(b.nama ?? "").trim().slice(0, 60);
        if (isi.length < 10) return err(400, "Tulis usulan paling sedikit 10 huruf.");
        if (isi.length > 1000) return err(400, "Usulan terlalu panjang (maks 1.000 huruf).");
        if ((isi.match(/https?:\/\//g) || []).length > 1) return err(400, "Usulan tidak boleh berisi banyak tautan.");
        const day = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
        const who = createHmac("sha256", Netlify.env.get("SESSION_SECRET") || "x").update(String(context.ip || "?")).digest("hex").slice(0, 16);
        const st = usulanStore();
        const nIp = Number((await st.get(`rl/${day}/${who}`)) || 0), nAll = Number((await st.get(`rl/${day}/semua`)) || 0);
        if (nIp >= 5) return err(429, "Batas 5 usulan per hari dari perangkat ini sudah tercapai. Coba lagi besok.");
        if (nAll >= 100) return err(429, "Usulan hari ini sudah banyak. Coba lagi besok.");
        await st.set(`rl/${day}/${who}`, String(nIp + 1));
        await st.set(`rl/${day}/semua`, String(nAll + 1));
        const id = `${Date.now()}-${randomBytes(4).toString("hex")}`;
        await st.setJSON(`u/${id}`, { pasal, isi, nama, waktu: new Date().toISOString(), status: "baru" });
        return json({ ok: true });
      }
      if (!user || !isStaff(user)) return err(401, "Masuk dulu sebagai pengurus.");
      if (!r1 && method === "GET") {
        const st = usulanStore();
        const { blobs } = await st.list({ prefix: "u/" });
        const list = (await Promise.all(blobs.map(async (b) => ({ id: b.key.slice(2), ...((await st.get(b.key, { type: "json" })) as object) })))).sort((a: any, b: any) => String(b.waktu).localeCompare(String(a.waktu)));
        return json({ usulan: list });
      }
      if (r1 && /^[0-9]+-[a-f0-9]{8}$/.test(r1)) {
        const st = usulanStore(), key = `u/${r1}`;
        if (method === "DELETE") { await st.delete(key); return json({ ok: true }); }
        if (method === "PUT") {
          const cur = (await st.get(key, { type: "json" })) as any;
          if (!cur) return err(404, "Usulan tidak ditemukan.");
          const b = (await req.json().catch(() => null)) as any;
          if (!USUL_STATUS.includes(b?.status)) return err(400, "status");
          await st.setJSON(key, { ...cur, status: b.status, diubah: new Date().toISOString(), oleh: user.nama || user.username });
          return json({ ok: true });
        }
      }
    }

    // ---- photos ----
    if (r0 === "foto") {
      if (!user || !isStaff(user)) return err(401, "Masuk dulu sebagai pengurus.");
      if (method === "POST" && !r1) {
        const type = req.headers.get("content-type") || "";
        if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) return err(415, "Gunakan foto JPG, PNG atau WebP.");
        const buf = await req.arrayBuffer();
        if (buf.byteLength > 8 * 1024 * 1024) return err(413, "Foto terlalu besar (maks 8 MB).");
        const id = randomBytes(16).toString("hex");
        await store.fotoPut(id, buf, type, user.username);
        return json({ id, url: `/api/foto/${id}`, sizeBytes: buf.byteLength, contentType: type });
      }
      if (r1 && /^[a-f0-9]{32}$/.test(r1)) {
        if (method === "GET") {
          const e = await store.fotoGet(r1);
          if (!e) return err(404, "not found");
          return new Response(e.data, { headers: { "content-type": e.type, "cache-control": "private, max-age=3600" } });
        }
        if (method === "DELETE") {
          await store.fotoDel(r1);
          return json({ deleted: true });
        }
      }
    }

    // ---- shared ronda code (admin sets it; changing it logs out every ronda device) ----
    if (r0 === "ronda-code" && method === "POST") {
      if (!user || user.role !== "admin") return err(403, "Hanya admin.");
      const { code } = await req.json();
      const c = String(code || "").trim();
      if (c.length < 4) return err(400, "Kode ronda minimal 4 karakter.");
      await settings().set("rondaCode", hashPassword(c));
      return json({ ok: true });
    }
    if (r0 === "ronda-code" && method === "GET") {
      if (!user || user.role !== "admin") return err(403, "Hanya admin.");
      return json({ set: !!(await rondaHash()) });
    }

    // ---- accounts (admin only) ----
    if (r0 === "users") {
      if (!user || user.role !== "admin") return err(403, "Hanya admin.");
      if (method === "GET") {
        return json({ users: await db.sql`SELECT username, nama, role, created_at FROM users ORDER BY role, nama` });
      }
      if (method === "POST") {
        const { username, nama, role, password } = await req.json();
        const un = String(username || "").toLowerCase().trim();
        if (!USER_RE.test(un)) return err(400, "Nama pengguna 3–40 huruf kecil, angka, titik, garis.");
        if (!["admin", "pengurus"].includes(role)) return err(400, "role");
        if (String(password || "").length < 8) return err(400, "Kata sandi minimal 8 karakter.");
        await db.sql`INSERT INTO users (username, nama, role, pass_hash) VALUES (${un}, ${String(nama || un)}, ${role}, ${hashPassword(String(password))})
          ON CONFLICT (username) DO UPDATE SET nama = EXCLUDED.nama, role = EXCLUDED.role, pass_hash = EXCLUDED.pass_hash`;
        return json({ ok: true });
      }
      if (method === "DELETE" && r1) {
        if (r1 === user.username) return err(400, "Tidak bisa menghapus akun sendiri.");
        await db.sql`DELETE FROM users WHERE username = ${r1}`;
        return json({ ok: true });
      }
    }

    // ---- one-off import of the old data, gated by the setup code ----
    if (r0 === "import" && method === "POST") {
      const want = Netlify.env.get("SETUP_CODE");
      if (!want || req.headers.get("x-setup-code") !== want) return err(403, "code");
      const { docs } = await req.json();
      let n = 0;
      for (const d of docs || []) {
        if (!COLS.has(d.col) || !ID_RE.test(d.id) || typeof d.data !== "object") continue;
        await db.sql`INSERT INTO docs (col, id, data) VALUES (${d.col}, ${d.id}, ${JSON.stringify(d.data)}::jsonb)
          ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`;
        n++;
      }
      return json({ imported: n });
    }

    // ---- one-off copy of Netlify data + photos to Google, gated by the setup code ----
    if (r0 === "migrate-google" && method === "POST") {
      const want = Netlify.env.get("SETUP_CODE");
      if (!want || req.headers.get("x-setup-code") !== want) return err(403, "code");
      if (!gasReady()) return err(400, "GAS_URL/GAS_SECRET belum diisi.");
      if (url.searchParams.get("ping")) return json(await gas("ping"));
      const docs = await db.sql<Doc>`SELECT col, id, data FROM docs ORDER BY col, id`;
      await gas("bulk", { docs });
      const { blobs } = await fotoStore().list();
      let fotos = 0;
      for (const b of blobs) {
        const e = await fotoStore().getWithMetadata(b.key, { type: "arrayBuffer" });
        if (!e) continue;
        await gas("fotoPut", { id: b.key, type: String(e.metadata.type || "image/jpeg"), b64: Buffer.from(e.data as ArrayBuffer).toString("base64") });
        fotos++;
      }
      return json({ docs: docs.length, fotos });
    }

    return err(404, "not found");
  } catch (e) {
    console.error(e);
    const m = String((e as Error)?.message || "");
    return err(500, m.startsWith("Google storage") ? m : "Terjadi kesalahan di server.");
  }
};

export const config: Config = { path: "/api/*" };
