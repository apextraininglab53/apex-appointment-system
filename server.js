const express = require("express");
const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const session = require("express-session");
const helmet = require("helmet");

const app = express();

// Railway terminates HTTPS before forwarding the request to Node.
// Trust the proxy so express-session can correctly set secure cookies.
app.set("trust proxy", 1);

const PORT = process.env.PORT || 3000;
const DB_DIR = process.env.DB_DIR || "/data";

fs.mkdirSync(DB_DIR, { recursive: true });

const db = new Database(
  path.join(DB_DIR, "apex.db")
);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

app.use(express.json({ limit: "1mb" }));

app.use(helmet({
  contentSecurityPolicy: false
}));

/* =========================================================
   SETTINGS / SESSIONS ΣΤΗ ΒΑΣΗ
   - Οι συνδέσεις μένουν μετά από επανεκκίνηση ή ενημέρωση.
   - Αν δεν υπάρχει SESSION_SECRET, δημιουργείται ένα τυχαίο και κρατιέται.
========================================================= */
db.exec(`
  CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS app_sessions (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_app_sessions_expires ON app_sessions(expires);
`);

function getSessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const row = db.prepare("SELECT value FROM app_settings WHERE key='session_secret'").get();
  if (row) return row.value;
  const value = crypto.randomBytes(48).toString("hex");
  db.prepare("INSERT INTO app_settings(key,value) VALUES ('session_secret',?)").run(value);
  return value;
}

