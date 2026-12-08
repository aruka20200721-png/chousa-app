import express from "express";
import session from "express-session";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";

const app = express();
const root = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(root, "data.json");
const ADMIN_PASS = process.env.ADMIN_PASSWORD || "0000";
const DELETE_PASS = "5555";
const SESSION_SECRET = process.env.SESSION_SECRET || "dev-secret-please-change";
const PORT = Number(process.env.PORT || 3000);

app.use(express.json());
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", maxAge: 8 * 60 * 60 * 1000 }
}));

async function loadData() {
  try {
    return JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
  } catch (e) {
    const seed = {
      customers: {
        "468": {
          amount: 100000, bank: "○○銀行", branch: "○○支店",
          account: "1234567", holder: "ヤマダ タロウ",
          startedAt: null, history: []
        }
      }
    };
    await fs.writeFile(DATA_FILE, JSON.stringify(seed, null, 2));
    return seed;
  }
}

let saveQueue = Promise.resolve();
function saveData(data) {
  saveQueue = saveQueue.then(async () => {
    const tmp = DATA_FILE + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.rename(tmp, DATA_FILE);
  });
  return saveQueue;
}

app.get("/api/session", (req, res) => {
  res.json({
    customerId: req.session.customerId || null,
    isAdmin: req.session.isAdmin === true
  });
});

app.post("/api/login", async (req, res) => {
  const id = String(req.body.id || "").trim();
  if (!id) return res.status(400).json({ error: "IDが必要です" });
  const data = await loadData();
  if (!data.customers[id]) return res.status(404).json({ error: "管理番号が見つかりません" });
  req.session.customerId = id;
  res.json({ ok: true });
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.post("/api/admin/login", (req, res) => {
  if (String(req.body.password || "") !== ADMIN_PASS) {
    return res.status(401).json({ error: "パスワードが違います" });
  }
  req.session.isAdmin = true;
  res.json({ ok: true });
});

function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) return res.status(403).json({ error: "管理者権限が必要です" });
  next();
}

app.get("/api/customer/:id", async (req, res) => {
  const { id } = req.params;
  if (req.session.customerId !== id && !req.session.isAdmin) {
    return res.status(403).json({ error: "権限がありません" });
  }
  const data = await loadData();
  const c = data.customers[id];
  if (!c) return res.status(404).json({ error: "見つかりません" });
  res.json({ id, customer: c });
});

app.get("/api/admin/customers", requireAdmin, async (req, res) => {
  const data = await loadData();
  res.json({ customers: data.customers });
});

app.post("/api/admin/customers", requireAdmin, async (req, res) => {
  const holder = String(req.body.holder || "").trim();
  if (!holder) return res.status(400).json({ error: "相手の名前を入力してください" });
  
  const data = await loadData();
  let id;
  do { id = String(Math.floor(1000 + Math.random() * 9000)); } while (data.customers[id]);
  
  data.customers[id] = {
    amount: 0, bank: "○○銀行", branch: "○○支店",
    account: "0000000", holder: holder,
    startedAt: null, history: []
  };
  await saveData(data);
  res.json({ id, customer: data.customers[id] });
});

app.put("/api/admin/customers/:id", requireAdmin, async (req, res) => {
  const data = await loadData();
  const c = data.customers[req.params.id];
  if (!c) return res.status(404).json({ error: "見つかりません" });
  const b = req.body;
  if (b.amount !== undefined) {
    if (!Number.isSafeInteger(b.amount) || b.amount < 0 || b.amount > 999999999) {
      return res.status(400).json({ error: "金額が不正です" });
    }
    c.amount = b.amount;
  }
  if (typeof b.bank === "string") c.bank = b.bank.slice(0, 40);
  if (typeof b.branch === "string") c.branch = b.branch.slice(0, 60);
  if (typeof b.account === "string") c.account = b.account.slice(0, 20);
  if (typeof b.holder === "string") c.holder = b.holder.slice(0, 80);
  await saveData(data);
  res.json({ customer: c });
});

app.post("/api/admin/customers/:id/start", requireAdmin, async (req, res) => {
  const data = await loadData();
  const c = data.customers[req.params.id];
  if (!c) return res.status(404).json({ error: "見つかりません" });
  c.startedAt = Date.now();
  await saveData(data);
  res.json({ customer: c });
});

app.post("/api/customer/:id/history", async (req, res) => {
  const { id } = req.params;
  if (req.session.customerId !== id && !req.session.isAdmin) {
    return res.status(403).json({ error: "権限がありません" });
  }
  const { bank, amount } = req.body;
  if (!bank || typeof bank !== "string") return res.status(400).json({ error: "銀行口座が必要です" });
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 999999999) {
    return res.status(400).json({ error: "金額が不正です" });
  }
  const data = await loadData();
  const c = data.customers[id];
  if (!c) return res.status(404).json({ error: "見つかりません" });
  if (!c.history) c.history = [];
  c.history.push({ bank: bank.slice(0, 80), amount, date: Date.now() });
  await saveData(data);
  res.json({ customer: c });
});

app.put("/api/admin/customers/:id/history/:index", requireAdmin, async (req, res) => {
  const data = await loadData();
  const c = data.customers[req.params.id];
  if (!c) return res.status(404).json({ error: "見つかりません" });
  const i = parseInt(req.params.index, 10);
  if (!Number.isInteger(i) || i < 0 || i >= (c.history || []).length) {
    return res.status(400).json({ error: "不正なインデックスです" });
  }
  const h = c.history[i];
  const { bank, amount, date } = req.body;
  if (bank !== undefined) h.bank = String(bank).slice(0, 80);
  if (amount !== undefined) {
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 999999999) {
      return res.status(400).json({ error: "金額が不正です" });
    }
    h.amount = amount;
  }
  if (date !== undefined && Number.isFinite(date)) h.date = date;
  await saveData(data);
  res.json({ customer: c });
});

app.delete("/api/admin/customers/:id/history/:index", requireAdmin, async (req, res) => {
  const password = String(req.body.password || req.query.password || "");
  if (password !== DELETE_PASS) return res.status(403).json({ error: "削除パスワードが違います" });
  
  const data = await loadData();
  const c = data.customers[req.params.id];
  if (!c) return res.status(404).json({ error: "見つかりません" });
  const i = parseInt(req.params.index, 10);
  if (!Number.isInteger(i) || i < 0 || i >= (c.history || []).length) {
    return res.status(400).json({ error: "不正なインデックスです" });
  }
  c.history.splice(i, 1);
  await saveData(data);
  res.json({ customer: c });
});

app.delete("/api/admin/customers/:id", requireAdmin, async (req, res) => {
  const password = String(req.body.password || req.query.password || "");
  if (password !== DELETE_PASS) return res.status(403).json({ error: "削除パスワードが違います" });

  const data = await loadData();
  if (!data.customers[req.params.id]) {
    return res.status(404).json({ error: "見つかりません" });
  }
  delete data.customers[req.params.id];
  await saveData(data);
  res.json({ ok: true });
});

app.use(express.static(path.join(root, "public")));

app.listen(PORT, () => console.log(`起動: http://localhost:${PORT}`));
