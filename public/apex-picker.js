/* APEX — μεγάλο παράθυρο «Πελάτες»: αναζήτηση, επιλογή, νέος πελάτης.
   apexPicker.open({title, subtitle, allowNew, onPick(c), onNew({name,phone}), mode:"pick"|"browse", onOpenProfile(c)})
   apexPicker.fab({onPick}) → σταθερό κουμπί «Πελάτες» κάτω δεξιά. */
(function () {
  const CSS = `
.apk-fab{position:fixed;right:max(16px,env(safe-area-inset-right));bottom:calc(18px + env(safe-area-inset-bottom,0px));z-index:900;display:inline-flex;align-items:center;gap:10px;height:56px;padding:0 22px 0 18px;border:0;border-radius:999px;background:linear-gradient(180deg,#4d86f5,#2f6fe8);color:#fff;font:800 16px/1 "Manrope",system-ui,sans-serif;letter-spacing:.02em;box-shadow:0 14px 34px -10px rgba(47,111,232,.75),0 0 0 1px rgba(255,255,255,.08) inset;cursor:pointer;transition:transform .2s cubic-bezier(.2,.8,.2,1),box-shadow .2s}
.apk-fab:hover{transform:translateY(-2px)}.apk-fab:active{transform:scale(.96)}
.apk-fab svg{width:20px;height:20px}
.apk-fab.hidden{display:none}
.apk-ov{position:fixed;inset:0;z-index:1000;background:rgba(1,6,14,.72);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);display:flex;align-items:flex-end;justify-content:center;opacity:0;transition:opacity .22s}
.apk-ov.show{opacity:1}
.apk{width:min(640px,100%);height:min(94dvh,860px);background:#0a1a2e;border:1px solid #21426a;border-bottom:0;border-radius:26px 26px 0 0;display:flex;flex-direction:column;overflow:hidden;transform:translateY(40px);transition:transform .28s cubic-bezier(.2,.8,.2,1);font-family:"Manrope",system-ui,sans-serif;color:#f3f6fa;box-shadow:0 -30px 80px -20px rgba(0,0,0,.6)}
.apk-ov.show .apk{transform:none}
@media(min-width:760px){.apk-ov{align-items:center}.apk{border-radius:26px;border-bottom:1px solid #21426a;height:min(86vh,820px)}}
.apk-grab{width:44px;height:5px;border-radius:9px;background:#21426a;margin:10px auto 0}
.apk-hd{padding:14px 20px 0;display:flex;align-items:flex-start;gap:12px}
.apk-hd .t{flex:1;min-width:0}
.apk-hd h2{margin:0;font:800 28px/1 "Fira Sans Extra Condensed",system-ui,sans-serif;text-transform:uppercase;letter-spacing:.02em}
.apk-hd p{margin:6px 0 0;color:#c9d3df;font-size:14.5px}
.apk-x{flex:0 0 44px;height:44px;border-radius:14px;border:1px solid #21426a;background:#071324;color:#f3f6fa;font-size:22px;cursor:pointer;display:grid;place-items:center}
.apk-sr{margin:16px 20px 0;position:relative}
.apk-sr svg{position:absolute;left:18px;top:50%;transform:translateY(-50%);width:22px;height:22px;color:#8b9bb0;pointer-events:none}
.apk-sr input{width:100%;height:60px;border-radius:18px;border:1.5px solid #21426a;background:#030b16;color:#fff;font:600 18px "Manrope",system-ui,sans-serif;padding:0 18px 0 52px;outline:none;transition:border-color .2s,box-shadow .2s}
.apk-sr input:focus{border-color:#4d86f5;box-shadow:0 0 0 4px rgba(47,111,232,.22)}
.apk-sr input::placeholder{color:#6f8299}
.apk-ch{display:flex;gap:7px;padding:12px 20px 0;overflow-x:auto;scrollbar-width:none}
.apk-ch::-webkit-scrollbar{display:none}
.apk-ch button{flex:0 0 auto;height:38px;padding:0 13px;border-radius:999px;border:1px solid #21426a;background:#071324;color:#c9d3df;font:700 14px "Manrope",system-ui,sans-serif;cursor:pointer}
.apk-ch button.on{background:#2f6fe8;border-color:#4d86f5;color:#fff}
.apk-ch button b{opacity:.7;font-weight:800;margin-left:4px}
.apk-ls{flex:1;overflow-y:auto;padding:12px 14px 16px;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
.apk-sec{font:800 12px "Manrope",system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#8b9bb0;padding:12px 8px 6px}
.apk-it{display:flex;align-items:center;gap:14px;width:100%;text-align:left;padding:12px 14px;margin:0 0 8px;border-radius:18px;border:1px solid #16304f;background:#071324;color:inherit;font:inherit;cursor:pointer;min-height:76px;transition:border-color .15s,background .15s,transform .15s}
.apk-it:hover,.apk-it:focus-visible,.apk-it.kb{border-color:#4d86f5;background:#0e2038;outline:none}
.apk-it:active{transform:scale(.985)}
.apk-av{flex:0 0 50px;height:50px;border-radius:16px;display:grid;place-items:center;font:800 18px "Fira Sans Extra Condensed",system-ui,sans-serif;letter-spacing:.04em;color:#fff}
.apk-tx{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.apk-tx b{font-size:17px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.apk-tx span{font-size:14px;color:#c9d3df;font-variant-numeric:tabular-nums}
.apk-tx small{font-size:12.5px;color:#8b9bb0}
.apk-tg{display:flex;flex-direction:column;align-items:flex-end;gap:5px}
.apk-tag{display:inline-flex;align-items:center;height:24px;padding:0 10px;border-radius:999px;font-size:11.5px;font-weight:800;white-space:nowrap;border:1px solid}
.apk-tag.pk{background:#0c2a1f;border-color:#1d5a41;color:#bff3d9}
.apk-tag.bl{background:#2c1016;border-color:#5a2230;color:#ffb3ba}
.apk-mark{background:rgba(77,134,245,.28);color:#fff;border-radius:4px;padding:0 1px}
.apk-empty{text-align:center;color:#8b9bb0;padding:36px 16px;font-size:15px}
.apk-ft{padding:12px 16px calc(14px + env(safe-area-inset-bottom,0px));border-top:1px solid #16304f;background:#071324}
.apk-new{width:100%;height:60px;border-radius:18px;border:1.5px dashed #4d86f5;background:rgba(47,111,232,.1);color:#dbe6ff;font:800 16.5px "Manrope",system-ui,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px}
.apk-new:hover{background:rgba(47,111,232,.2)}
.apk-pf{padding:6px 20px 20px;flex:1;overflow-y:auto}
.apk-pfc{display:flex;align-items:center;gap:16px;padding:18px;border-radius:22px;background:linear-gradient(160deg,#0f2a55,#0a1a2e);border:1px solid #24508f}
.apk-pfc .apk-av{flex-basis:64px;height:64px;font-size:24px;border-radius:20px}
.apk-pfc b{font-size:21px}
.apk-acts{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}
.apk-acts a,.apk-acts button{height:58px;border-radius:16px;border:1px solid #21426a;background:#071324;color:#f3f6fa;font:800 15px "Manrope",system-ui,sans-serif;display:flex;align-items:center;justify-content:center;gap:8px;text-decoration:none;cursor:pointer}
.apk-acts .pri{grid-column:1/-1;background:linear-gradient(180deg,#4d86f5,#2f6fe8)!important;border-color:#4d86f5!important;color:#fff!important;font-size:16px!important}
.apk-acts .wa{color:#bff3d9;border-color:#1d5a41;background:#0c2a1f}
.apk-back{margin:14px 0 0;height:44px;padding:0 16px;border-radius:14px;border:1px solid #21426a;background:transparent;color:#c9d3df;font:700 14px "Manrope",system-ui,sans-serif;cursor:pointer}
`;
  const ICON_S = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
  const ICON_U = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0"/><path d="M17 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3"/></svg>';
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const digits = s => String(s || "").replace(/\D/g, "");
  const fold = t => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ς/g, "σ");
  const initials = n => String(n || "?").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().split(/\s+/).slice(0, 2).map(w => w[0] || "").join("").toUpperCase() || "?";
  const COLORS = [["#2f6fe8", "#1c4fc0"], ["#7c4dff", "#5a2fd6"], ["#0fa38a", "#0a7a68"], ["#e8743b", "#c4561f"], ["#d6408f", "#a92b6c"], ["#3a9be0", "#1f74b4"], ["#c99a1f", "#9c7410"]];
  const color = n => { let h = 0; for (const ch of String(n || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0; const c = COLORS[h % COLORS.length]; return `background:linear-gradient(150deg,${c[0]},${c[1]})`; };
  const svc = s => s === "Personal Training" ? "Personal" : (s || "");
  const sd = iso => { if (!iso) return ""; const [, m, d] = iso.split("-"); return `${d}/${m}`; };
  const fmtPhone = p => { const d = digits(p).slice(-10); return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : String(p || ""); };
  function mark(text, q) {
    const t = String(text || ""); if (!q) return esc(t);
    const f = fold(t), i = f.indexOf(fold(q)); if (i < 0) return esc(t);
    return esc(t.slice(0, i)) + '<span class="apk-mark">' + esc(t.slice(i, i + q.length)) + "</span>" + esc(t.slice(i + q.length));
  }
  function markPhone(p, dq) {
    const f = fmtPhone(p); if (!dq || dq.length < 3) return esc(f);
    // highlight στα ψηφία
    let out = "", di = 0; const d = digits(f), at = d.indexOf(dq);
    if (at < 0) return esc(f);
    for (const ch of f) { if (/\d/.test(ch)) { const on = di >= at && di < at + dq.length; out += on ? '<span class="apk-mark">' + ch + "</span>" : ch; di++; } else out += esc(ch); }
    return out.replace(/<\/span>(\s?)<span class="apk-mark">/g, "$1");
  }

  let styled = false, cache = null, cacheAt = 0;
  function style() { if (styled) return; styled = true; const s = document.createElement("style"); s.textContent = CSS; document.head.appendChild(s); }
  async function load(force) {
    if (!force && cache && Date.now() - cacheAt < 60000) return cache;
    const r = await fetch("/api/admin/contacts", { credentials: "same-origin", cache: "no-store" });
    if (r.status === 401) { const e = new Error("auth"); e.auth = true; throw e; }
    const d = await r.json().catch(() => []);
    if (!r.ok) throw new Error(d.error || "Σφάλμα");
    cache = Array.isArray(d) ? d : []; cacheAt = Date.now(); return cache;
  }

  function open(opts = {}) {
    style();
    const o = Object.assign({ title: "Πελάτες", subtitle: "", allowNew: true, mode: "pick" }, opts);
    const ov = document.createElement("div"); ov.className = "apk-ov";
    ov.innerHTML = `<div class="apk" role="dialog" aria-modal="true" aria-label="${esc(o.title)}">
      <div class="apk-grab"></div>
      <div class="apk-hd"><div class="t"><h2>${esc(o.title)}</h2>${o.subtitle ? `<p>${esc(o.subtitle)}</p>` : ""}</div><button type="button" class="apk-x" aria-label="Κλείσιμο">×</button></div>
      <div class="apk-body" style="display:flex;flex-direction:column;flex:1;min-height:0">
        <div class="apk-sr">${ICON_S}<input type="search" enterkeyhint="search" autocomplete="off" placeholder="Όνομα ή κινητό"></div>
        <div class="apk-ch"></div>
        <div class="apk-ls"><div class="apk-empty">Φόρτωση πελατών...</div></div>
        ${o.allowNew ? `<div class="apk-ft"><button type="button" class="apk-new">+ Νέος πελάτης</button></div>` : ""}
      </div></div>`;
    document.body.appendChild(ov);
    const prevOverflow = document.body.style.overflow; document.body.style.overflow = "hidden";
    requestAnimationFrame(() => ov.classList.add("show"));
    const $ = s => ov.querySelector(s);
    const input = $(".apk-sr input"), ls = $(".apk-ls"), ch = $(".apk-ch");
    let filter = "all", kb = -1, list = [];
    function close() { ov.classList.remove("show"); document.body.style.overflow = prevOverflow; document.removeEventListener("keydown", onKey); setTimeout(() => ov.remove(), 230); }
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); close(); return; }
      const items = [...ls.querySelectorAll(".apk-it")]; if (!items.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); kb = Math.max(0, Math.min(items.length - 1, kb + (e.key === "ArrowDown" ? 1 : -1))); items.forEach((x, i) => x.classList.toggle("kb", i === kb)); items[kb].scrollIntoView({ block: "nearest" }); }
      if (e.key === "Enter" && document.activeElement === input) { e.preventDefault(); (items[kb >= 0 ? kb : 0]).click(); }
    }
    document.addEventListener("keydown", onKey);
    $(".apk-x").onclick = close;
    ov.addEventListener("click", e => { if (e.target === ov) close(); });
    function chips() {
      const n = { all: list.length, pk: list.filter(c => c.member).length, no: list.filter(c => !c.member).length };
      ch.innerHTML = [["all", "Όλοι"], ["pk", "Με πακέτο"], ["no", "Χωρίς πακέτο"]].map(([k, l]) => `<button type="button" data-f="${k}" class="${filter === k ? "on" : ""}">${l}<b>${n[k]}</b></button>`).join("");
    }
    function row(c, q, dq) {
      const meta = [c.last ? `Τελευταία ${sd(c.last)}${c.service ? " · " + svc(c.service) : ""}` : "", c.visits ? (c.visits === 1 ? "1 κράτηση" : `${c.visits} κρατήσεις`) : ""].filter(Boolean).join(" · ");
      return `<button type="button" class="apk-it" data-k="${esc(c.key)}"><span class="apk-av" style="${color(c.name)}">${esc(initials(c.name))}</span>
        <span class="apk-tx"><b>${mark(c.name || "Χωρίς όνομα", q && !dq ? q : "")}</b><span>${markPhone(c.phone, dq)}</span>${meta ? `<small>${esc(meta)}</small>` : ""}</span>
        <span class="apk-tg">${c.member ? `<span class="apk-tag pk">${esc(svc(c.pkg) || "Πακέτο")}</span>` : ""}${c.blocked ? '<span class="apk-tag bl">Μαύρη λίστα</span>' : ""}</span></button>`;
    }
    function render() {
      const q = input.value.trim(), dq = /^[\d\s+()-]+$/.test(q) ? digits(q) : "", fq = fold(q);
      let rows = list.filter(c => filter === "all" || (filter === "pk" ? c.member : !c.member));
      if (q) rows = rows.filter(c => dq ? (dq.length >= 2 && digits(c.phone).includes(dq)) : fold(c.name).includes(fq) || fold(c.email).includes(fq));
      kb = -1;
      if (!rows.length) { ls.innerHTML = `<div class="apk-empty">${q ? `Κανένας πελάτης για «${esc(q)}».${o.allowNew ? "<br>Πάτα «Νέος πελάτης» για να τον προσθέσεις." : ""}` : "Δεν υπάρχουν ακόμα πελάτες."}</div>`; }
      else if (!q && filter === "all") {
        const pk = rows.filter(c => c.member), rest = rows.filter(c => !c.member);
        ls.innerHTML = (pk.length ? `<div class="apk-sec">Με ενεργό πακέτο · ${pk.length}</div>` + pk.map(c => row(c)).join("") : "") +
          (rest.length ? `<div class="apk-sec">Υπόλοιποι πελάτες · ${rest.length}</div>` + rest.slice(0, 150).map(c => row(c)).join("") : "");
      } else ls.innerHTML = rows.slice(0, 150).map(c => row(c, q, dq)).join("");
      const nb = $(".apk-new"); if (nb) nb.textContent = q ? `+ Νέος πελάτης «${q}»` : "+ Νέος πελάτης";
    }
    function profile(c) {
      const body = $(".apk-body"), wa = digits(c.phone).slice(-10);
      body.innerHTML = `<div class="apk-pf">
        <div class="apk-pfc"><span class="apk-av" style="${color(c.name)}">${esc(initials(c.name))}</span><div class="apk-tx"><b>${esc(c.name)}</b><span>${esc(fmtPhone(c.phone))}</span>${c.email ? `<small>${esc(c.email)}</small>` : ""}</div></div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:12px">${c.member ? `<span class="apk-tag pk">Πακέτο ${esc(svc(c.pkg))}</span>` : `<span class="apk-tag" style="border-color:#21426a;color:#c9d3df">Χωρίς ενεργό πακέτο</span>`}${c.blocked ? '<span class="apk-tag bl">Μαύρη λίστα</span>' : ""}${c.visits ? `<span class="apk-tag" style="border-color:#21426a;color:#c9d3df">${c.visits === 1 ? "1 κράτηση" : c.visits + " κρατήσεις"}</span>` : ""}${c.last ? `<span class="apk-tag" style="border-color:#21426a;color:#c9d3df">Τελευταία ${sd(c.last)}</span>` : ""}</div>
        <div class="apk-acts">
          ${c.id ? `<button type="button" class="pri" data-a="card">Καρτέλα πελάτη</button>` : ""}
          <a href="tel:${esc(wa)}">Κλήση</a>
          <a class="wa" href="https://wa.me/30${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>
        </div>
        <button type="button" class="apk-back">← Πίσω στη λίστα</button></div>`;
      body.querySelector(".apk-back").onclick = () => { close(); open(opts); };
      const cb = body.querySelector('[data-a="card"]'); if (cb) cb.onclick = () => { close(); (o.onOpenProfile || (x => location.href = "/admin-premium.html#client=" + x.id))(c); };
    }
    ls.addEventListener("click", e => {
      const it = e.target.closest(".apk-it"); if (!it) return;
      const c = list.find(x => x.key === it.dataset.k); if (!c) return;
      if (o.mode === "browse") return profile(c);
      close(); o.onPick && o.onPick(c);
    });
    ch.addEventListener("click", e => { const b = e.target.closest("[data-f]"); if (!b) return; filter = b.dataset.f; chips(); render(); });
    input.addEventListener("input", render);
    const nb = $(".apk-new");
    if (nb) nb.onclick = () => { const q = input.value.trim(), isP = !!q && /^[\d\s+()-]+$/.test(q); close(); o.onNew && o.onNew({ name: isP ? "" : q, phone: isP ? q : "" }); };
    setTimeout(() => input.focus({ preventScroll: true }), 120);
    load(o.fresh).then(d => { list = d; chips(); render(); }).catch(e => { if (e.auth) { close(); o.onAuth && o.onAuth(); return; } ls.innerHTML = `<div class="apk-empty">${esc(e.message)}</div>`; });
    return { close };
  }

  function fab(opts = {}) {
    style();
    const b = document.createElement("button"); b.type = "button"; b.className = "apk-fab hidden"; b.innerHTML = ICON_U + "<span>Πελάτες</span>"; b.setAttribute("aria-label", "Πελάτες");
    b.onclick = () => open(Object.assign({ title: "Πελάτες", subtitle: "Βρες πελάτη, δες τα στοιχεία του ή άνοιξε την καρτέλα του.", mode: "browse", allowNew: false }, opts));
    document.body.appendChild(b);
    return { show: on => b.classList.toggle("hidden", !on), el: b };
  }
  window.apexPicker = { open, fab, invalidate: () => { cacheAt = 0; }, load };
})();
