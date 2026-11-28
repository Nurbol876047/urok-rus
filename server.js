const express = require("express");

const app = express();
app.use(express.json({ limit: "20kb" }));
app.use(express.static(__dirname));

const GEMINI_MODEL = "gemini-2.5-flash";
const MAX_HISTORY = 30;
const MAX_MSG_LEN = 2000;

/* ---- very small per-IP rate limit, so one page can't burn through the shared key ---- */
const RATE_LIMIT = 20; // requests
const RATE_WINDOW_MS = 10 * 60 * 1000; // per 10 minutes
const hits = new Map();
function isRateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > RATE_LIMIT;
}

app.post("/api/chat", async (req, res) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return res.status(500).json({ error: "GEMINI_API_KEY не настроен на сервере" });
  }

  const ip = req.ip || req.socket.remoteAddress || "unknown";
  if (isRateLimited(ip)) {
    return res.status(429).json({ error: "Слишком много запросов, попробуйте через пару минут" });
  }

  const rawHistory = Array.isArray(req.body && req.body.history) ? req.body.history : [];
  const history = rawHistory
    .filter(m => m && (m.role === "user" || m.role === "model") && typeof m.text === "string" && m.text.length > 0 && m.text.length <= MAX_MSG_LEN)
    .slice(-MAX_HISTORY);

  if (!history.length) {
    return res.status(400).json({ error: "Пустое сообщение" });
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(key)}`;

  try {
    const upstream = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: "Отвечай кратко и по делу на русском языке, простым текстом без markdown-разметки (без **, #, списков со звёздочками). Всегда заканчивай мысль полностью." }]
        },
        contents: history.map(m => ({ role: m.role, parts: [{ text: m.text }] })),
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 1536,
          thinkingConfig: { thinkingBudget: 0 }
        }
      })
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const message = (data && data.error && data.error.message) || ("Ошибка Gemini (" + upstream.status + ")");
      return res.status(upstream.status).json({ error: message });
    }
    const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
    const text = parts ? parts.map(p => p.text || "").join("") : "";
    if (!text) return res.status(502).json({ error: "Пустой ответ от ИИ" });
    res.json({ text });
  } catch (err) {
    res.status(502).json({ error: "Не удалось связаться с Gemini" });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log("Server listening on port " + port));
