/* =========================================================
   APEX ΥΠΕΝΘΥΜΙΣΕΙΣ (δωρεάν)
   - Ειδοποίηση στο κινητό (Web Push, χωρίς κόστος)
   - Email μέσω Brevo (δωρεάν 300 email/ημέρα, HTTPS API)
   Ο Railway (Hobby) δεν επιτρέπει SMTP, γι' αυτό χρησιμοποιείται HTTPS API.
========================================================= */
const crypto = require("crypto");
let webpush = null;
try { webpush = require("web-push"); } catch (e) { console.warn("web-push δεν βρέθηκε, οι ειδοποιήσεις κινητού είναι ανενεργές."); }

module.exports = function setupReminders({ app, db, admin, premiumClientAuth, normalizePhone, athensLocalToMs, premiumState }) {
  const SITE = process.env.PUBLIC_URL || "https://www.apextraininglab.org";
  const REMIND_BEFORE_H = 24;      // πότε στέλνεται η υπενθύμιση
  const MIN_LEAD_H = 1;            // όχι αν απομένει λιγότερο από 1 ώρα
  const DAYS = ["Κυριακή", "Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο"];

  db.exec(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone_key TEXT NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_push_phone ON push_subscriptions(phone_key);
    CREATE TABLE IF NOT EXISTS reminder_contacts (
      phone_key TEXT PRIMARY KEY,
      email TEXT,
      email_off INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sub_alert_log (
      subscription_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (subscription_id, kind)
    );
    CREATE TABLE IF NOT EXISTS reminder_log (
      booking_id INTEGER NOT NULL,
      slot_id INTEGER NOT NULL,
      channel TEXT NOT NULL,
      kind TEXT NOT NULL,
      sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (booking_id, slot_id, channel, kind)
    );
  `);

  /* ---------- ρυθμίσεις ---------- */
  const getSetting = k => db.prepare("SELECT value FROM app_settings WHERE key=?").get(k)?.value || "";
  const setSetting = (k, v) => db.prepare("INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v));

  let secret = getSetting("reminder_secret");
  if (!secret) { secret = crypto.randomBytes(32).toString("hex"); setSetting("reminder_secret", secret); }

  let vapid = { publicKey: process.env.VAPID_PUBLIC_KEY || getSetting("vapid_public"), privateKey: process.env.VAPID_PRIVATE_KEY || getSetting("vapid_private") };
  if (webpush) {
    if (!vapid.publicKey || !vapid.privateKey) {
      vapid = webpush.generateVAPIDKeys();
      setSetting("vapid_public", vapid.publicKey);
      setSetting("vapid_private", vapid.privateKey);
    }
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || SITE, vapid.publicKey, vapid.privateKey);
  }

  const mailCfg = () => ({
    key: process.env.BREVO_API_KEY || getSetting("brevo_api_key"),
    from: process.env.MAIL_FROM || getSetting("mail_from"),
    fromName: process.env.MAIL_FROM_NAME || "APEX Training Lab"
  });
  const emailReady = () => { const c = mailCfg(); return !!(c.key && c.from); };

  const validEmail = e => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(String(e || "").trim());
  const sign = pk => crypto.createHmac("sha256", secret).update(pk).digest("hex").slice(0, 32);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------- κείμενα ---------- */
  function athensDateStr(ms) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  }
  function dayWord(date) {
    const today = athensDateStr(Date.now());
    const tomorrow = athensDateStr(Date.now() + 864e5);
    const [y, m, d] = date.split("-").map(Number);
    const dow = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    const dm = `${d}/${m}`;
    if (date === today) return `σήμερα (${dow} ${dm})`;
    if (date === tomorrow) return `αύριο (${dow} ${dm})`;
    return `${dow} ${dm}`;
  }

  function emailHtml({ title, lines, name, unsubUrl }) {
    return `<!doctype html><html lang="el"><body style="margin:0;background:#030b16;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#030b16;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#0a1a2e;border:1px solid #16304f;border-radius:16px;overflow:hidden">
<tr><td style="padding:22px 24px;border-bottom:1px solid #16304f"><img src="${SITE}/assets/apex-logo.png" alt="APEX Training Lab" height="34" style="display:block;height:34px;color:#ffffff;font-weight:bold;font-size:18px"></td></tr>
<tr><td style="padding:24px;color:#e8eef7">
<h1 style="margin:0 0 14px;font-size:22px;color:#ffffff">${esc(title)}</h1>
<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#c9d5e6">${name ? `Γεια σου ${esc(name)},` : "Γεια σου,"}</p>
${lines.map(l => `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#c9d5e6">${l}</p>`).join("")}
<p style="margin:20px 0 0"><a href="${SITE}/#booking" style="display:inline-block;background:#2f6fe8;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:10px">Άνοιγμα APEX</a></p>
</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid #16304f;color:#7f93ad;font-size:12px;line-height:1.6">
APEX Training Lab · Λεωφόρος Ικάρου 97, Ηράκλειο · 694 382 0715<br>
<a href="${unsubUrl}" style="color:#7f93ad">Δεν θέλω email υπενθυμίσεις</a>
</td></tr></table></td></tr></table></body></html>`;
  }

  async function sendEmail(to, toName, subject, html, text) {
    const c = mailCfg();
    if (!c.key || !c.from) throw new Error("Το email δεν έχει ρυθμιστεί.");
    const r = await fetch(process.env.BREVO_API_URL || "https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": c.key, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { name: c.fromName, email: c.from }, to: [{ email: to, name: toName || undefined }], subject, htmlContent: html, textContent: text }),
      signal: AbortSignal.timeout(15000)
    });
    if (!r.ok) { const t = await r.text().catch(() => ""); throw new Error(`Brevo ${r.status}: ${t.slice(0, 200)}`); }
    return true;
  }

  async function sendPush(phoneKey, payload, ttl = 6 * 3600) {
    if (!webpush) return 0;
    const subs = db.prepare("SELECT * FROM push_subscriptions WHERE phone_key=?").all(phoneKey);
    let ok = 0;
    for (const s of subs) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: ttl, urgency: "high" });
        ok++;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) db.prepare("DELETE FROM push_subscriptions WHERE id=?").run(s.id);
        else console.error("Push error:", e.statusCode || "", e.message);
      }
    }
    return ok;
  }

  function contactEmail(phoneKey) {
    const c = db.prepare("SELECT email,email_off FROM reminder_contacts WHERE phone_key=?").get(phoneKey);
    if (c?.email_off) return null;
    if (c?.email && validEmail(c.email)) return c.email;
    // email που έχει περάσει ο διαχειριστής στο μέλος Premium
    try {
      const rows = db.prepare("SELECT phone,email FROM premium_clients WHERE deleted=0 AND email IS NOT NULL AND email<>''").all();
      const m = rows.find(r => normalizePhone(r.phone) === phoneKey);
      if (m && validEmail(m.email)) return m.email;
    } catch (e) {}
    return null;
  }

  const logged = db.prepare("SELECT 1 FROM reminder_log WHERE booking_id=? AND slot_id=? AND channel=? AND kind=?");
  const logIt = db.prepare("INSERT OR IGNORE INTO reminder_log(booking_id,slot_id,channel,kind) VALUES(?,?,?,?)");

  function bookingTexts(b) {
    const when = dayWord(b.date);
    return {
      title: "Υπενθύμιση προπόνησης",
      body: `${b.service} ${when} στις ${b.time}. Αν δεν μπορείς, ακύρωσε έως 3 ώρες πριν.`,
      lines: [
        `Σου θυμίζουμε την προπόνησή σου: <b style="color:#fff">${esc(b.service)}</b>, <b style="color:#fff">${esc(when)} στις ${esc(b.time)}</b>.`,
        "Αν δεν μπορείς να έρθεις, ακύρωσε έως 3 ώρες πριν ή πάρε μας τηλέφωνο."
      ]
    };
  }
  const unsubUrl = pk => `${SITE}/api/reminders/unsubscribe?p=${pk}&t=${sign(pk)}`;

  async function sendConfirmation(b, email) {
    const pk = normalizePhone(b.phone);
    if (logged.get(b.id, b.slot_id, "email", "confirm")) return;
    const when = dayWord(b.date);
    const html = emailHtml({
      title: "Η κράτησή σου επιβεβαιώθηκε", name: b.name, unsubUrl: unsubUrl(pk),
      lines: [
        `<b style="color:#fff">${esc(b.service)}</b>, <b style="color:#fff">${esc(when)} στις ${esc(b.time)}</b>.`,
        "Θα σου στείλουμε υπενθύμιση μία μέρα πριν. Η ακύρωση επιτρέπεται έως 3 ώρες πριν."
      ]
    });
    await sendEmail(email, b.name, `Κράτηση: ${b.service} ${when} ${b.time}`, html, `Η κράτησή σου: ${b.service}, ${when} στις ${b.time}. APEX Training Lab`);
    logIt.run(b.id, b.slot_id, "email", "confirm");
  }

  /* ---------- αποστολή υπενθυμίσεων ---------- */
  let running = false;
  async function runReminders() {
    if (running) return;
    running = true;
    try {
      const today = athensDateStr(Date.now());
      const until = athensDateStr(Date.now() + 2 * 864e5);
      const rows = db.prepare(`
        SELECT b.id, b.slot_id, b.name, b.phone, b.created_at, s.date, s.time, s.service
        FROM bookings b JOIN slots s ON s.id=b.slot_id
        WHERE s.date BETWEEN ? AND ?`).all(today, until);
      const now = Date.now();
      for (const b of rows) {
        const start = athensLocalToMs(b.date, b.time);
        if (!Number.isFinite(start)) continue;
        const left = start - now;
        if (left > REMIND_BEFORE_H * 3600e3 || left < MIN_LEAD_H * 3600e3) continue;
        const created = Date.parse(String(b.created_at).replace(" ", "T") + "Z");
        if (Number.isFinite(created) && now - created < 3600e3 && left < 6 * 3600e3) continue; // μόλις έκλεισε, δεν χρειάζεται
        const pk = normalizePhone(b.phone);
        const t = bookingTexts(b);

        if (!logged.get(b.id, b.slot_id, "push", "remind")) {
          const n = await sendPush(pk, { title: t.title, body: t.body, url: "/#booking", tag: `apex-${b.id}` });
          if (n > 0) logIt.run(b.id, b.slot_id, "push", "remind");
        }
        if (emailReady() && !logged.get(b.id, b.slot_id, "email", "remind")) {
          const email = contactEmail(pk);
          if (email) {
            try {
              await sendEmail(email, b.name, `Υπενθύμιση: ${b.service} ${dayWord(b.date)} ${b.time}`,
                emailHtml({ title: t.title, lines: t.lines, name: b.name, unsubUrl: unsubUrl(pk) }), `${t.title}: ${t.body}`);
              logIt.run(b.id, b.slot_id, "email", "remind");
            } catch (e) { console.error("Email reminder error:", e.message); }
          }
        }
      }
      db.prepare("DELETE FROM reminder_log WHERE sent_at < datetime('now','-60 days')").run();
    } catch (e) {
      console.error("Reminders error:", e.message);
    } finally { running = false; }
  }
  setTimeout(runReminders, 20000).unref();
  setInterval(runReminders, 5 * 60 * 1000).unref();


  /* ---------- ειδοποιήσεις συνδρομής (λήξη / 1 προπόνηση) ---------- */
  const ADMIN_KEY = "admin";
  const fmtDM = d => { const [y, m, dd] = String(d).split("-").map(Number); return `${dd}/${m}`; };
  const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
  const subLogged = db.prepare("SELECT 1 FROM sub_alert_log WHERE subscription_id=? AND kind=?");
  const subLog = db.prepare("INSERT OR IGNORE INTO sub_alert_log(subscription_id,kind) VALUES(?,?)");

  function subAlertFor(state, today) {
    const sub = state.subscription;
    if (!sub) return null;
    const left = daysBetween(today, sub.end_date);
    if (left < -3) return null;                       // παλιές συνδρομές: καμία ειδοποίηση
    if (state.reason === "EXPIRED") return { kind: "expired", sub, left };
    if (state.reason === "DISABLED" || state.reason === "NOT_STARTED") return null;
    const unused = state.unused ?? state.remaining;
    if (state.reason === "SESSIONS_EXHAUSTED" || unused <= 0) return { kind: "sessions0", sub, left };
    if (unused === 1) return { kind: "sessions1", sub, left };
    if (left >= 0 && left <= 3) return { kind: "expiring", sub, left };
    return null;
  }
  function subTexts(a, name) {
    const when = a.left === 0 ? "σήμερα" : a.left === 1 ? "αύριο" : `σε ${a.left} μέρες`;
    const end = fmtDM(a.sub.end_date);
    const m = {
      sessions1: { t: "Σου έμεινε 1 προπόνηση", b: "Σου έμεινε 1 προπόνηση στο πακέτο σου. Μίλα μας για ανανέωση.", a: `${name}: έμεινε 1 προπόνηση` },
      sessions0: { t: "Ολοκλήρωσες το πακέτο σου", b: "Ολοκλήρωσες όλες τις προπονήσεις του πακέτου σου. Μίλα μας για ανανέωση.", a: `${name}: τελείωσαν οι προπονήσεις` },
      expiring:  { t: "Η συνδρομή σου λήγει " + when, b: `Η συνδρομή σου λήγει ${when} (${end}). Μίλα μας για ανανέωση.`, a: `${name}: η συνδρομή λήγει ${when} (${end})` },
      expired:   { t: "Η συνδρομή σου έληξε", b: `Η συνδρομή σου έληξε στις ${end}. Μίλα μας για ανανέωση για να συνεχίσεις τις κρατήσεις.`, a: `${name}: η συνδρομή έληξε (${end})` }
    }[a.kind];
    return m;
  }
  const adminEmail = () => process.env.ADMIN_EMAIL || getSetting("admin_email");

  let subRunning = false;
  async function runSubscriptionAlerts(force) {
    if (subRunning || typeof premiumState !== "function") return;
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", hour: "2-digit", hour12: false }).format(new Date()));
    if (!force && (hour < 9 || hour >= 21)) return;    // όχι μηνύματα τη νύχτα
    subRunning = true;
    try {
      const today = athensDateStr(Date.now());
      const clients = db.prepare("SELECT id,name,phone FROM premium_clients WHERE deleted=0").all();
      for (const c of clients) {
        // νέο πακέτο από αυτόματη ανανέωση: ενημέρωση μέλους και διαχειριστή (μία φορά)
        try {
          const ar = db.prepare(`
            SELECT s.id,s.start_date,s.end_date,s.package_sessions,s.paid FROM premium_subscriptions s
            JOIN premium_subscription_events e ON e.subscription_id=s.id AND e.event_type='AUTO_RENEWAL'
            WHERE s.client_id=? AND s.active=1 ORDER BY s.id DESC LIMIT 1`).get(c.id);
          if (ar && !subLogged.get(ar.id, "autorenew")) {
            subLog.run(ar.id, "autorenew");
            const pk = normalizePhone(c.phone);
            const range = `${fmtDM(ar.start_date)} – ${fmtDM(ar.end_date)}`;
            const mb = `Ξεκίνησε το νέο σου πακέτο ${ar.package_sessions} προπονήσεων (${range}).${ar.paid ? "" : " Η πληρωμή εκκρεμεί."}`;
            await sendPush(pk, { title: "Νέο πακέτο APEX", body: mb, url: "/app/", tag: `apex-ar-${ar.id}` });
            if (emailReady()) {
              const email = contactEmail(pk);
              if (email) { try { await sendEmail(email, c.name, "Νέο πακέτο · APEX", emailHtml({ title: "Νέο πακέτο", lines: [esc(mb), "Τηλέφωνο: 694 382 0715 · 2811 815 465"], name: c.name, unsubUrl: unsubUrl(pk) }), mb); } catch (e) { console.error("Autorenew email:", e.message); } }
            }
            const ab = `${c.name}: αυτόματη ανανέωση, νέο πακέτο ${ar.package_sessions} (${range})${ar.paid ? "" : " — ΑΠΛΗΡΩΤΟ"}`;
            await sendPush(ADMIN_KEY, { title: "APEX · Νέο πακέτο", body: ab, url: "/admin-premium.html", tag: `apex-adm-ar-${ar.id}` });
            const ae = adminEmail();
            if (emailReady() && ae) { try { await sendEmail(ae, "", ab, emailHtml({ title: "Αυτόματη ανανέωση", lines: [esc(ab), `Τηλέφωνο: ${esc(c.phone)}`], name: "", unsubUrl: SITE + "/admin-premium.html" }), ab); } catch (e) { console.error("Admin email:", e.message); } }
          }
        } catch (e) { console.error("Autorenew alert:", e.message); }
        let st; try { st = premiumState(c.id); } catch (e) { continue; }
        const a = subAlertFor(st, today);
        if (!a || subLogged.get(a.sub.id, a.kind)) continue;
        // μην ξαναστείλεις «1 προπόνηση» αν έχει ήδη σταλεί «τελείωσαν»
        if (a.kind === "sessions1" && subLogged.get(a.sub.id, "sessions0")) { subLog.run(a.sub.id, a.kind); continue; }
        subLog.run(a.sub.id, a.kind);
        const t = subTexts(a, c.name);
        const pk = normalizePhone(c.phone);
        await sendPush(pk, { title: t.t, body: t.b, url: "/app/", tag: `apex-sub-${a.sub.id}` });
        if (emailReady()) {
          const email = contactEmail(pk);
          if (email) {
            try {
              await sendEmail(email, c.name, t.t + " · APEX", emailHtml({ title: t.t, lines: [esc(t.b), "Τηλέφωνο: 694 382 0715 · 2811 815 465"], name: c.name, unsubUrl: unsubUrl(pk) }), t.b);
            } catch (e) { console.error("Sub email error:", e.message); }
          }
        }
        // ειδοποίηση και στον διαχειριστή
        await sendPush(ADMIN_KEY, { title: "APEX · Συνδρομή", body: t.a, url: "/admin-premium.html", tag: `apex-adm-${a.sub.id}-${a.kind}` });
        const ae = adminEmail();
        if (emailReady() && ae) {
          try { await sendEmail(ae, "", t.a, emailHtml({ title: "Ειδοποίηση συνδρομής", lines: [esc(t.a), `Τηλέφωνο: ${esc(c.phone)}`], name: "", unsubUrl: SITE + "/admin-premium.html" }), t.a); }
          catch (e) { console.error("Admin email error:", e.message); }
        }
      }
    } catch (e) {
      console.error("Subscription alerts error:", e.message);
    } finally { subRunning = false; }
  }
  setTimeout(() => runSubscriptionAlerts(false), 40000).unref();
  setInterval(() => runSubscriptionAlerts(false), 15 * 60 * 1000).unref();

  /* ---------- βοηθητικά εγγραφής ---------- */
  function saveSubscription(pk, sub) {
    if (!sub || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return false;
    db.prepare(`INSERT INTO push_subscriptions(phone_key,endpoint,p256dh,auth) VALUES(?,?,?,?)
      ON CONFLICT(endpoint) DO UPDATE SET phone_key=excluded.phone_key,p256dh=excluded.p256dh,auth=excluded.auth`)
      .run(pk, sub.endpoint.slice(0, 1000), String(sub.keys.p256dh).slice(0, 200), String(sub.keys.auth).slice(0, 100));
    // όριο 5 συσκευές ανά τηλέφωνο
    db.prepare(`DELETE FROM push_subscriptions WHERE phone_key=? AND id NOT IN (SELECT id FROM push_subscriptions WHERE phone_key=? ORDER BY id DESC LIMIT 5)`).run(pk, pk);
    return true;
  }
  function saveEmail(pk, email) {
    if (!validEmail(email)) return false;
    // να φαίνεται και στην καρτέλα του μέλους στο admin
    try {
      for (const c of db.prepare("SELECT id,phone,email FROM premium_clients WHERE deleted=0").all())
        if (normalizePhone(c.phone) === pk && !c.email) db.prepare("UPDATE premium_clients SET email=? WHERE id=?").run(String(email).trim(), c.id);
    } catch (e) {}
    db.prepare(`INSERT INTO reminder_contacts(phone_key,email,email_off) VALUES(?,?,0)
      ON CONFLICT(phone_key) DO UPDATE SET email=excluded.email,email_off=0,updated_at=CURRENT_TIMESTAMP`).run(pk, String(email).trim().slice(0, 200));
    return true;
  }
  const upcomingFor = pk => db.prepare(`SELECT b.id,b.slot_id,b.name,b.phone,s.date,s.time,s.service FROM bookings b JOIN slots s ON s.id=b.slot_id
      WHERE s.date >= ? ORDER BY s.date,s.time`).all(athensDateStr(Date.now())).filter(b => normalizePhone(b.phone) === pk && athensLocalToMs(b.date, b.time) > Date.now());

  /* ---------- API ---------- */
  app.get("/api/push/key", (req, res) => {
    res.json({ publicKey: webpush ? vapid.publicKey : null, email: emailReady() });
  });

  // Από τη δημόσια σελίδα, μετά την κράτηση
  app.post("/api/reminders/register", async (req, res) => {
    const bookingId = Number(req.body?.booking_id);
    const pk = normalizePhone(req.body?.phone);
    const b = bookingId ? db.prepare("SELECT b.id,b.slot_id,b.name,b.phone,s.date,s.time,s.service FROM bookings b JOIN slots s ON s.id=b.slot_id WHERE b.id=?").get(bookingId) : null;
    if (!b || !pk || normalizePhone(b.phone) !== pk) return res.status(404).json({ error: "Η κράτηση δεν βρέθηκε." });
    const email = String(req.body?.email || "").trim();
    if (email && !validEmail(email)) return res.status(400).json({ error: "Το email δεν είναι σωστό." });
    const push = saveSubscription(pk, req.body?.subscription);
    const mail = email ? saveEmail(pk, email) : false;
    let confirmed = false;
    if (mail && emailReady()) { try { await sendConfirmation(b, email); confirmed = true; } catch (e) { console.error("Confirm email error:", e.message); } }
    res.json({ ok: true, push, email: mail, confirmed, emailEnabled: emailReady() });
  });

  // Από την εφαρμογή Premium (συνδεδεμένο μέλος)
  app.get("/api/premium/reminders", premiumClientAuth, (req, res) => {
    const pk = normalizePhone(req.premiumClient.phone);
    const c = db.prepare("SELECT email,email_off FROM reminder_contacts WHERE phone_key=?").get(pk);
    res.json({ publicKey: webpush ? vapid.publicKey : null, email: c?.email_off ? "" : (c?.email || req.premiumClient.email || ""), devices: db.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE phone_key=?").get(pk).n, emailEnabled: emailReady() });
  });
  app.post("/api/premium/reminders", premiumClientAuth, (req, res) => {
    const pk = normalizePhone(req.premiumClient.phone);
    const email = String(req.body?.email || "").trim();
    if (email && !validEmail(email)) return res.status(400).json({ error: "Το email δεν είναι σωστό." });
    const push = saveSubscription(pk, req.body?.subscription);
    const mail = email ? saveEmail(pk, email) : false;
    if (req.body?.email === "") db.prepare(`INSERT INTO reminder_contacts(phone_key,email,email_off) VALUES(?,NULL,1) ON CONFLICT(phone_key) DO UPDATE SET email_off=1`).run(pk);
    res.json({ ok: true, push, email: mail });
  });

  app.get("/api/reminders/unsubscribe", (req, res) => {
    const pk = String(req.query.p || "").replace(/\D/g, "");
    const ok = pk && String(req.query.t || "") === sign(pk);
    if (ok) db.prepare(`INSERT INTO reminder_contacts(phone_key,email,email_off) VALUES(?,NULL,1) ON CONFLICT(phone_key) DO UPDATE SET email_off=1,updated_at=CURRENT_TIMESTAMP`).run(pk);
    res.type("html").send(`<!doctype html><html lang="el"><meta name="viewport" content="width=device-width,initial-scale=1"><title>APEX</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#030b16;color:#e8eef7;font-family:system-ui,sans-serif;padding:20px;text-align:center">
<div><h1 style="font-size:22px">${ok ? "Δεν θα λαμβάνεις πια email υπενθυμίσεις." : "Ο σύνδεσμος δεν είναι σωστός."}</h1>
<p><a style="color:#7fb0ff" href="/">Επιστροφή στο APEX</a></p></div></body></html>`);
  });

  // Διαχείριση
  app.get("/api/admin/reminders", admin, (req, res) => {
    const c = mailCfg();
    res.json({
      push: !!webpush,
      email: emailReady(),
      mailFrom: c.from || "",
      keyFromEnv: !!process.env.BREVO_API_KEY,
      keySet: !!c.key,
      devices: db.prepare("SELECT COUNT(*) n FROM push_subscriptions").get().n,
      people: db.prepare("SELECT COUNT(DISTINCT phone_key) n FROM push_subscriptions").get().n,
      emails: db.prepare("SELECT COUNT(*) n FROM reminder_contacts WHERE email IS NOT NULL AND email_off=0").get().n,
      sent7: db.prepare("SELECT channel, COUNT(*) n FROM reminder_log WHERE sent_at >= datetime('now','-7 days') GROUP BY channel").all(),
      adminEmail: adminEmail() || "",
      adminDevices: db.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE phone_key=?").get(ADMIN_KEY).n,
      subAlerts7: db.prepare("SELECT COUNT(*) n FROM sub_alert_log WHERE sent_at >= datetime('now','-7 days')").get().n
    });
  });
  app.post("/api/admin/reminders/settings", admin, (req, res) => {
    const key = String(req.body?.brevo_api_key || "").trim();
    const from = String(req.body?.mail_from || "").trim();
    if (from && !validEmail(from)) return res.status(400).json({ error: "Το email αποστολέα δεν είναι σωστό." });
    if (key) setSetting("brevo_api_key", key.slice(0, 300));
    if (from) setSetting("mail_from", from);
    const ae = req.body?.admin_email;
    if (typeof ae === "string") { if (ae.trim() && !validEmail(ae)) return res.status(400).json({ error: "Το email σου δεν είναι σωστό." }); setSetting("admin_email", ae.trim()); }
    if (req.body?.clear) { setSetting("brevo_api_key", ""); }
    res.json({ ok: true, email: emailReady() });
  });
  app.post("/api/admin/reminders/test", admin, async (req, res) => {
    const to = String(req.body?.email || "").trim();
    if (!validEmail(to)) return res.status(400).json({ error: "Γράψε ένα σωστό email." });
    try {
      await sendEmail(to, "", "Δοκιμαστικό email από το APEX", emailHtml({ title: "Τα email λειτουργούν", lines: ["Αυτό είναι δοκιμαστικό μήνυμα. Οι πελάτες θα λαμβάνουν επιβεβαίωση κράτησης και υπενθύμιση μία μέρα πριν."], name: "", unsubUrl: SITE }), "Τα email του APEX λειτουργούν.");
      res.json({ ok: true });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  /* ---------- email με τους όρους κράτησης ---------- */
  db.exec(`CREATE TABLE IF NOT EXISTS terms_mail_log (email TEXT NOT NULL, version TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(email, version))`);
  function termsRecipients(clientId) {
    const out = new Map();
    const off = new Set(db.prepare("SELECT phone_key FROM reminder_contacts WHERE email_off=1").all().map(r => r.phone_key));
    const add = (email, name, phone) => {
      const e = String(email || "").trim(); if (!validEmail(e)) return;
      const pk = normalizePhone(phone || ""); if (pk && off.has(pk)) return;
      const k = e.toLowerCase(); if (!out.has(k)) out.set(k, { email: e, name: name || "", pk });
    };
    if (clientId) {
      const c = db.prepare("SELECT name,phone,email FROM premium_clients WHERE id=? AND deleted=0").get(clientId);
      if (c) { if (c.email) add(c.email, c.name, c.phone); else { const e = contactEmail(normalizePhone(c.phone)); if (e) add(e, c.name, c.phone); } }
      return [...out.values()];
    }
    for (const c of db.prepare("SELECT name,phone,email FROM premium_clients WHERE deleted=0 AND email IS NOT NULL AND email<>''").all()) add(c.email, c.name, c.phone);
    for (const c of db.prepare("SELECT phone_key,email FROM reminder_contacts WHERE email IS NOT NULL AND email<>'' AND email_off=0").all()) {
      const b = db.prepare("SELECT name FROM bookings WHERE phone=? OR phone LIKE ? ORDER BY id DESC LIMIT 1").get(c.phone_key, "%" + c.phone_key.slice(-10));
      add(c.email, b?.name || "", c.phone_key);
    }
    return [...out.values()];
  }
  function termsMail(name, pk) {
    const t = app.locals.apexTerms || { list: [], version: "" };
    const html = emailHtml({
      title: "Νέοι όροι κράτησης", name, unsubUrl: pk ? unsubUrl(pk) : SITE,
      lines: [
        "Για να λειτουργεί το πρόγραμμα σωστά για όλους, από εδώ και πέρα ισχύουν οι παρακάτω όροι σε κάθε κράτηση:",
        ...t.list.map((l, i) => `<b style="color:#fff">${i + 1}.</b> ${esc(l)}`),
        "Σε κάθε νέα κράτηση από το site ή την εφαρμογή θα σου ζητείται να τους αποδεχτείς. Για οποιαδήποτε απορία, πάρε μας στο 694 382 0715.",
        "Ευχαριστούμε,<br>APEX Training Lab"
      ]
    });
    const text = "Νέοι όροι κράτησης APEX Training Lab:\n" + t.list.map((l, i) => `${i + 1}. ${l}`).join("\n") + "\nΤηλ. 694 382 0715";
    return { html, text, version: t.version };
  }
  app.get("/api/admin/terms-email", admin, (req, res) => {
    const v = (app.locals.apexTerms || {}).version || "";
    const all = termsRecipients();
    const sent = new Set(db.prepare("SELECT email FROM terms_mail_log WHERE version=?").all(v).map(r => r.email));
    res.json({ email: emailReady(), total: all.length, pending: all.filter(r => !sent.has(r.email.toLowerCase())).length, version: v });
  });
  app.post("/api/admin/terms-email", admin, async (req, res) => {
    if (!emailReady()) return res.status(400).json({ error: "Το email δεν έχει ρυθμιστεί. Βάλε πρώτα το Brevo στα Εργαλεία." });
    const clientId = Number(req.body?.client_id) || 0;
    const list = termsRecipients(clientId);
    if (!list.length) return res.status(400).json({ error: clientId ? "Το μέλος δεν έχει email." : "Δεν υπάρχει κανένας πελάτης με email." });
    const v = (app.locals.apexTerms || {}).version || "";
    const done = db.prepare("SELECT 1 FROM terms_mail_log WHERE email=? AND version=?");
    const log = db.prepare("INSERT OR REPLACE INTO terms_mail_log(email,version) VALUES(?,?)");
    let sent = 0, skipped = 0, failed = 0;
    for (const r of list) {
      const k = r.email.toLowerCase();
      if (!clientId && !req.body?.force && done.get(k, v)) { skipped++; continue; }
      try { const m = termsMail(r.name, r.pk); await sendEmail(r.email, r.name, "Νέοι όροι κράτησης · APEX Training Lab", m.html, m.text); log.run(k, v); sent++; }
      catch (e) { failed++; console.error("Terms mail:", e.message); }
    }
    const parts = [sent ? `Στάλθηκαν ${sent} email.` : "Δεν στάλθηκε νέο email."];
    if (skipped) parts.push(`${skipped} τους είχαν ήδη λάβει.`);
    if (failed) parts.push(`${failed} απέτυχαν.`);
    res.json({ ok: sent > 0 || (!failed && skipped > 0), sent, skipped, failed, message: parts.join(" ") });
  });
  app.post("/api/admin/reminders/run", admin, async (req, res) => { await runReminders(); await runSubscriptionAlerts(true); res.json({ ok: true }); });
  app.post("/api/admin/reminders/push", admin, (req, res) => {
    if (!saveSubscription(ADMIN_KEY, req.body?.subscription)) return res.status(400).json({ error: "Δεν ενεργοποιήθηκαν οι ειδοποιήσεις." });
    res.json({ ok: true });
  });
  app.post("/api/admin/reminders/push-test", admin, async (req, res) => {
    const n = await sendPush(ADMIN_KEY, { title: "APEX", body: "Οι ειδοποιήσεις στο κινητό σου λειτουργούν.", url: "/admin.html", tag: "apex-test" });
    res.json({ ok: n > 0, devices: n });
  });

  return { runReminders, runSubscriptionAlerts, upcomingFor, sendPush, sendEmail, emailHtml, emailReady, contactEmail, validEmail, unsubUrl, esc };
};