class SQLiteSessionStore extends session.Store {
  constructor() {
    super();
    this.getStmt = db.prepare("SELECT sess, expires FROM app_sessions WHERE sid=?");
    this.setStmt = db.prepare("INSERT INTO app_sessions(sid,sess,expires) VALUES (?,?,?) ON CONFLICT(sid) DO UPDATE SET sess=excluded.sess, expires=excluded.expires");
    this.delStmt = db.prepare("DELETE FROM app_sessions WHERE sid=?");
    this.touchStmt = db.prepare("UPDATE app_sessions SET expires=? WHERE sid=?");
    this.cleanStmt = db.prepare("DELETE FROM app_sessions WHERE expires < ?");
    this.cleanStmt.run(Date.now());
    setInterval(() => { try { this.cleanStmt.run(Date.now()); } catch (e) {} }, 60 * 60 * 1000).unref();
  }
  expiry(sess) {
    const e = sess?.cookie?.expires ? new Date(sess.cookie.expires).getTime() : NaN;
    return Number.isFinite(e) ? e : Date.now() + 1000 * 60 * 60 * 8;
  }
  get(sid, cb) {
    try {
      const row = this.getStmt.get(sid);
      if (!row) return cb(null, null);
      if (row.expires < Date.now()) { this.delStmt.run(sid); return cb(null, null); }
      cb(null, JSON.parse(row.sess));
    } catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try { this.setStmt.run(sid, JSON.stringify(sess), this.expiry(sess)); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  destroy(sid, cb) {
    try { this.delStmt.run(sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  touch(sid, sess, cb) {
    try { this.touchStmt.run(this.expiry(sess), sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
}

/* =========================================================
   ΠΡΟΣΤΑΣΙΑ ΑΠΟ ΜΑΝΤΕΜΑ ΚΩΔΙΚΩΝ
   5 λάθος προσπάθειες μέσα σε 15 λεπτά → κλείδωμα έως 15 λεπτά.
========================================================= */
const LOGIN_MAX_FAILS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const loginFails = new Map();

function loginKey(req, scope) {
  // Για τα μέλη μετράει και το κινητό, ώστε ένα λάθος να μην κλειδώνει όλους στο ίδιο Wi-Fi.
  const extra = scope === "client" ? ":" + String(req.body?.phone || "").replace(/\D/g, "").slice(-10) : "";
  return scope + ":" + (req.ip || "unknown") + extra;
}
function loginLockedFor(req, scope) {
  const key = loginKey(req, scope);
  const rec = loginFails.get(key);
  if (!rec) return 0;
  if (Date.now() - rec.first > LOGIN_WINDOW_MS) { loginFails.delete(key); return 0; }
  return rec.count >= LOGIN_MAX_FAILS ? Math.max(1, Math.ceil((rec.first + LOGIN_WINDOW_MS - Date.now()) / 60000)) : 0;
}
function loginFailed(req, scope) {
  const key = loginKey(req, scope);
  const rec = loginFails.get(key);
  if (!rec || Date.now() - rec.first > LOGIN_WINDOW_MS) loginFails.set(key, { count: 1, first: Date.now() });
  else rec.count++;
}
function loginOk(req, scope) { loginFails.delete(loginKey(req, scope)); }
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of loginFails) if (now - v.first > LOGIN_WINDOW_MS) loginFails.delete(k);
}, 10 * 60 * 1000).unref();

function loginGuard(scope) {
  return (req, res, next) => {
    const mins = loginLockedFor(req, scope);
    if (mins) {
      return res.status(429).json({ error: `Πολλές λάθος προσπάθειες. Δοκίμασε ξανά σε ${mins} λεπτά.` });
    }
    res.on("finish", () => {
      if (res.statusCode === 401) loginFailed(req, scope);
      else if (res.statusCode < 400) loginOk(req, scope);
    });
    next();
  };
}

app.use("/api/premium/admin/login", loginGuard("admin"));
app.use("/api/premium/auth/login", loginGuard("client"));
// Αιτήματα με κωδικό admin στο header μετράνε κι αυτά.
app.use("/api", (req, res, next) => {
  if (!req.get("x-admin-password")) return next();
  return loginGuard("admin")(req, res, next);
});

app.use(session({
  store: new SQLiteSessionStore(),
  secret: getSessionSecret(),
  resave: false,
  saveUninitialized: false,
  proxy: true,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 1000 * 60 * 60 * 8
  }
}));

// Σελίδες HTML, CSS, JS: πάντα η τελευταία έκδοση στο κινητό (όχι παλιά από cache).
app.use((req, res, next) => {
  if (req.method === "GET" && (/\.(html|css|js|webmanifest)$/.test(req.path) || !path.extname(req.path))) {
    res.set("Cache-Control", "no-cache, no-store, must-revalidate");
  }
  next();
});

app.use(
  express.static(
    path.join(__dirname, "public"),
    {
      etag: true,
      lastModified: true,
      setHeaders: (res, filePath) => {
        if (/\.(html|css|js|webmanifest)$/.test(filePath)) {
          res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        }
      }
    }
  )
);


/* =========================================================
   APEX SETTINGS
========================================================= */

const SERVICES = [
  "Personal Training",
  "Mini Group"
];

const START_HOUR = 10;
const END_HOUR = 21;

const DAYS_TO_GENERATE = 90;

// Δευτέρα = 1, Τετάρτη = 3, Παρασκευή = 5
const CLOSED_DAYS = [1, 3, 5];

// Δευτέρα / Τετάρτη / Παρασκευή: 10:00–16:00 και 20:30–22:30.
// Οι κρατήσεις διαρκούν 60 λεπτά, άρα οι βραδινές ώρες έναρξης
// είναι 20:30 και 21:30 (η τελευταία ολοκληρώνεται στις 22:30).


/* =========================================================
   DATABASE HELPERS
========================================================= */

function tableExists(name) {

  return !!db
    .prepare(
      `
      SELECT name
      FROM sqlite_master
      WHERE type='table'
      AND name=?
      `
    )
    .get(name);
}


/* =========================================================
   SLOTS TABLE
========================================================= */

db.exec(`
  CREATE TABLE IF NOT EXISTS slots (

    id INTEGER PRIMARY KEY AUTOINCREMENT,

    date TEXT NOT NULL,

    time TEXT NOT NULL,

    service TEXT NOT NULL
      CHECK(
        service IN (
          'Personal Training',
          'Mini Group'
        )
      ),

    created_at TEXT NOT NULL
      DEFAULT CURRENT_TIMESTAMP
  );

  CREATE UNIQUE INDEX IF NOT EXISTS
  idx_slots_unique
  ON slots(
    date,
    time,
    service
  );
`);


/* =========================================================
   BOOKINGS TABLE
========================================================= */

if (!tableExists("bookings")) {

  db.exec(`
    CREATE TABLE bookings (

      id INTEGER PRIMARY KEY AUTOINCREMENT,

      slot_id INTEGER NOT NULL,

      name TEXT NOT NULL,

      phone TEXT NOT NULL,

      created_at TEXT NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

      FOREIGN KEY(slot_id)
        REFERENCES slots(id)
        ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS
    idx_bookings_slot
    ON bookings(slot_id);
  `);

} else {

  const indexes =
    db
      .prepare(
        "PRAGMA index_list(bookings)"
      )
      .all();

  const hasUniqueSlotIndex =
    indexes.some(index => {

      if (!index.unique) {
        return false;
      }

      const columns =
        db
          .prepare(
            `PRAGMA index_info("${index.name}")`
          )
          .all();

      return (
        columns.length === 1 &&
        columns[0].name === "slot_id"
      );

    });

  if (hasUniqueSlotIndex) {

    db.exec(`
      ALTER TABLE bookings
      RENAME TO bookings_old;

      CREATE TABLE bookings (

        id INTEGER PRIMARY KEY AUTOINCREMENT,

        slot_id INTEGER NOT NULL,

        name TEXT NOT NULL,

        phone TEXT NOT NULL,

        created_at TEXT NOT NULL
          DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY(slot_id)
          REFERENCES slots(id)
          ON DELETE CASCADE
      );

      INSERT INTO bookings
        (
          id,
          slot_id,
          name,
          phone,
          created_at
        )

      SELECT
        id,
        slot_id,
        name,
        phone,
        created_at

      FROM bookings_old;

      CREATE INDEX IF NOT EXISTS
      idx_bookings_slot
      ON bookings(slot_id);

      DROP TABLE bookings_old;
    `);

  } else {

    db.exec(`
      CREATE INDEX IF NOT EXISTS
      idx_bookings_slot
      ON bookings(slot_id);
    `);

  }

}


/* =========================================================
   PERMANENT BOOKING HISTORY
========================================================= */

/*
  Αυτός ο πίνακας ΔΕΝ διαγράφεται.

  Κρατάει:

  BOOKED
  CANCELLED

  για πάντα.

  Έτσι, όταν ακυρώνουμε ένα ραντεβού,
  αφαιρείται από τα ενεργά ραντεβού,
  αλλά η ιστορία του παραμένει.
*/

db.exec(`
  CREATE TABLE IF NOT EXISTS booking_history (

    id INTEGER PRIMARY KEY AUTOINCREMENT,

    booking_id INTEGER,

    name TEXT NOT NULL,

    phone TEXT NOT NULL,

    date TEXT NOT NULL,

    time TEXT NOT NULL,

    service TEXT NOT NULL,

    action TEXT NOT NULL
      CHECK(
        action IN (
          'BOOKED',
          'CANCELLED'
        )
      ),

    created_at TEXT NOT NULL
      DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS
  idx_history_customer
  ON booking_history(
    name,
    phone
  );

  CREATE INDEX IF NOT EXISTS
  idx_history_date
  ON booking_history(date);

  CREATE INDEX IF NOT EXISTS
  idx_history_booking
  ON booking_history(booking_id);
`);


/* =========================================================
   BACKFILL OLD BOOKINGS
========================================================= */

const backfill =
  db.prepare(`
    INSERT INTO booking_history
    (
      booking_id,
      name,
      phone,
      date,
      time,
      service,
      action,
      created_at
    )

    SELECT
      b.id,
      b.name,
      b.phone,
      s.date,
      s.time,
      s.service,
      'BOOKED',
      b.created_at

    FROM bookings b

    JOIN slots s
      ON s.id = b.slot_id

    WHERE NOT EXISTS (

      SELECT 1

      FROM booking_history h

      WHERE h.booking_id = b.id

      AND h.action = 'BOOKED'
    )
  `);

backfill.run();


/* =========================================================
   DATE / TIME
========================================================= */

function formatDate(date) {

  const year =
    date.getFullYear();

  const month =
    String(
      date.getMonth() + 1
    ).padStart(2, "0");

  const day =
    String(
      date.getDate()
    ).padStart(2, "0");

  return `${year}-${month}-${day}`;
}


function formatTime(hour) {

  return `${String(hour).padStart(2, "0")}:00`;
}


/* =========================================================
   ATHENS REAL TIME
========================================================= */

function getAthensNowParts() {

  const parts =
    new Intl.DateTimeFormat(
      "en-GB",
      {
        timeZone:
          "Europe/Athens",

        year: "numeric",

        month: "2-digit",

        day: "2-digit",

        hour: "2-digit",

        minute: "2-digit",

        hour12: false
      }
    ).formatToParts(
      new Date()
    );

  const result = {};

  for (const part of parts) {

    if (
      part.type !==
      "literal"
    ) {

      result[part.type] =
        part.value;

    }

  }

  return result;
}


function isSlotInPast(
  date,
  time
) {

  const now =
    getAthensNowParts();

  const currentDate =
    `${now.year}-${now.month}-${now.day}`;

  const currentTime =
    `${now.hour}:${now.minute}`;

  return (
    date < currentDate ||

    (
      date === currentDate &&
      time <= currentTime
    )
  );
}

/* Ώρες που έχουν αφαιρεθεί: Τρίτη & Πέμπτη 22:00-23:00, Σάββατο 14:00-15:00 */
const BLOCKED_SLOTS = { 2: ["22:00"], 4: ["22:00"], 6: ["14:00"] };

/* Κλεισίματα από τον Admin (αργίες, άδειες): ολόκληρη μέρα ή μία ώρα */
db.exec(`
  CREATE TABLE IF NOT EXISTS closures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    time TEXT,
    reason TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_closures_date ON closures(date);
`);
const closureLookup = db.prepare("SELECT id FROM closures WHERE date = ? AND (time IS NULL OR time = ?) LIMIT 1");

function isClosedByAdmin(date, time) {
  return Boolean(closureLookup.get(String(date), String(time || "").slice(0, 5)));
}

function isBlockedSlot(date, time) {
  const d = new Date(String(date) + "T12:00:00");
  if (Number.isNaN(d.getTime())) return false;
  if ((BLOCKED_SLOTS[d.getDay()] || []).includes(String(time).slice(0, 5))) return true;
  return isClosedByAdmin(date, time);
}


function isWithinBookingCutoff(date, time) {
  if (isBlockedSlot(date, time)) return true;
  const appointmentMs = premiumAthensLocalToMs(date, time);
  return !Number.isFinite(appointmentMs) || appointmentMs - Date.now() <= 2 * 60 * 60 * 1000;
}


/* =========================================================
   CUSTOMER NORMALIZATION
========================================================= */

function normalizeName(value) {

  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("el-GR");
}


function normalizePhone(value) {

  let digits =
    String(value || "")
      .replace(/\D/g, "");

  if (
    digits.startsWith("0030")
  ) {

    digits =
      digits.slice(2);

  }

  if (digits.length === 10) digits = "30" + digits;

  return digits;
}


function sameCustomer(
  name1,
  phone1,
  name2,
  phone2
) {

  return (
    normalizeName(name1) ===
      normalizeName(name2)

    &&

    normalizePhone(phone1) ===
      normalizePhone(phone2)
  );
}


/* =========================================================
   OPENING HOURS
========================================================= */

function getTimesForDate(date) {
  // Return valid appointment start times for the selected day.
  // Monday / Wednesday / Friday: 10:00-16:00 and 20:30-22:30.
  // Sessions last 60 minutes, so the final start time is 21:30.
  const day = date.getDay(); // Sunday = 0, Monday = 1

  if (day === 0) return []; // Sunday closed

  if (day === 6) {
    return ["10:00", "11:00", "12:00", "13:00"]; // Saturday 10:00-14:00
  }

  if ([1, 3, 5].includes(day)) {
    return [
      "10:00", "11:00", "12:00", "13:00", "14:00", "15:00",
      "20:30", "21:30"
    ];
  }

  // Tuesday / Thursday: preserve the existing 10:00-22:00 schedule.
  return Array.from({ length: 12 }, (_, i) => `${String(i + 10).padStart(2, "0")}:00`);
}

function isClosed(
  date,
  time
) {
  return !getTimesForDate(date).includes(time) || isBlockedSlot(formatDate(date), time);
}


/* =========================================================
   MOVE EXISTING MON/WED/FRI 20:00 BOOKINGS TO 20:30
========================================================= */

// Preserve booking IDs, customer details, and history. If the destination
// slot already exists, move its bookings there before removing the old slot.
const moveEveningBookings = db.transaction(() => {
  const now = getAthensNowParts();
  const currentDate = `${now.year}-${now.month}-${now.day}`;
  const currentTime = `${now.hour}:${now.minute}`;
  const oldSlots = db.prepare(`
    SELECT s.id, s.date, s.service
    FROM slots s
    WHERE s.time = '20:00'
      AND strftime('%w', s.date) IN ('1','3','5')
      AND (s.date > ? OR (s.date = ? AND '20:00' > ?))
  `).all(currentDate, currentDate, currentTime);

  const findTarget = db.prepare(`
    SELECT id FROM slots WHERE date = ? AND time = '20:30' AND service = ?
  `);
  const insertTarget = db.prepare(`
    INSERT OR IGNORE INTO slots (date, time, service) VALUES (?, '20:30', ?)
  `);
  const moveBookings = db.prepare(`
    UPDATE bookings SET slot_id = ? WHERE slot_id = ?
  `);
  const updateActiveHistory = db.prepare(`
    UPDATE booking_history
    SET time = '20:30'
    WHERE booking_id IN (SELECT id FROM bookings WHERE slot_id = ?)
      AND date = ? AND time = '20:00' AND service = ? AND action = 'BOOKED'
  `);
  const removeOldSlot = db.prepare(`DELETE FROM slots WHERE id = ?`);

  for (const oldSlot of oldSlots) {
    insertTarget.run(oldSlot.date, oldSlot.service);
    const target = findTarget.get(oldSlot.date, oldSlot.service);
    if (!target) throw new Error(`Δεν δημιουργήθηκε η ώρα 20:30 για ${oldSlot.date}.`);
    updateActiveHistory.run(oldSlot.id, oldSlot.date, oldSlot.service);
    moveBookings.run(target.id, oldSlot.id);
    removeOldSlot.run(oldSlot.id);
  }
});

moveEveningBookings();


/* =========================================================
   AUTOMATIC SLOT GENERATION
========================================================= */

function generateSlots(
  days = DAYS_TO_GENERATE
) {

  const insert = db.prepare(`
    INSERT OR IGNORE INTO slots (date, time, service)
    VALUES (?, ?, ?)
  `);

  const transaction = db.transaction(() => {
    for (let offset = 0; offset < days; offset++) {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() + offset);

      const dateString = formatDate(date);
      for (const time of getTimesForDate(date)) {
        for (const service of SERVICES) {
          insert.run(dateString, time, service);
        }
      }
    }
  });

  transaction();
}

generateSlots();


/* =========================================================
   REMOVE OLD UNBOOKED SLOTS THAT ARE OUTSIDE THE CURRENT HOURS
========================================================= */

db.prepare(`
  DELETE FROM slots
  WHERE id NOT IN (SELECT slot_id FROM bookings)
    AND (
      time IN ('08:00', '09:00')
      OR strftime('%w', date) = '0'
      OR (
        strftime('%w', date) = '6'
        AND time NOT IN ('10:00', '11:00', '12:00', '13:00')
      )
      OR (strftime('%w', date) IN ('2','4') AND time = '22:00')
      OR (strftime('%w', date) = '6' AND time = '14:00')
      OR (
        strftime('%w', date) IN ('1','3','5')
        AND time NOT IN ('10:00','11:00','12:00','13:00','14:00','15:00','20:30','21:30')
      )
    )
`).run();


/* =========================================================
   ADMIN AUTH
========================================================= */

function admin(
  req,
  res,
  next
) {

  // Μία σύνδεση για Admin και Premium Admin (session 8 ωρών).
  if (req.session?.premiumAdmin === true) return next();

  const expected =
    process.env.ADMIN_PASSWORD ||
    "CHANGE_ME";

  const supplied =
    req.get(
      "x-admin-password"
    );

  if (
    !supplied ||
    supplied !== expected
  ) {

    return res
      .status(401)
      .json({
        error:
          "Μη έγκυρος κωδικός διαχειριστή."
      });

  }

  next();
}


/* =========================================================
   COMMON BOOKING HELPERS
========================================================= */

function sameTimeCount(
  date,
  time
) {

  return db
    .prepare(`
      SELECT COUNT(*) AS count

      FROM bookings b

      JOIN slots s
        ON s.id = b.slot_id

      WHERE s.date = ?
      AND s.time = ?
    `)
    .get(
      date,
      time
    ).count;
}


function hasPersonalTraining(
  date,
  time
) {

  return !!db
    .prepare(`
      SELECT b.id

      FROM bookings b

      JOIN slots s
        ON s.id = b.slot_id

      WHERE s.date = ?
      AND s.time = ?

      AND s.service =
        'Personal Training'

      LIMIT 1
    `)
    .get(
      date,
      time
    );
}


function hasExistingCustomerBooking(
  name,
  phone
) {

  const wantedName =
    normalizeName(name);

  const wantedPhone =
    normalizePhone(phone);

  const rows =
    db
      .prepare(`
        SELECT
          name,
          phone

        FROM bookings
      `)
      .all();

  return rows.some(row =>

    normalizeName(row.name) ===
      wantedName

    &&

    normalizePhone(row.phone) ===
      wantedPhone

  );
}


/* =========================================================
   HEALTH
========================================================= */

app.get(
  "/health",
  (req, res) => {

    res.json({
      ok: true,
      service:
        "APEX Training Lab Booking"
    });

  }
);


/* =========================================================
   PUBLIC AVAILABLE SLOTS
========================================================= */

app.get(
  "/api/slots",
  (req, res) => {

    const date =
      String(
        req.query.date || ""
      ).trim();

    const service =
      String(
        req.query.service || ""
      ).trim();

    if (
      !date ||
      !SERVICES.includes(
        service
      )
    ) {

      return res.json([]);

    }

    const rows =
      db
        .prepare(`
          SELECT

            s.id,

            s.date,

            s.time,

            s.service,

            COUNT(b.id)
              AS bookings

          FROM slots s

          LEFT JOIN bookings b
            ON b.slot_id = s.id

          WHERE s.date = ?

          AND s.service = ?

          GROUP BY s.id

          ORDER BY s.time
        `)
        .all(
          date,
          service
        );

    const available = [];


    for (const row of rows) {

      if (
        isSlotInPast(
          row.date,
          row.time
        )
      ) {

        continue;

      }

      if (isWithinBookingCutoff(row.date, row.time)) {
        continue;
      }


      const count =
        sameTimeCount(
          row.date,
          row.time
        );


      /* PERSONAL TRAINING */

      if (
        service ===
        "Personal Training"
      ) {

        if (
          count === 0
        ) {

          available.push({

            id: row.id,

            date: row.date,

            time: row.time,

            service:
              row.service,

            remaining: 1

          });

        }

      }


      /* MINI GROUP */

      if (
        service ===
        "Mini Group"
      ) {

        const personal =
          hasPersonalTraining(
            row.date,
            row.time
          );

        if (
          !personal &&
          count < 6
        ) {

          available.push({

            id: row.id,

            date: row.date,

            time: row.time,

            service:
              row.service,

            remaining:
              6 - count

          });

        }

      }

    }


    res.json(
      available
    );

  }
);


/* =========================================================
   CREATE BOOKING
========================================================= */

app.post(
  "/api/book",
  (req, res) => {

    const slotId =
      Number(
        req.body?.slot_id
      );

    const submittedName =
      String(
        req.body?.name || ""
      ).trim();

    const phone =
      String(
        req.body?.phone || ""
      ).trim();

    // If the Admin has explicitly renamed a profile in the phone folder,
    // every new booking for that phone must use that selected folder name.
    // The customer can still enter their details on the public booking page;
    // the Admin-selected name is the canonical booking name.
    const name = premiumCanonicalBookingName(phone, submittedName);


    if (
      !slotId ||
      !name ||
      !phone
    ) {

      return res
        .status(400)
        .json({
          error:
            "Συμπλήρωσε όλα τα πεδία."
        });

    }

    // Admin manual bookings keep their existing override.
    const adminPassword = process.env.ADMIN_PASSWORD || "CHANGE_ME";
    const isAdminBooking =
      req.session?.premiumAdmin === true ||
      req.get("x-admin-password") === adminPassword;

    // Public website bookings are checked against the Premium profile
    // by normalized phone number, so formatting differences do not matter.
    const member = !isAdminBooking ? premiumFindClientByPhone(phone) : null;
    const memberPackage = member ? premiumPackageServiceForPhone(phone) : {hasSubscription:false,serviceType:null};
    if (!isAdminBooking) {
      if (!apexTermsAccepted(req.body)) return res.status(400).json({error: APEX_TERMS_MSG, reason: "TERMS"});
      if (apexIsBlocked(phone)) return res.status(403).json({error: APEX_BLOCKED_MSG, reason: "BLOCKED"});
      if (apexOpenBookingsForPhone(phone) >= APEX_MAX_OPEN_BOOKINGS) return res.status(409).json({error: APEX_MAX_MSG, reason: "MAX_OPEN"});
      const memberActive = member ? premiumState(member.id).active : false;
      if (!memberActive && !(member && premiumSubscription(member.id)) && apexTrialUsed(phone)) {
        return res.status(409).json({error: APEX_TRIAL_MSG, reason: "TRIAL_USED"});
      }
      if (member) {
        const state = premiumState(member.id);
        const latestSubscription = db.prepare(`
          SELECT * FROM premium_subscriptions
          WHERE client_id=?
          ORDER BY id DESC LIMIT 1
        `).get(member.id);
        const today = premiumTodayString();
        const expired =
          state.reason === "EXPIRED" ||
          (!!latestSubscription && today > latestSubscription.end_date);

        if (expired) {
          return res.status(409).json({
            error: "Η κράτηση δεν ολοκληρώθηκε. Η συνδρομή σας έχει λήξει.",
            reason: "EXPIRED_SUBSCRIPTION"
          });
        }

        if (state.reason === "SESSIONS_EXHAUSTED") {
          return res.status(409).json({
            error: "Η κράτηση δεν ολοκληρώθηκε. Δεν έχετε διαθέσιμες προπονήσεις.",
            reason: "SESSIONS_EXHAUSTED"
          });
        }
      }
    }

    try {

      const transaction =
        db.transaction(() => {

          const slot =
            db
              .prepare(`
                SELECT
                  id,
                  date,
                  time,
                  service

                FROM slots

                WHERE id = ?
              `)
              .get(slotId);


          if (!slot) {

            throw new Error(
              "Η ώρα δεν υπάρχει."
            );

          }


          if (
            isSlotInPast(
              slot.date,
              slot.time
            )
          ) {

            throw new Error(
              "Η συγκεκριμένη ώρα έχει ήδη περάσει."
            );

          }

          if (!isAdminBooking && isWithinBookingCutoff(slot.date, slot.time)) {
            throw new Error("Οι κρατήσεις κλείνουν 2 ώρες πριν από την προπόνηση.");
          }

          if (memberPackage.hasSubscription) {
            if (!memberPackage.serviceType) {
              throw new Error("Ο τύπος υπηρεσίας του πακέτου σου δεν έχει οριστεί. Επικοινώνησε με τον διαχειριστή.");
            }
            if (slot.service !== memberPackage.serviceType) {
              throw new Error("Το πακέτο σου δεν επιτρέπει κράτηση σε αυτή την υπηρεσία.");
            }
          }
          if (!isAdminBooking && member) {
            const block = apexMemberBookingGuard(member.id, slot.date);
            if (block) throw new Error(block);
          }


          const count =
            sameTimeCount(
              slot.date,
              slot.time
            );


          /* PERSONAL */

          if (
            slot.service ===
            "Personal Training"
          ) {

            if (
              count > 0
            ) {

              throw new Error(
                "Η συγκεκριμένη ώρα έχει ήδη κλειστεί."
              );

            }

          }


          /* MINI GROUP */

          if (
            slot.service ===
            "Mini Group"
          ) {

            if (
              hasPersonalTraining(
                slot.date,
                slot.time
              )
            ) {

              throw new Error(
                "Η συγκεκριμένη ώρα έχει κλειστεί για Personal Training."
              );

            }


            if (
              count >= 6
            ) {

              throw new Error(
                "Το Mini Group έχει συμπληρώσει 6 άτομα."
              );

            }

          }


          const result =
            db
              .prepare(`
                INSERT INTO bookings
                (
                  slot_id,
                  name,
                  phone
                )

                VALUES (?, ?, ?)
              `)
              .run(
                slotId,
                name,
                phone
              );


          /*
            Αποθήκευση μόνιμου ιστορικού
            κράτησης.
          */

          db
            .prepare(`
              INSERT INTO booking_history
              (
                booking_id,
                name,
                phone,
                date,
                time,
                service,
                action
              )

              VALUES (
                ?,
                ?,
                ?,
                ?,
                ?,
                ?,
                'BOOKED'
              )
            `)
            .run(
              result.lastInsertRowid,
              name,
              phone,
              slot.date,
              slot.time,
              slot.service
            );
            premiumSetHistoryActor(isAdminBooking ? 'admin' : 'site');
            if (!isAdminBooking) apexSaveTerms(result.lastInsertRowid, phone);


          return {

            booking_id:
              result.lastInsertRowid,

            slot

          };

        });


      const result =
        transaction();


      res.json({

        ok: true,

        ...result

      });


    } catch (error) {

      res
        .status(409)
        .json({

          error:
            error.message ||
            "Δεν ήταν δυνατή η κράτηση."

        });

    }

  }
);


/* =========================================================
   ADMIN - UPCOMING SLOTS
========================================================= */

app.get(
  "/api/admin/slots",
  admin,
  (req, res) => {

    const now =
      getAthensNowParts();

    const currentDate =
      `${now.year}-${now.month}-${now.day}`;

    const currentTime =
      `${now.hour}:${now.minute}`;


    const rows =
      db
        .prepare(`
          SELECT

            s.id,

            s.date,

            s.time,

            s.service,

            COUNT(b.id)
              AS booking_count

          FROM slots s

          LEFT JOIN bookings b
            ON b.slot_id = s.id

          WHERE NOT (

            s.date < ?

            OR

            (
              s.date = ?

              AND

              s.time <= ?
            )

          )

          GROUP BY s.id

          ORDER BY
            s.date,
            s.time,
            s.service
        `)
        .all(
          currentDate,
          currentDate,
          currentTime
        );


    const result =
      rows.map(row => {

        const bookings =
          db
            .prepare(`
              SELECT

                id,

                name,

                phone,

                created_at

              FROM bookings

              WHERE slot_id = ?

              ORDER BY created_at
            `)
            .all(row.id);


        const capacity =
          row.service ===
          "Mini Group"
            ? 6
            : 1;


        return {

          ...row,

          closed: isClosedByAdmin(row.date, row.time),

          capacity,

          remaining:
            Math.max(
              capacity -
              bookings.length,
              0
            ),

          bookings

        };

      });


    res.json(
      result
    );

  }
);


/* =========================================================
   ADMIN - CREATE SLOT
   Compatibility endpoint
========================================================= */

app.post(
  "/api/admin/slots",
  admin,
  (req, res) => {

    const date =
      String(
        req.body?.date || ""
      ).trim();

    const time =
      String(
        req.body?.time || ""
      ).trim();

    const service =
      String(
        req.body?.service || ""
      ).trim();


    if (
      !date ||
      !time ||
      !SERVICES.includes(
        service
      )
    ) {

      return res
        .status(400)
        .json({

          error:
            "Συμπλήρωσε σωστά ημερομηνία, ώρα και υπηρεσία."

        });

    }


    try {

      const result =
        db
          .prepare(`
            INSERT INTO slots
            (
              date,
              time,
              service
            )

            VALUES (?, ?, ?)
          `)
          .run(
            date,
            time,
            service
          );


      res.json({

        ok: true,

        id:
          result.lastInsertRowid

      });


    } catch (error) {

      res
        .status(409)
        .json({

          error:
            "Υπάρχει ήδη αυτή η ώρα για τη συγκεκριμένη υπηρεσία."

        });

    }

  }
);


/* =========================================================
   ADMIN - DELETE AVAILABLE SLOT
========================================================= */

app.delete(
  "/api/admin/slots/:id",
  admin,
  (req, res) => {

    const id =
      Number(
        req.params.id
      );


    const booking =
      db
        .prepare(`
          SELECT id

          FROM bookings

          WHERE slot_id = ?

          LIMIT 1
        `)
        .get(id);


    if (booking) {

      return res
        .status(409)
        .json({

          error:
            "Η ώρα έχει ήδη κρατήσεις. Ακύρωσε πρώτα τα ραντεβού."

        });

    }


    db
      .prepare(`
        DELETE FROM slots
        WHERE id = ?
      `)
      .run(id);


    res.json({
      ok: true
    });

  }
);


/* =========================================================
   ADMIN - CANCEL BOOKING
========================================================= */

app.delete(
  "/api/admin/bookings/:id",
  admin,
  (req, res) => {

    const id =
      Number(
        req.params.id
      );


    /*
      Πρώτα βρίσκουμε
      τα στοιχεία της κράτησης.
    */

    const booking =
      db
        .prepare(`
          SELECT

            b.id,

            b.name,

            b.phone,

            s.date,

            s.time,

            s.service

          FROM bookings b

          JOIN slots s
            ON s.id = b.slot_id

          WHERE b.id = ?
        `)
        .get(id);

    const cancelReason = apexAdminReason(req);
    if (booking && !cancelReason) return res.status(400).json({ error: APEX_REASON_ERROR });

    if (!booking) {

      return res
        .status(404)
        .json({

          error:
            "Η κράτηση δεν βρέθηκε."

        });

    }


    /*
      ΣΗΜΑΝΤΙΚΟ:

      Δεν χάνουμε το ιστορικό.

      Πρώτα γράφουμε CANCELLED
      και μετά αφαιρούμε την ενεργή
      κράτηση.
    */

    const transaction =
      db.transaction(() => {

        db
          .prepare(`
            INSERT INTO booking_history
            (
              booking_id,
              name,
              phone,
              date,
              time,
              service,
              action
            )

            VALUES (
              ?,
              ?,
              ?,
              ?,
              ?,
              ?,
              'CANCELLED'
            )
          `)
          .run(
            booking.id,
            booking.name,
            booking.phone,
            booking.date,
            booking.time,
            booking.service
          );
          premiumSetHistoryActor('admin');
          {
            const hrs = (premiumAthensLocalToMs(booking.date, booking.time) - Date.now()) / 3600000;
            const wantCharge = String(req.query.charge ?? req.body?.charge ?? "") === "1";
            if (hrs < 3) db.prepare("UPDATE booking_history SET late_charge=? WHERE id=(SELECT MAX(id) FROM booking_history)").run(wantCharge ? 1 : 0);
          }
          db.prepare("UPDATE booking_history SET cancel_reason=? WHERE id=(SELECT MAX(id) FROM booking_history)").run(cancelReason);
          db.prepare("DELETE FROM booking_noshow WHERE booking_id=?").run(id);


        db
          .prepare(`
            DELETE FROM bookings

            WHERE id = ?
          `)
          .run(id);

      });


    transaction();


    res.json({

      ok: true,

      message:
        String(req.query.charge ?? "") === "1" ? "Η κράτηση ακυρώθηκε και χρεώνεται ως αργή ακύρωση." : "Η κράτηση ακυρώθηκε και αποθηκεύτηκε στο ιστορικό."

    });

  }
);


/* =========================================================
   ADMIN - FULL HISTORY
========================================================= */

app.get(
  "/api/admin/history",
  admin,
  (req, res) => {

    const rows =
      db
        .prepare(`
          SELECT

            id,

            booking_id,

            name,

            phone,

            date,

            time,

            service,

            action,

            cancel_reason,

            created_at

          FROM booking_history

          ORDER BY
            date DESC,
            time DESC,
            created_at DESC,
            id DESC
        `)
        .all();


    res.json(rows);

  }
);


/* =========================================================
   ADMIN - SUMMARY
========================================================= */

app.get(
  "/api/admin/summary",
  admin,
  (req, res) => {

    const now =
      getAthensNowParts();

    const today =
      `${now.year}-${now.month}-${now.day}`;


    const count =
      (sql, ...params) =>

        db
          .prepare(sql)
          .get(...params)
          .count;


    const todayBookings =
      count(
        `
        SELECT COUNT(*) count

        FROM bookings b

        JOIN slots s
          ON s.id = b.slot_id

        WHERE s.date = ?
        `,
        today
      );


    const todayMiniPeople =
      count(
        `
        SELECT COUNT(*) count

        FROM bookings b

        JOIN slots s
          ON s.id = b.slot_id

        WHERE s.date = ?

        AND s.service =
          'Mini Group'
        `,
        today
      );


    const todayPT =
      count(
        `
        SELECT COUNT(*) count

        FROM bookings b

        JOIN slots s
          ON s.id = b.slot_id

        WHERE s.date = ?

        AND s.service =
          'Personal Training'
        `,
        today
      );


    const totalBookings =
      count(`
        SELECT COUNT(*) count
        FROM bookings
      `);


    const totalMiniPeople =
      count(`
        SELECT COUNT(*) count

        FROM bookings b

        JOIN slots s
          ON s.id = b.slot_id

        WHERE s.service =
          'Mini Group'
      `);


    const totalCancellations =
      count(`
        SELECT COUNT(*) count

        FROM booking_history

        WHERE action =
          'CANCELLED'
      `);


    const uniqueCustomers =
      new Set(

        db
          .prepare(`
            SELECT
              name,
              phone

            FROM booking_history
          `)
          .all()

          .map(row =>
            normalizeName(
              row.name
            )

            +

            "|"

            +

            normalizePhone(
              row.phone
            )
          )

      ).size;


    const totalHistory =
      count(`
        SELECT COUNT(*) count
        FROM booking_history
      `);


    res.json({

      today,

      todayBookings,

      todayMiniPeople,

      todayPT,

      totalBookings,

      totalMiniPeople,

      uniqueCustomers,

      totalHistory,

      totalCancellations

    });

  }
);


/* =========================================================
   ADMIN - CUSTOMER PROFILE
========================================================= */

/*
  Επιστρέφει ΟΛΑ τα στοιχεία
  συγκεκριμένου πελάτη.

  Χρησιμοποιούμε όνομα + τηλέφωνο
  για να μην μπερδεύονται δύο άτομα
  με ίδιο όνομα.
*/

app.get(
  "/api/admin/customer",
  admin,
  (req, res) => {

    const name =
      String(
        req.query.name || ""
      ).trim();

    const phone =
      String(
        req.query.phone || ""
      ).trim();


    if (
      !name ||
      !phone
    ) {

      return res
        .status(400)
        .json({

          error:
            "Λείπουν στοιχεία πελάτη."

        });

    }


    const allHistory =
      db
        .prepare(`
          SELECT

            id,

            booking_id,

            name,

            phone,

            date,

            time,

            service,

            action,

            cancel_reason,

            created_at

          FROM booking_history

          ORDER BY
            date DESC,
            time DESC,
            created_at DESC,
            id DESC
        `)
        .all()
        .filter(row =>
          sameCustomer(
            row.name,
            row.phone,
            name,
            phone
          )
        );


    const active =
      db
        .prepare(`
          SELECT

            b.id,

            b.name,

            b.phone,

            s.date,

            s.time,

            s.service,

            b.created_at

          FROM bookings b

          JOIN slots s
            ON s.id = b.slot_id

          ORDER BY
            s.date,
            s.time
        `)
        .all()
        .filter(row =>
          sameCustomer(
            row.name,
            row.phone,
            name,
            phone
          )
        );


    const customerName =
      allHistory.length
        ? allHistory[0].name
        : name;


    const customerPhone =
      allHistory.length
        ? allHistory[0].phone
        : phone;


    res.json({

      customer: {

        name:
          customerName,

        phone:
          customerPhone

      },

      active,

      history:
        allHistory

    });

  }
);



/* =========================================================
   APEX PREMIUM TRAINING APP
   Uses the SAME /data/apex.db Persistent Volume.
   Existing booking rows are NEVER deleted or modified here.
========================================================= */

db.exec(`
  CREATE TABLE IF NOT EXISTS premium_clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_customer_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT,
    password_hash TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS premium_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES premium_clients(id),
    package_sessions INTEGER NOT NULL CHECK(package_sessions IN (8,12,16,24)),
    service_type TEXT CHECK(service_type IN ('Personal Training','Mini Group')),
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    sessions_used_override INTEGER,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS premium_subscription_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subscription_id INTEGER NOT NULL REFERENCES premium_subscriptions(id),
    event_type TEXT NOT NULL,
    details TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS premium_programs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    days_per_week INTEGER NOT NULL CHECK(days_per_week IN (2,3)),
    description TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS premium_program_exercises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER NOT NULL REFERENCES premium_programs(id),
    day_no INTEGER NOT NULL,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    sets TEXT,
    reps TEXT,
    target_weight TEXT,
    rest TEXT,
    tempo TEXT,
    notes TEXT,
    video_url TEXT,
    image_url TEXT
  );

  CREATE TABLE IF NOT EXISTS premium_client_programs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES premium_clients(id),
    program_id INTEGER NOT NULL REFERENCES premium_programs(id),
    assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS premium_workouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES premium_clients(id),
    program_id INTEGER,
    day_no INTEGER,
    workout_date TEXT NOT NULL,
    booking_source_id INTEGER,
    completed INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS premium_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    details TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

// Safe schema migrations for existing /data/apex.db.
// These additions do NOT delete or overwrite existing bookings/customers.

// Ποιος έκανε την κράτηση/ακύρωση (site, app, admin, client) για πλήρες ιστορικό
function premiumSetHistoryActor(actor) {
  try { db.prepare("UPDATE booking_history SET actor=? WHERE id=(SELECT MAX(id) FROM booking_history)").run(String(actor || "")); } catch (e) {}
}
/* =========================================================
   ΠΡΟΣΤΑΣΙΑ: όροι, μαύρη λίστα, «Δεν ήρθε», αργή ακύρωση,
   όριο ανοιχτών ραντεβού, μία δοκιμαστική ανά κινητό.
========================================================= */
const APEX_TERMS_VERSION = "2026-12c";
const APEX_TERMS = [
  "Ακύρωση έως 3 ώρες πριν από την προπόνηση. Αργότερη ακύρωση ή μη εμφάνιση χρεώνεται ως κανονική προπόνηση.",
  "Προσέλευση το αργότερο 5 λεπτά πριν από την ώρα του ραντεβού.",
  "Σε περίπτωση καθυστέρησης, το ραντεβού μεταφέρεται σε άλλη ελεύθερη ώρα της ίδιας ημέρας, εφόσον είναι εφικτό. Αν δεν είναι, το ραντεβού χάνεται και χρεώνεται.",
  "Τα ραντεβού τελειώνουν αυστηρά στην προκαθορισμένη ώρα, ακόμα κι αν υπάρξει καθυστέρηση.",
  "Διατηρούμε τον χώρο καθαρό: ό,τι χρησιμοποιείται επιστρέφεται στη θέση του και καθαρίζεται μετά τη χρήση.",
  "Το πακέτο κλείνει με τη λήξη της ημερομηνίας του ή μόλις ολοκληρωθούν οι προπονήσεις του, όποιο έρθει πρώτο. Μετά δεν γίνονται κρατήσεις μέχρι την ανανέωση.",
  "Σε κάθε πακέτο ισχύουν έως 2 ακυρώσεις χωρίς χρέωση. Από την 3η ακύρωση και μετά η προπόνηση χρεώνεται.",
  "2 μη εμφανίσεις («Δεν ήρθε») μέσα σε 30 ημέρες κλειδώνουν την online κράτηση μέχρι να επικοινωνήσεις με το APEX.",
  "Αν το πακέτο δεν εξοφληθεί μέσα σε 3 ημέρες από την έναρξή του, η online κράτηση κλειδώνει μέχρι την πληρωμή.",
  "Οι παραπάνω κανόνες δεν αλλάζουν ούτε με μήνυμα ούτε με τηλέφωνο."
];
const APEX_FREE_CANCELS = 2;
const APEX_CANCEL_RULE_FROM = "2026-12-17 15:00:00"; // UTC // μετράνε μόνο ακυρώσεις μετά την εφαρμογή του κανόνα
const APEX_NOSHOW_BLOCK = 2, APEX_NOSHOW_DAYS = 30;
const APEX_UNPAID_DAYS = 3;

const APEX_MAX_OPEN_BOOKINGS = 3;
app.locals.apexTerms = { version: APEX_TERMS_VERSION, list: APEX_TERMS };
db.exec(`
  CREATE TABLE IF NOT EXISTS booking_noshow (
    booking_id INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS blocked_phones (
    phone_key TEXT PRIMARY KEY,
    phone TEXT,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS booking_terms (
    booking_id INTEGER PRIMARY KEY,
    phone TEXT,
    version TEXT,
    accepted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);
try {
  const hc = db.prepare("PRAGMA table_info(booking_history)").all().map(c => c.name);
  if (!hc.includes("late_charge")) db.exec("ALTER TABLE booking_history ADD COLUMN late_charge INTEGER");
  if (!hc.includes("cancel_reason")) db.exec("ALTER TABLE booking_history ADD COLUMN cancel_reason TEXT");
} catch (e) {}

function apexIsBlocked(phone) {
  const k = normalizePhone(phone);
  return !!(k && db.prepare("SELECT 1 FROM blocked_phones WHERE phone_key=?").get(k));
}
function apexOpenBookingsForPhone(phone) {
  const k = normalizePhone(phone);
  const now = Date.now();
  return db.prepare(`
    SELECT b.phone, s.date, s.time FROM bookings b JOIN slots s ON s.id=b.slot_id WHERE s.date >= ?
  `).all(premiumTodayString()).filter(b => normalizePhone(b.phone) === k && premiumAthensLocalToMs(b.date, b.time) > now).length;
}
// Δοκιμαστική έχει χρησιμοποιηθεί αν υπάρχει κράτηση που δεν ακυρώθηκε.
function apexTrialUsed(phone) {
  const k = normalizePhone(phone);
  const rows = db.prepare("SELECT booking_id, phone, action FROM booking_history WHERE action IN ('BOOKED','CANCELLED')").all()
    .filter(r => normalizePhone(r.phone) === k);
  const cancelled = new Set(rows.filter(r => r.action === "CANCELLED").map(r => Number(r.booking_id)));
  return rows.some(r => r.action === "BOOKED" && !cancelled.has(Number(r.booking_id)));
}
function apexTermsAccepted(body) {
  const v = body?.accept_terms;
  return v === true || v === 1 || v === "1" || v === "true";
}
function apexSaveTerms(bookingId, phone) {
  try { db.prepare("INSERT OR REPLACE INTO booking_terms(booking_id,phone,version) VALUES(?,?,?)").run(Number(bookingId), String(phone || ""), APEX_TERMS_VERSION); } catch (e) {}
}
const APEX_BLOCKED_MSG = "Δεν είναι δυνατή η online κράτηση. Επικοινώνησε με το APEX στο 694 382 0715.";
const APEX_MAX_MSG = `Μπορείς να έχεις έως ${APEX_MAX_OPEN_BOOKINGS} ανοιχτά ραντεβού. Όταν ολοκληρωθεί ή ακυρωθεί κάποιο, μπορείς να κλείσεις νέο.`;
const APEX_TRIAL_MSG = "Έχεις ήδη κάνει τη δοκιμαστική σου προπόνηση. Για νέα κράτηση χρειάζεται ενεργό πακέτο. Κάλεσε στο 694 382 0715.";
const APEX_TERMS_MSG = "Για να κλείσεις ραντεβού πρέπει να αποδεχτείς τους όρους.";

/* Λίστα πελατών για γρήγορη κράτηση από τον admin */
app.get("/api/admin/contacts", admin, (req, res) => {
  const map = new Map();
  const put = (name, phone, extra) => {
    const key = normalizePhone(phone || ""); if (!key || key.length < 10) return;
    const cur = map.get(key) || { key, name: "", phone: String(phone || "").trim(), email: "", member: false, visits: 0, last: "", service: "" };
    Object.assign(cur, extra(cur));
    if (!cur.name && name) cur.name = String(name).trim();
    map.set(key, cur);
  };
  try {
    const today = premiumTodayString();
    for (const c of db.prepare(`SELECT c.id,c.name,c.phone,c.email,
        (SELECT ps.service_type FROM premium_subscriptions ps WHERE ps.client_id=c.id AND ps.active=1 AND ps.end_date>=? ORDER BY ps.end_date DESC LIMIT 1) AS pkg
        FROM premium_clients c WHERE c.deleted=0`).all(today))
      put(c.name, c.phone, () => ({ name: String(c.name || "").trim(), phone: String(c.phone || "").trim(), email: c.email || "", member: !!c.pkg, pkg: c.pkg || "", id: c.id }));
  } catch (e) {}
  const rows = db.prepare(`SELECT name, phone, date, service FROM booking_history WHERE action='BOOKED'
    UNION ALL SELECT b.name, b.phone, s.date, s.service FROM bookings b JOIN slots s ON s.id=b.slot_id
    ORDER BY date DESC`).all();
  const seen = new Set();
  for (const r of rows) {
    put(r.name, r.phone, cur => {
      const k = normalizePhone(r.phone) + "|" + r.date + "|" + r.service;
      const o = {};
      if (!seen.has(k)) { seen.add(k); o.visits = cur.visits + 1; }
      if (!cur.last || r.date > cur.last) { o.last = r.date; o.service = r.service; }
      return o;
    });
  }
  const blocked = new Set(db.prepare("SELECT phone_key FROM blocked_phones").all().map(r => r.phone_key));
  const list = [...map.values()].map(c => ({ ...c, blocked: blocked.has(c.key) }))
    .sort((a, b) => (b.member - a.member) || (b.last || "").localeCompare(a.last || "") || a.name.localeCompare(b.name, "el"));
  res.json(list);
});
app.get("/api/terms", (req, res) => res.json({version: APEX_TERMS_VERSION, terms: APEX_TERMS}));

// Μαύρη λίστα
app.get("/api/admin/blocked", admin, (req, res) => {
  res.json(db.prepare("SELECT * FROM blocked_phones ORDER BY created_at DESC").all());
});
app.post("/api/admin/blocked", admin, (req, res) => {
  const phone = String(req.body?.phone || "").trim();
  const k = normalizePhone(phone);
  if (!k || k.length < 10) return res.status(400).json({error:"Γράψε σωστό κινητό."});
  db.prepare("INSERT OR REPLACE INTO blocked_phones(phone_key,phone,note) VALUES(?,?,?)").run(k, phone, String(req.body?.note || "").slice(0, 200));
  res.json({ok:true, message:"Το κινητό μπλοκαρίστηκε."});
});
app.delete("/api/admin/blocked/:key", admin, (req, res) => {
  db.prepare("DELETE FROM blocked_phones WHERE phone_key=?").run(normalizePhone(req.params.key) || String(req.params.key));
  res.json({ok:true, message:"Το κινητό ξεμπλοκαρίστηκε."});
});

// «Δεν ήρθε»
app.post("/api/admin/bookings/:id/noshow", admin, (req, res) => {
  const id = Number(req.params.id);
  const b = db.prepare("SELECT b.id, s.date, s.time FROM bookings b JOIN slots s ON s.id=b.slot_id WHERE b.id=?").get(id);
  if (!b) return res.status(404).json({error:"Η κράτηση δεν βρέθηκε."});
  if (premiumAthensLocalToMs(b.date, b.time) > Date.now()) return res.status(409).json({error:"Το «Δεν ήρθε» μπαίνει μόνο αφού περάσει η ώρα του ραντεβού."});
  const on = !(req.body?.on === false || req.body?.on === 0 || req.body?.on === "0");
  if (on) db.prepare("INSERT OR IGNORE INTO booking_noshow(booking_id) VALUES(?)").run(id);
  else db.prepare("DELETE FROM booking_noshow WHERE booking_id=?").run(id);
  try { db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)").run(on ? "NO_SHOW" : "NO_SHOW_UNDO", "booking", String(id), JSON.stringify({reason: apexAdminReason(req) || null})); } catch (e) {}
  const excused = req.body?.excused === true || req.body?.excused === 1;
  let autoBlocked = null;
  if (on && !excused) {
    const ph = db.prepare("SELECT phone FROM bookings WHERE id=?").get(id)?.phone;
    try { autoBlocked = apexNoShowAutoBlock(ph); } catch (e) {}
  }
  if (autoBlocked) return res.json({ok:true, auto_blocked:true, message:`Σημειώθηκε «Δεν ήρθε». Είναι το ${autoBlocked}ο σε 30 ημέρες — η online κράτηση μπλοκαρίστηκε αυτόματα.`});
  res.json({ok:true, message: on ? "Σημειώθηκε «Δεν ήρθε». Η προπόνηση χρεώνεται." : "Αφαιρέθηκε το «Δεν ήρθε»."});
});

// Ραντεβού που πέρασαν (σήμερα και χθες) για γρήγορο «Δεν ήρθε»
app.get("/api/admin/recent-bookings", admin, (req, res) => {
  const today = premiumTodayString();
  const y = new Date(Date.parse(today + "T00:00:00Z") - 864e5).toISOString().slice(0, 10);
  const now = Date.now();
  const rows = db.prepare(`
    SELECT b.id, b.name, b.phone, s.date, s.time, s.service, (n.booking_id IS NOT NULL) AS no_show
    FROM bookings b JOIN slots s ON s.id=b.slot_id LEFT JOIN booking_noshow n ON n.booking_id=b.id
    WHERE s.date BETWEEN ? AND ? ORDER BY s.date DESC, s.time DESC
  `).all(y, today).filter(r => premiumAthensLocalToMs(r.date, r.time) <= now);
  res.json(rows.map(r => ({...r, no_show: !!r.no_show})));
});

// Admin removals/cancellations need a written serious reason.
function apexAdminReason(req) {
  const r = String(req.body?.reason ?? req.query?.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  return r.length >= 4 ? r : "";
}
const APEX_REASON_ERROR = "Γράψε αιτιολογία (π.χ. «Ασθένεια — ήταν άρρωστη»). Η αφαίρεση γίνεται μόνο για σοβαρό λόγο.";

function premiumEnsureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

premiumEnsureColumn("premium_clients", "booking_name", "TEXT");
premiumEnsureColumn("booking_history", "actor", "TEXT");
premiumEnsureColumn("premium_clients", "deleted", "INTEGER NOT NULL DEFAULT 0");
premiumEnsureColumn("premium_clients", "manual_name", "INTEGER NOT NULL DEFAULT 0");

// Keep legacy subscription data and history while expanding package sizes and
// storing the service category. Legacy categories remain NULL until Admin sets them.
{
  const subscriptionSchema = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='premium_subscriptions'"
  ).get()?.sql || "";
  const compactSchema = subscriptionSchema.replace(/\s+/g, "").toLowerCase();
  const columns = db.pragma("table_info(premium_subscriptions)");
  const hasServiceType = columns.some(column => column.name === "service_type");
  if (!compactSchema.includes("in(8,12,16,24)") || !hasServiceType) {
    db.pragma("foreign_keys = OFF");
    try {
      const migrateSubscriptions = db.transaction(() => {
        db.exec(`
          CREATE TABLE premium_subscriptions_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER NOT NULL REFERENCES premium_clients(id),
            package_sessions INTEGER NOT NULL CHECK(package_sessions IN (8,12,16,24)),
            service_type TEXT CHECK(service_type IN ('Personal Training','Mini Group')),
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL,
            sessions_used_override INTEGER,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          )
        `);
        const serviceTypeSource = hasServiceType ? "service_type" : "NULL";
        db.exec(`
          INSERT INTO premium_subscriptions_new
          (id,client_id,package_sessions,service_type,start_date,end_date,sessions_used_override,active,created_at)
          SELECT id,client_id,package_sessions,${serviceTypeSource},start_date,end_date,sessions_used_override,active,created_at
          FROM premium_subscriptions
        `);
        db.exec("DROP TABLE premium_subscriptions");
        db.exec("ALTER TABLE premium_subscriptions_new RENAME TO premium_subscriptions");
      });
      migrateSubscriptions();
    } finally {
      db.pragma("foreign_keys = ON");
    }
  }
}

// Payment status per package (set only by Admin).
{
  const cols = db.pragma("table_info(premium_subscriptions)").map(c => c.name);
  if (!cols.includes("paid")) db.exec("ALTER TABLE premium_subscriptions ADD COLUMN paid INTEGER NOT NULL DEFAULT 0");
  if (!cols.includes("paid_at")) db.exec("ALTER TABLE premium_subscriptions ADD COLUMN paid_at TEXT");
  if (!cols.includes("paid_amount")) db.exec("ALTER TABLE premium_subscriptions ADD COLUMN paid_amount REAL");
  if (!cols.includes("paid_method")) db.exec("ALTER TABLE premium_subscriptions ADD COLUMN paid_method TEXT");
}
{
  const ccols = db.pragma("table_info(premium_clients)").map(c => c.name);
  if (!ccols.includes("auto_renew")) db.exec("ALTER TABLE premium_clients ADD COLUMN auto_renew INTEGER NOT NULL DEFAULT 1");
}

db.exec(`
  CREATE TABLE IF NOT EXISTS premium_manual_attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES premium_clients(id),
    attendance_date TEXT NOT NULL,
    attendance_time TEXT,
    service TEXT NOT NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

// Admin corrections: keep the original booking/history, but exclude a
// wrongly charged completed booking from package usage.
db.exec(`
  CREATE TABLE IF NOT EXISTS premium_booking_charge_exclusions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES premium_clients(id),
    booking_id INTEGER NOT NULL,
    reason TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

// Manual-visit charge corrections keep the visit record and its audit trail.
db.exec(`
  CREATE TABLE IF NOT EXISTS premium_manual_charge_exclusions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES premium_clients(id),
    attendance_id INTEGER NOT NULL,
    reason TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

db.prepare("UPDATE premium_clients SET booking_name=name WHERE booking_name IS NULL OR booking_name='' ").run();

// Keep historical names linked to the profile after an Admin rename.
db.exec(`
  CREATE TABLE IF NOT EXISTS premium_client_name_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES premium_clients(id),
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(client_id, normalized_name)
  );
  CREATE INDEX IF NOT EXISTS idx_premium_client_name_history_lookup
    ON premium_client_name_history(client_id, normalized_name);
`);
const rememberClientName = db.prepare(`
  INSERT OR IGNORE INTO premium_client_name_history(client_id,name,normalized_name)
  VALUES(?,?,?)
`);
for (const client of db.prepare("SELECT id,name,booking_name,booking_customer_key FROM premium_clients").all()) {
  const keySeparator = String(client.booking_customer_key || "").lastIndexOf("|");
  const originalKeyName = keySeparator > 0 ? client.booking_customer_key.slice(0, keySeparator) : null;
  for (const name of [client.name, client.booking_name, originalKeyName]) {
    const normalized = normalizeName(name);
    if (normalized) rememberClientName.run(client.id, String(name).trim(), normalized);
  }
}
function premiumClientNameKeys(client) {
  const names = new Set([client?.name, client?.booking_name].filter(Boolean).map(normalizeName));
  if (client?.id) {
    for (const row of db.prepare("SELECT normalized_name FROM premium_client_name_history WHERE client_id=?").all(client.id)) names.add(row.normalized_name);
  }
  return names;
}


/* Ταίριασμα κράτησης με μέλος: πάντα με το τηλέφωνο.
   Αν το τηλέφωνο ανήκει σε ένα μόνο μέλος, η κράτηση είναι δική του
   όπως κι αν γράφτηκε το όνομα (τόνοι, κεφαλαία, σειρά, υποκοριστικό).
   Αν το τηλέφωνο το μοιράζονται πολλά μέλη (π.χ. οικογένεια), συγκρίνεται
   το όνομα χωρίς τόνους και ανεξάρτητα από τη σειρά των λέξεων. */
function premiumLooseName(value) {
  return String(value || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("el-GR").replace(/ς/g, "σ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/).filter(Boolean).sort().join(" ");
}
function premiumIsRealMember(p) {
  if (!p) return false;
  if (p.password_hash) return true;
  try { return !!db.prepare("SELECT 1 FROM premium_subscriptions WHERE client_id=? LIMIT 1").get(p.id); } catch (e) { return false; }
}
// Προφίλ ενός τηλεφώνου. Οι αυτόματοι φάκελοι (χωρίς κωδικό και χωρίς πακέτο)
// δεν μετράνε όταν υπάρχει πραγματικό μέλος με το ίδιο τηλέφωνο.
let premiumProfilesCache = { at: 0, map: new Map() };
function premiumProfilesForPhone(phone) {
  const wanted = normalizePhone(phone);
  if (!wanted) return [];
  const nowMs = Date.now();
  if (nowMs - premiumProfilesCache.at > 1500) premiumProfilesCache = { at: nowMs, map: new Map() };
  if (premiumProfilesCache.map.has(wanted)) return premiumProfilesCache.map.get(wanted);
  const result = premiumProfilesForPhoneRaw(wanted);
  premiumProfilesCache.map.set(wanted, result);
  return result;
}
function premiumProfilesForPhoneRaw(wanted) {
  const all = db.prepare("SELECT * FROM premium_clients WHERE deleted=0").all()
    .filter(row => normalizePhone(row.phone) === wanted);
  const real = all.filter(premiumIsRealMember);
  return real.length ? real : all;
}
function premiumBookingBelongsTo(client, booking, clientNames) {
  if (!client || !booking) return false;
  if (normalizePhone(booking.phone) !== normalizePhone(client.phone)) return false;
  const names = clientNames || premiumClientNameKeys(client);
  const profiles = premiumProfilesForPhone(client.phone);
  const iAmListed = profiles.some(p => p.id === client.id);
  if (!iAmListed) return names.has(normalizeName(booking.name)); // αυτόματος φάκελος
  if (names.has(normalizeName(booking.name))) return true;
  if (profiles.length <= 1) return true;
  const loose = premiumLooseName(booking.name);
  const mine = [...names].map(premiumLooseName);
  if (mine.includes(loose)) return true;
  // μοιρασμένο τηλέφωνο: αν το όνομα δεν ταιριάζει με κανένα άλλο μέλος, πάει στο πρώτο μικρό όνομα που ταιριάζει
  const others = profiles.filter(p => p.id !== client.id);
  if (others.some(o => [...premiumClientNameKeys(o)].map(premiumLooseName).includes(loose))) return false;
  const first = loose.split(" ");
  return mine.some(n => n.split(" ").some(w => w.length > 2 && first.includes(w))) &&
    !others.some(o => [...premiumClientNameKeys(o)].map(premiumLooseName).some(n => n.split(" ").some(w => w.length > 2 && first.includes(w))));
}

function premiumCustomerKey(name, phone) {
  return normalizeName(name) + "|" + normalizePhone(phone);
}

// Returns the Admin-designated name for a phone number, if one exists.
// manual_name=1 is set only when the Admin explicitly saves a name.
function premiumCanonicalBookingName(phone, submittedName) {
  const wantedPhone = normalizePhone(phone);
  if (!wantedPhone) return String(submittedName || "").trim();

  const designated = db.prepare(`
    SELECT name, phone
    FROM premium_clients
    WHERE deleted=0 AND manual_name=1
    ORDER BY updated_at DESC, id DESC
  `).all().find(row => normalizePhone(row.phone) === wantedPhone);

  if (designated?.name) return designated.name;
  const profiles = premiumProfilesForPhone(phone);
  if (profiles.length === 1) return profiles[0].name;
  if (profiles.length > 1) {
    const fake = { name: submittedName, phone };
    const owner = profiles.find(p => premiumBookingBelongsTo(p, fake));
    if (owner) return owner.name;
  }
  return String(submittedName || "").trim();
}

function premiumHashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

function premiumVerifyPassword(password, stored) {
  if (!stored || !stored.startsWith("scrypt$")) return false;
  const parts = stored.split("$");
  if (parts.length !== 3) return false;
  const derived = crypto.scryptSync(String(password), parts[1], 64);
  const expected = Buffer.from(parts[2], "hex");
  return expected.length === derived.length && crypto.timingSafeEqual(derived, expected);
}

function premiumAthensLocalToMs(date, time) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Athens",
    timeZoneName: "shortOffset",
    hour: "2-digit",
    minute: "2-digit"
  });
  const parts = fmt.formatToParts(new Date(guess));
  const tz = parts.find(p => p.type === "timeZoneName")?.value || "GMT+2";
  const m = tz.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const offsetMinutes = m
    ? (Number(m[2]) * 60 + Number(m[3] || 0)) * (m[1] === "-" ? -1 : 1)
    : 120;
  return guess - offsetMinutes * 60000;
}

function premiumUtcSqlToMs(value) {
  if (!value) return NaN;
  const s = String(value);
  return Date.parse(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)
      ? s.replace(" ", "T") + "Z"
      : s
  );
}

function premiumNowMs() {
  return Date.now();
}

/*
  Subscription usage rules:
  1) Active booking in the subscription period counts once its appointment has passed.
  2) A cancelled booking counts ONLY when cancellation happened less than 24 hours
     before the appointment.
  3) Cancellation 24+ hours before does not count.
  4) The original BOOKED history row is not counted separately from CANCELLED.
*/

function premiumBookedBy(bookingId) {
  try { return db.prepare("SELECT actor FROM booking_history WHERE booking_id=? AND action='BOOKED' ORDER BY id DESC LIMIT 1").get(bookingId)?.actor || null; } catch (e) { return null; }
}
function premiumBookedAt(bookingId) {
  try { return db.prepare("SELECT created_at FROM booking_history WHERE booking_id=? AND action='BOOKED' ORDER BY id DESC LIMIT 1").get(bookingId)?.created_at || null; } catch (e) { return null; }
}
function premiumBookingUsage(client, subscription, endOverride) {
  if (!client || !subscription) return [];

  const now = premiumNowMs();
  const start = subscription.start_date;
  const end = endOverride || subscription.end_date;
  const clientNames = premiumClientNameKeys(client);

  // Stable name aliases keep past booking rows connected after a rename.
  const activeCandidates = db.prepare(`
    SELECT
      b.id AS booking_id,
      b.name,
      b.phone,
      s.date,
      s.time,
      s.service,
      b.created_at
    FROM bookings b
    JOIN slots s ON s.id = b.slot_id
    WHERE s.date BETWEEN ? AND ?
    ORDER BY s.date, s.time
  `).all(start, end);

  // A package counts only its own service (Mini Group package -> Mini Group rows).
  const pkgService = subscription.service_type || null;
  const sameService = r => !pkgService || r.service === pkgService;
  const active = activeCandidates.filter(b => sameService(b) && premiumBookingBelongsTo(client, b, clientNames));

  const cancelledCandidates = db.prepare(`
    SELECT
      booking_id,
      name,
      phone,
      date,
      time,
      service,
      actor,
      late_charge,
      cancel_reason,
      created_at AS cancelled_at
    FROM booking_history
    WHERE action = 'CANCELLED'
      AND date BETWEEN ? AND ?
    ORDER BY date, time
  `).all(start, end);

  const cancelled = cancelledCandidates.filter(c => sameService(c) && premiumBookingBelongsTo(client, c, clientNames));

  const exclusionReason = new Map(
    db.prepare(`
      SELECT booking_id, reason
      FROM premium_booking_charge_exclusions
      WHERE client_id=? AND active=1 ORDER BY id
    `).all(client.id).map(r => [Number(r.booking_id), String(r.reason || "").trim()])
  );
  const excludedBookingIds = new Set(exclusionReason.keys());
  const why = id => { const r = exclusionReason.get(Number(id)); return r ? ` Αιτιολογία: ${r}` : ""; };

  const result = [];

  const noShowIds = new Set(db.prepare("SELECT booking_id FROM booking_noshow").all().map(r => Number(r.booking_id)));
  for (const b of active) {
    const appointmentMs = premiumAthensLocalToMs(b.date, b.time);
    if (appointmentMs <= now && noShowIds.has(Number(b.booking_id))) {
      const excluded = excludedBookingIds.has(Number(b.booking_id));
      result.push({
        source: "BOOKING",
        booking_id: b.booking_id,
        date: b.date,
        time: b.time,
        service: b.service,
        booked_at: b.created_at, booked_by: premiumBookedBy(b.booking_id),
        status: "NO_SHOW",
        no_show: true,
        counted: !excluded,
        charge_removed: excluded,
        admin_reason: excluded ? exclusionReason.get(Number(b.booking_id)) || "" : "",
        reason: excluded ? "Δεν ήρθε — χωρίς χρέωση." + why(b.booking_id) : "Δεν ήρθε — χρεώνεται."
      });
      continue;
    }
    if (appointmentMs <= now) {
      const excluded = excludedBookingIds.has(Number(b.booking_id));
      result.push({
        source: "BOOKING",
        booking_id: b.booking_id,
        date: b.date,
        time: b.time,
        service: b.service,
        booked_at: b.created_at, booked_by: premiumBookedBy(b.booking_id),
        status: excluded ? "COMPLETED_BOOKING_CORRECTED" : "COMPLETED_BOOKING",
        counted: !excluded,
        charge_removed: excluded,
        admin_reason: excluded ? exclusionReason.get(Number(b.booking_id)) || "" : "",
        reason: excluded
          ? "Η χρέωση αφαιρέθηκε από το APEX." + why(b.booking_id)
          : "Το ραντεβού πέρασε και δεν ακυρώθηκε."
      });
    } else {
      result.push({
        source: "BOOKING",
        booking_id: b.booking_id,
        date: b.date,
        time: b.time,
        service: b.service,
        booked_at: b.created_at, booked_by: premiumBookedBy(b.booking_id),
        status: "UPCOMING",
        counted: false,
        reason: "Κλεισμένο ραντεβού — έχει ήδη αφαιρεθεί από το υπόλοιπο. Αν ακυρωθεί έως 3 ώρες πριν, επιστρέφει."
      });
    }
  }

  for (const c of cancelled) {
    const appointmentMs = premiumAthensLocalToMs(c.date, c.time);
    const cancelledMs = premiumUtcSqlToMs(c.cancelled_at);
    const hoursBefore = (appointmentMs - cancelledMs) / 3600000;

    result.push({
      source: "BOOKING_HISTORY",
      booking_id: c.booking_id,
      date: c.date,
      time: c.time,
      service: c.service,
      cancelled_at: c.cancelled_at, cancelled_by: c.actor || null,
      booked_at: premiumBookedAt(c.booking_id), booked_by: premiumBookedBy(c.booking_id),
      status: Number(c.late_charge) === 1 ? "LATE_CANCEL" : "CANCELLED",
      counted: Number(c.late_charge) === 1 && !excludedBookingIds.has(Number(c.booking_id)),
      charge_removed: Number(c.late_charge) === 1 && excludedBookingIds.has(Number(c.booking_id)),
      late_cancel: Number(c.late_charge) === 1,
      cancellation_hours_before: Number.isFinite(hoursBefore) ? Number(hoursBefore.toFixed(2)) : null,
      cancel_reason: c.cancel_reason || "",
      over_limit_cancel: /^Πάνω από/.test(String(c.cancel_reason || "")),
      admin_reason: excludedBookingIds.has(Number(c.booking_id)) ? exclusionReason.get(Number(c.booking_id)) || "" : (c.cancel_reason || ""),
      reason: /^Πάνω από/.test(String(c.cancel_reason || ""))
        ? (excludedBookingIds.has(Number(c.booking_id)) ? "Ακύρωση πάνω από το όριο — χωρίς χρέωση." + why(c.booking_id) : `Ακύρωση πάνω από το όριο των ${APEX_FREE_CANCELS} στο πακέτο — χρεώνεται.`)
        : (Number(c.late_charge) === 1
        ? (excludedBookingIds.has(Number(c.booking_id)) ? "Αργή ακύρωση — χωρίς χρέωση." + why(c.booking_id) : "Αργή ακύρωση (κάτω από 3 ώρες) — χρεώνεται.")
        : "Το ραντεβού ακυρώθηκε — δεν χρεώνεται.") + (c.cancel_reason ? ` Αιτιολογία ακύρωσης: ${c.cancel_reason}` : "")
    });
  }

  return result.sort((a,b) => (`${b.date} ${b.time}`).localeCompare(`${a.date} ${a.time}`));
}

function premiumUpcomingBookings(client) {
  if (!client) return [];

  const now = premiumNowMs();
  const clientNames = premiumClientNameKeys(client);

  const rows = db.prepare(`
    SELECT
      b.id AS booking_id,
      b.name,
      b.phone,
      s.date,
      s.time,
      s.service
    FROM bookings b
    JOIN slots s ON s.id = b.slot_id
    ORDER BY s.date, s.time
  `).all();

  return rows
    .filter(b => premiumBookingBelongsTo(client, b, clientNames))
    .filter(b => premiumAthensLocalToMs(b.date, b.time) > now)
    .map(b => {
      const appointmentMs = premiumAthensLocalToMs(b.date, b.time);
      const hoursBefore = (appointmentMs - now) / 3600000;
      return {
        booking_id: b.booking_id,
        date: b.date,
        time: b.time,
        service: b.service,
        status: "UPCOMING",
        hours_before: Number(hoursBefore.toFixed(2)),
        can_cancel: hoursBefore > 3
      };
    });
}


function premiumFindClientByPhoneAndPassword(phone, password) {
  const wanted = normalizePhone(phone);
  if (!wanted || !password) return null;

  const rows = db.prepare(`
    SELECT * FROM premium_clients
    WHERE deleted=0
  `).all();

  for (const client of rows) {
    if (normalizePhone(client.phone) !== wanted) continue;
    if (premiumVerifyPassword(password, client.password_hash)) return client;
  }
  return null;
}

function premiumTodayString() {
  const now = getAthensNowParts();
  return `${now.year}-${now.month}-${now.day}`;
}

function premiumTrialBookingsToday(phone) {
  const wanted = normalizePhone(phone);
  const rows = db.prepare(`
    SELECT h.booking_id, h.phone
    FROM booking_history h
    WHERE h.action='BOOKED' AND h.date=?
  `).all(premiumTodayString());

  return rows.filter(r => normalizePhone(r.phone) === wanted).length;
}

function premiumHasAnyBooking(phone) {
  const wanted = normalizePhone(phone);
  const row = db.prepare(`
    SELECT phone FROM booking_history
    WHERE action='BOOKED'
  `).all().find(r => normalizePhone(r.phone) === wanted);
  return !!row;
}

function premiumUpcomingBookingCount(client) {
  if (!client) return 0;
  const now = premiumNowMs();
  const rows = db.prepare(`
    SELECT b.id, b.phone, b.name, s.date, s.time
    FROM bookings b
    JOIN slots s ON s.id=b.slot_id
    WHERE s.date >= ?
  `).all(premiumTodayString());

  return rows.filter(b =>
    normalizePhone(b.phone) === normalizePhone(client.phone) &&
    premiumAthensLocalToMs(b.date, b.time) > now
  ).length;
}

// Κράτηση μέλους: μόνο μέσα στις ημερομηνίες του πακέτου και μέχρι τον αριθμό
// προπονήσεων (ολοκληρωμένες + ήδη κλεισμένες). Ο admin δεν περιορίζεται.
function apexAddDaysYmd(ymd, n) {
  return new Date(Date.parse(String(ymd).slice(0, 10) + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
}
// Δωρεάν ακυρώσεις πελάτη που έχουν γίνει μέσα στο τρέχον πακέτο.
function apexFreeCancelsUsed(clientId, subArg) {
  const client = db.prepare("SELECT * FROM premium_clients WHERE id=?").get(clientId);
  const sub = subArg || premiumSubscription(clientId);
  if (!client || !sub) return 0;
  const rows = db.prepare(`SELECT booking_id,name,phone,date,time,service,actor,late_charge FROM booking_history
    WHERE action='CANCELLED' AND date BETWEEN ? AND ? AND created_at >= ?`).all(sub.start_date, sub.end_date, APEX_CANCEL_RULE_FROM);
  return rows.filter(r => r.actor !== "admin" && Number(r.late_charge) !== 1 && premiumBookingBelongsTo(client, r)).length;
}
// Κλείδωμα online κράτησης: απλήρωτο πακέτο πάνω από 3 ημέρες.
function apexMemberLock(clientId, subArg) {
  const sub = subArg || premiumSubscription(clientId);
  if (!sub || sub.paid) return null;
  const from = [sub.start_date, String(sub.created_at || "").slice(0, 10)].filter(Boolean).sort().pop();
  const due = apexAddDaysYmd(from, APEX_UNPAID_DAYS);
  if (premiumTodayString() > due) return "Η online κράτηση κλείδωσε γιατί το πακέτο σου δεν έχει εξοφληθεί (προθεσμία 3 ημέρες από την έναρξη). Μόλις γίνει η πληρωμή ανοίγει ξανά.";
  return null;
}
// 2 «Δεν ήρθε» (με χρέωση) μέσα σε 30 ημέρες -> αυτόματο μπλοκάρισμα online κράτησης.
function apexNoShowAutoBlock(phone) {
  const k = normalizePhone(phone);
  if (!k || k.length < 10) return null;
  const since = apexAddDaysYmd(premiumTodayString(), -APEX_NOSHOW_DAYS);
  const excluded = new Set(db.prepare("SELECT booking_id FROM premium_booking_charge_exclusions WHERE active=1").all().map(r => Number(r.booking_id)));
  const rows = db.prepare(`SELECT b.id, b.phone, s.date FROM booking_noshow n JOIN bookings b ON b.id=n.booking_id JOIN slots s ON s.id=b.slot_id WHERE s.date >= ?`).all(since)
    .filter(r => normalizePhone(r.phone) === k && !excluded.has(Number(r.id)));
  if (rows.length < APEX_NOSHOW_BLOCK) return null;
  if (db.prepare("SELECT 1 FROM blocked_phones WHERE phone_key=?").get(k)) return null;
  const dates = rows.map(r => String(r.date)).sort().map(x => x.split("-").reverse().join("/")).join(", ");
  db.prepare("INSERT OR REPLACE INTO blocked_phones(phone_key,phone,note) VALUES(?,?,?)").run(k, String(phone).trim(), `Αυτόματο: ${rows.length} «Δεν ήρθε» σε 30 ημέρες (${dates})`.slice(0, 200));
  return rows.length;
}

function apexMemberBookingGuard(clientId, slotDate) {
  const sub = premiumSubscription(clientId);
  if (!sub) return null;
  const dmy = x => String(x || "").split("-").reverse().join("/");
  const lock = apexMemberLock(clientId, sub);
  if (lock) return lock;
  const state = premiumState(clientId);
  if (!state.active) {
    if (state.reason === "EXPIRED") return "Η κράτηση δεν ολοκληρώθηκε. Το πακέτο σου έχει λήξει.";
    if (state.reason === "SESSIONS_EXHAUSTED") return "Η κράτηση δεν ολοκληρώθηκε. Έχεις ολοκληρώσει όλες τις προπονήσεις του πακέτου σου.";
    if (state.reason === "NOT_STARTED") return `Το πακέτο σου ξεκινά στις ${dmy(sub.start_date)}. Μπορείς να κλείσεις ραντεβού από τότε.`;
    if (state.reason === "DISABLED") return "Ο λογαριασμός σου είναι ανενεργός. Επικοινώνησε με το APEX στο 694 382 0715.";
    return "Η συνδρομή δεν είναι ενεργή.";
  }
  if (slotDate < sub.start_date) return `Το πακέτο σου ξεκινά στις ${dmy(sub.start_date)}. Διάλεξε ημέρα από τότε και μετά.`;
  if (slotDate > sub.end_date) return `Το πακέτο σου ισχύει έως ${dmy(sub.end_date)}. Για ραντεβού μετά από αυτή την ημέρα χρειάζεται ανανέωση.`;
  const cap = premiumBookingCapacity(clientId);
  if (cap.bookable_remaining <= 0) {
    return cap.reserved > 0
      ? `Έχεις ήδη κλείσει όλες τις προπονήσεις του πακέτου σου (${cap.limit}: ${cap.used} ${cap.used === 1 ? "έγινε" : "έγιναν"}, ${cap.reserved} ${cap.reserved === 1 ? "κλεισμένη" : "κλεισμένες"}). Για περισσότερες χρειάζεται ανανέωση.`
      : `Έχεις ολοκληρώσει όλες τις προπονήσεις του πακέτου σου (${cap.limit}). Για νέα κράτηση χρειάζεται ανανέωση.`;
  }
  return null;
}

function premiumBookingCapacity(clientId) {
  const client = db.prepare("SELECT * FROM premium_clients WHERE id=? AND deleted=0").get(clientId);
  const sub = premiumSubscription(clientId);
  if (!client || !sub) return {limit:0, used:0, reserved:0, bookable_remaining:0};

  const usage = premiumUsage(clientId);
  const reserved = usage.reserved;
  const limit = Number(sub.package_sessions || 0);
  return {
    limit,
    used: usage.used,
    reserved,
    extra: usage.extra,
    bookable_remaining: Math.max(0, limit - usage.used - reserved),
    free_cancels: APEX_FREE_CANCELS,
    free_cancels_left: Math.max(0, APEX_FREE_CANCELS - apexFreeCancelsUsed(clientId, sub)),
    booking_lock: apexMemberLock(clientId, sub) || (apexIsBlocked(client.phone) ? "Η online κράτηση είναι κλειδωμένη. Επικοινώνησε με το APEX στο 694 382 0715." : null)
  };
}
function premiumSubscription(clientId) {
  return db.prepare(`
    SELECT * FROM premium_subscriptions
    WHERE client_id = ? AND active = 1
    ORDER BY id DESC LIMIT 1
  `).get(clientId);
}

function premiumUsage(clientId, subArg, endOverride) {
  const client = db.prepare("SELECT * FROM premium_clients WHERE id=?").get(clientId);
  const sub = subArg || premiumSubscription(clientId);
  if (!client || !sub) return { used: 0, remaining: 0, rows: [], overridden: false };

  const bookingRows = premiumBookingUsage(client, sub, endOverride);
  const manualRowsRaw = db.prepare(`
    SELECT id, attendance_date AS date, attendance_time AS time, service, notes, created_at
    FROM premium_manual_attendance
    WHERE client_id=? AND attendance_date BETWEEN ? AND ?
    ORDER BY attendance_date DESC, COALESCE(attendance_time,'') DESC, id DESC
  `).all(clientId, sub.start_date, endOverride || sub.end_date);
  const manualExclusionReason = new Map(db.prepare(`
    SELECT attendance_id, reason FROM premium_manual_charge_exclusions
    WHERE client_id=? AND active=1 ORDER BY id
  `).all(clientId).map(r => [Number(r.attendance_id), String(r.reason || "").trim()]));
  const excludedManualIds = new Set(manualExclusionReason.keys());

  // Manual visits count by date in the package that covers them (any service).
  const manualRows = manualRowsRaw.map(r => {
    const excluded = excludedManualIds.has(Number(r.id));
    // Manual entries represent an actual visit and are charged immediately,
    // even when entered after the client has already left.
    return {
      source: "MANUAL_ATTENDANCE",
      manual_attendance_id: Number(r.id),
      date: r.date,
      time: r.time || "",
      service: r.service,
      notes: r.notes || "",
      status: excluded ? "MANUAL_ATTENDANCE_CORRECTED" : "ATTENDED_MANUAL",
      counted: !excluded,
      charge_removed: excluded,
      admin_reason: excluded ? manualExclusionReason.get(Number(r.id)) || "" : "",
      reason: excluded
        ? "Η χρέωση της χειροκίνητης επίσκεψης αφαιρέθηκε από τον Admin."
        : "Χειροκίνητη επίσκεψη — χρεώνεται αμέσως κατά την καταχώριση."
    };
  });

  // If the same actual visit exists as both a booking and a manual entry,
  // count only one. Prefer the manual attendance entry as the charge record.
  const mergedBookings = bookingRows.map(b => {
    if (b.source !== "BOOKING" || !b.counted) return b;
    const match = manualRows.find(m => m.counted && m.date === b.date && m.time === (b.time || "") && m.service === b.service);
    if (!match) return b;
    return {
      ...b,
      counted: false,
      duplicate_of_manual_attendance_id: match.manual_attendance_id,
      reason: "Δεν χρεώνεται δεύτερη φορά — η ίδια επίσκεψη έχει καταχωρηθεί χειροκίνητα."
    };
  });

  // Manual visit with no booking at the same date/time/service = walk-in.
  manualRows.forEach(m => {
    const hasBooking = bookingRows.some(b => b.source === "BOOKING" && b.date === m.date && (b.time || "") === m.time && b.service === m.service && b.status !== "CANCELLED");
    m.walk_in = !hasBooking;
    if (m.walk_in && !m.charge_removed) m.reason = "Ήρθε χωρίς ραντεβού — χρεώθηκε 1 προπόνηση.";
    if (m.walk_in && m.charge_removed) m.reason = "Ήρθε χωρίς ραντεβού — η χρέωση αφαιρέθηκε.";
    if (!m.walk_in && m.charge_removed) m.reason = "Η χρέωση της επίσκεψης αφαιρέθηκε.";
    if (m.charge_removed && m.admin_reason) m.reason += ` Αιτιολογία: ${m.admin_reason}`;
    if (!m.walk_in && !m.charge_removed) m.reason = "Ήρθε στο ραντεβού — χρεώθηκε 1 προπόνηση.";
  });

  const rows = mergedBookings.concat(manualRows).sort((a,b) => (`${b.date} ${b.time || ""}`).localeCompare(`${a.date} ${a.time || ""}`));
  const computedUsed = rows.filter(r => r.counted).length;
  const overridden = sub.sessions_used_override !== null && sub.sessions_used_override !== undefined;
  const used = overridden ? Math.max(0, Number(sub.sessions_used_override)) : computedUsed;
  // Τα κλεισμένα (προσεχή) ραντεβού δεσμεύουν ήδη προπόνηση: το υπόλοιπο μειώνεται
  // μόλις κλειστεί το ραντεβού και επιστρέφει αν ακυρωθεί εγκαίρως.
  const reserved = rows.filter(r => r.status === "UPCOMING" &&
    !manualRows.some(m => m.counted && m.date === r.date && m.time === (r.time || "") && m.service === r.service)).length;
  return {
    used,
    reserved,
    remaining: Math.max(0, Number(sub.package_sessions || 0) - used - reserved),
    extra: Math.max(0, used + reserved - Number(sub.package_sessions || 0)),
    rows,
    overridden
  };
}


/* Όλα τα πακέτα του μέλους με τα ραντεβού της κάθε περιόδου.
   Αν δύο πακέτα επικαλύπτονται, κάθε ραντεβού ανήκει μόνο σε ένα:
   το παλιό πακέτο κλείνει την ημέρα πριν ξεκινήσει το επόμενο. */
function premiumPackagesHistory(clientId) {
  const subs = db.prepare("SELECT * FROM premium_subscriptions WHERE client_id=? ORDER BY start_date ASC, id ASC").all(clientId);
  const current = premiumSubscription(clientId);
  const out = [];
  subs.forEach((sub, i) => {
    const next = subs[i + 1];
    let end = sub.end_date;
    if (next && next.start_date <= end) {
      const d = new Date(Date.parse(next.start_date + "T00:00:00Z") - 864e5).toISOString().slice(0, 10);
      end = d < sub.start_date ? sub.start_date : d;
    }
    if (current && sub.id === current.id) end = sub.end_date;
    const u = premiumUsage(clientId, sub, end);
    out.push({
      id: sub.id,
      package_sessions: sub.package_sessions,
      service_type: sub.service_type,
      start_date: sub.start_date,
      end_date: sub.end_date,
      period_end: end,
      current: !!(current && sub.id === current.id),
      created_at: sub.created_at,
      auto_renewed: !!db.prepare("SELECT 1 FROM premium_subscription_events WHERE subscription_id=? AND event_type='AUTO_RENEWAL' LIMIT 1").get(sub.id),
      paid: !!sub.paid,
      paid_at: sub.paid_at || null,
      paid_amount: sub.paid_amount ?? null,
      paid_method: sub.paid_method || null,
      used: u.used,
      remaining: u.remaining,
      extra: u.extra,
      overridden: u.overridden,
      counts: {
        charged: u.rows.filter(r => r.counted).length,
        cancelled: u.rows.filter(r => r.status === "CANCELLED").length,
        no_show: u.rows.filter(r => r.status === "NO_SHOW").length,
        late_cancel: u.rows.filter(r => r.status === "LATE_CANCEL").length,
        upcoming: u.rows.filter(r => r.status === "UPCOMING").length,
        walk_in: u.rows.filter(r => r.source === "MANUAL_ATTENDANCE" && r.walk_in).length,
        not_charged: u.rows.filter(r => !r.counted && r.status !== "CANCELLED" && r.status !== "UPCOMING").length
      },
      rows: u.rows
    });
  });
  return out.reverse();
}

function premiumFindClientByPhone(phone) {
  const wantedPhone = normalizePhone(phone);
  if (!wantedPhone) return null;

  const rows = db.prepare(`
    SELECT * FROM premium_clients
    WHERE deleted=0
  `).all();

  return rows
    .filter(row => normalizePhone(row.phone) === wantedPhone)
    .sort((a, b) =>
      Number(Boolean(b.manual_name)) - Number(Boolean(a.manual_name)) ||
      String(b.updated_at || "").localeCompare(String(a.updated_at || "")) ||
      Number(b.id) - Number(a.id)
    )[0] || null;
}

function premiumPackageServiceForPhone(phone) {
  const wantedPhone = normalizePhone(phone);
  const profiles = db.prepare("SELECT id,phone FROM premium_clients WHERE deleted=0")
    .all().filter(profile => normalizePhone(profile.phone) === wantedPhone);
  const subscriptions = profiles
    .map(profile => ({profile, subscription:premiumSubscription(profile.id)}))
    .filter(row => row.subscription);
  if (!subscriptions.length) return {hasSubscription:false,serviceType:null};

  const savedTypes = [...new Set(subscriptions
    .map(row => row.subscription.service_type)
    .filter(Boolean))];
  if (savedTypes.length === 1) return {hasSubscription:true,serviceType:savedTypes[0]};
  if (savedTypes.length > 1) return {hasSubscription:true,serviceType:null};

  // Older packages did not save a service category. Infer it only when every
  // booking/visit recorded during the current package period points to one type.
  const inferredTypes = new Set();
  for (const {profile,subscription} of subscriptions) {
    const history = db.prepare(`
      SELECT phone,date,service FROM booking_history
      WHERE action='BOOKED' AND date BETWEEN ? AND ?
    `).all(subscription.start_date,subscription.end_date);
    for (const row of history) {
      if (normalizePhone(row.phone) === wantedPhone && SERVICES.includes(row.service)) {
        inferredTypes.add(row.service);
      }
    }

    const upcoming = db.prepare(`
      SELECT b.phone,s.date,s.service FROM bookings b
      JOIN slots s ON s.id=b.slot_id
      WHERE s.date BETWEEN ? AND ?
    `).all(subscription.start_date,subscription.end_date);
    for (const row of upcoming) {
      if (normalizePhone(row.phone) === wantedPhone && SERVICES.includes(row.service)) {
        inferredTypes.add(row.service);
      }
    }

    const visits = db.prepare(`
      SELECT service FROM premium_manual_attendance
      WHERE client_id=? AND attendance_date BETWEEN ? AND ?
    `).all(profile.id,subscription.start_date,subscription.end_date);
    for (const row of visits) {
      if (SERVICES.includes(row.service)) inferredTypes.add(row.service);
    }
  }
  return {
    hasSubscription:true,
    serviceType:inferredTypes.size === 1 ? [...inferredTypes][0] : null
  };
}

app.post("/api/premium/booking/service-type", (req, res) => {
  const phone = String(req.body?.phone || "").trim();
  if (!phone) return res.json({recognized:false});

  const packageInfo = premiumPackageServiceForPhone(phone);
  if (!packageInfo.hasSubscription) return res.json({recognized:false});
  return res.json({
    recognized:true,
    service_type:packageInfo.serviceType
  });
});

function premiumState(clientId) {
  const client = db.prepare("SELECT * FROM premium_clients WHERE id=?").get(clientId);
  const sub = premiumSubscription(clientId);
  if (!client || client.deleted) return { active: false, reason: client?.deleted ? "DELETED" : "NO_CLIENT" };
  if (!sub) return { active: false, reason: "NO_SUBSCRIPTION" };
  const usage = premiumUsage(clientId);
  const today = getAthensNowParts();
  const todayString = `${today.year}-${today.month}-${today.day}`;

  if (!client.active) return { active: false, reason: "DISABLED", remaining: usage.remaining, subscription: sub };
  if (todayString < sub.start_date) return { active: false, reason: "NOT_STARTED", remaining: usage.remaining, subscription: sub };
  if (todayString > sub.end_date) return { active: false, reason: "EXPIRED", remaining: usage.remaining, subscription: sub };
  // Εξαντλήθηκε μόνο όταν έχουν γίνει όλες οι προπονήσεις. Αν απλώς είναι όλες
  // κλεισμένες σε προσεχή ραντεβού, το μέλος μένει ενεργό (νέα κράτηση μπλοκάρεται από τη χωρητικότητα).
  const unused = Math.max(0, Number(sub.package_sessions || 0) - usage.used);
  if (unused <= 0) return { active: false, reason: "SESSIONS_EXHAUSTED", remaining: 0, unused: 0, subscription: sub };

  return { active: true, reason: "ACTIVE", remaining: usage.remaining, reserved: usage.reserved, unused, subscription: sub };
}

// Auto-renewal: when a package expires by date, a new package of the same
// type/size starts the next day and stays UNPAID until Admin marks it paid.
// Only packages that expired within the last 7 days are renewed, so clients
// who left long ago do not get endless packages.
function premiumAddMonths(ymd, months) {
  const [y, m, d] = ymd.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}
function premiumAddDays(ymd, days) {
  return new Date(Date.parse(ymd + "T00:00:00Z") + days * 864e5).toISOString().slice(0, 10);
}
function premiumAutoRenew() {
  try {
    const t = getAthensNowParts();
    const today = `${t.year}-${t.month}-${t.day}`;
    const oldest = premiumAddDays(today, -7);
    const due = db.prepare(`
      SELECT s.* FROM premium_subscriptions s
      JOIN premium_clients c ON c.id = s.client_id
      WHERE s.active=1 AND c.deleted=0 AND c.active=1 AND COALESCE(c.auto_renew,1)=1
        AND s.end_date < ? AND s.end_date >= ?
        AND s.id = (SELECT MAX(id) FROM premium_subscriptions WHERE client_id=s.client_id AND active=1)
    `).all(today, oldest);
    let n = 0;
    const run = db.transaction(sub => {
      let start = premiumAddDays(sub.end_date, 1);
      const days = Math.round((Date.parse(sub.end_date) - Date.parse(sub.start_date)) / 864e5);
      const months = Math.max(1, Math.min(3, Math.round(days / 30)));
      let end = premiumAddDays(premiumAddMonths(start, months), -1);
      if (end < today) { start = today; end = premiumAddDays(premiumAddMonths(start, months), -1); }
      db.prepare("UPDATE premium_subscriptions SET active=0 WHERE client_id=?").run(sub.client_id);
      const info = db.prepare(`
        INSERT INTO premium_subscriptions(client_id,package_sessions,service_type,start_date,end_date,paid)
        VALUES(?,?,?,?,?,0)
      `).run(sub.client_id, sub.package_sessions, sub.service_type, start, end);
      db.prepare("INSERT INTO premium_subscription_events(subscription_id,event_type,details) VALUES(?,?,?)")
        .run(info.lastInsertRowid, "AUTO_RENEWAL", JSON.stringify({from: sub.id, sessions: sub.package_sessions, service_type: sub.service_type, start, end}));
      db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
        .run("AUTO_RENEW_SUBSCRIPTION", "client", String(sub.client_id), JSON.stringify({from: sub.id, start, end, paid: false}));
      n++;
    });
    for (const sub of due) run(sub);
    if (n) console.log(`[auto-renew] ${n} νέα πακέτα (απλήρωτα)`);
    return n;
  } catch (e) { console.error("[auto-renew]", e.message); return 0; }
}
// Auto-renewal is OFF by request: APEX renews packages manually.
// Undo any package that was created automatically and is still unpaid,
// and restore the previous package as the current one.
function premiumUndoAutoRenewals() {
  try {
    const rows = db.prepare(`
      SELECT s.id, s.client_id, s.paid, e.details FROM premium_subscriptions s
      JOIN premium_subscription_events e ON e.subscription_id=s.id AND e.event_type='AUTO_RENEWAL'
    `).all();
    let n = 0;
    const undo = db.transaction(r => {
      let from = null; try { from = JSON.parse(r.details || "{}").from; } catch (e) {}
      db.prepare("DELETE FROM premium_subscription_events WHERE subscription_id=?").run(r.id);
      db.prepare("DELETE FROM premium_subscriptions WHERE id=?").run(r.id);
      if (from && !db.prepare("SELECT 1 FROM premium_subscriptions WHERE client_id=? AND active=1").get(r.client_id)) {
        db.prepare("UPDATE premium_subscriptions SET active=1 WHERE id=? AND client_id=?").run(from, r.client_id);
      }
      db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
        .run("UNDO_AUTO_RENEWAL", "client", String(r.client_id), JSON.stringify({removed: r.id, restored: from}));
      n++;
    });
    for (const r of rows) if (!r.paid) undo(r);
    if (n) console.log(`[auto-renew] αναιρέθηκαν ${n} αυτόματα πακέτα`);
  } catch (e) { console.error("[auto-renew undo]", e.message); }
}
premiumUndoAutoRenewals();

/* ----- Packages: overlapping dates = the same package -----
   If two packages of the same client overlap in dates they are merged into one
   (the most recently saved one keeps its settings). Exception: a real early
   renewal — the older package was already fully used before the newer one
   started — is kept as a separate package and the older one is closed the day
   before. A backup of every merged row is kept in premium_subscriptions_merged. */
db.exec(`CREATE TABLE IF NOT EXISTS premium_subscriptions_merged (
  id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER, merged_into INTEGER,
  row_json TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
function premiumNormalizePackages(clientId) {
  const result = { merged: 0, trimmed: 0 };
  for (let guard = 0; guard < 50; guard++) {
    const subs = db.prepare("SELECT * FROM premium_subscriptions WHERE client_id=? ORDER BY start_date ASC, id ASC").all(clientId);
    let changed = false;
    for (let i = 0; i < subs.length && !changed; i++) {
      for (let j = i + 1; j < subs.length && !changed; j++) {
        const a = subs[i], b = subs[j];
        if (!(b.start_date <= a.end_date && b.end_date >= a.start_date)) continue;
        if (a.start_date < b.start_date) {
          const dayBefore = premiumAddDays(b.start_date, -1);
          let used = 0;
          try { used = premiumUsage(clientId, a, dayBefore).used; } catch (e) {}
          if (used >= Number(a.package_sessions || 0)) {
            db.prepare("UPDATE premium_subscriptions SET end_date=? WHERE id=?").run(dayBefore, a.id);
            db.prepare("INSERT INTO premium_subscription_events(subscription_id,event_type,details) VALUES(?,?,?)")
              .run(a.id, "CLOSED_EARLY_RENEWAL", JSON.stringify({ old_end: a.end_date, new_end: dayBefore, next: b.id }));
            result.trimmed++; changed = true; continue;
          }
        }
        const keep = a.id > b.id ? a : b, drop = keep === a ? b : a;
        // The last saved package wins completely, including its start date.
        const start = keep.start_date;
        const takePay = !keep.paid && drop.paid;
        db.prepare(`UPDATE premium_subscriptions SET start_date=?,
            sessions_used_override=COALESCE(sessions_used_override,?),
            paid=?, paid_at=?, paid_amount=?, paid_method=?,
            active=CASE WHEN active=1 OR ?=1 THEN 1 ELSE 0 END WHERE id=?`)
          .run(start, drop.sessions_used_override,
            takePay ? 1 : keep.paid, takePay ? drop.paid_at : keep.paid_at,
            takePay ? drop.paid_amount : keep.paid_amount, takePay ? drop.paid_method : keep.paid_method,
            drop.active ? 1 : 0, keep.id);
        db.prepare("INSERT INTO premium_subscriptions_merged(client_id,merged_into,row_json) VALUES(?,?,?)")
          .run(clientId, keep.id, JSON.stringify(drop));
        db.prepare("UPDATE premium_subscription_events SET subscription_id=? WHERE subscription_id=?").run(keep.id, drop.id);
        try {
          db.prepare("INSERT OR IGNORE INTO sub_alert_log(subscription_id,kind) SELECT ?,kind FROM sub_alert_log WHERE subscription_id=?").run(keep.id, drop.id);
          db.prepare("DELETE FROM sub_alert_log WHERE subscription_id=?").run(drop.id);
        } catch (e) {}
        db.prepare("DELETE FROM premium_subscriptions WHERE id=?").run(drop.id);
        db.prepare("INSERT INTO premium_subscription_events(subscription_id,event_type,details) VALUES(?,?,?)")
          .run(keep.id, "MERGED_SAME_PACKAGE", JSON.stringify({ merged: drop.id, start, end: keep.end_date }));
        db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
          .run("MERGE_SAME_PACKAGE", "client", String(clientId), JSON.stringify({ keep: keep.id, merged: drop.id }));
        result.merged++; changed = true;
      }
    }
    if (!changed) break;
  }
  // exactly one active package: the latest one
  const act = db.prepare("SELECT id FROM premium_subscriptions WHERE client_id=? AND active=1 ORDER BY id DESC").all(clientId);
  if (act.length > 1) db.prepare("UPDATE premium_subscriptions SET active=0 WHERE client_id=? AND active=1 AND id<>?").run(clientId, act[0].id);
  return result;
}
function premiumNormalizeAllPackages() {
  try {
    const ids = db.prepare("SELECT DISTINCT client_id FROM premium_subscriptions").all().map(r => r.client_id);
    let m = 0, t = 0;
    db.transaction(() => { for (const id of ids) { const r = premiumNormalizePackages(id); m += r.merged; t += r.trimmed; } })();
    if (m || t) console.log(`[packages] ενώθηκαν ${m}, έκλεισαν ${t} πακέτα με επικάλυψη`);
  } catch (e) { console.error("[packages normalize]", e.message); }
}
setTimeout(premiumNormalizeAllPackages, 1500);

function premiumAdmin(req, res, next) {
  const expected = process.env.ADMIN_PASSWORD || "CHANGE_ME";
  const headerPassword = req.get("x-admin-password");

  // Premium Admin uses a server-side session after login.
  // Header fallback keeps compatibility with the existing booking admin.
  if (req.session?.premiumAdmin === true) return next();
  if (headerPassword && headerPassword === expected) return next();

  return res.status(401).json({
    error: "Μη έγκυρος κωδικός διαχειριστή."
  });
}

app.post("/api/premium/admin/login", (req, res) => {
  const expected = process.env.ADMIN_PASSWORD || "CHANGE_ME";
  const supplied = String(req.body?.password || "");

  if (!supplied || supplied !== expected) {
    return res.status(401).json({
      error: "Μη έγκυρος κωδικός διαχειριστή."
    });
  }

  req.session.premiumAdmin = true;
  req.session.premiumRole = "admin";
  res.json({ ok: true });
});

app.post("/api/premium/admin/logout", (req, res) => {
  delete req.session.premiumAdmin;
  delete req.session.premiumRole;
  res.json({ ok: true });
});

function premiumClientAuth(req, res, next) {
  if (!req.session?.premiumClientId && !req.session?.premiumClientPhone) {
    return res.status(401).json({ error: "Login required" });
  }

  let client = null;

  if (req.session.premiumClientId) {
    client = db.prepare(
      "SELECT * FROM premium_clients WHERE id=? AND deleted=0"
    ).get(Number(req.session.premiumClientId));
  }

  // Extra safety: if the numeric client ID is no longer available after a
  // deploy/session mismatch, recover the same account from its phone.
  if (!client && req.session.premiumClientPhone) {
    const wanted = normalizePhone(req.session.premiumClientPhone);
    const rows = db.prepare(
      "SELECT * FROM premium_clients WHERE deleted=0"
    ).all();
    client = rows.find(r => normalizePhone(r.phone) === wanted) || null;
    if (client) req.session.premiumClientId = client.id;
  }

  if (!client) {
    delete req.session.premiumClientId;
    delete req.session.premiumClientPhone;
    delete req.session.premiumRole;
    return res.status(401).json({ error: "Ο λογαριασμός δεν βρέθηκε. Κάνε ξανά σύνδεση." });
  }

  req.premiumClient = client;
  req.premiumState = premiumState(client.id);
  next();
}

function premiumActiveClientAuth(req, res, next) {
  premiumClientAuth(req, res, () => {
    if (!req.premiumState?.active) {
      const reason = req.premiumState?.reason || "INACTIVE";
      const error = reason === "EXPIRED"
        ? "Η κράτηση δεν ολοκληρώθηκε. Η συνδρομή σας έχει λήξει."
        : reason === "SESSIONS_EXHAUSTED"
          ? "Η κράτηση δεν ολοκληρώθηκε. Δεν έχετε διαθέσιμες προπονήσεις."
          : "Η συνδρομή δεν είναι ενεργή.";

      return res.status(403).json({ error, reason });
    }
    const packageInfo = premiumPackageServiceForPhone(req.premiumClient.phone);
    if (!packageInfo.serviceType) {
      return res.status(403).json({
        error:"Ο τύπος υπηρεσίας του πακέτου δεν έχει οριστεί. Επικοινώνησε με τον διαχειριστή.",
        reason:"SERVICE_UNSET"
      });
    }
    req.premiumPackageServiceType = packageInfo.serviceType;
    next();
  });
}

function premiumSyncCustomers() {
  const rows = db.prepare(`
    SELECT name, phone FROM booking_history
    UNION
    SELECT b.name, b.phone FROM bookings b
  `).all();

  const findExact = db.prepare(`
    SELECT id FROM premium_clients WHERE booking_customer_key=? LIMIT 1
  `);
  const deletedExact = db.prepare(`
    SELECT id FROM premium_clients WHERE booking_customer_key=? AND deleted=1 LIMIT 1
  `);
  const manuallyNamedClients = db.prepare(`
    SELECT id, name, phone FROM premium_clients
    WHERE deleted=0 AND manual_name=1
  `);

  const insert = db.prepare(`
    INSERT OR IGNORE INTO premium_clients
    (booking_customer_key, booking_name, name, phone)
    VALUES (?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    for (const r of rows) {
      if (!r.name || !r.phone) continue;
      const name = r.name.trim();
      const phone = r.phone.trim();
      const key = premiumCustomerKey(name, phone);

      // A manually renamed client keeps the original booking_customer_key.
      // If a new booking now uses the Admin-designated name for this phone,
      // attach it to that existing profile rather than creating a duplicate.
      if (findExact.get(key) || deletedExact.get(key)) continue;
      const designatedMatch = manuallyNamedClients.all().some(c =>
        normalizePhone(c.phone) === normalizePhone(phone) &&
        normalizeName(c.name) === normalizeName(name)
      );
      if (designatedMatch) continue;
      {
        const members = premiumProfilesForPhone(phone).filter(premiumIsRealMember);
        if (members.some(m => premiumBookingBelongsTo(m, { name, phone }))) continue;
      }

      insert.run(key, name, name, phone);
    }
  });
  tx();
}

function premiumPublicClient(client) {
  return {
    id: client.id,
    name: client.name,
    phone: client.phone,
    email: client.email || null
  };
}

premiumSyncCustomers();

/* ----- Premium auth ----- */

app.post("/api/premium/auth/login", (req, res) => {
  const phone = String(req.body?.phone || "").trim();
  const password = String(req.body?.password || "");
  if (!phone || !password) {
    return res.status(400).json({ error: "Συμπλήρωσε τηλέφωνο και κωδικό." });
  }

  premiumSyncCustomers();

  const client = premiumFindClientByPhoneAndPassword(phone, password);

  if (!client) {
    return res.status(401).json({ error: "Λάθος τηλέφωνο ή κωδικός." });
  }

  const state = premiumState(client.id);

  // Ο πελάτης μπορεί να συνδεθεί ακόμη και χωρίς ενεργή συνδρομή,
  // ώστε να βλέπει τον λογαριασμό του και την κατάστασή του.
  req.session.premiumClientId = client.id;
  req.session.premiumClientPhone = client.phone;
  req.session.premiumRole = "client";

  req.session.save(err => {
    if (err) {
      console.error("APEX client session save error:", err);
      return res.status(500).json({ error: "Δεν ήταν δυνατή η δημιουργία της σύνδεσης." });
    }

    res.json({
      ok: true,
      client: premiumPublicClient(client),
      subscription: state
    });
  });
});

app.post("/api/premium/auth/logout", (req, res) => {
  delete req.session.premiumClientId;
  delete req.session.premiumClientPhone;
  delete req.session.premiumRole;
  res.json({ ok: true });
});

app.get("/api/premium/me", premiumClientAuth, (req, res) => {
  const client = db.prepare(
    "SELECT id,name,phone,email FROM premium_clients WHERE id=? AND deleted=0"
  ).get(req.premiumClient.id);
  if (!client) return res.status(404).json({ error: "Πελάτης δεν βρέθηκε." });

  const sub = premiumSubscription(client.id);
  const usage = sub ? premiumUsage(client.id) : { used:0, remaining:0, rows:[] };
  const upcomingBookings = premiumUpcomingBookings(client);
  const state = premiumState(client.id);

  // Programs/workouts remain in the database for compatibility, but the
  // current client page may ignore them until APEX activates that feature.
  const assigned = db.prepare(`
    SELECT p.* FROM premium_client_programs cp
    JOIN premium_programs p ON p.id = cp.program_id
    WHERE cp.client_id=? AND cp.active=1
    ORDER BY cp.id DESC LIMIT 1
  `).get(client.id);

  const workouts = db.prepare(`
    SELECT * FROM premium_workouts
    WHERE client_id=? ORDER BY workout_date DESC LIMIT 50
  `).all(client.id);

  res.json({
    client,
    state,
    subscription: sub ? {...sub, used:usage.used, remaining:usage.remaining, ...premiumBookingCapacity(client.id)} : null,
    upcoming_bookings: upcomingBookings,
    booking_history: usage.rows,
    packages: premiumPackagesHistory(client.id),
    program: assigned || null,
    workouts
  });
});

app.get("/api/premium/my-upcoming", premiumClientAuth, (req, res) => {
  try {
    const client = db.prepare(
      "SELECT * FROM premium_clients WHERE id=? AND deleted=0"
    ).get(req.premiumClient.id);

    if (!client) {
      return res.status(404).json({ error: "Πελάτης δεν βρέθηκε." });
    }

    return res.json(premiumUpcomingBookings(client));
  } catch (error) {
    console.error("APEX my-upcoming error:", error);
    return res.status(500).json({ error: "Δεν ήταν δυνατή η φόρτωση των ραντεβού." });
  }
});

app.get("/api/premium/my-bookings", premiumClientAuth, (req, res) => {
  const client = db.prepare("SELECT * FROM premium_clients WHERE id=?").get(req.session.premiumClientId);
  const sub = premiumSubscription(client.id);
  res.json(premiumBookingUsage(client, sub));
});


/* ----- Client booking inside the logged-in app ----- */

app.get("/api/premium/booking/slots", premiumActiveClientAuth, (req, res) => {
  const date = String(req.query?.date || "").trim();
  const service = String(req.query?.service || "Mini Group").trim();

  if (!date || !SERVICES.includes(service)) {
    return res.status(400).json({ error: "Μη έγκυρη ημερομηνία ή υπηρεσία." });
  }
  if (service !== req.premiumPackageServiceType) {
    return res.status(403).json({error:"Το πακέτο σου δεν επιτρέπει κράτηση σε αυτή την υπηρεσία."});
  }

  const rows = db.prepare(`
    SELECT s.id, s.date, s.time, s.service
    FROM slots s
    WHERE s.date=? AND s.service=?
    ORDER BY s.time
  `).all(date, service);

  const result = [];

  for (const row of rows) {
    if (isSlotInPast(row.date, row.time) || isWithinBookingCutoff(row.date, row.time)) continue;

    const count = sameTimeCount(row.date, row.time);

    if (service === "Personal Training") {
      if (count === 0) {
        result.push({...row, remaining:1});
      }
      continue;
    }

    if (service === "Mini Group") {
      if (!hasPersonalTraining(row.date, row.time) && count < 6) {
        result.push({...row, remaining:6-count});
      }
    }
  }

  res.json(result);
});

app.get("/api/premium/booking/calendar", premiumClientAuth, (req, res) => {
  const from = String(req.query?.from || premiumTodayString()).trim();
  const days = Math.min(Math.max(Number(req.query?.days || 30), 1), 90);

  const start = new Date(`${from}T00:00:00`);
  if (Number.isNaN(start.getTime())) {
    return res.status(400).json({error:"Μη έγκυρη ημερομηνία."});
  }

  const result = [];
  for (let i=0; i<days; i++) {
    const d = new Date(start);
    d.setDate(d.getDate()+i);
    const date = formatDate(d);
    const daySlots = db.prepare(`
      SELECT DISTINCT service FROM slots WHERE date=? ORDER BY service
    `).all(date).map(x=>x.service);

    if (daySlots.length) result.push({date, services:daySlots});
  }

  res.json(result);
});

app.post("/api/premium/booking/book", premiumActiveClientAuth, (req, res) => {
  const client = req.premiumClient;
  const slotId = Number(req.body?.slot_id);

  if (!slotId) {
    return res.status(400).json({error:"Διάλεξε ημέρα και ώρα."});
  }
  if (!apexTermsAccepted(req.body)) return res.status(400).json({error: APEX_TERMS_MSG, reason: "TERMS"});
  if (apexIsBlocked(client.phone)) return res.status(403).json({error: APEX_BLOCKED_MSG, reason: "BLOCKED"});
  if (apexOpenBookingsForPhone(client.phone) >= APEX_MAX_OPEN_BOOKINGS) return res.status(409).json({error: APEX_MAX_MSG, reason: "MAX_OPEN"});

  try {
    const transaction = db.transaction(() => {
      const slot = db.prepare(`
        SELECT id,date,time,service
        FROM slots
        WHERE id=?
      `).get(slotId);

      if (!slot) throw new Error("Η ώρα δεν υπάρχει.");
      if (isSlotInPast(slot.date, slot.time)) throw new Error("Η συγκεκριμένη ώρα έχει ήδη περάσει.");
      if (isWithinBookingCutoff(slot.date, slot.time)) throw new Error("Οι κρατήσεις κλείνουν 2 ώρες πριν από την προπόνηση.");

      const packageInfo = premiumPackageServiceForPhone(client.phone);
      if (!packageInfo.serviceType) throw new Error("Ο τύπος υπηρεσίας του πακέτου σου δεν έχει οριστεί. Επικοινώνησε με τον διαχειριστή.");
      if (slot.service !== packageInfo.serviceType) throw new Error("Το πακέτο σου δεν επιτρέπει κράτηση σε αυτή την υπηρεσία.");

      const state = premiumState(client.id);
      const sub = premiumSubscription(client.id);

      if (sub) {
        const block = apexMemberBookingGuard(client.id, slot.date);
        if (block) throw new Error(block);
      } else {
        const todayTrials = premiumTrialBookingsToday(client.phone);
        if (apexTrialUsed(client.phone)) {
          throw new Error(APEX_TRIAL_MSG);
        }
        if (todayTrials >= 4) {
          throw new Error("Οι 4 διαθέσιμες δοκιμαστικές προπονήσεις για σήμερα έχουν ήδη συμπληρωθεί.");
        }
      }

      const existingCustomerBooking = db.prepare(`
        SELECT b.id, b.name, b.phone, s.date, s.time
        FROM bookings b
        JOIN slots s ON s.id=b.slot_id
        WHERE s.date=? AND s.time=?
      `).all(slot.date, slot.time).some(b =>
        normalizePhone(b.phone) === normalizePhone(client.phone)
      );

      if (existingCustomerBooking) {
        throw new Error("Έχεις ήδη κράτηση στην ίδια ώρα.");
      }

      const count = sameTimeCount(slot.date, slot.time);

      if (slot.service === "Personal Training" && count > 0) {
        throw new Error("Η συγκεκριμένη ώρα έχει ήδη κλειστεί.");
      }

      if (slot.service === "Mini Group") {
        if (hasPersonalTraining(slot.date, slot.time)) {
          throw new Error("Η συγκεκριμένη ώρα έχει κλειστεί για Personal Training.");
        }
        if (count >= 6) {
          throw new Error("Το Mini Group έχει συμπληρώσει 6 άτομα.");
        }
      }

      const result = db.prepare(`
        INSERT INTO bookings(slot_id,name,phone)
        VALUES(?,?,?)
      `).run(slotId, client.name, client.phone);

      db.prepare(`
        INSERT INTO booking_history
        (booking_id,name,phone,date,time,service,action)
        VALUES(?,?,?,?,?,?,'BOOKED')
      `).run(
        result.lastInsertRowid,
        client.name,
        client.phone,
        slot.date,
        slot.time,
        slot.service
      );
      premiumSetHistoryActor('app');
      apexSaveTerms(result.lastInsertRowid, client.phone);

      return {
        booking_id: result.lastInsertRowid,
        date: slot.date,
        time: slot.time,
        service: slot.service
      };
    });

    const result = transaction();
    res.json({
      ok:true,
      message:"Το ραντεβού καταχωρήθηκε επιτυχώς.",
      ...result
    });
  } catch (error) {
    res.status(409).json({error:error.message || "Δεν ήταν δυνατή η κράτηση."});
  }
});

/* =========================================================
   CLIENT - CANCEL OWN BOOKING
   Επιτρέπεται μόνο μέχρι 3 ώρες πριν την προπόνηση.
   Από 3 ώρες και κάτω η ακύρωση κλειδώνει.
========================================================= */

app.post("/api/premium/booking/cancel", premiumClientAuth, (req, res) => {
  const client = req.premiumClient;
  const bookingId = Number(req.body?.booking_id);

  if (!bookingId) {
    return res.status(400).json({ error: "Δεν επιλέχθηκε ραντεβού." });
  }

  try {
    const transaction = db.transaction(() => {
      const booking = db.prepare(`
        SELECT
          b.id AS booking_id,
          b.name,
          b.phone,
          s.date,
          s.time,
          s.service
        FROM bookings b
        JOIN slots s ON s.id = b.slot_id
        WHERE b.id=?
        LIMIT 1
      `).get(bookingId);

      if (!booking) {
        throw new Error("Το ραντεβού δεν βρέθηκε ή έχει ήδη ακυρωθεί.");
      }

      const sameClient =
        premiumBookingBelongsTo(client, booking);

      if (!sameClient) {
        throw new Error("Δεν μπορείς να ακυρώσεις ραντεβού άλλου πελάτη.");
      }

      const appointmentMs = premiumAthensLocalToMs(booking.date, booking.time);
      const hoursBefore = (appointmentMs - Date.now()) / 3600000;

      if (!Number.isFinite(hoursBefore) || hoursBefore <= 3) {
        throw new Error("Η ακύρωση επιτρέπεται μόνο μέχρι 3 ώρες πριν από την προπόνηση. Για αλλαγή μετά το όριο, επικοινώνησε με το APEX.");
      }
      const overLimit = apexFreeCancelsUsed(client.id) >= APEX_FREE_CANCELS;
      const confirmCharge = req.body?.confirm_charge === true || req.body?.confirm_charge === 1 || req.body?.confirm_charge === "1";
      if (overLimit && !confirmCharge) {
        const e = new Error(`Έχεις ήδη κάνει ${APEX_FREE_CANCELS} ακυρώσεις σε αυτό το πακέτο. Αν ακυρώσεις και αυτό, η προπόνηση θα χρεωθεί.`);
        e.code = "CANCEL_LIMIT"; throw e;
      }

      db.prepare(`
        INSERT INTO booking_history
        (booking_id,name,phone,date,time,service,action)
        VALUES(?,?,?,?,?,?,'CANCELLED')
      `).run(
        booking.booking_id,
        booking.name,
        booking.phone,
        booking.date,
        booking.time,
        booking.service
      );
      premiumSetHistoryActor('client');
      if (overLimit) db.prepare("UPDATE booking_history SET late_charge=1, cancel_reason=? WHERE id=(SELECT MAX(id) FROM booking_history)").run(`Πάνω από ${APEX_FREE_CANCELS} ακυρώσεις στο πακέτο — χρεώνεται.`);
      db.prepare("DELETE FROM bookings WHERE id=?").run(booking.booking_id);

      return {
        booking_id: booking.booking_id,
        date: booking.date,
        time: booking.time,
        service: booking.service,
        hours_before: Number(hoursBefore.toFixed(2)),
        charged: overLimit
      };
    });

    const result = transaction();
    return res.json({
      ok: true,
      message: result.charged ? "Το ραντεβού ακυρώθηκε και χρεώθηκε (πάνω από 2 ακυρώσεις στο πακέτο)." : "Το ραντεβού ακυρώθηκε επιτυχώς.",
      ...result
    });
  } catch (error) {
    return res.status(409).json({
      error: error.message || "Δεν ήταν δυνατή η ακύρωση.",
      reason: error.code || undefined
    });
  }
});

app.get("/api/premium/booking/upcoming", premiumClientAuth, (req,res) => {
  res.json(premiumUpcomingBookings(req.premiumClient));
});

app.post("/api/premium/workouts/complete", premiumActiveClientAuth, (req, res) => {
  const { program_id, day_no, workout_date, booking_source_id } = req.body || {};
  const info = db.prepare(`
    INSERT INTO premium_workouts
    (client_id, program_id, day_no, workout_date, booking_source_id)
    VALUES (?, ?, ?, ?, ?)
  `).run(req.session.premiumClientId, program_id || null, day_no || null, workout_date || `${getAthensNowParts().year}-${getAthensNowParts().month}-${getAthensNowParts().day}`, booking_source_id || null);

  // IMPORTANT: subscription usage is NOT deducted here.
  // Booking attendance/cancellation rules are authoritative and prevent double counting.
  res.json({ ok: true, workout_id: info.lastInsertRowid });
});

/* ----- Premium admin ----- */

/* ----- Premium admin: complete booking history (read-only) ----- */
app.get("/api/premium/admin/all-bookings", premiumAdmin, (req, res) => {
  const q = String(req.query.q || "").trim().toLocaleLowerCase("el-GR");
  const from = String(req.query.from || "").trim();
  const to = String(req.query.to || "").trim();
  const action = String(req.query.action || "").trim().toUpperCase();

  // Read-only: this endpoint does not change bookings, subscriptions,
  // workouts, session balances, clients, or history.
  let rows = db.prepare(`
    SELECT
      id AS history_id,
      booking_id,
      name,
      phone,
      date,
      time,
      service,
      action,
      created_at
    FROM booking_history
    ORDER BY date DESC, time DESC, created_at DESC, id DESC
  `).all();

  if (from) rows = rows.filter(row => row.date >= from);
  if (to) rows = rows.filter(row => row.date <= to);
  if (action === "BOOKED" || action === "CANCELLED") {
    rows = rows.filter(row => row.action === action);
  }
  if (q) {
    rows = rows.filter(row =>
      String(row.name || "").toLocaleLowerCase("el-GR").includes(q) ||
      String(row.phone || "").includes(q) ||
      String(row.service || "").toLocaleLowerCase("el-GR").includes(q) ||
      String(row.date || "").includes(q)
    );
  }

  res.json({
    total: rows.length,
    earliestRecord: rows.length ? rows[rows.length - 1].date : null,
    bookings: rows
  });
});

app.get("/api/premium/admin/dashboard", premiumAdmin, (req, res) => {
  premiumSyncCustomers();
  const clients = db.prepare("SELECT id FROM premium_clients WHERE active=1 AND deleted=0").all();

  let exact2 = 0, gt2 = 0, zero = 0, expired = 0, active = 0;
  for (const c of clients) {
    const state = premiumState(c.id);
    const sub = premiumSubscription(c.id);
    const rem = sub ? premiumUsage(c.id).remaining : 0;
    if (state.active) active++;
    if (rem === 2) exact2++;
    if (rem > 2) gt2++;
    if (rem === 0) zero++;
    if (state.reason === "EXPIRED") expired++;
  }

  res.json({ totalClients: clients.length, active, exact2, gt2, zero, expired });
});

app.get("/api/premium/admin/clients", premiumAdmin, (req, res) => {
  premiumSyncCustomers();
  const q = String(req.query.q || "").trim();
  const allRows = db.prepare(`
    SELECT * FROM premium_clients
    WHERE deleted=0
    ORDER BY updated_at DESC, id DESC
  `).all();

  // Keep profiles sharing a phone separate, with independent subscriptions and history.
  let rows = allRows.sort((a,b) => String(a.name).localeCompare(String(b.name), "el") || Number(a.id)-Number(b.id));
  if (q) {
    rows = rows.filter(c =>
      String(c.name || "").toLocaleLowerCase("el-GR").includes(q) ||
      String(c.phone || "").includes(q) ||
      String(c.email || "").toLocaleLowerCase("el-GR").includes(q)
    );
  }

  res.json(rows.map(c => {
    const sub = premiumSubscription(c.id);
    const usage = sub ? premiumUsage(c.id) : {used:0,remaining:0};
    const state = premiumState(c.id);
    return {
      id:c.id,name:c.name,phone:c.phone,email:c.email,active:c.active,manual_name:Boolean(c.manual_name),
      duplicate: false,
      subscription: sub ? {...sub,used:usage.used,remaining:usage.remaining,reserved:usage.reserved||0} : null,
      state
    };
  }));
});

app.get("/api/premium/admin/clients/:id", premiumAdmin, (req, res) => {
  const id = Number(req.params.id);
  const client = db.prepare("SELECT * FROM premium_clients WHERE id=? AND deleted=0").get(id);
  if (!client) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});

  const sub = premiumSubscription(id);
  const usage = sub ? premiumUsage(id) : {used:0,remaining:0,rows:[]};
  const history = db.prepare("SELECT * FROM premium_subscriptions WHERE client_id=? ORDER BY id DESC").all(id);
  const program = db.prepare(`
    SELECT p.* FROM premium_client_programs cp
    JOIN premium_programs p ON p.id=cp.program_id
    WHERE cp.client_id=? AND cp.active=1
    ORDER BY cp.id DESC LIMIT 1
  `).get(id);

  const workouts = db.prepare("SELECT * FROM premium_workouts WHERE client_id=? ORDER BY workout_date DESC").all(id);

  res.json({
    client: {...client, password_hash: undefined},
    subscription: sub ? {...sub, used:usage.used, remaining:usage.remaining, ...premiumBookingCapacity(client.id)} : null,
    subscription_history: history,
    booking_history: usage.rows,
    packages: premiumPackagesHistory(id),
    blocked: apexIsBlocked(client.phone),
    program: program || null,
    workouts
  });
});

app.post("/api/premium/admin/clients", premiumAdmin, (req, res) => {
  const {name, phone, email, password} = req.body || {};
  if (!name || !phone) return res.status(400).json({error:"Όνομα και τηλέφωνο είναι υποχρεωτικά."});

  const key = premiumCustomerKey(name, phone);
  const tombstone = db.prepare("SELECT id FROM premium_clients WHERE booking_customer_key=? AND deleted=1").get(key);
  if (tombstone) return res.status(409).json({error:"Αυτό το προφίλ έχει διαγραφεί και δεν μπορεί να επανενεργοποιηθεί."});

  const existing = db.prepare("SELECT id FROM premium_clients WHERE booking_customer_key=? AND deleted=0").get(key);

  if (existing) {
    const hash = password ? premiumHashPassword(password) : undefined;
    if (hash) db.prepare("UPDATE premium_clients SET password_hash=?,email=COALESCE(?,email),active=1,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(hash,email||null,existing.id);
    return res.json({ok:true,id:existing.id,existing:true});
  }

  const hash = password ? premiumHashPassword(password) : null;
  const info = db.prepare(`
    INSERT INTO premium_clients
    (booking_customer_key,booking_name,name,phone,email,password_hash)
    VALUES (?,?,?,?,?,?)
  `).run(key,name.trim(),name.trim(),phone.trim(),email||null,hash);

  db.prepare(`
    INSERT INTO premium_audit(admin_action,target_type,target_id,details)
    VALUES (?,?,?,?)
  `).run("CREATE_CLIENT","client",String(info.lastInsertRowid),JSON.stringify({name,phone}));

  res.json({ok:true,id:info.lastInsertRowid});
});

app.post("/api/premium/admin/clients/:id/password", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  const password = String(req.body?.password || "");
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({error:"Μη έγκυρος πελάτης."});
  if (password.length < 6) return res.status(400).json({error:"Ο κωδικός πρέπει να έχει τουλάχιστον 6 χαρακτήρες."});

  const client = db.prepare("SELECT id,name FROM premium_clients WHERE id=? AND deleted=0").get(id);
  if (!client) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});

  db.prepare("UPDATE premium_clients SET password_hash=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
    .run(premiumHashPassword(password), id);

  const message = `Ο κωδικός του πελάτη ${client.name} άλλαξε επιτυχώς.`;
  db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
    .run("CHANGE_PASSWORD","client",String(id),JSON.stringify({message}));

  res.json({ok:true,message});
});

app.post("/api/premium/admin/clients/:id/email", premiumAdmin, (req, res) => {
  const id = Number(req.params.id);
  const email = String(req.body?.email || "").trim();
  if (email && !/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email)) return res.status(400).json({error:"Το email δεν είναι σωστό."});
  const c = db.prepare("SELECT id,phone FROM premium_clients WHERE id=? AND deleted=0").get(id);
  if (!c) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});
  db.prepare("UPDATE premium_clients SET email=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(email || null, id);
  try {
    const pk = normalizePhone(c.phone);
    if (email) db.prepare("INSERT INTO reminder_contacts(phone_key,email,email_off) VALUES(?,?,0) ON CONFLICT(phone_key) DO UPDATE SET email=excluded.email,email_off=0,updated_at=CURRENT_TIMESTAMP").run(pk, email);
    else db.prepare("UPDATE reminder_contacts SET email=NULL WHERE phone_key=?").run(pk);
  } catch (e) {}
  res.json({ok:true});
});

app.post("/api/premium/admin/clients/:id/rename", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  const name = String(req.body?.name || "").trim().replace(/\s+/g, " ");
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({error:"Μη έγκυρος πελάτης."});
  if (name.length < 2) return res.status(400).json({error:"Βάλε σωστό ονοματεπώνυμο."});

  const client = db.prepare("SELECT id,name,phone,booking_name FROM premium_clients WHERE id=? AND deleted=0").get(id);
  if (!client) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});

  const duplicate = db.prepare(`
    SELECT id,name FROM premium_clients
    WHERE id<>? AND deleted=0 AND lower(trim(name))=lower(trim(?)) AND phone=?
    LIMIT 1
  `).get(id,name,client.phone);
  if (duplicate) {
    return res.status(409).json({
      error:`Υπάρχει ήδη πελάτης με το ίδιο όνομα και τηλέφωνο (ID ${duplicate.id}).`,
      duplicate_id:duplicate.id
    });
  }

  db.transaction(() => {
    rememberClientName.run(id, client.name, normalizeName(client.name));
    rememberClientName.run(id, name, normalizeName(name));
    db.prepare("UPDATE premium_clients SET name=?,booking_name=?,manual_name=1,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(name,name,id);
  })();

  db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
    .run("RENAME_CLIENT","client",String(id),JSON.stringify({from:client.name,to:name}));

  res.json({ok:true,message:`Το όνομα άλλαξε από «${client.name}» σε «${name}».`});
});

app.post("/api/premium/admin/clients/:id/delete", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({error:"Μη έγκυρος πελάτης."});

  const client = db.prepare("SELECT id,name,phone FROM premium_clients WHERE id=? AND deleted=0").get(id);
  if (!client) return res.status(404).json({error:"Πελάτης δεν βρέθηκε ή έχει ήδη διαγραφεί."});

  // Soft delete: bookings/history are preserved and the customer cannot be recreated by sync.
  db.prepare("UPDATE premium_clients SET deleted=1,active=0,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(id);
  db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
    .run("DELETE_CLIENT","client",String(id),JSON.stringify({name:client.name,phone:client.phone,soft_delete:true}));

  res.json({ok:true,message:`Ο πελάτης ${client.name} αφαιρέθηκε από τη λίστα.`});
});

function premiumPayAmount(v) {
  const n = Number(String(v ?? "").replace(",", ".").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}
function premiumPayMethod(v) {
  const m = String(v || "").trim();
  return ["Μετρητά", "Κάρτα", "Τράπεζα", "IRIS"].includes(m) ? m : null;
}
function premiumPayDate(v) {
  const d = String(v || "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const t = getAthensNowParts();
  return `${t.year}-${t.month}-${t.day}`;
}

// Admin: auto-renew on/off per member.
app.post("/api/premium/admin/clients/:id/auto-renew", premiumAdmin, (req, res) => {
  const id = Number(req.params.id);
  const on = req.body?.on === true || req.body?.on === 1 || req.body?.on === "1";
  const r = db.prepare("UPDATE premium_clients SET auto_renew=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND deleted=0").run(on ? 1 : 0, id);
  if (!r.changes) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});
  res.json({ok:true, message: on ? "Η αυτόματη ανανέωση ενεργοποιήθηκε." : "Η αυτόματη ανανέωση απενεργοποιήθηκε."});
});

// Admin: cash summary for a month (by payment date) + who owes.
app.get("/api/premium/admin/finance", premiumAdmin, (req, res) => {
  const t = getAthensNowParts();
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? String(req.query.month) : `${t.year}-${t.month}`;
  const paid = db.prepare(`
    SELECT s.id, s.client_id, s.package_sessions, s.service_type, s.start_date, s.end_date, s.paid_at, s.paid_amount, s.paid_method, c.name, c.phone
    FROM premium_subscriptions s JOIN premium_clients c ON c.id=s.client_id
    WHERE s.paid=1 AND substr(s.paid_at,1,7)=?
    ORDER BY s.paid_at DESC, s.id DESC
  `).all(month);
  const byMethod = {};
  let total = 0, withoutAmount = 0;
  for (const r of paid) {
    const m = r.paid_method || "Χωρίς τρόπο";
    byMethod[m] = byMethod[m] || {count: 0, total: 0};
    byMethod[m].count++;
    if (r.paid_amount != null) { byMethod[m].total += Number(r.paid_amount); total += Number(r.paid_amount); }
    else withoutAmount++;
  }
  const owed = db.prepare(`
    SELECT s.id, s.client_id, s.package_sessions, s.service_type, s.start_date, s.end_date, c.name, c.phone
    FROM premium_subscriptions s JOIN premium_clients c ON c.id=s.client_id
    WHERE s.active=1 AND s.paid=0 AND c.deleted=0
      AND s.id=(SELECT MAX(id) FROM premium_subscriptions WHERE client_id=s.client_id AND active=1)
    ORDER BY s.start_date ASC
  `).all();
  res.json({month, total: Math.round(total * 100) / 100, count: paid.length, without_amount: withoutAmount, by_method: byMethod, payments: paid, owed});
});

// Admin marks a package as paid / unpaid.
app.post("/api/premium/admin/subscriptions/:sid/payment", premiumAdmin, (req, res) => {
  const sid = Number(req.params.sid);
  const sub = db.prepare("SELECT * FROM premium_subscriptions WHERE id=?").get(sid);
  if (!sub) return res.status(404).json({error:"Το πακέτο δεν βρέθηκε."});
  const paid = req.body?.paid === true || req.body?.paid === 1 || req.body?.paid === "1";
  if (paid) {
    db.prepare("UPDATE premium_subscriptions SET paid=1,paid_at=?,paid_amount=?,paid_method=? WHERE id=?")
      .run(premiumPayDate(req.body?.paid_at), premiumPayAmount(req.body?.paid_amount), premiumPayMethod(req.body?.paid_method), sid);
  } else {
    db.prepare("UPDATE premium_subscriptions SET paid=0,paid_at=NULL,paid_amount=NULL,paid_method=NULL WHERE id=?").run(sid);
  }
  db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
    .run(paid ? "MARK_PAID" : "MARK_UNPAID", "subscription", String(sid), JSON.stringify(req.body || {}));
  res.json({ok:true, message: paid ? "Το πακέτο σημειώθηκε ως πληρωμένο." : "Το πακέτο σημειώθηκε ως απλήρωτο."});
});

app.post("/api/premium/admin/clients/:id/subscription", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  const sessions = Number(req.body?.package_sessions);
  const serviceType = String(req.body?.service_type || "").trim();
  const start = String(req.body?.start_date || "");
  const end = String(req.body?.end_date || "");
  if (![8,12,16,24].includes(sessions) || !SERVICES.includes(serviceType) || !start || !end) return res.status(400).json({error:"Επίλεξε υπηρεσία, πακέτο 8/12/16/24 συνεδριών και ημερομηνίες."});
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) {
    return res.status(400).json({error:"Οι ημερομηνίες δεν είναι σωστές."});
  }
  const selected = db.prepare("SELECT id,phone FROM premium_clients WHERE id=? AND deleted=0").get(id);
  if (!selected) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});
  const payNow = req.body?.paid === true || req.body?.paid === 1 || req.body?.paid === "1";
  const payAmount = premiumPayAmount(req.body?.paid_amount);
  const payMethod = premiumPayMethod(req.body?.paid_method);

  // One renewal action creates a distinct subscription/event for every active,
  // non-deleted profile sharing the selected phone. The selected profile is
  // included even if it was disabled so the existing renew flow can reactivate it.
  const normalizedPhone = normalizePhone(selected.phone);
  const targets = db.prepare("SELECT id,phone FROM premium_clients WHERE deleted=0 AND (active=1 OR id=?)")
    .all(id)
    .filter(client => normalizePhone(client.phone) === normalizedPhone);
  if (!targets.length) return res.status(404).json({error:"Δεν βρέθηκαν Premium προφίλ για αυτό το τηλέφωνο."});

  const renewAll = db.transaction(() => {
    for (const target of targets) {
      db.prepare("UPDATE premium_subscriptions SET active=0 WHERE client_id=?").run(target.id);
      const info = db.prepare(`
        INSERT INTO premium_subscriptions(client_id,package_sessions,service_type,start_date,end_date,paid,paid_at,paid_amount,paid_method)
        VALUES(?,?,?,?,?,?,?,?,?)
      `).run(target.id,sessions,serviceType,start,end,
        payNow && target.id === id ? 1 : 0,
        payNow && target.id === id ? premiumPayDate(req.body?.paid_at) : null,
        payNow && target.id === id ? payAmount : null,
        payNow && target.id === id ? payMethod : null);

      db.prepare("INSERT INTO premium_subscription_events(subscription_id,event_type,details) VALUES(?,?,?)")
        .run(info.lastInsertRowid,"RENEWAL",JSON.stringify({sessions,service_type:serviceType,start,end,phone_group:true}));
      db.prepare("UPDATE premium_clients SET active=1,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(target.id);
      db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
        .run("RENEW_SUBSCRIPTION","client",String(target.id),JSON.stringify({sessions,service_type:serviceType,start,end,phone_group:true}));
    }
  });
  renewAll();
  let merged = 0, trimmed = 0;
  db.transaction(() => { for (const t of targets) { const r = premiumNormalizePackages(t.id); merged += r.merged; trimmed += r.trimmed; } })();
  const message = merged
    ? "Οι ημερομηνίες συμπίπτουν με υπάρχον πακέτο, οπότε ενημερώθηκε το ίδιο πακέτο (δεν δημιουργήθηκε δεύτερο)."
    : trimmed
      ? "Δημιουργήθηκε νέο πακέτο. Το προηγούμενο είχε ολοκληρωθεί και έκλεισε την προηγούμενη μέρα."
      : "Δημιουργήθηκε νέο πακέτο.";
  res.json({ok:true,renewed_profiles:targets.length,merged,trimmed,message});
});

app.post("/api/premium/admin/clients/:id/subscription-type", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  const serviceType = String(req.body?.service_type || "").trim();
  if (!SERVICES.includes(serviceType)) return res.status(400).json({error:"Διάλεξε Personal Training ή Mini Group."});
  const client = db.prepare("SELECT id,phone FROM premium_clients WHERE id=? AND deleted=0").get(id);
  if (!client) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});
  const normalizedPhone = normalizePhone(client.phone);
  const targets = db.prepare("SELECT id,phone FROM premium_clients WHERE deleted=0 AND (active=1 OR id=?)")
    .all(id).filter(row => normalizePhone(row.phone) === normalizedPhone);
  let updated = 0;
  const setType = db.transaction(() => {
    for (const target of targets) {
      const subscription = premiumSubscription(target.id);
      if (!subscription) continue;
      db.prepare("UPDATE premium_subscriptions SET service_type=? WHERE id=?").run(serviceType,subscription.id);
      db.prepare("INSERT INTO premium_subscription_events(subscription_id,event_type,details) VALUES(?,?,?)")
        .run(subscription.id,"SERVICE_TYPE_UPDATED",JSON.stringify({service_type:serviceType}));
      db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
        .run("UPDATE_SUBSCRIPTION_SERVICE","client",String(target.id),JSON.stringify({service_type:serviceType}));
      updated++;
    }
  });
  setType();
  if (!updated) return res.status(404).json({error:"Δεν βρέθηκε συνδρομή για αυτό το τηλέφωνο."});
  res.json({ok:true,updated_profiles:updated,message:"Ο τύπος υπηρεσίας αποθηκεύτηκε."});
});

app.post("/api/premium/admin/clients/:id/correct", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  const sub = premiumSubscription(id);
  if (!sub) return res.status(404).json({error:"Δεν υπάρχει ενεργή συνδρομή."});

  const used = req.body?.sessions_used_override;
  const start = req.body?.start_date || null;
  const end = req.body?.end_date || null;
  if (used !== "" && used !== null && used !== undefined && (!Number.isFinite(Number(used)) || Number(used) < 0)) {
    return res.status(400).json({error:"Η χρήση συνεδριών δεν είναι σωστή."});
  }
  if (start && !/^\d{4}-\d{2}-\d{2}$/.test(String(start))) return res.status(400).json({error:"Λάθος ημερομηνία έναρξης."});
  if (end && !/^\d{4}-\d{2}-\d{2}$/.test(String(end))) return res.status(400).json({error:"Λάθος ημερομηνία λήξης."});
  if (start && end && String(start) > String(end)) return res.status(400).json({error:"Η έναρξη δεν μπορεί να είναι μετά τη λήξη."});

  db.prepare(`
    UPDATE premium_subscriptions
    SET sessions_used_override=?, start_date=COALESCE(?,start_date), end_date=COALESCE(?,end_date)
    WHERE id=?
  `).run(used === "" || used === null || used === undefined ? null : Number(used), start, end, sub.id);

  db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
    .run("CORRECT_SUBSCRIPTION","subscription",String(sub.id),JSON.stringify(req.body || {}));
  if (start || end) db.transaction(() => premiumNormalizePackages(id))();

  res.json({ok:true});
});

app.post("/api/premium/admin/clients/:id/disable", premiumAdmin, (req,res) => {
  db.prepare("UPDATE premium_clients SET active=0,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(Number(req.params.id));
  db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
    .run("DISABLE_CLIENT","client",req.params.id,"Client disabled");
  res.json({ok:true});
});

app.post("/api/premium/admin/clients/:id/enable", premiumAdmin, (req,res) => {
  db.prepare("UPDATE premium_clients SET active=1,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(Number(req.params.id));
  db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
    .run("ENABLE_CLIENT","client",req.params.id,"Client enabled");
  res.json({ok:true});
});

app.post("/api/premium/admin/clients/:id/reconcile", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  const sub = premiumSubscription(id);
  if (!sub) return res.status(404).json({error:"Δεν υπάρχει ενεργή συνδρομή."});
  db.prepare("UPDATE premium_subscriptions SET sessions_used_override=NULL WHERE id=?").run(sub.id);
  const usage = premiumUsage(id);
  db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
    .run("RECONCILE_BOOKING_USAGE","client",String(id),JSON.stringify({used:usage.used,remaining:usage.remaining}));
  res.json({ok:true,used:usage.used,remaining:usage.remaining});
});

app.get("/api/premium/admin/audit", premiumAdmin, (req,res) => {
  res.json(db.prepare("SELECT * FROM premium_audit ORDER BY id DESC LIMIT 300").all());
});


/* ----- Premium admin: manual visit / training entry ----- */

app.get("/api/premium/admin/clients/:id/manual-attendance", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  const client = db.prepare(
    "SELECT id,name FROM premium_clients WHERE id=? AND deleted=0"
  ).get(id);

  if (!client) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});

  const rawRows = db.prepare(`
    SELECT id, attendance_date AS date, attendance_time AS time, service, notes, created_at
    FROM premium_manual_attendance
    WHERE client_id=?
    ORDER BY attendance_date DESC, COALESCE(attendance_time,'') DESC, id DESC
  `).all(id);
  const usageRows = premiumUsage(id).rows.filter(r => r.source === "MANUAL_ATTENDANCE");
  const byId = new Map(usageRows.map(r => [Number(r.manual_attendance_id), r]));
  const rows = rawRows.map(r => ({...r, ...(byId.get(Number(r.id)) || {})}));
  res.json(rows);
});

app.post("/api/premium/admin/clients/:id/manual-attendance", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  const date = String(req.body?.date || "").trim();
  const time = String(req.body?.time || "").trim();
  const rawService = String(req.body?.service || "").trim();
  const notes = String(req.body?.notes || "").trim();

  if (!Number.isInteger(id) || id <= 0)
    return res.status(400).json({error:"Μη έγκυρος πελάτης."});

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    return res.status(400).json({error:"Η ημερομηνία είναι υποχρεωτική."});

  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    return res.status(400).json({error:"Λάθος ώρα."});

  const serviceMap = {
    "Personal":"Personal Training",
    "Personal Training":"Personal Training",
    "Mini":"Mini Group",
    "Mini Group":"Mini Group"
  };
  const service = serviceMap[rawService] || rawService;

  if (!["Personal Training","Mini Group"].includes(service))
    return res.status(400).json({error:"Διάλεξε Personal Training ή Mini Group."});

  const client = db.prepare(
    "SELECT id,name FROM premium_clients WHERE id=? AND deleted=0"
  ).get(id);

  if (!client) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});

  // The visit goes to the package whose dates cover it (even an older one),
  // and counts even if it goes over the package sessions.
  const coverPkg = premiumPackagesHistory(id).find(p => date >= p.start_date && date <= (p.period_end || p.end_date));
  if (!coverPkg)
    return res.status(400).json({error:"Δεν υπάρχει πακέτο που να καλύπτει αυτή την ημερομηνία. Φτιάξε πρώτα πακέτο με αυτές τις ημερομηνίες."});

  const duplicate = db.prepare(`
    SELECT id
    FROM premium_manual_attendance
    WHERE client_id=?
      AND attendance_date=?
      AND COALESCE(attendance_time,'')=?
      AND service=?
    LIMIT 1
  `).get(id,date,time,service);

  if (duplicate)
    return res.status(409).json({error:"Αυτή η προπόνηση έχει ήδη περαστεί."});

  const beforeUsage = premiumUsage(id);
  const matchingChargedBooking = beforeUsage.rows.some(r =>
    r.source === "BOOKING" && r.counted && r.date === date &&
    (r.time || "") === time && r.service === service
  );

  const info = db.prepare(`
    INSERT INTO premium_manual_attendance
    (client_id,attendance_date,attendance_time,service,notes)
    VALUES(?,?,?,?,?)
  `).run(id,date,time || null,service,notes || null);

  // If an admin has set a manual usage override, keep it in sync too.
  // A matching already-charged booking is not charged a second time.
  const currentSub = db.prepare("SELECT * FROM premium_subscriptions WHERE id=?").get(coverPkg.id);
  if (currentSub && currentSub.sessions_used_override !== null && currentSub.sessions_used_override !== undefined && !matchingChargedBooking) {
    db.prepare("UPDATE premium_subscriptions SET sessions_used_override=? WHERE id=?").run(
      Math.max(0, Number(currentSub.sessions_used_override) + 1), currentSub.id
    );
  }

  db.prepare(`
    INSERT INTO premium_audit(admin_action,target_type,target_id,details)
    VALUES(?,?,?,?)
  `).run(
    "ADD_MANUAL_ATTENDANCE",
    "client",
    String(id),
    JSON.stringify({date,time,service,notes})
  );

  const pkgAfter = premiumPackagesHistory(id).find(p => p.id === coverPkg.id) || coverPkg;
  const usage = premiumUsage(id);
  const dmyS = x => String(x || "").split("-").reverse().join("/");

  res.json({
    ok:true,
    id:Number(info.lastInsertRowid),
    used:usage.used,
    remaining:usage.remaining,
    package_id: coverPkg.id,
    message:`Η προπόνηση της ${client.name} καταχωρήθηκε στο πακέτο ${dmyS(coverPkg.start_date)} – ${dmyS(coverPkg.end_date)}${pkgAfter.extra ? ` (παραπάνω από το πακέτο: ${pkgAfter.extra})` : ""}.`
  });
});

app.post("/api/premium/admin/clients/:id/manual-attendance/:attendanceId/charge/remove", premiumAdmin, (req,res) => {
  const clientId = Number(req.params.id);
  const attendanceId = Number(req.params.attendanceId);
  const reason = apexAdminReason(req);
  if (!reason) return res.status(400).json({error: APEX_REASON_ERROR});
  const visit = db.prepare("SELECT * FROM premium_manual_attendance WHERE id=? AND client_id=?").get(attendanceId, clientId);
  if (!visit) return res.status(404).json({error:"Η χειροκίνητη επίσκεψη δεν βρέθηκε."});
  const current = premiumUsage(clientId).rows.find(r => r.source === "MANUAL_ATTENDANCE" && Number(r.manual_attendance_id) === attendanceId);
  if (!current || !current.counted) return res.status(409).json({error:"Η χειροκίνητη επίσκεψη δεν χρεώνεται αυτή τη στιγμή."});
  db.prepare(`INSERT INTO premium_manual_charge_exclusions(client_id,attendance_id,reason,active) VALUES(?,?,?,1)`).run(clientId, attendanceId, reason);
  const sub = premiumSubscription(clientId);
  if (sub && sub.sessions_used_override !== null && sub.sessions_used_override !== undefined) {
    db.prepare("UPDATE premium_subscriptions SET sessions_used_override=? WHERE id=?").run(Math.max(0, Number(sub.sessions_used_override)-1), sub.id);
  }
  db.prepare(`INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)`).run(
    "REMOVE_MANUAL_ATTENDANCE_CHARGE", "manual_attendance", String(attendanceId), JSON.stringify({clientId,reason})
  );
  const after = premiumUsage(clientId);
  res.json({ok:true,used:after.used,remaining:after.remaining,message:"Η χρέωση αφαιρέθηκε. Η χειροκίνητη επίσκεψη και το ιστορικό διατηρήθηκαν."});
});

app.post("/api/premium/admin/clients/:id/manual-attendance/:attendanceId/charge/restore", premiumAdmin, (req,res) => {
  const clientId = Number(req.params.id);
  const attendanceId = Number(req.params.attendanceId);
  const exclusion = db.prepare(`SELECT * FROM premium_manual_charge_exclusions WHERE client_id=? AND attendance_id=? AND active=1 ORDER BY id DESC LIMIT 1`).get(clientId, attendanceId);
  if (!exclusion) return res.status(404).json({error:"Δεν υπάρχει αφαιρεμένη χρέωση για αυτή την επίσκεψη."});
  db.prepare("UPDATE premium_manual_charge_exclusions SET active=0 WHERE id=?").run(exclusion.id);
  const sub = premiumSubscription(clientId);
  if (sub && sub.sessions_used_override !== null && sub.sessions_used_override !== undefined) {
    db.prepare("UPDATE premium_subscriptions SET sessions_used_override=? WHERE id=?").run(Math.min(Number(sub.package_sessions||0), Number(sub.sessions_used_override)+1), sub.id);
  }
  db.prepare(`INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)`).run(
    "RESTORE_MANUAL_ATTENDANCE_CHARGE", "manual_attendance", String(attendanceId), JSON.stringify({clientId,exclusionId:exclusion.id})
  );
  const after = premiumUsage(clientId);
  res.json({ok:true,used:after.used,remaining:after.remaining,message:"Η χρέωση της χειροκίνητης επίσκεψης επανήλθε."});
});

app.post("/api/premium/admin/manual-attendance/:id/delete", premiumAdmin, (req,res) => {
  const id = Number(req.params.id);
  const row = db.prepare("SELECT * FROM premium_manual_attendance WHERE id=?").get(id);

  if (!row) return res.status(404).json({error:"Η επίσκεψη δεν βρέθηκε."});
  const reason = apexAdminReason(req);
  if (!reason) return res.status(400).json({error: APEX_REASON_ERROR});

  db.prepare("DELETE FROM premium_manual_attendance WHERE id=?").run(id);

  db.prepare(`
    INSERT INTO premium_audit(admin_action,target_type,target_id,details)
    VALUES(?,?,?,?)
  `).run(
    "DELETE_MANUAL_ATTENDANCE",
    "manual_attendance",
    String(id),
    JSON.stringify({...row, reason})
  );

  res.json({ok:true,message:"Η επίσκεψη διαγράφηκε."});
});

/* ----- Admin correction of booking charges ----- */

app.post("/api/premium/admin/clients/:id/booking-charge/:bookingId/remove", premiumAdmin, (req,res) => {
  const clientId = Number(req.params.id);
  const bookingId = Number(req.params.bookingId);
  const reason = apexAdminReason(req);
  if (!reason) return res.status(400).json({error: APEX_REASON_ERROR});

  const client = db.prepare("SELECT id,name FROM premium_clients WHERE id=? AND deleted=0").get(clientId);
  if (!client) return res.status(404).json({error:"Πελάτης δεν βρέθηκε."});

  const usage = premiumUsage(clientId);
  const row = usage.rows.find(x => x.source === "BOOKING" && Number(x.booking_id) === bookingId);
  if (!row) return res.status(404).json({error:"Το ραντεβού δεν βρέθηκε στην καρτέλα του πελάτη."});
  if (!row.counted) return res.status(409).json({error:"Αυτή η προπόνηση δεν είναι αυτή τη στιγμή χρεωμένη."});

  const existing = db.prepare(`SELECT id FROM premium_booking_charge_exclusions WHERE client_id=? AND booking_id=? AND active=1 LIMIT 1`).get(clientId, bookingId);
  if (existing) return res.status(409).json({error:"Η χρέωση έχει ήδη αφαιρεθεί."});

  db.prepare(`
    INSERT INTO premium_booking_charge_exclusions(client_id,booking_id,reason,active)
    VALUES(?,?,?,1)
  `).run(clientId, bookingId, reason);

  const sub = premiumSubscription(clientId);
  if (sub && sub.sessions_used_override !== null && sub.sessions_used_override !== undefined) {
    const nextUsed = Math.max(0, Number(sub.sessions_used_override) - 1);
    db.prepare("UPDATE premium_subscriptions SET sessions_used_override=? WHERE id=?").run(nextUsed, sub.id);
  }

  db.prepare(`INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)`)
    .run("REMOVE_BOOKING_CHARGE","booking",String(bookingId),JSON.stringify({clientId,reason}));

  const after = premiumUsage(clientId);
  res.json({ok:true,used:after.used,remaining:after.remaining,message:"Η χρέωση αφαιρέθηκε χωρίς να διαγραφεί το ιστορικό."});
});

app.post("/api/premium/admin/clients/:id/booking-charge/:bookingId/restore", premiumAdmin, (req,res) => {
  const clientId = Number(req.params.id);
  const bookingId = Number(req.params.bookingId);
  const row = db.prepare(`SELECT * FROM premium_booking_charge_exclusions WHERE client_id=? AND booking_id=? AND active=1 ORDER BY id DESC LIMIT 1`).get(clientId,bookingId);
  if (!row) return res.status(404).json({error:"Δεν υπάρχει αφαιρεμένη χρέωση για αυτό το ραντεβού."});

  db.prepare("UPDATE premium_booking_charge_exclusions SET active=0 WHERE id=?").run(row.id);

  const sub = premiumSubscription(clientId);
  if (sub && sub.sessions_used_override !== null && sub.sessions_used_override !== undefined) {
    const nextUsed = Math.min(Number(sub.package_sessions || 0), Number(sub.sessions_used_override) + 1);
    db.prepare("UPDATE premium_subscriptions SET sessions_used_override=? WHERE id=?").run(nextUsed, sub.id);
  }

  db.prepare(`INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)`)
    .run("RESTORE_BOOKING_CHARGE","booking",String(bookingId),JSON.stringify({clientId,exclusionId:row.id}));

  const after = premiumUsage(clientId);
  res.json({ok:true,used:after.used,remaining:after.remaining,message:"Η χρέωση επανήλθε."});
});

/* ----- Program builder ----- */

app.get("/api/premium/admin/programs", premiumAdmin, (req,res) => {
  res.json(db.prepare("SELECT * FROM premium_programs WHERE active=1 ORDER BY name").all());
});

app.post("/api/premium/admin/programs", premiumAdmin, (req,res) => {
  const {name,days_per_week,description} = req.body || {};
  if (!name || ![2,3].includes(Number(days_per_week))) return res.status(400).json({error:"Όνομα και 2/3 ημέρες απαιτούνται."});
  const info = db.prepare("INSERT INTO premium_programs(name,days_per_week,description) VALUES(?,?,?)").run(name,Number(days_per_week),description||null);
  res.json({ok:true,id:info.lastInsertRowid});
});

app.post("/api/premium/admin/programs/:id/exercises", premiumAdmin, (req,res) => {
  const p = Number(req.params.id);
  const x = req.body || {};
  if (!x.name) return res.status(400).json({error:"Βάλε όνομα άσκησης."});
  const max = db.prepare("SELECT COALESCE(MAX(position),0) n FROM premium_program_exercises WHERE program_id=? AND day_no=?").get(p,Number(x.day_no||1)).n;
  const info = db.prepare(`
    INSERT INTO premium_program_exercises
    (program_id,day_no,position,name,sets,reps,target_weight,rest,tempo,notes,video_url,image_url)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(p,Number(x.day_no||1),max+1,x.name,x.sets||null,x.reps||null,x.target_weight||null,x.rest||null,x.tempo||null,x.notes||null,x.video_url||null,x.image_url||null);
  res.json({ok:true,id:info.lastInsertRowid});
});

app.get("/api/premium/admin/programs/:id", premiumAdmin, (req,res) => {
  const id=Number(req.params.id);
  const program=db.prepare("SELECT * FROM premium_programs WHERE id=?").get(id);
  if(!program) return res.status(404).json({error:"Πρόγραμμα δεν βρέθηκε."});
  const exercises=db.prepare("SELECT * FROM premium_program_exercises WHERE program_id=? ORDER BY day_no,position").all(id);
  res.json({program,exercises});
});

app.post("/api/premium/admin/clients/:id/program", premiumAdmin, (req,res) => {
  const clientId=Number(req.params.id), programId=Number(req.body?.program_id);
  if(!programId) return res.status(400).json({error:"Διάλεξε πρόγραμμα."});
  db.prepare("UPDATE premium_client_programs SET active=0 WHERE client_id=?").run(clientId);
  db.prepare("INSERT INTO premium_client_programs(client_id,program_id) VALUES(?,?)").run(clientId,programId);
  db.prepare("INSERT INTO premium_audit(admin_action,target_type,target_id,details) VALUES(?,?,?,?)")
    .run("ASSIGN_PROGRAM","client",String(clientId),JSON.stringify({programId}));
  res.json({ok:true});
});

/* =========================================================
   ADMIN - ΚΛΕΙΣΙΜΑΤΑ ΗΜΕΡΩΝ / ΩΡΩΝ
========================================================= */
app.get("/api/admin/closures", admin, (req, res) => {
  const now = getAthensNowParts();
  const today = `${now.year}-${now.month}-${now.day}`;
  res.json(db.prepare("SELECT id, date, time, reason FROM closures WHERE date >= ? ORDER BY date, COALESCE(time,'')").all(today));
});

app.post("/api/admin/closures", admin, (req, res) => {
  const date = String(req.body?.date || "").trim();
  const timeRaw = String(req.body?.time || "").trim();
  const time = timeRaw ? timeRaw.slice(0, 5) : null;
  const reason = String(req.body?.reason || "").trim().slice(0, 120) || null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "Λάθος ημερομηνία." });
  if (time && !/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: "Λάθος ώρα." });
  const exists = time
    ? db.prepare("SELECT id FROM closures WHERE date=? AND (time IS NULL OR time=?)").get(date, time)
    : db.prepare("SELECT id FROM closures WHERE date=? AND time IS NULL").get(date);
  if (exists) return res.json({ ok: true, id: exists.id, existing: true });
  if (!time) db.prepare("DELETE FROM closures WHERE date=? AND time IS NOT NULL").run(date);
  const info = db.prepare("INSERT INTO closures(date,time,reason) VALUES (?,?,?)").run(date, time, reason);
  const booked = db.prepare(`
    SELECT COUNT(b.id) AS n FROM bookings b JOIN slots s ON s.id=b.slot_id
    WHERE s.date=? AND (? IS NULL OR s.time=?)
  `).get(date, time, time).n;
  res.json({ ok: true, id: info.lastInsertRowid, existing_bookings: booked });
});

app.delete("/api/admin/closures/:id", admin, (req, res) => {
  db.prepare("DELETE FROM closures WHERE id=?").run(Number(req.params.id));
  res.json({ ok: true });
});

/* =========================================================
   ADMIN - ΑΝΤΙΓΡΑΦΟ ΑΣΦΑΛΕΙΑΣ ΒΑΣΗΣ
========================================================= */
app.get("/api/admin/backup", admin, async (req, res) => {
  const now = getAthensNowParts();
  const stamp = `${now.year}-${now.month}-${now.day}_${now.hour}${now.minute}`;
  const tmp = path.join(require("os").tmpdir(), `apex-backup-${Date.now()}.db`);
  try {
    await db.backup(tmp);
    // Οι συνδέσεις δεν χρειάζονται στο αντίγραφο.
    try {
      const b = new Database(tmp);
      b.exec("DELETE FROM app_sessions; VACUUM;");
      b.close();
    } catch (e) {}
    res.set("Cache-Control", "no-store");
    res.download(tmp, `apex-backup-${stamp}.db`, () => fs.unlink(tmp, () => {}));
  } catch (e) {
    fs.unlink(tmp, () => {});
    res.status(500).json({ error: "Δεν ήταν δυνατή η δημιουργία αντιγράφου." });
  }
});

/* =========================================================
   ΑΥΤΟΜΑΤΟ ΗΜΕΡΗΣΙΟ ΑΝΤΙΓΡΑΦΟ (κρατάει τα 14 τελευταία)
========================================================= */
const BACKUP_DIR = path.join(DB_DIR, "backups");
async function autoBackup() {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const now = getAthensNowParts();
    const file = path.join(BACKUP_DIR, `apex-${now.year}-${now.month}-${now.day}.db`);
    if (!fs.existsSync(file)) {
      await db.backup(file);
      console.log("Auto backup:", file);
    }
    const files = fs.readdirSync(BACKUP_DIR).filter(f => /^apex-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - 14))) fs.unlinkSync(path.join(BACKUP_DIR, f));
  } catch (e) {
    console.error("Auto backup failed:", e.message);
  }
}
setTimeout(autoBackup, 30 * 1000).unref();
setInterval(autoBackup, 6 * 60 * 60 * 1000).unref();

