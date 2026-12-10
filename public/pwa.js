/* APEX: εγκατάσταση ως εφαρμογή σε iPhone & Android */
(function () {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  }
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (standalone) return;
  if (localStorage.getItem("apex-install-dismissed") > Date.now() - 7 * 864e5) return;

  const css = `.apx-inst{position:fixed;left:12px;right:12px;bottom:calc(92px + env(safe-area-inset-bottom));z-index:70;max-width:440px;margin:0 auto;background:#fff;color:#030b16;border-radius:18px;padding:14px 14px 14px 16px;display:flex;gap:12px;align-items:center;box-shadow:0 20px 60px rgba(0,0,0,.5);font-family:Manrope,system-ui,sans-serif;animation:apxUp .45s cubic-bezier(.2,.7,.2,1)}
.apx-inst img{width:44px;height:44px;border-radius:11px;flex:none}
.apx-inst b{display:block;font-size:15px}.apx-inst span{display:block;font-size:13px;color:#3b4a5e;line-height:1.35}
.apx-inst .go{margin-left:auto;border:0;background:#2f6fe8;color:#fff;font-weight:800;border-radius:11px;min-height:42px;padding:0 14px;font-size:14px;cursor:pointer;white-space:nowrap}
.apx-inst .x{border:0;background:transparent;font-size:22px;color:#6b7a8d;cursor:pointer;width:32px;height:32px;flex:none}
@media(min-width:641px){.apx-inst{bottom:20px}}
@keyframes apxUp{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:none}}`;
  function banner(text, btnLabel, onGo) {
    if (document.querySelector(".apx-inst")) return;
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    const el = document.createElement("div"); el.className = "apx-inst"; el.setAttribute("role", "dialog");
    el.innerHTML = `<img src="/icons/icon-192.png" alt=""><div><b>APEX στο κινητό σου</b><span>${text}</span></div>` +
      (btnLabel ? `<button class="go" type="button">${btnLabel}</button>` : "") +
      `<button class="x" type="button" aria-label="Κλείσιμο">×</button>`;
    document.body.appendChild(el);
    el.querySelector(".x").onclick = () => { localStorage.setItem("apex-install-dismissed", Date.now()); el.remove(); };
    if (btnLabel) el.querySelector(".go").onclick = () => { onGo(); el.remove(); };
  }
  let deferred = null;
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault(); deferred = e;
    setTimeout(() => banner("Εγκατάστασέ το σαν εφαρμογή, με ένα πάτημα.", "Εγκατάσταση", async () => {
      deferred.prompt(); await deferred.userChoice.catch(() => {}); deferred = null;
    }), 4000);
  });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  if (ios) setTimeout(() => banner("Πάτα Κοινοποίηση ⬆︎ και μετά «Προσθήκη στην οθόνη Αφετηρίας».", "", null), 6000);
})();
