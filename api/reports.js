// CommunityCare reports API (Vercel serverless function).
// Needs these environment variables in Vercel:
//   KV_REST_API_URL + KV_REST_API_TOKEN   (added automatically when you connect an Upstash Redis store)
//   ADMIN_PASSWORD                        (you choose this; it protects the admin page)

const BASE = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY = "communitycare:reports";
const SEV = ["Minor", "Moderate", "Urgent"];

async function redis(cmd) {
  const r = await fetch(BASE, {
    method: "POST",
    headers: { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
const isAdmin = (req) => {
  const p = process.env.ADMIN_PASSWORD;
  return !!p && (req.headers.authorization || "") === "Bearer " + p;
};

function clean(r) {
  const pin = Array.isArray(r.pin) && r.pin.length === 2 && r.pin.every(Number.isFinite) ? r.pin : null;
  const photos = (Array.isArray(r.photos) ? r.photos : [])
    .filter((p) => typeof p === "string" && p.startsWith("data:image/") && p.length < 400000)
    .slice(0, 3);
  return {
    id: str(r.id, 40), token: str(r.token, 40), ref: str(r.ref, 20),
    type: str(r.type, 80), loc: str(r.loc, 300), desc: str(r.desc, 2000),
    sev: SEV.includes(r.sev) ? r.sev : "Moderate",
    start: str(r.start, 20), by: str(r.by, 100), phone: str(r.phone, 40), date: str(r.date, 20),
    pin, photos, done: false, cancelled: null, createdAt: Date.now(),
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!BASE || !TOKEN) return res.status(500).json({ error: "Storage is not connected" });
  try {
    if (req.method === "GET") {
      if (!isAdmin(req)) return res.status(401).json({ error: "Unauthorized" });
      const flat = (await redis(["HGETALL", KEY])) || [];
      const list = [];
      for (let i = 1; i < flat.length; i += 2) {
        try { const { token, ...rest } = JSON.parse(flat[i]); list.push(rest); } catch (e) {}
      }
      list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      return res.status(200).json({ reports: list });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const admin = isAdmin(req);

    if (b.action === "create") {
      const r = clean(b.report || {});
      if (!r.id || !r.token || !r.type || !r.loc || !r.desc) return res.status(400).json({ error: "Missing fields" });
      if (await redis(["HEXISTS", KEY, r.id])) return res.status(409).json({ error: "Already exists" });
      await redis(["HSET", KEY, r.id, JSON.stringify(r)]);
      return res.status(200).json({ ok: true });
    }

    if (b.action === "update" || b.action === "remove") {
      const raw = await redis(["HGET", KEY, str(b.id, 40)]);
      if (!raw) return res.status(404).json({ error: "Not found" });
      const cur = JSON.parse(raw);
      if (!admin && cur.token !== b.token) return res.status(403).json({ error: "Not allowed" });
      if (b.action === "remove") {
        await redis(["HDEL", KEY, cur.id]);
        return res.status(200).json({ ok: true });
      }
      const p = b.patch || {};
      if (typeof p.done === "boolean") cur.done = p.done;
      if (p.cancelled === null) cur.cancelled = null;
      else if (p.cancelled && typeof p.cancelled === "object") {
        cur.cancelled = { reason: str(p.cancelled.reason, 100), note: str(p.cancelled.note, 500) };
      }
      await redis(["HSET", KEY, cur.id, JSON.stringify(cur)]);
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (e) {
    return res.status(500).json({ error: "Server error" });
  }
};
