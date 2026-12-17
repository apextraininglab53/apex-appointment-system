/* APEX — υποχρεωτική αιτιολογία για ακυρώσεις / αφαιρέσεις χρέωσης / διαγραφές.
   apexReason({title, text, yes, charge:{label, hint, checked}}) -> Promise<null | {reason, charge}> */
(function () {
  const PRESETS = ["Ασθένεια", "Τραυματισμός", "Οικογενειακός λόγος", "Πένθος", "Έκτακτο επαγγελματικό", "Καιρός / ανωτέρα βία", "Λάθος καταχώριση"];
  const css = `
.arz-bg{position:fixed;inset:0;z-index:9999;background:rgba(2,7,15,.72);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);display:flex;align-items:flex-end;justify-content:center;padding:12px;opacity:0;transition:opacity .18s}
.arz-bg.show{opacity:1}
@media(min-width:620px){.arz-bg{align-items:center}}
.arz{width:100%;max-width:460px;max-height:92vh;overflow:auto;background:linear-gradient(180deg,#0d2038,#0a1a2e);border:1px solid #21426a;border-radius:20px;padding:20px 18px 16px;color:#eaf2ff;font-family:Manrope,system-ui,sans-serif;box-shadow:0 24px 60px rgba(0,0,0,.5);transform:translateY(14px);transition:transform .2s}
.arz-bg.show .arz{transform:none}
.arz h4{margin:0 0 6px;font:800 21px/1.15 "Fira Sans Extra Condensed",Manrope,sans-serif;letter-spacing:.02em}
.arz p{margin:0 0 12px;color:#a9bcd6;font-size:14px;line-height:1.45}
.arz-warn{display:flex;gap:8px;align-items:flex-start;background:rgba(240,160,40,.1);border:1px solid rgba(240,160,40,.35);color:#ffd9a0;border-radius:12px;padding:9px 11px;font-size:13px;line-height:1.4;margin-bottom:12px}
.arz-lbl{display:block;font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#8fa6c4;margin:0 0 7px}
.arz-chips{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:10px}
.arz-chip{border:1px solid #21426a;background:#081627;color:#cfe0f7;border-radius:999px;padding:7px 12px;font:700 13px Manrope,sans-serif;cursor:pointer;min-height:34px}
.arz-chip.on{background:#2f6fe8;border-color:#4d86f5;color:#fff}
.arz textarea{width:100%;box-sizing:border-box;min-height:78px;resize:vertical;background:#061222;border:1px solid #21426a;border-radius:12px;color:#eaf2ff;padding:11px 12px;font:15px/1.4 Manrope,sans-serif}
.arz textarea:focus{outline:none;border-color:#4d86f5;box-shadow:0 0 0 3px rgba(77,134,245,.2)}
.arz-err{display:none;color:#ff9fae;font-size:13px;margin-top:6px}
.arz-chg{display:flex;gap:10px;align-items:flex-start;margin-top:12px;padding:11px 12px;border:1px solid #16304f;border-radius:12px;background:#081627;cursor:pointer}
.arz-chg input{width:20px;height:20px;margin:1px 0 0;flex:none;accent-color:#2f6fe8}
.arz-chg b{display:block;font-size:14px}
.arz-chg small{display:block;color:#8fa6c4;font-size:12.5px;margin-top:2px;line-height:1.35}
.arz-act{display:flex;gap:8px;margin-top:16px}
.arz-act button{flex:1;min-height:46px;border-radius:12px;font:800 14.5px Manrope,sans-serif;cursor:pointer;border:1px solid #21426a;background:#0b1c31;color:#dbe7f8}
.arz-act .arz-yes{background:#c2344d;border-color:#d9506a;color:#fff}
.arz-act .arz-yes:disabled{opacity:.45;cursor:not-allowed}`;
  let injected = false;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  window.apexReason = function (o = {}) {
    if (!injected) { const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st); injected = true; }
    return new Promise(resolve => {
      const bg = document.createElement("div");
      bg.className = "arz-bg";
      bg.innerHTML = `<div class="arz" role="dialog" aria-modal="true">
  <h4>${esc(o.title || "Αιτιολογία")}</h4>
  ${o.text ? `<p>${esc(o.text)}</p>` : ""}
  <div class="arz-warn"><span>!</span><span>Μόνο για σοβαρό λόγο. Η αιτιολογία καταγράφεται στο ιστορικό του πελάτη.</span></div>
  <span class="arz-lbl">Λόγος</span>
  <div class="arz-chips">${PRESETS.map(p => `<button type="button" class="arz-chip" data-p="${esc(p)}">${esc(p)}</button>`).join("")}</div>
  <textarea placeholder="π.χ. Ήταν άρρωστη με πυρετό, ενημέρωσε το πρωί"></textarea>
  <div class="arz-err">Γράψε αιτιολογία (τουλάχιστον λίγες λέξεις).</div>
  ${o.charge ? `<label class="arz-chg"><input type="checkbox"${o.charge.checked ? " checked" : ""}><span><b>${esc(o.charge.label || "Να χρεωθεί η προπόνηση")}</b>${o.charge.hint ? `<small>${esc(o.charge.hint)}</small>` : ""}</span></label>` : ""}
  <div class="arz-act"><button type="button" class="arz-no">Πίσω</button><button type="button" class="arz-yes" disabled>${esc(o.yes || "Επιβεβαίωση")}</button></div>
</div>`;
      document.body.appendChild(bg);
      requestAnimationFrame(() => bg.classList.add("show"));
      const ta = bg.querySelector("textarea"), yes = bg.querySelector(".arz-yes"), err = bg.querySelector(".arz-err");
      let preset = "";
      const value = () => [preset, ta.value.trim()].filter(Boolean).join(" — ");
      const sync = () => { yes.disabled = value().length < 4; if (!yes.disabled) err.style.display = "none"; };
      bg.querySelectorAll(".arz-chip").forEach(b => b.onclick = () => {
        const on = !b.classList.contains("on");
        bg.querySelectorAll(".arz-chip").forEach(x => x.classList.remove("on"));
        if (on) b.classList.add("on");
        preset = on ? b.dataset.p : "";
        sync(); ta.focus();
      });
      ta.oninput = sync;
      const close = v => { bg.classList.remove("show"); setTimeout(() => bg.remove(), 180); document.removeEventListener("keydown", key); resolve(v); };
      const key = e => { if (e.key === "Escape") close(null); };
      document.addEventListener("keydown", key);
      bg.onclick = e => { if (e.target === bg) close(null); };
      bg.querySelector(".arz-no").onclick = () => close(null);
      yes.onclick = () => {
        const r = value();
        if (r.length < 4) { err.style.display = "block"; return; }
        const c = bg.querySelector(".arz-chg input");
        close({ reason: r, charge: c ? c.checked : false });
      };
    });
  };
})();
