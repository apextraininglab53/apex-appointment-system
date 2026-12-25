/* APEX Premium Admin: μηνύματα προς πελάτες. Χρησιμοποιεί τα $, api, esc, ask, toast της σελίδας. */
"use strict";
(function () {
  const TPL = [
    ["Χριστούγεννα", "Καλά Χριστούγεννα", "Σου ευχόμαστε καλά Χριστούγεννα, με υγεία και όμορφες στιγμές με τους δικούς σου ανθρώπους.\nΣε ευχαριστούμε που προπονείσαι μαζί μας.\nAPEX Training Lab"],
    ["Πρωτοχρονιά", "Καλή χρονιά", "Σου ευχόμαστε καλή χρονιά, με υγεία, δύναμη και νέους στόχους.\nΤα λέμε στην προπόνηση.\nAPEX Training Lab"],
    ["Πάσχα", "Καλό Πάσχα", "Σου ευχόμαστε καλό Πάσχα, με υγεία και ξεκούραση κοντά στους δικούς σου ανθρώπους.\nAPEX Training Lab"],
    ["Ονομαστική εορτή", "Χρόνια πολλά", "Χρόνια πολλά για τη γιορτή σου. Σου ευχόμαστε υγεία και ό,τι επιθυμείς.\nAPEX Training Lab"],
    ["Γενέθλια", "Χρόνια πολλά για τα γενέθλιά σου", "Χρόνια πολλά για τα γενέθλιά σου. Σου ευχόμαστε υγεία, δύναμη και να πετύχεις κάθε στόχο σου.\nAPEX Training Lab"],
    ["Κλειστά λόγω αργίας", "Κλειστά λόγω αργίας", "Το APEX θα είναι κλειστό [από πότε έως πότε] λόγω αργίας.\nΞανανοίγουμε [ημέρα και ημερομηνία].\nAPEX Training Lab"]
  ];
  const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/ς/g, "σ");
  const newNonce = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  const when = t => new Intl.DateTimeFormat("el-GR", { timeZone: "Europe/Athens", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(String(t).replace(" ", "T") + "Z"));
  const people = n => n === 1 ? "1 πελάτη" : `${n} πελάτες`;
  let mode = "all", picked = new Set(), info = { reach: {}, history: [], emailReady: false }, nonce = newNonce(), busy = false, poll = null, openId = 0;

  const all = () => Array.isArray(window.__allClients) ? window.__allClients : [];
  function chosen() {
    const today = localToday(), end = c => c.subscription && String(c.subscription.end_date || "");
    if (mode === "active") return all().filter(c => c.subscription && end(c) >= today);
    if (mode === "expired") return all().filter(c => c.subscription && end(c) < today);
    if (mode === "pick") return all().filter(c => picked.has(Number(c.id)));
    return all();
  }
  const LABEL = { all: "Όλοι οι πελάτες", active: "Ενεργά μέλη", expired: "Ληγμένα πακέτα", pick: "Επιλογή" };

  function summary() {
    const list = chosen(), r = c => info.reach[c.id] || {}, useMail = info.emailReady && $("msEmail").checked;
    const push = list.filter(c => r(c).push).length, mail = useMail ? list.filter(c => r(c).email).length : 0;
    const none = list.filter(c => !r(c).push && !(useMail && r(c).email)).length;
    $("msReach").innerHTML = list.length
      ? `<b>${list.length === 1 ? esc(list[0].name) : people(list.length)}</b><br>Ειδοποίηση στο κινητό: ${push} · Email: ${mail}${none ? `<br><span style="color:#ffd58a">Χωρίς ειδοποίηση ή email: ${none}. Μετά την αποστολή θα σου βγάλω WhatsApp, Viber και SMS για τον καθένα.</span>` : ""}`
      : "Δεν έχεις διαλέξει πελάτη.";
    $("msSend").textContent = list.length ? `Αποστολή σε ${people(list.length)}` : "Αποστολή";
    $("msSend").disabled = busy || !list.length;
    $("msCount").textContent = `${$("msBody").value.length} / 1500`;
  }
  function renderPick() {
    const q = norm($("msFind").value.trim());
    const rows = all().filter(c => !q || norm(c.name).includes(q) || String(c.phone || "").includes(q))
      .sort((a, b) => picked.has(Number(b.id)) - picked.has(Number(a.id)) || String(a.name).localeCompare(String(b.name), "el"));
    $("msList").innerHTML = rows.map(c => `<label class="ms-p"><input type="checkbox" value="${Number(c.id)}" ${picked.has(Number(c.id)) ? "checked" : ""}><span><b>${esc(c.name)}</b><small>${esc(c.phone)}</small></span></label>`).join("") || `<p class="muted" style="margin:12px">Δεν βρέθηκε πελάτης.</p>`;
  }
  function setMode(m) {
    mode = m;
    document.querySelectorAll("#msAud button").forEach(b => { const on = b.dataset.aud === m; b.classList.toggle("active", on); b.setAttribute("aria-pressed", on); });
    $("msPick").classList.toggle("hidden", m !== "pick");
    if (m === "pick") renderPick();
    summary();
  }
  function renderHistory() {
    $("msHistory").innerHTML = info.history.map(m => `
      <button type="button" class="item" data-msg="${m.id}">
        <span class="grow"><span class="name" style="display:block">${esc(m.title)}</span>
        <span class="meta" style="display:block">${when(m.created_at)} · ${m.total === 1 ? esc(m.first) : `${esc(m.audience)} (${m.total})`}</span></span>
        <span class="tag ${m.failed ? "warn" : "blue"}">${m.pending ? "Στέλνεται" : m.failed ? "Με αποτυχίες" : `Διαβάστηκε ${m.read}/${m.total}`}</span>
      </button>`).join("") || `<p class="muted">Δεν έχεις στείλει ακόμα μήνυμα.</p>`;
  }
  async function load() {
    try {
      if (!all().length) window.__allClients = await api("/api/premium/admin/clients");
      info = await api("/api/premium/admin/messages");
      vbRender();
      $("msEmail").disabled = !info.emailReady;
      if (!info.emailReady) $("msEmail").checked = false; else if (!$("msEmail").dataset.touched) $("msEmail").checked = true;
      $("msEmailNote").textContent = info.emailReady ? "Στείλε και με email" : "Email: ρύθμισε πρώτα το Brevo στις Κρατήσεις, στα Εργαλεία";
      if (mode === "pick") renderPick();
      renderHistory(); summary();
    } catch (e) { showError(e.message); }
  }

  /* Το Viber δεν βάζει πάντα έτοιμο κείμενο σε προσωπική συνομιλία, γι' αυτό το αντιγράφουμε. */
  function copyText(t) {
    const done = ok => ok ? toast("Το κείμενο αντιγράφηκε. Αν δεν φαίνεται στο Viber, κάνε επικόλληση.") : toast("Δεν έγινε αντιγραφή. Αντέγραψε το κείμενο από πάνω.", "err");
    const el = document.createElement("textarea");
    el.value = t; el.readOnly = true; el.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
    document.body.appendChild(el); el.select(); el.setSelectionRange(0, t.length);
    let ok = false; try { ok = document.execCommand("copy"); } catch (e) {}
    el.remove();
    if (ok || !navigator.clipboard) return done(ok);
    navigator.clipboard.writeText(t).then(() => done(true), () => done(false));
  }

  /* ---------- αποτέλεσμα αποστολής ---------- */
  function state(r) {
    const t = [];
    if (r.read_at) t.push(["ok", "Το διάβασε"]);
    if (["sent", "shared"].includes(r.push_state)) t.push(["blue", "Ειδοποίηση"]);
    if (["sent", "shared"].includes(r.email_state)) t.push(["blue", "Email"]);
    if (r.email_state === "failed") t.push(["err", "Απέτυχε το email"]);
    if (r.push_state === "failed") t.push(["err", "Απέτυχε η ειδοποίηση"]);
    if (r.manual_at) t.push(["ok", "Άνοιξες συνομιλία"]);
    if (!t.length) t.push(["warn", /pending|sending/.test(r.push_state + r.email_state) ? "Στέλνεται" : r.app ? "Μόνο στην εφαρμογή" : "Δεν το έχει λάβει"]);
    return t.map(x => `<span class="tag ${x[0]}">${x[1]}</span>`).join("");
  }
  async function show(id, scroll) {
    clearTimeout(poll); openId = id;
    let m; try { m = await api("/api/premium/admin/messages/" + id); } catch (e) { return showError(e.message); }
    if (openId !== id) return;
    const rank = r => r.read_at || r.manual_at ? 2 : r.notified ? 1 : 0;
    const rows = [...m.rows].sort((a, b) => rank(a) - rank(b));
    const text = `${m.title}\n\n${m.body}`;
    const fwd = text.length <= 200 ? text : m.body.length <= 200 ? m.body : "";
    const digits = p => { const x = String(p || "").replace(/\D/g, ""); return x.length === 10 ? "30" + x : x.replace(/^00/, ""); };
    const box = $("msResult");
    box.classList.remove("hidden");
    box.innerHTML = `
      <div class="card-head" style="margin-bottom:8px"><h3>${esc(m.title)}</h3><button type="button" class="sm" id="msClose">Κλείσιμο</button></div>
      <p class="muted" style="margin:0 0 10px;font-size:13.5px">${when(m.created_at)} · ${people(m.total)}</p>
      <div class="notice" style="white-space:pre-wrap">${esc(m.body)}</div>
      <p style="margin:12px 0;font-size:14px" aria-live="polite">${m.pending ? `Στέλνεται, απομένουν ${m.pending}.` : `Ειδοποίηση: ${m.push} · Email: ${m.email} · Διαβάστηκε: ${m.read}${m.failed ? ` · Απέτυχαν: ${m.failed}` : ""}`}</p>
      <p class="muted" style="margin:0 0 6px;font-size:13.5px">Για όσους δεν έχουν ειδοποίηση ή email, πάτα WhatsApp, Viber ή SMS. Σε WhatsApp και SMS το κείμενο είναι έτοιμο. Στο Viber, αν το πεδίο είναι άδειο, κάνε επικόλληση: το κείμενο έχει ήδη αντιγραφεί.</p>
      <div style="margin:10px 0 12px">${info.viberGroup ? `<a class="btn primary block" id="msVbGroup" style="margin-bottom:8px" target="_blank" rel="noopener" href="${esc(info.viberGroup)}">Στην ομάδα Viber</a>` : ""}${fwd ? `<a class="btn block" id="msVbMany" href="viber://forward?text=${encodeURIComponent(fwd)}">Viber με επιλογή επαφών</a><p class="muted" style="margin:6px 0 0;font-size:13px">Ανοίγει το Viber με έτοιμο το κείμενο και διαλέγεις εσύ τις επαφές.</p>` : `<p class="muted" style="margin:0;font-size:13px">Το «Viber με επιλογή επαφών» δέχεται έως 200 χαρακτήρες και αυτό το μήνυμα είναι μεγαλύτερο. Στείλε το από τα κουμπιά του κάθε πελάτη.</p>`}</div>
      <div class="ms-rows">${rows.map(r => `<div class="ms-r"><div><b>${esc(r.name)}</b><div>${state(r)}</div></div>
        <div class="ms-b"><a class="btn sm" data-man="${r.client_id}" target="_blank" rel="noopener" href="https://wa.me/${digits(r.phone)}?text=${encodeURIComponent(text)}">WhatsApp</a>
        <a class="btn sm" data-man="${r.client_id}" data-viber href="viber://chat?number=%2B${digits(r.phone)}&amp;draft=${encodeURIComponent(text)}">Viber</a>
        <a class="btn sm" data-man="${r.client_id}" href="sms:+${digits(r.phone)}?&body=${encodeURIComponent(text)}">SMS</a></div></div>`).join("")}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">
        ${m.failed && !m.pending ? `<button type="button" id="msRetry">Ξανά όσα απέτυχαν</button>` : ""}
        <button type="button" class="danger" id="msDel">Αφαίρεση από την εφαρμογή</button></div>`;
    $("msClose").onclick = () => { openId = 0; clearTimeout(poll); box.classList.add("hidden"); load(); };
    if ($("msRetry")) $("msRetry").onclick = async () => { try { await api(`/api/premium/admin/messages/${id}/retry`, { method: "POST" }); show(id); } catch (e) { showError(e.message); } };
    $("msDel").onclick = async () => {
      if (!(await ask("Το μήνυμα θα φύγει από την εφαρμογή των πελατών. Όσα email, ειδοποιήσεις, WhatsApp, Viber ή SMS έφυγαν ήδη δεν ανακαλούνται.", "Αφαίρεση μηνύματος", "Αφαίρεση"))) return;
      try { const r = await api("/api/premium/admin/messages/" + id, { method: "DELETE" }); openId = 0; box.classList.add("hidden"); toast(r.message); load(); } catch (e) { showError(e.message); }
    };
    box.querySelectorAll("[data-man]").forEach(a => a.addEventListener("click", () => {
      api(`/api/premium/admin/messages/${id}/manual`, { method: "POST", body: JSON.stringify({ client_id: Number(a.dataset.man) }) })
        .then(() => { const t = a.closest(".ms-r").querySelector("div>div"); if (!/Άνοιξες συνομιλία/.test(t.textContent)) t.insertAdjacentHTML("beforeend", `<span class="tag ok">Άνοιξες συνομιλία</span>`); }).catch(() => {});
    }));
    box.querySelectorAll("[data-viber],#msVbGroup").forEach(a => a.addEventListener("click", () => copyText(text)));
    if (scroll) box.scrollIntoView({ behavior: "smooth", block: "start" });
    if (m.pending) poll = setTimeout(() => show(id), 2500);
    else { const h = info.history.find(x => x.id === id); if (h) { Object.assign(h, { pending: 0, failed: m.failed, read: m.read }); renderHistory(); } }
  }

  async function send() {
    if (busy) return;
    const list = chosen(), title = $("msTitle").value.trim(), body = $("msBody").value.trim();
    if (!title) { $("msTitle").focus(); return toast("Βάλε τίτλο.", "err"); }
    if (!body) { $("msBody").focus(); return toast("Γράψε το μήνυμα.", "err"); }
    const gap = /\[[^\]]+\]/.exec(title + " " + body);
    if (gap) { $("msBody").focus(); return toast(`Συμπλήρωσε πρώτα το ${gap[0]}.`, "err"); }
    if (!(await ask(`«${title}» προς ${list.length === 1 ? list[0].name : people(list.length)}. Μετά την αποστολή δεν αλλάζει.`, "Αποστολή μηνύματος", "Αποστολή"))) return;
    busy = true; summary();
    try {
      const r = await api("/api/premium/admin/messages", { method: "POST", body: JSON.stringify({ nonce, title, body, audience: LABEL[mode], email: $("msEmail").checked, client_ids: list.map(c => Number(c.id)) }) });
      nonce = newNonce(); $("msTitle").value = ""; $("msBody").value = "";
      toast("Το μήνυμα στάλθηκε στην εφαρμογή.");
      await load(); await show(r.id, true);
    } catch (e) { showError(e.message); }
    finally { busy = false; summary(); }
  }

  /* από την καρτέλα πελάτη */
  window.apexMessageTo = async id => {
    closeModal(); showTab("pMessages"); picked = new Set([Number(id)]); $("msFind").value = "";
    setMode("pick"); await load();
    $("messagesBtn").scrollIntoView({ block: "nearest", inline: "center" });
    $("msTitle").focus();
  };

  $("msTpl").innerHTML = TPL.map((t, i) => `<button type="button" class="sm" data-tpl="${i}">${t[0]}</button>`).join("");
  $("msTpl").addEventListener("click", async e => {
    const b = e.target.closest("[data-tpl]"); if (!b) return;
    const t = TPL[b.dataset.tpl], cur = $("msBody").value.trim();
    if (cur && !TPL.some(x => x[2] === cur) && !(await ask("Θα αντικατασταθεί το κείμενο που έχεις γράψει.", "Έτοιμο κείμενο", "Αντικατάσταση"))) return;
    $("msTitle").value = t[1]; $("msBody").value = t[2]; summary();
  });
  /* ---------- ομάδα Viber ---------- */
  function vbRender() {
    const u = info.viberGroup || "";
    if (document.activeElement !== $("vbUrl")) $("vbUrl").value = u;
    $("vbInvite").disabled = !u;
    $("vbOpen").classList.toggle("hidden", !u);
    if (u) $("vbOpen").href = u; else $("vbOpen").removeAttribute("href");
  }
  $("vbSave").addEventListener("click", async () => {
    try { const r = await api("/api/premium/admin/viber-group", { method: "POST", body: JSON.stringify({ url: $("vbUrl").value.trim() }) }); info.viberGroup = r.url; $("vbUrl").blur(); vbRender(); toast(r.url ? "Ο σύνδεσμος αποθηκεύτηκε." : "Ο σύνδεσμος αφαιρέθηκε."); }
    catch (e) { showError(e.message); }
  });
  $("vbInvite").addEventListener("click", async () => {
    if ($("msBody").value.trim() && !(await ask("Θα αντικατασταθεί το κείμενο που έχεις γράψει.", "Πρόσκληση στο Viber", "Αντικατάσταση"))) return;
    $("msTitle").value = "Το APEX στο Viber";
    $("msBody").value = `Μπες στο APEX στο Viber για να βλέπεις τις ανακοινώσεις μας:\n${info.viberGroup}`;
    summary(); $("pMessages").scrollIntoView({ behavior: "smooth", block: "start" });
    toast("Το κείμενο είναι έτοιμο. Διάλεξε παραλήπτες και πάτα Αποστολή.");
  });
  $("vbVcf").addEventListener("click", () => {
    const seen = new Set(), v = s => String(s || "").replace(/[\\;,]/g, "\\$&").replace(/\s+/g, " ").trim();
    const cards = chosen().map(c => { const x = String(c.phone || "").replace(/\D/g, "").replace(/^00/, ""), n = x.length === 10 ? "30" + x : x; if (n.length < 10 || seen.has(n)) return ""; seen.add(n); return `BEGIN:VCARD\r\nVERSION:3.0\r\nN:;${v(c.name)} APEX;;;\r\nFN:${v(c.name)} APEX\r\nTEL;TYPE=CELL:+${n}\r\nEND:VCARD\r\n`; }).filter(Boolean);
    if (!cards.length) return toast("Διάλεξε πρώτα πελάτες.", "err");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([cards.join("")], { type: "text/vcard;charset=utf-8" })); a.download = "apex-pelates.vcf";
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`Κατέβηκαν ${cards.length} επαφές. Άνοιξε το αρχείο για να τις αποθηκεύσεις.`);
  });
  $("msAud").addEventListener("click", e => { const b = e.target.closest("[data-aud]"); if (b) setMode(b.dataset.aud); });
  $("msFind").addEventListener("input", renderPick);
  $("msList").addEventListener("change", e => { const v = Number(e.target.value); e.target.checked ? picked.add(v) : picked.delete(v); summary(); });
  $("msBody").addEventListener("input", summary);
  $("msEmail").addEventListener("change", () => { $("msEmail").dataset.touched = "1"; summary(); });
  $("msSend").addEventListener("click", send);
  $("msHistory").addEventListener("click", e => { const b = e.target.closest("[data-msg]"); if (b) show(Number(b.dataset.msg), true); });
  $("messagesBtn").addEventListener("click", load);
})();
