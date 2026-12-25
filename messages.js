/* =========================================================
   APEX ΜΗΝΥΜΑΤΑ προς πελάτες (ατομικά και ομαδικά)
   - Πάντα στα «Μηνύματα» της εφαρμογής του πελάτη
   - Ειδοποίηση στο κινητό και email σε όσους τα έχουν ενεργά
   - WhatsApp / SMS: ανοίγουν έτοιμα από το admin, ένα-ένα
   Κάθε παραλήπτης γράφεται στη βάση, ώστε να μη χαθεί ούτε να
   σταλεί δεύτερη φορά κάτι αν ο server κάνει επανεκκίνηση.
========================================================= */
module.exports = function setupMessages({ app, db, premiumAdmin, premiumClientAuth, normalizePhone, notify }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nonce TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      audience TEXT NOT NULL DEFAULT '',
      deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS admin_message_recipients (
      message_id INTEGER NOT NULL REFERENCES admin_messages(id),
      client_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      phone_key TEXT NOT NULL,
      email TEXT,
      push_state TEXT NOT NULL DEFAULT 'pending',
      email_state TEXT NOT NULL DEFAULT 'none',
      error TEXT,
      manual_at TEXT,
      read_at TEXT,
      PRIMARY KEY (message_id, client_id)
    );
    CREATE INDEX IF NOT EXISTS idx_msg_rec_client ON admin_message_recipients(client_id);
    -- ό,τι κόπηκε στη μέση από επανεκκίνηση δεν ξαναστέλνεται μόνο του
    UPDATE admin_message_recipients SET push_state='failed' WHERE push_state='sending';
    UPDATE admin_message_recipients SET email_state='failed', error='Διακόπηκε' WHERE email_state='sending';
  `);

  const emailFor = c => {
    const off = db.prepare("SELECT email_off FROM reminder_contacts WHERE phone_key=?").get(normalizePhone(c.phone))?.email_off;
    if (off) return null;
    return notify.validEmail(c.email) ? String(c.email).trim() : notify.contactEmail(normalizePhone(c.phone));
  };

  /* ---------- αποστολή στο παρασκήνιο ---------- */
  const set = (r, col, state, error) => db.prepare(`UPDATE admin_message_recipients SET ${col}=?, error=COALESCE(?,error) WHERE message_id=? AND client_id=?`).run(state, error || null, r.message_id, r.client_id);
  const nextRow = () => db.prepare(`
    SELECT r.*, m.title, m.body FROM admin_message_recipients r JOIN admin_messages m ON m.id=r.message_id
    WHERE m.deleted=0 AND (r.push_state='pending' OR r.email_state='pending') ORDER BY r.message_id, r.rowid LIMIT 1`).get();
  let running = false;
  async function work() {
    if (running) return;
    running = true;
    try {
      let r;
      while ((r = nextRow())) {
        if (r.push_state === "pending") {
          set(r, "push_state", "sending");
          try {
            const short = r.body.length > 300 ? r.body.slice(0, 297).trimEnd() + "…" : r.body;
            const n = await notify.sendPush(r.phone_key, { title: r.title, body: short, url: "/app/#messages", tag: `apex-msg-${r.message_id}` }, 3 * 86400);
            set(r, "push_state", n > 0 ? "sent" : "none");
          } catch (e) { set(r, "push_state", "failed"); console.error("[messages] push:", e.message); }
        }
        if (r.email_state === "pending") {
          set(r, "email_state", "sending");
          try {
            const lines = r.body.split(/\n+/).filter(x => x.trim()).map(x => notify.esc(x).replace(/https:\/\/[^\s<]+/g, u => `<a href="${u}" style="color:#7fb0ff">${u}</a>`));
            await notify.sendEmail(r.email, r.name, `${r.title} · APEX Training Lab`, notify.emailHtml({ title: r.title, lines, name: r.name, unsubUrl: notify.unsubUrl(r.phone_key) }), `${r.title}\n\n${r.body}\n\nAPEX Training Lab · 694 382 0715`);
            set(r, "email_state", "sent");
          } catch (e) { set(r, "email_state", "failed", String(e.message).slice(0, 200)); console.error("[messages] email:", e.message); }
        }
      }
    } catch (e) { console.error("[messages]", e.message); }
    finally { running = false; }
  }
  setTimeout(work, 15000).unref();

  /* ---------- διαχειριστής ---------- */
  const viberGroup = () => db.prepare("SELECT value FROM app_settings WHERE key='viber_group_url'").get()?.value || "";
  function view(id) {
    const m = db.prepare("SELECT id,title,body,audience,created_at FROM admin_messages WHERE id=? AND deleted=0").get(id);
    if (!m) return null;
    const hasApp = new Set(db.prepare("SELECT id FROM premium_clients WHERE deleted=0 AND password_hash IS NOT NULL AND password_hash<>''").all().map(x => x.id));
    const rows = db.prepare("SELECT client_id,name,phone,phone_key,email,push_state,email_state,error,manual_at,read_at FROM admin_message_recipients WHERE message_id=? ORDER BY rowid").all(id)
      .map(r => ({ ...r, app: hasApp.has(r.client_id) }));
    // κοινό κινητό/email: ισχύει ό,τι έγινε με την πραγματική αποστολή
    for (const r of rows) {
      if (r.push_state === "shared") r.push_state = rows.find(x => x.phone_key === r.phone_key && x.push_state !== "shared")?.push_state || "none";
      if (r.email_state === "shared") r.email_state = rows.find(x => x.email && x.email_state !== "shared" && x.email.toLowerCase() === r.email.toLowerCase())?.email_state || "none";
    }
    const on = s => s === "sent" || s === "shared";
    const n = f => rows.filter(f).length;
    return {
      ...m, rows: rows.map(r => ({ ...r, notified: on(r.push_state) || on(r.email_state) })),
      total: rows.length, push: n(r => on(r.push_state)), email: n(r => on(r.email_state)), read: n(r => r.read_at),
      manual: n(r => r.manual_at), failed: n(r => r.push_state === "failed" || r.email_state === "failed"),
      pending: n(r => /pending|sending/.test(r.push_state + r.email_state))
    };
  }

  app.get("/api/premium/admin/messages", premiumAdmin, (req, res) => {
    const devices = new Set(db.prepare("SELECT DISTINCT phone_key FROM push_subscriptions").all().map(r => r.phone_key));
    const reach = {};
    for (const c of db.prepare("SELECT id,phone,email,password_hash FROM premium_clients WHERE deleted=0").all())
      reach[c.id] = { app: !!c.password_hash, push: devices.has(normalizePhone(c.phone)), email: !!emailFor(c) };
    const history = db.prepare("SELECT id FROM admin_messages WHERE deleted=0 ORDER BY id DESC LIMIT 40").all()
      .map(r => { const { rows, ...rest } = view(r.id); return { ...rest, first: rows[0]?.name || "" }; });
    res.json({ emailReady: notify.emailReady(), viberGroup: viberGroup(), reach, history });
  });
  app.post("/api/premium/admin/viber-group", premiumAdmin, (req, res) => {
    const u = String(req.body?.url || "").trim();
    if (u && (u.length > 500 || !/^https:\/\/([a-z0-9-]+\.)*(viber\.com|viber\.me)\/[^\s"'<>]+$/i.test(u))) return res.status(400).json({ error: "Βάλε τον σύνδεσμο πρόσκλησης από το Viber. Ξεκινάει με https://invite.viber.com/" });
    db.prepare("INSERT INTO app_settings(key,value) VALUES('viber_group_url',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(u);
    res.json({ ok: true, url: u });
  });

  app.get("/api/premium/admin/messages/:id", premiumAdmin, (req, res) => {
    const v = view(Number(req.params.id));
    v ? res.json(v) : res.status(404).json({ error: "Το μήνυμα δεν βρέθηκε." });
  });

  app.post("/api/premium/admin/messages", premiumAdmin, (req, res) => {
    const b = req.body || {};
    const title = String(b.title || "").replace(/\s+/g, " ").trim(), body = String(b.body || "").replace(/\r/g, "").trim();
    const nonce = String(b.nonce || "").slice(0, 80);
    const ids = [...new Set((Array.isArray(b.client_ids) ? b.client_ids : []).map(Number).filter(x => Number.isInteger(x) && x > 0))];
    if (!nonce) return res.status(400).json({ error: "Ανανέωσε τη σελίδα και δοκίμασε ξανά." });
    if (!title || title.length > 80) return res.status(400).json({ error: "Βάλε τίτλο έως 80 χαρακτήρες." });
    if (!body || body.length > 1500) return res.status(400).json({ error: "Γράψε μήνυμα έως 1500 χαρακτήρες." });
    if (!ids.length) return res.status(400).json({ error: "Διάλεξε τουλάχιστον έναν πελάτη." });
    // διπλό πάτημα ή επανάληψη αιτήματος: το ίδιο μήνυμα δεν φεύγει δεύτερη φορά
    const dup = db.prepare("SELECT id FROM admin_messages WHERE nonce=?").get(nonce);
    if (dup) return res.json({ ok: true, id: dup.id });

    const get = db.prepare("SELECT id,name,phone,email FROM premium_clients WHERE id=? AND deleted=0");
    const clients = ids.map(i => get.get(i)).filter(Boolean);
    if (!clients.length) return res.status(400).json({ error: "Οι πελάτες δεν βρέθηκαν." });
    const mail = b.email !== false && notify.emailReady();
    const phones = new Set(), emails = new Set();
    const id = db.transaction(() => {
      const mid = Number(db.prepare("INSERT INTO admin_messages(nonce,title,body,audience) VALUES(?,?,?,?)").run(nonce, title, body, String(b.audience || "").slice(0, 60)).lastInsertRowid);
      const ins = db.prepare("INSERT INTO admin_message_recipients(message_id,client_id,name,phone,phone_key,email,push_state,email_state) VALUES(?,?,?,?,?,?,?,?)");
      for (const c of clients) {
        const pk = normalizePhone(c.phone), em = mail ? emailFor(c) : null, ek = em && em.toLowerCase();
        // ίδιο κινητό ή ίδιο email (π.χ. οικογένεια): μία ειδοποίηση, όχι πολλές
        const push = !pk ? "none" : phones.has(pk) ? "dup" : "pending";
        const es = !em ? "none" : emails.has(ek) ? "shared" : "pending";
        if (pk) phones.add(pk); if (ek) emails.add(ek);
        const hasDev = push === "dup" && db.prepare("SELECT 1 FROM push_subscriptions WHERE phone_key=?").get(pk);
        ins.run(mid, c.id, c.name, c.phone, pk || "", em, push === "dup" ? (hasDev ? "shared" : "none") : push, es);
      }
      db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)").run("SEND_MESSAGE", "message", String(mid), JSON.stringify({ title, recipients: clients.length }));
      return mid;
    })();
    work();
    res.json({ ok: true, id });
  });

  app.post("/api/premium/admin/messages/:id/retry", premiumAdmin, (req, res) => {
    const id = Number(req.params.id);
    db.prepare("UPDATE admin_message_recipients SET push_state='pending' WHERE message_id=? AND push_state='failed'").run(id);
    if (notify.emailReady()) db.prepare("UPDATE admin_message_recipients SET email_state='pending', error=NULL WHERE message_id=? AND email_state='failed'").run(id);
    work();
    res.json({ ok: true });
  });
  app.post("/api/premium/admin/messages/:id/manual", premiumAdmin, (req, res) => {
    db.prepare("UPDATE admin_message_recipients SET manual_at=CURRENT_TIMESTAMP WHERE message_id=? AND client_id=?").run(Number(req.params.id), Number(req.body?.client_id));
    res.json({ ok: true });
  });
  app.delete("/api/premium/admin/messages/:id", premiumAdmin, (req, res) => {
    db.prepare("UPDATE admin_messages SET deleted=1 WHERE id=?").run(Number(req.params.id));
    res.json({ ok: true, message: "Το μήνυμα αφαιρέθηκε από την εφαρμογή των πελατών." });
  });

  /* ---------- πελάτης ---------- */
  app.get("/api/premium/messages", premiumClientAuth, (req, res) => {
    res.json(db.prepare(`SELECT m.id,m.title,m.body,m.created_at,r.read_at FROM admin_message_recipients r JOIN admin_messages m ON m.id=r.message_id
      WHERE r.client_id=? AND m.deleted=0 ORDER BY m.id DESC LIMIT 30`).all(req.premiumClient.id));
  });
  app.post("/api/premium/messages/:id/read", premiumClientAuth, (req, res) => {
    db.prepare("UPDATE admin_message_recipients SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE message_id=? AND client_id=?").run(Number(req.params.id), req.premiumClient.id);
    res.json({ ok: true });
  });
};
