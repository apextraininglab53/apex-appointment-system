/* =========================================================
   APEX — Βαθμίδες αφοσίωσης & Κριτικές Google
   - Βαθμίδα με βάση τις πραγματικές προπονήσεις (ήρθε στο ραντεβού
     ή επίσκεψη από το APEX). Δεν μετράνε «Δεν ήρθε» / αργές ακυρώσεις.
   - /review : σύντομος σύνδεσμος που ανοίγει κατευθείαν τη φόρμα
     κριτικής του APEX TRAINING LAB στο Google.
   ========================================================= */
module.exports = function ({ app, db, premiumAdmin, premiumClientAuth, premiumPackagesHistory, premiumTodayString }) {
  const DEFAULT_REVIEW_URL = "https://www.google.com/search?q=APEX+TRAINING+LAB+Heraklion#lrd=0x149a5b0058f775cf:0xf4d4530efb4b7e1d,3,,,";
  const DEFAULT_MAPS_URL = "https://www.google.com/maps?cid=17641816964127751709";
  const DEFAULT_TIERS = [
    { name: "Starter", min: 0, perk: "" },
    { name: "Bronze", min: 10, perk: "" },
    { name: "Silver", min: 30, perk: "" },
    { name: "Gold", min: 60, perk: "" },
    { name: "Platinum", min: 100, perk: "" },
    { name: "APEX Legend", min: 200, perk: "" }
  ];

  const getS = k => { const r = db.prepare("SELECT value FROM app_settings WHERE key=?").get(k); return r ? r.value : null; };
  const setS = (k, v) => db.prepare("INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v));

  function settings() {
    let tiers = DEFAULT_TIERS;
    try { const t = JSON.parse(getS("loyalty_tiers") || "null"); if (Array.isArray(t) && t.length) tiers = t; } catch (e) {}
    tiers = tiers
      .map(t => ({ name: String(t.name || "").trim().slice(0, 40), min: Math.max(0, Math.floor(Number(t.min) || 0)), perk: String(t.perk || "").trim().slice(0, 200) }))
      .filter(t => t.name)
      .sort((a, b) => a.min - b.min);
    if (!tiers.length || tiers[0].min !== 0) tiers.unshift({ name: "Starter", min: 0, perk: "" });
    return {
      tiers,
      review_url: getS("google_review_url") || DEFAULT_REVIEW_URL,
      maps_url: DEFAULT_MAPS_URL,
      default_review_url: DEFAULT_REVIEW_URL
    };
  }

  // Real visits only: attended bookings + APEX-entered visits (charged).
  function visitsOf(clientId) {
    const today = premiumTodayString();
    let visits = 0, first = null, last = null;
    for (const p of premiumPackagesHistory(clientId)) {
      for (const r of p.rows || []) {
        const real = r.counted && r.date <= today &&
          (r.source === "MANUAL_ATTENDANCE" || r.status === "COMPLETED_BOOKING");
        if (!real) continue;
        visits++;
        if (!first || r.date < first) first = r.date;
        if (!last || r.date > last) last = r.date;
      }
    }
    return { visits, first, last };
  }

  function loyaltyOf(clientId, s = settings()) {
    const v = visitsOf(clientId);
    let idx = 0;
    s.tiers.forEach((t, i) => { if (v.visits >= t.min) idx = i; });
    const tier = { ...s.tiers[idx], index: idx };
    const nextT = s.tiers[idx + 1] || null;
    const next = nextT ? { ...nextT, index: idx + 1, remaining: nextT.min - v.visits } : null;
    const span = nextT ? nextT.min - tier.min : 1;
    const progress = nextT ? Math.max(0, Math.min(100, Math.round(((v.visits - tier.min) / span) * 100))) : 100;
    return {
      visits: v.visits, first_visit: v.first, last_visit: v.last,
      tier, next, progress, tiers: s.tiers
    };
  }

  /* ----- Public short link: /review -> Google review form ----- */
  const go = (req, res) => res.redirect(302, settings().review_url);
  app.get("/review", go);
  app.get("/kritiki", go);
  app.get("/reviews", (req, res) => res.redirect(302, settings().review_url.replace(/,3,,,$/, ",1,,,")));

  /* ----- Client ----- */
  app.get("/api/premium/loyalty", premiumClientAuth, (req, res) => {
    try { res.json(loyaltyOf(req.premiumClient.id)); }
    catch (e) { console.error("[loyalty]", e); res.status(500).json({ error: "Δεν φορτώθηκε η βαθμίδα." }); }
  });
  /* ----- Admin ----- */
  app.get("/api/premium/admin/loyalty-settings", premiumAdmin, (req, res) => res.json(settings()));
  app.post("/api/premium/admin/loyalty-settings", premiumAdmin, (req, res) => {
    const b = req.body || {};
    if (Array.isArray(b.tiers)) {
      const tiers = b.tiers
        .map(t => ({ name: String(t.name || "").trim().slice(0, 40), min: Math.max(0, Math.floor(Number(t.min) || 0)), perk: String(t.perk || "").trim().slice(0, 200) }))
        .filter(t => t.name);
      if (!tiers.length) return res.status(400).json({ error: "Βάλε τουλάχιστον μία βαθμίδα." });
      const mins = tiers.map(t => t.min);
      if (new Set(mins).size !== mins.length) return res.status(400).json({ error: "Δύο βαθμίδες δεν μπορούν να ξεκινάνε από τον ίδιο αριθμό προπονήσεων." });
      setS("loyalty_tiers", JSON.stringify(tiers.sort((a, b) => a.min - b.min)));
    }
    if (b.review_url !== undefined) {
      const u = String(b.review_url || "").trim();
      if (u && !/^https:\/\/[^\s]+$/i.test(u)) return res.status(400).json({ error: "Ο σύνδεσμος πρέπει να ξεκινάει με https://" });
      setS("google_review_url", u || DEFAULT_REVIEW_URL);
    }
    res.json({ ok: true, settings: settings(), message: "Οι ρυθμίσεις αποθηκεύτηκαν." });
  });
  app.get("/api/premium/admin/clients/:id/loyalty", premiumAdmin, (req, res) => {
    try { res.json(loyaltyOf(Number(req.params.id))); }
    catch (e) { res.status(500).json({ error: "Δεν φορτώθηκε η βαθμίδα." }); }
  });
  app.get("/api/premium/admin/loyalty-board", premiumAdmin, (req, res) => {
    const s = settings();
    const clients = db.prepare("SELECT id,name,phone FROM premium_clients WHERE deleted=0").all();
    const rows = clients.map(c => {
      const l = loyaltyOf(c.id, s);
      return { id: c.id, name: c.name, phone: c.phone, visits: l.visits, last_visit: l.last_visit, tier: l.tier, next: l.next, progress: l.progress };
    }).sort((a, b) => b.visits - a.visits || String(a.name).localeCompare(String(b.name), "el"));
    const counts = s.tiers.map((t, i) => ({ name: t.name, min: t.min, count: rows.filter(r => r.tier.index === i).length }));
    res.json({ rows, counts, settings: s });
  });
};
