/* APEX: ιστορικό ραντεβού ανά πακέτο (κοινό για εφαρμογή μέλους και admin) */
(function () {
  const css = `
.apk{display:flex;flex-direction:column;gap:12px}
.apk-pkg{border:1px solid #16304f;border-radius:16px;background:rgba(3,11,22,.35);overflow:hidden}
.apk-pkg>summary{list-style:none;cursor:pointer;padding:14px 16px;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}
.apk-pkg>summary::-webkit-details-marker{display:none}
.apk-pkg>summary:after{content:"";margin-left:auto;width:9px;height:9px;border-right:2px solid #7f93ad;border-bottom:2px solid #7f93ad;transform:rotate(45deg);transition:transform .2s}
.apk-pkg[open]>summary:after{transform:rotate(-135deg)}
.apk-h{flex:1 1 100%;display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-weight:800;font-size:15.5px;color:#fff;margin-right:20px}
.apk-cur{font-size:11px;font-weight:800;letter-spacing:.06em;background:#2f6fe8;color:#fff;border-radius:999px;padding:3px 9px}
.apk-old{font-size:11px;font-weight:800;letter-spacing:.06em;background:#16304f;color:#9fb0c6;border-radius:999px;padding:3px 9px}
.apk-sub{font-size:13.5px;color:#9fb0c6}
.apk-sum{display:flex;flex-wrap:wrap;gap:6px;flex:1 1 100%;align-items:center}
.apk-chip{font-size:12px;font-weight:700;border-radius:999px;padding:4px 9px;background:#0f2440;color:#c9d5e6}
.apk-chip.ok{background:#0c2a1f;color:#bff3d9}.apk-chip.up{background:#10264a;color:#a9c6ff}.apk-chip.no{background:#2d2510;color:#ffd27a}
.apk-list{border-top:1px solid #16304f;padding:4px 16px 8px}
.apk-row{display:flex;justify-content:space-between;gap:12px;padding:12px 0;align-items:flex-start}
.apk-row+.apk-row{border-top:1px solid rgba(22,48,79,.7)}
.apk-row>div:first-child{flex:1;min-width:0}
.apk-row b{display:block;font-size:14.5px;color:#fff}
.apk-m{font-size:12.5px;color:#8ea2bb;margin-top:3px;line-height:1.45}
.apk-b{white-space:nowrap;font-size:12px;font-weight:800;border-radius:999px;padding:5px 10px;flex:none}
.apk-b.late{background:#3a1520;color:#ffc2cc}.apk-chip.late{background:#3a1520;color:#ffc2cc}
.apk-ns{font:inherit;font-size:11.5px;font-weight:800;border-radius:999px;padding:5px 10px;margin-top:6px;cursor:pointer;border:1px solid #6b2433;background:transparent;color:#ffc2cc;white-space:nowrap}
.apk-ns.on{border-color:#16304f;color:#9fb0c6}
.apk-r{display:flex;flex-direction:column;align-items:flex-end;flex:0 1 auto;max-width:46%}
.apk-r .apk-b{white-space:normal;text-align:right;line-height:1.25}
.apk-b.ok{background:#0c2a1f;color:#bff3d9}.apk-b.cx{background:#1b2433;color:#9fb0c6}.apk-b.up{background:#10264a;color:#a9c6ff}.apk-b.no{background:#2d2510;color:#ffd27a}
.apk-empty{padding:12px 0;color:#8ea2bb;font-size:14px}
.apk-note{font-size:12.5px;color:#8ea2bb;margin:0}
.apk-pay{font-size:12px;font-weight:800;border-radius:999px;padding:4px 10px}
.apk-pay.paid{background:#0c2a1f;color:#bff3d9;border:1px solid #1d5a3f}.apk-pay.unpaid{background:#3a1520;color:#ffc2cc;border:1px solid #6b2433}
.apk-paybtn{font:inherit;font-size:12px;font-weight:800;border-radius:999px;padding:5px 11px;cursor:pointer;border:1px solid #2f6fe8;background:#0f2440;color:#dbe7ff}`;
  let injected = false;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const DAYS = ["Κυρ", "Δευ", "Τρί", "Τετ", "Πέμ", "Παρ", "Σάβ"];
  function dmy(d) { const [y, m, dd] = String(d).split("-").map(Number); return `${String(dd).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`; }
  function dayLabel(d) { const [y, m, dd] = String(d).split("-").map(Number); const w = DAYS[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()]; return `${w} ${dmy(d)}`; }
  function stamp(sql) {
    if (!sql) return "";
    const ms = Date.parse(String(sql).replace(" ", "T") + (String(sql).includes("Z") ? "" : "Z"));
    if (!Number.isFinite(ms)) return "";
    return new Intl.DateTimeFormat("el-GR", { timeZone: "Europe/Athens", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
  }
  const who = { site: "από το site", app: "από την εφαρμογή", admin: "από το APEX", client: "από τον πελάτη" };
  function row(r, opts = {}) {
    const manual = r.source === "MANUAL_ATTENDANCE";
    let badge, cls;
    if (r.status === "NO_SHOW") { badge = r.counted ? "Δεν ήρθε · χρεώθηκε" : "Δεν ήρθε"; cls = "late"; }
    else if (r.status === "LATE_CANCEL" && r.over_limit_cancel) { badge = r.counted ? "Ακύρωση πάνω από όριο · χρεώθηκε" : "Ακύρωση πάνω από όριο"; cls = "late"; }
    else if (r.status === "LATE_CANCEL") { badge = r.counted ? "Αργή ακύρωση · χρεώθηκε" : "Αργή ακύρωση"; cls = "late"; }
    else if (r.status === "UPCOMING") { badge = "Προσεχές"; cls = "up"; }
    else if (r.status === "CANCELLED") { badge = "Ακυρώθηκε"; cls = "cx"; }
    else if (manual && r.walk_in) { badge = r.counted ? "Ήρθε χωρίς ραντεβού" : "Ήρθε χωρίς ραντεβού · χωρίς χρέωση"; cls = r.counted ? "ok" : "no"; }
    else if (manual) { badge = r.counted ? "Ήρθε · χρεώθηκε" : "Ήρθε · χωρίς χρέωση"; cls = r.counted ? "ok" : "no"; }
    else if (r.counted) { badge = "Χρεώθηκε"; cls = "ok"; }
    else { badge = "Δεν χρεώθηκε"; cls = "no"; }
    const meta = [];
    if (manual) meta.push(`Καταχωρήθηκε από το APEX${r.counted ? " · αφαιρέθηκε 1 προπόνηση" : ""}`);
    if (r.booked_at) meta.push(`Κλείστηκε ${stamp(r.booked_at)}${r.booked_by && who[r.booked_by] ? " " + who[r.booked_by] : ""}`);
    if ((r.status === "CANCELLED" || r.status === "LATE_CANCEL") && r.cancelled_at) {
      const h = Number(r.cancellation_hours_before);
      const hb = Number.isFinite(h) ? (h >= 1 ? ` (${Math.floor(h)} ώρες πριν)` : h > 0 ? ` (${Math.round(h * 60)} λεπτά πριν)` : " (μετά την ώρα)") : "";
      meta.push(`Ακυρώθηκε ${stamp(r.cancelled_at)}${hb}${r.cancelled_by && who[r.cancelled_by] ? " " + who[r.cancelled_by] : ""}`);
    }
    if (r.charge_removed || r.duplicate_of_manual_attendance_id || r.cancel_reason || r.over_limit_cancel) meta.push(esc(r.reason || ""));
    if (r.notes) meta.push(esc(r.notes));
    return `<div class="apk-row"><div><b>${esc(dayLabel(r.date))}${r.time ? " · " + esc(r.time) : ""}</b><div class="apk-m">${esc(r.service || "")}${meta.length ? "<br>" + meta.map(x => x.includes("<") ? x : esc(x)).join("<br>") : ""}</div></div><div class="apk-r"><span class="apk-b ${cls}">${badge}</span>${opts.admin && r.source === "BOOKING" && r.booking_id && (r.status === "NO_SHOW" || r.status === "COMPLETED_BOOKING") ? `<button type="button" class="apk-ns ${r.status === "NO_SHOW" ? "on" : ""}" data-noshow="${esc(r.booking_id)}" data-noshow-to="${r.status === "NO_SHOW" ? 0 : 1}">${r.status === "NO_SHOW" ? "Αναίρεση «Δεν ήρθε»" : "Δεν ήρθε"}</button>` : ""}</div></div>`;
  }
  function payBadge(p, opts) {
    if (!opts.admin) return p.current ? (p.paid ? `<span class="apk-pay paid">ΠΛΗΡΩΜΕΝΟ</span>` : `<span class="apk-pay unpaid">ΕΚΚΡΕΜΕΙ ΠΛΗΡΩΜΗ</span>`) : "";
    const info = p.paid ? [p.paid_at ? dmy(p.paid_at) : "", p.paid_amount != null ? String(p.paid_amount).replace(".", ",") + "€" : "", p.paid_method || ""].filter(Boolean).join(" · ") : "";
    let html = p.paid ? `<span class="apk-pay paid">ΠΛΗΡΩΜΕΝΟ${info ? " · " + esc(info) : ""}</span>` : `<span class="apk-pay unpaid">${opts.admin ? "ΑΠΛΗΡΩΤΟ" : "ΕΚΚΡΕΜΕΙ ΠΛΗΡΩΜΗ"}</span>`;
    if (opts.admin) html += `<button type="button" class="apk-paybtn" data-pay-sid="${esc(p.id)}" data-pay-to="${p.paid ? 0 : 1}">${p.paid ? "Αναίρεση" : "Σήμανση πληρωμένο"}</button>`;
    return html;
  }
  window.apexRenderPackages = function (packages, opts = {}) {
    if (!injected) { const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st); injected = true; }
    if (!Array.isArray(packages) || !packages.length) return `<p class="apk-note">Δεν υπάρχει πακέτο ακόμα.</p>`;
    return `<div class="apk">` + packages.map((p, i) => {
      const c = p.counts || {};
      const rows = p.rows || [];
      return `<details class="apk-pkg"${(p.current || (i === 0 && opts.openFirst !== false)) ? " open" : ""}>
<summary>
  <span class="apk-h">Πακέτο ${esc(p.package_sessions)}${p.service_type ? " · " + esc(p.service_type) : ""} ${p.current ? '<span class="apk-cur">ΤΡΕΧΟΝ</span>' : '<span class="apk-old">ΠΑΛΙΟ</span>'}${p.auto_renewed ? ' <span class="apk-old">ΑΥΤΟΜΑΤΗ ΑΝΑΝΕΩΣΗ</span>' : ""}</span>
  <span class="apk-sub">${esc(dmy(p.start_date))} – ${esc(dmy(p.end_date))}${p.period_end && p.period_end !== p.end_date ? ` (ραντεβού έως ${esc(dmy(p.period_end))}, μετά ξεκινά το επόμενο πακέτο)` : ""}</span>
  <span class="apk-sum">
    ${payBadge(p, opts)}
    <span class="apk-chip ok">Χρεώθηκαν ${esc(p.used)} από ${esc(p.package_sessions)}</span>
    <span class="apk-chip">Υπόλοιπο ${esc(p.remaining)}</span>
    ${p.extra ? `<span class="apk-chip late">Παραπάνω ${esc(p.extra)}</span>` : ""}
    ${c.upcoming ? `<span class="apk-chip up">Προσεχή ${c.upcoming}</span>` : ""}
    ${c.walk_in ? `<span class="apk-chip">Χωρίς ραντεβού ${c.walk_in}</span>` : ""}
    ${c.cancelled ? `<span class="apk-chip">Ακυρώσεις ${c.cancelled}</span>` : ""}
    ${c.no_show ? `<span class="apk-chip late">Δεν ήρθε ${c.no_show}</span>` : ""}
    ${c.late_cancel ? `<span class="apk-chip late">Αργές ακυρώσεις ${c.late_cancel}</span>` : ""}
    ${c.not_charged ? `<span class="apk-chip no">Χωρίς χρέωση ${c.not_charged}</span>` : ""}
  </span>
  ${p.overridden ? `<span class="apk-note">Ο αριθμός χρεώσεων έχει διορθωθεί από το APEX.</span>` : ""}
</summary>
<div class="apk-list">${rows.length ? rows.map(r => row(r, opts)).join("") : `<div class="apk-empty">Δεν υπάρχουν ραντεβού σε αυτό το πακέτο.</div>`}</div>
</details>`;
    }).join("") + `</div>`;
  };
})();
