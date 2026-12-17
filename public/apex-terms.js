/* APEX: όροι κράτησης (εμφανίζονται και γίνονται αποδεκτοί σε κάθε κράτηση) */
(function () {
  const TERMS = [
    "Ακύρωση έως <b>3 ώρες πριν</b> από την προπόνηση. Αργότερη ακύρωση ή μη εμφάνιση χρεώνεται ως κανονική προπόνηση.",
    "Προσέλευση <b>το αργότερο 5 λεπτά πριν</b> από την ώρα του ραντεβού.",
    "Σε περίπτωση καθυστέρησης, το ραντεβού μεταφέρεται σε άλλη ελεύθερη ώρα της ίδιας ημέρας, εφόσον είναι εφικτό. Αν δεν είναι, το ραντεβού χάνεται και χρεώνεται.",
    "Τα ραντεβού τελειώνουν <b>αυστηρά</b> στην προκαθορισμένη ώρα, ακόμα κι αν υπάρξει καθυστέρηση.",
    "Διατηρούμε τον χώρο καθαρό: ό,τι χρησιμοποιείται επιστρέφεται στη θέση του και καθαρίζεται μετά τη χρήση.",
    "Το πακέτο <b>κλείνει</b> με τη λήξη της ημερομηνίας του ή μόλις ολοκληρωθούν οι προπονήσεις του, όποιο έρθει πρώτο. Μετά δεν γίνονται κρατήσεις μέχρι την ανανέωση.",
    "Σε κάθε πακέτο ισχύουν <b>έως 2 ακυρώσεις</b> χωρίς χρέωση. Από την 3η ακύρωση και μετά η προπόνηση χρεώνεται.",
    "<b>2 μη εμφανίσεις</b> μέσα σε 30 ημέρες κλειδώνουν την online κράτηση μέχρι να επικοινωνήσεις με το APEX.",
    "Αν το πακέτο δεν εξοφληθεί <b>μέσα σε 3 ημέρες</b> από την έναρξή του, η online κράτηση κλειδώνει μέχρι την πληρωμή.",
    "Οι παραπάνω κανόνες <b>δεν αλλάζουν ούτε με μήνυμα ούτε με τηλέφωνο</b>."
  ];
  const css = `
.apt{border:1px solid #16304f;border-radius:16px;background:rgba(3,11,22,.55);padding:14px 16px;margin:14px 0;text-align:left}
.apt h4{margin:0 0 8px;font-family:"Fira Sans Extra Condensed",system-ui,sans-serif;font-size:17px;letter-spacing:.06em;text-transform:uppercase;color:#fff}
.apt ol{margin:0;padding:0 0 0 20px;color:#c9d5e6;font-size:13.5px;line-height:1.5}
.apt li{margin:0 0 6px}.apt li b{color:#fff}
.apt label{display:flex;gap:10px;align-items:flex-start;margin-top:10px;padding:12px;border-radius:12px;background:#0a1a2e;border:1px solid #16304f;cursor:pointer;font-weight:700;font-size:14px;color:#fff;line-height:1.35}
.apt input{width:22px;height:22px;flex:none;margin:0;accent-color:#2f6fe8}
.apt.need label{border-color:#c43c4c;box-shadow:0 0 0 3px rgba(196,60,76,.25)}`;
  let injected = false;
  function inject() { if (injected) return; const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st); injected = true; }
  window.apexTerms = {
    html(id) {
      inject();
      return `<div class="apt" id="${id}-box"><h4>Όροι κράτησης</h4><ol>${TERMS.map(t => `<li>${t}</li>`).join("")}</ol>
<label><input type="checkbox" id="${id}"><span>Διάβασα και αποδέχομαι τους όρους</span></label></div>`;
    },
    mount(el, id) { if (el) el.innerHTML = this.html(id); const c = document.getElementById(id); if (c) c.addEventListener("change", () => document.getElementById(id + "-box")?.classList.remove("need")); return c; },
    accepted(id) { const c = document.getElementById(id); return !!(c && c.checked); },
    flag(id) { const b = document.getElementById(id + "-box"); if (b) { b.classList.add("need"); b.scrollIntoView({ behavior: "smooth", block: "center" }); } },
    reset(id) { const c = document.getElementById(id); if (c) c.checked = false; }
  };
})();