/* ----- Premium pages ----- */

/* =========================================================
   ΥΠΕΝΘΥΜΙΣΕΙΣ: ειδοποίηση κινητού + email (δωρεάν)
========================================================= */
require("./loyalty")({ app, db, premiumAdmin, premiumClientAuth, premiumPackagesHistory, premiumTodayString });
const apexNotify = require("./reminders")({ app, db, admin, premiumClientAuth, normalizePhone, athensLocalToMs: premiumAthensLocalToMs, premiumState });
require("./messages")({ app, db, premiumAdmin, premiumClientAuth, normalizePhone, notify: apexNotify });

app.get("/admin-premium.html", (req,res) => {
  res.sendFile(path.join(__dirname,"public","admin-premium.html"));
});

app.get("/app", (req,res) => {
  res.sendFile(path.join(__dirname,"public","app","index.html"));
});

app.get("/app/", (req,res) => {
  res.sendFile(path.join(__dirname,"public","app","index.html"));
});


/* =========================================================
   FRONTEND
========================================================= */

app.use(
  (req, res) => {

    if (
      req.method === "GET"

      &&

      !req.path.startsWith(
        "/api/"
      )

      &&

      req.path !==
        "/health"
    ) {

      return res.sendFile(
        path.join(
          __dirname,
          "public",
          "index.html"
        )
      );

    }


    res
      .status(404)
      .json({
        error:
          "Not found"
      });

  }
);


/* =========================================================
   START
========================================================= */

process.on("uncaughtException", err => {
  console.error("APEX uncaughtException:", err);
});

process.on("unhandledRejection", err => {
  console.error("APEX unhandledRejection:", err);
});

app.listen(
  PORT,
  () => {

    console.log(
      `APEX Training Lab Booking running on port ${PORT}`
    );

  }
);
