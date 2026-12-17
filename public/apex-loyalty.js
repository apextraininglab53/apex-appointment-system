/* APEX — κάρτα βαθμίδας αφοσίωσης (εφαρμογή + admin) */
(function () {
  const PAL = [
    { a: "#5b6b82", b: "#2a3648", t: "#e6edf7" },   // Starter
    { a: "#d68a4a", b: "#7a3f16", t: "#fff3e8" },   // Bronze
    { a: "#e4e9f0", b: "#8792a3", t: "#0b1424" },   // Silver
    { a: "#ffd45a", b: "#c98a00", t: "#2a1b00" },   // Gold
    { a: "#a8ecf7", b: "#3d9fb8", t: "#062530" },   // Platinum
    { a: "#4d86f5", b: "#7b3df0", t: "#ffffff" }    // Legend
  ];
  const pal = i => PAL[Math.min(i, PAL.length - 1)];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const css = `
.alc{position:relative;overflow:hidden;border-radius:22px;padding:18px;border:1px solid #21426a;background:radial-gradient(120% 90% at 100% 0%,var(--alc-g) 0%,transparent 55%),#0a1a2e;color:#e8eef7;font-family:Manrope,system-ui,sans-serif}
.alc-top{display:flex;align-items:center;gap:14px}
.alc-med{width:62px;height:62px;flex:none;border-radius:50%;display:grid;place-items:center;background:conic-gradient(from 210deg,var(--alc-a),var(--alc-b),var(--alc-a));box-shadow:0 8px 24px -8px var(--alc-a),inset 0 0 0 3px rgba(255,255,255,.25)}
.alc-med svg{width:30px;height:30px;fill:var(--alc-t)}
.alc-k{font-size:11.5px;letter-spacing:.14em;text-transform:uppercase;color:#8fa3bf;font-weight:800}
.alc-n{font-family:"Fira Sans Extra Condensed",Manrope,sans-serif;font-weight:800;font-size:30px;line-height:1;letter-spacing:.01em;margin-top:3px;color:#fff}
.alc-v{margin-left:auto;text-align:right}
.alc-v b{display:block;font-family:"Fira Sans Extra Condensed",Manrope,sans-serif;font-size:34px;line-height:1;color:#fff}
.alc-v span{font-size:12px;color:#8fa3bf;font-weight:700}
.alc-bar{height:10px;border-radius:99px;background:#0f2540;margin:16px 0 8px;overflow:hidden;border:1px solid #16304f}
.alc-bar i{display:block;height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,var(--alc-b),var(--alc-a));transition:width .9s cubic-bezier(.2,.8,.2,1)}
.alc-next{font-size:13.5px;color:#c9d3df;line-height:1.45}
.alc-next b{color:#fff}
.alc-perk{margin-top:12px;padding:10px 12px;border-radius:14px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08);font-size:13.5px;line-height:1.45}
.alc-perk b{color:var(--alc-a)}
.alc-lad{display:flex;gap:6px;flex-wrap:wrap;margin-top:14px}
.alc-st{display:flex;align-items:center;gap:6px;padding:5px 10px 5px 6px;border-radius:99px;font-size:12px;font-weight:800;border:1px solid #21426a;color:#7f93ad;background:#081627}
.alc-st i{width:14px;height:14px;border-radius:50%;background:#16304f;flex:none}
.alc-st.on{color:#e8eef7;border-color:#2f5a8f}
.alc-st.on i{background:linear-gradient(135deg,var(--sa),var(--sb))}
.alc-st.cur{box-shadow:0 0 0 2px var(--sa) inset;color:#fff}
.alc-st small{font-weight:700;color:#6f86a3}
`;
  let injected = false;
  const crown = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l4.5 3.5L12 5l4.5 6.5L21 8l-2 10H5L3 8zm2.6 11.5h12.8v1.6H5.6z"/></svg>';
  window.apexLoyaltyCard = function (l, opts = {}) {
    if (!injected) { const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st); injected = true; }
    if (!l || !l.tier) return "";
    const p = pal(l.tier.index);
    const next = l.next
      ? `<div class="alc-next">${opts.admin ? "Του λείπουν" : "Ακόμα"} <b>${l.next.remaining} ${l.next.remaining === 1 ? "προπόνηση" : "προπονήσεις"}</b> για <b>${esc(l.next.name)}</b>.</div>`
      : `<div class="alc-next"><b>${opts.admin ? "Έχει φτάσει" : "Έφτασες"} στην κορυφή.</b> ${opts.admin ? "" : "Ευχαριστούμε που είσαι μέρος του APEX."}</div>`;
    const perk = l.tier.perk ? `<div class="alc-perk"><b>Προνόμιο ${esc(l.tier.name)}:</b> ${esc(l.tier.perk)}</div>` : "";
    const nextPerk = l.next && l.next.perk ? `<div class="alc-perk" style="opacity:.8"><b>Στο ${esc(l.next.name)}:</b> ${esc(l.next.perk)}</div>` : "";
    const lad = (l.tiers || []).map((t, i) => {
      const q = pal(i);
      const cls = i < l.tier.index ? "on" : i === l.tier.index ? "on cur" : "";
      return `<span class="alc-st ${cls}" style="--sa:${q.a};--sb:${q.b}"><i></i>${esc(t.name)} <small>${t.min}+</small></span>`;
    }).join("");
    const since = l.first_visit ? ` · από ${l.first_visit.split("-").reverse().join("/")}` : "";
    return `<div class="alc" style="--alc-a:${p.a};--alc-b:${p.b};--alc-t:${p.t};--alc-g:${p.a}33">
  <div class="alc-top">
    <div class="alc-med">${crown}</div>
    <div><div class="alc-k">Βαθμίδα αφοσίωσης</div><div class="alc-n">${esc(l.tier.name)}</div></div>
    <div class="alc-v"><b>${l.visits}</b><span>${l.visits === 1 ? "προπόνηση" : "προπονήσεις"}${esc(since)}</span></div>
  </div>
  <div class="alc-bar" aria-label="Πρόοδος ${l.progress}%"><i data-w="${l.progress}%"></i></div>
  ${next}${perk}${nextPerk}
  <div class="alc-lad">${lad}</div>
</div>`;
  };
  window.apexLoyaltyAnimate = function (root) {
    requestAnimationFrame(() => (root || document).querySelectorAll(".alc-bar i").forEach(i => { i.style.width = i.dataset.w; }));
  };
})();
