/**
 * Zero-Install Local Companion Server for SortBot (Node.js v24 built-in HTTP + SQLite).
 * Serves `web/` and `database/sortbot.db` with the exact same REST API contract as `backend/app.py`.
 *
 * Run:  node run_server.js
 * Open: http://localhost:8000
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { initDatabase, hashPassword, DB_PATH } = require('./database/init_db');

initDatabase(false);

const PORT = Number(process.env.PORT || 8000);
const WEB_DIR = path.join(__dirname, 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const PRESET_ITEMS = {
  aluminum_can: { name: 'Aluminum Soda Can', visCat: 'Recyclable', conf: 0.96, metal: true, raw: 'aluminum_can' },
  pet_bottle: { name: 'PET Water Bottle', visCat: 'Recyclable', conf: 0.93, metal: false, raw: 'pet_bottle' },
  banana_peel: { name: 'Banana Peel', visCat: 'Biodegradable', conf: 0.91, metal: false, raw: 'banana_peel' },
  styrofoam_cup: { name: 'Styrofoam Food Cup', visCat: 'Residual', conf: 0.90, metal: false, raw: 'styrofoam' },
  shiny_wrapper_spoof: { name: 'Shiny Foil Wrapper', visCat: 'Recyclable', conf: 0.74, metal: false, raw: 'aluminum_can' },
  crushed_painted_can: { name: 'Painted Metal Can', visCat: 'Residual', conf: 0.62, metal: true, raw: 'crushed_item' },
  battery_hazard: { name: 'AA Alkaline Battery', visCat: 'Hazardous', conf: 0.44, metal: true, raw: 'battery' }
};

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const [, iterStr, salt, expected] = parts;
  const derived = crypto.pbkdf2Sync(password, salt, Number(iterStr), 32, 'sha256').toString('hex');
  return crypto.timingSafeEqual(Buffer.from(derived, 'hex'), Buffer.from(expected, 'hex'));
}

function decideSensorFusion(rawLabel, visCat, conf, metal, levels, cfg) {
  const confThresh = Number(cfg.confidence_threshold || 0.68);
  const autoOverflow = String(cfg.auto_overflow_routing || 'true') === 'true';
  const metallicSet = new Set(['aluminum_can', 'soda_can', 'tin_can', 'metal_scrap', 'foil_metal']);
  const hazardSet = new Set(['battery', 'e_waste', 'aerosol_can', 'broken_glass', 'medical_waste', 'unknown']);

  let finalBin = 'Exception';
  let rule = 'Vision High Confidence Match';

  if (hazardSet.has(rawLabel) || visCat === 'Hazardous') {
    finalBin = 'Exception';
    rule = 'Hazardous / Restricted Item -> Exception Bin';
  } else if (conf < confThresh) {
    if (metal && conf >= 0.55) {
      finalBin = 'Recyclable';
      rule = 'Inductive Metal Recovery (Crushed/Deformed Metal) -> Recyclable';
    } else {
      finalBin = 'Exception';
      rule = `Low Vision Confidence (${Math.round(conf * 100)}%) -> Exception Bin`;
    }
  } else if (metallicSet.has(rawLabel) && !metal) {
    finalBin = 'Residual';
    rule = 'Anti-Spoof Override: Shiny Non-Metal Wrapper -> Residual';
  } else if ((visCat === 'Biodegradable' || visCat === 'Residual') && metal) {
    finalBin = 'Recyclable';
    rule = 'Inductive Metal Override -> Recyclable';
  } else {
    finalBin = ['Recyclable', 'Biodegradable', 'Residual'].includes(visCat) ? visCat : 'Exception';
    rule = metal ? 'Vision + Inductive Metal Confirmed' : 'Vision High Confidence Match';
  }

  let overflowRouted = false;
  let arduinoTarget = finalBin.toUpperCase();
  if (autoOverflow && Number(levels[finalBin] || 0) >= 98.0) {
    overflowRouted = true;
    arduinoTarget = 'OVERFLOW';
    rule += ' [Compartment Full -> Directed to Overflow Unit]';
  }

  return { finalBin, arduinoTarget, rule, overflowRouted };
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const idf = String(body.username || '').trim();
    const pwd = String(body.password || '');
    const remember = (body.remember_me ?? body.rememberMe) ? 1 : 0;

    const db = new DatabaseSync(DB_PATH);
    try {
      const admin = db.prepare('SELECT * FROM tbl_admin WHERE username = ? OR lower(email) = lower(?) LIMIT 1').get(idf, idf);
      if (!admin || !verifyPassword(pwd, admin.password_hash)) {
        return sendJson(res, 401, { ok: false, error: 'Invalid username/email or password.' });
      }
      db.prepare('UPDATE tbl_admin SET last_login_at = CURRENT_TIMESTAMP, remember_me = ? WHERE id = ?').run(remember, admin.id);
      const initials = ((admin.first_name[0] || 'A') + (admin.last_name[0] || '')).toUpperCase();
      return sendJson(res, 200, {
        ok: true,
        token: crypto.randomBytes(24).toString('hex'),
        admin: {
          id: admin.id,
          first_name: admin.first_name,
          last_name: admin.last_name,
          initials,
          username: admin.username,
          email: admin.email
        }
      });
    } finally {
      db.close();
    }
  }

  if (pathname === '/api/auth/forgot-password' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const db = new DatabaseSync(DB_PATH);
    try {
      const admin = db.prepare('SELECT id, email FROM tbl_admin WHERE lower(email) = ?').get(email);
      if (!admin) {
        return sendJson(res, 404, { ok: false, error: 'No administrator account registered with that email.' });
      }
      const otp = String(Math.floor(100000 + Math.random() * 900000));
      db.prepare(`
        INSERT INTO tbl_forgot_password (admin_id, email, otp_code, expires_at, is_verified, attempts_count)
        VALUES (?, ?, ?, datetime('now', '+10 minutes'), 0, 0)
      `).run(admin.id, admin.email, otp);
      db.prepare('UPDATE tbl_admin SET forgot_password = 1 WHERE id = ?').run(admin.id);
      console.log(`[SortBot Local OTP] Verification code for ${admin.email}: ${otp}`);
      return sendJson(res, 200, { ok: true, demo_otp: otp });
    } finally {
      db.close();
    }
  }

  if (pathname === '/api/auth/verify-code' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const code = String(body.code || '').trim();
    const db = new DatabaseSync(DB_PATH);
    try {
      const rec = db.prepare('SELECT * FROM tbl_forgot_password WHERE lower(email) = ? ORDER BY id DESC LIMIT 1').get(email);
      if (!rec) return sendJson(res, 404, { ok: false, error: 'No verification request found.' });
      if (rec.attempts_count >= 5) return sendJson(res, 429, { ok: false, error: 'Too many attempts. Request a new code.' });
      if (rec.otp_code !== code) {
        db.prepare('UPDATE tbl_forgot_password SET attempts_count = attempts_count + 1 WHERE id = ?').run(rec.id);
        return sendJson(res, 400, { ok: false, error: 'Incorrect 6-digit verification code.' });
      }
      db.prepare('UPDATE tbl_forgot_password SET is_verified = 1 WHERE id = ?').run(rec.id);
      return sendJson(res, 200, { ok: true });
    } finally {
      db.close();
    }
  }

  if (pathname === '/api/auth/reset-password' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const code = String(body.code || '').trim();
    const newPwd = String(body.new_password || body.newPassword || '');
    if (newPwd.length < 6) {
      return sendJson(res, 400, { ok: false, error: 'New password must be at least 6 characters.' });
    }
    const db = new DatabaseSync(DB_PATH);
    try {
      const rec = db.prepare(`
        SELECT * FROM tbl_forgot_password
        WHERE lower(email) = ? AND otp_code = ? AND is_verified = 1
        ORDER BY id DESC LIMIT 1
      `).get(email, code);
      if (!rec) return sendJson(res, 400, { ok: false, error: 'Verification session invalid or expired.' });

      db.prepare('UPDATE tbl_admin SET password_hash = ?, forgot_password = 0 WHERE id = ?').run(
        hashPassword(newPwd),
        rec.admin_id
      );
      db.prepare(`
        INSERT INTO tbl_system_events (device_id, event_type, module, severity, details)
        VALUES (1, 'PASSWORD_RESET', 'ResetPasswordController', 'info', 'Admin password updated successfully.')
      `).run();
      return sendJson(res, 200, { ok: true });
    } finally {
      db.close();
    }
  }

  if (pathname === '/api/dashboard' && req.method === 'GET') {
    const db = new DatabaseSync(DB_PATH);
    try {
      const device = db.prepare('SELECT * FROM tbl_devices WHERE id = 1').get();
      const bins = db.prepare('SELECT * FROM tbl_bin_levels WHERE device_id = 1 ORDER BY id').all();
      const alerts = db.prepare("SELECT * FROM tbl_alerts WHERE device_id = 1 AND status = 'unread' ORDER BY severity ASC, id DESC").all();
      const sensors = db.prepare('SELECT * FROM tbl_sensors WHERE device_id = 1 ORDER BY id').all();
      const recent_sorts = db.prepare('SELECT * FROM tbl_classifications WHERE device_id = 1 ORDER BY id DESC LIMIT 12').all();
      const kpi = db.prepare(`
        SELECT COUNT(*) AS total_sorts,
               ROUND(AVG(is_accurate) * 100.0, 0) AS accuracy_pct,
               ROUND(AVG(sort_duration_s), 1) AS avg_sort_s
        FROM tbl_classifications WHERE device_id = 1
      `).get();
      const eventCnt = db.prepare('SELECT COUNT(*) AS cnt FROM tbl_system_events').get().cnt;
      const alertLogCnt = db.prepare('SELECT COUNT(*) AS cnt FROM tbl_alert_logs').get().cnt;

      const settings = {};
      for (const r of db.prepare('SELECT key, value FROM tbl_settings').all()) settings[r.key] = r.value;

      const recyc = bins[0] ? bins[0].item_count : 142;
      const bio = bins[1] ? bins[1].item_count : 98;
      const resid = bins[2] ? bins[2].item_count : 54;
      const excep = bins[3] ? bins[3].item_count : 7;
      const totalItems = Math.max(1, recyc + bio + resid);

      return sendJson(res, 200, {
        ok: true,
        device,
        kpis: {
          sorted_today: kpi.total_sorts || 0,
          accuracy_pct: kpi.accuracy_pct || 91,
          avg_sort_s: kpi.avg_sort_s || 3.2
        },
        alerts,
        bins,
        sensors,
        recent_sorts,
        counts: {
          classifications_total: kpi.total_sorts || 0,
          events_total: eventCnt + alertLogCnt
        },
        weekly: {
          Recyclable: recyc,
          Biodegradable: bio,
          Residual: resid,
          Exception: excep,
          total_items: recyc + bio + resid,
          recycled_rate_pct: Number(((recyc / totalItems) * 100).toFixed(1))
        },
        daily_accuracy: [
          { day: 'M', pct: 89, flag: false },
          { day: 'T', pct: 92, flag: false },
          { day: 'W', pct: 90, flag: false },
          { day: 'T', pct: 84, flag: true },
          { day: 'F', pct: 91, flag: false },
          { day: 'S', pct: 93, flag: false },
          { day: 'S', pct: kpi.accuracy_pct || 91, flag: false }
        ],
        settings
      });
    } finally {
      db.close();
    }
  }

  const alertMatch = pathname.match(/^\/api\/alerts\/(\d+)\/action$/);
  if (alertMatch && req.method === 'POST') {
    const alertId = Number(alertMatch[1]);
    const body = await readJsonBody(req);
    const action = String(body.action || 'dismiss');
    const scheduled = String(body.scheduled_pickup || body.scheduledPickup || '');

    const db = new DatabaseSync(DB_PATH);
    try {
      const alert = db.prepare('SELECT * FROM tbl_alerts WHERE id = ?').get(alertId);
      if (!alert) return sendJson(res, 404, { ok: false, error: 'Alert not found.' });

      let msg = 'Alert dismissed by administrator.';
      if (action === 'collect') {
        db.prepare("UPDATE tbl_alerts SET status = 'resolved', read_at = CURRENT_TIMESTAMP WHERE id = ?").run(alertId);
        if (alert.bin_type) {
          db.prepare(`
            UPDATE tbl_bin_levels
            SET fill_percentage = 0.0, item_count = 0, capacity_status = 'Good',
                est_time_left = 'Est. 4 days left', updated_at = CURRENT_TIMESTAMP
            WHERE device_id = 1 AND bin_type = ?
          `).run(alert.bin_type);
        }
        msg = `Marked ${alert.bin_type || 'compartment'} collected and reset fill level to 0%.`;
      } else if (action === 'snooze') {
        db.prepare("UPDATE tbl_alerts SET status = 'snoozed', snoozed_until = datetime('now', '+30 minutes') WHERE id = ?").run(alertId);
        msg = 'Snoozed alert for 30 minutes.';
      } else if (action === 'schedule') {
        const whenStr = scheduled || 'Today · In 45 mins (Janitorial Shift B)';
        db.prepare("UPDATE tbl_alerts SET scheduled_pickup = ?, status = 'resolved', read_at = CURRENT_TIMESTAMP WHERE id = ?").run(whenStr, alertId);
        msg = `Scheduled collection pickup: ${whenStr}`;
      } else {
        db.prepare("UPDATE tbl_alerts SET status = 'dismissed', read_at = CURRENT_TIMESTAMP WHERE id = ?").run(alertId);
      }

      db.prepare('INSERT INTO tbl_alert_logs (alert_id, admin_id, action_taken, notes) VALUES (?, 1, ?, ?)').run(alertId, msg, '');
      db.prepare("INSERT INTO tbl_system_events (device_id, event_type, module, severity, details) VALUES (1, 'ALERT_ACTION', 'AlertManager', 'info', ?)").run(msg);
      return sendJson(res, 200, { ok: true, action_taken: msg });
    } finally {
      db.close();
    }
  }

  if (pathname === '/api/simulate-sort' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const preset = PRESET_ITEMS[body.preset] || PRESET_ITEMS.aluminum_can;

    const db = new DatabaseSync(DB_PATH);
    try {
      const cfg = {};
      for (const r of db.prepare('SELECT key, value FROM tbl_settings').all()) cfg[r.key] = r.value;

      const levels = {};
      for (const r of db.prepare('SELECT bin_type, fill_percentage FROM tbl_bin_levels WHERE device_id = 1').all()) {
        levels[r.bin_type] = Number(r.fill_percentage);
      }

      const decision = decideSensorFusion(preset.raw, preset.visCat, preset.conf, preset.metal, levels, cfg);
      const travelMap = {
        Recyclable: Number(cfg.travel_ms_recyclable || 900),
        Biodegradable: Number(cfg.travel_ms_biodegradable || 1750),
        Residual: Number(cfg.travel_ms_residual || 2600),
        Exception: Number(cfg.travel_ms_exception || 3350)
      };
      const conveyorMs = travelMap[decision.finalBin] || 2600;
      const sortDurationSec = Number((0.85 + conveyorMs / 1000).toFixed(2));

      db.prepare(`
        INSERT INTO tbl_classifications (
          device_id, item_label, vision_category, vision_confidence, metal_detected,
          fusion_rule_applied, final_bin, overflow_routed, sort_duration_s, is_accurate
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        preset.name,
        preset.visCat,
        preset.conf,
        preset.metal ? 1 : 0,
        decision.rule,
        decision.finalBin,
        decision.overflowRouted ? 1 : 0,
        sortDurationSec
      );

      db.prepare('UPDATE tbl_devices SET servo_cycles = servo_cycles + 1, last_seen_at = CURRENT_TIMESTAMP WHERE id = 1').run();

      const row = db.prepare('SELECT fill_percentage FROM tbl_bin_levels WHERE device_id = 1 AND bin_type = ?').get(decision.finalBin);
      if (row && !decision.overflowRouted) {
        const newFill = Math.min(100, Number((Number(row.fill_percentage) + 2.0).toFixed(1)));
        const warnT = Number(cfg.warning_threshold_pct || 75);
        const critT = Number(cfg.critical_threshold_pct || 90);
        const capStatus = newFill >= critT ? 'CRITICAL' : newFill >= warnT ? 'Warning' : 'Good';
        const est = newFill >= 95 ? 'Est. 0h left' : newFill >= warnT ? 'Est. 2h left' : 'Est. 3 days left';

        db.prepare(`
          UPDATE tbl_bin_levels
          SET item_count = item_count + 1, fill_percentage = ?, capacity_status = ?,
              est_time_left = ?, updated_at = CURRENT_TIMESTAMP
          WHERE device_id = 1 AND bin_type = ?
        `).run(newFill, capStatus, est, decision.finalBin);

        const openAlert = db.prepare("SELECT id FROM tbl_alerts WHERE bin_type = ? AND status = 'unread'").get(decision.finalBin);
        if (newFill >= critT && !openAlert) {
          db.prepare(`
            INSERT INTO tbl_alerts (device_id, sensor_id, bin_type, severity, alert_type, message, status)
            VALUES (1, 4, ?, 'critical', ?, ?, 'unread')
          `).run(
            decision.finalBin,
            `${decision.finalBin} Bin Critical`,
            `${Math.round(newFill)}% full — empty immediately to prevent overflow and jamming.`
          );
        } else if (newFill >= warnT && !openAlert) {
          db.prepare(`
            INSERT INTO tbl_alerts (device_id, sensor_id, bin_type, severity, alert_type, message, status)
            VALUES (1, 4, ?, 'warning', ?, ?, 'unread')
          `).run(
            decision.finalBin,
            `${decision.finalBin} Near Limit`,
            `${Math.round(newFill)}% full — schedule collection within 2 hours before it hits capacity.`
          );
        }
      }

      const devCycles = db.prepare('SELECT servo_cycles, servo_max_cycles FROM tbl_devices WHERE id = 1').get();
      db.prepare("UPDATE tbl_sensors SET detail_label = ? WHERE sensor_type = 'actuator'").run(
        `${devCycles.servo_cycles.toLocaleString()} / ${devCycles.servo_max_cycles.toLocaleString()} cycles`
      );

      return sendJson(res, 200, {
        ok: true,
        item_label: preset.name,
        final_bin: decision.finalBin,
        arduino_target: decision.arduinoTarget,
        fusion_rule: decision.rule,
        overflow_routed: decision.overflowRouted,
        conveyor_travel_ms: conveyorMs,
        sort_duration_s: sortDurationSec
      });
    } finally {
      db.close();
    }
  }

  if (pathname === '/api/profile' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const first = String(body.first_name || 'Jay').trim();
    const last = String(body.last_name || 'Gaspar').trim();
    const email = String(body.email || 'admin@sortbot.com').trim();
    const db = new DatabaseSync(DB_PATH);
    try {
      db.prepare('UPDATE tbl_admin SET first_name = ?, last_name = ?, email = ? WHERE id = 1').run(first, last, email);
      const initials = ((first[0] || 'A') + (last[0] || '')).toUpperCase();
      return sendJson(res, 200, { ok: true, admin: { first_name: first, last_name: last, email, initials } });
    } finally {
      db.close();
    }
  }

  if (pathname === '/api/settings' && (req.method === 'POST' || req.method === 'PUT')) {
    const body = await readJsonBody(req);
    const settingsObj = body.settings || {};
    const db = new DatabaseSync(DB_PATH);
    try {
      const upsert = db.prepare(`
        INSERT INTO tbl_settings (key, value, admin_id, updated_at)
        VALUES (?, ?, 1, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
      `);
      for (const [k, v] of Object.entries(settingsObj)) {
        upsert.run(String(k), String(v));
      }
      db.prepare("INSERT INTO tbl_system_events (device_id, event_type, module, severity, details) VALUES (1, 'SETTINGS_SAVED', 'SettingsManager', 'info', 'System configuration updated by Admin.')").run();
      return sendJson(res, 200, { ok: true });
    } finally {
      db.close();
    }
  }

  if (pathname === '/api/reset-demo' && req.method === 'POST') {
    initDatabase(true);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/reports/classifications.csv' && req.method === 'GET') {
    const db = new DatabaseSync(DB_PATH);
    try {
      const rows = db.prepare('SELECT * FROM tbl_classifications ORDER BY id DESC').all();
      const header = 'id,recorded_at,item_label,vision_category,vision_confidence,metal_detected,fusion_rule_applied,final_bin,overflow_routed,sort_duration_s';
      const lines = rows.map((r) =>
        [
          r.id,
          `"${r.recorded_at}"`,
          `"${String(r.item_label).replace(/"/g, '""')}"`,
          r.vision_category,
          r.vision_confidence,
          r.metal_detected,
          `"${String(r.fusion_rule_applied).replace(/"/g, '""')}"`,
          r.final_bin,
          r.overflow_routed,
          r.sort_duration_s
        ].join(',')
      );
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="sortbot_classifications.csv"'
      });
      return res.end([header, ...lines].join('\n'));
    } finally {
      db.close();
    }
  }

  if (pathname === '/api/reports/events.json' && req.method === 'GET') {
    const db = new DatabaseSync(DB_PATH);
    try {
      const systemEvents = db.prepare('SELECT * FROM tbl_system_events ORDER BY id DESC').all();
      const alertLogs = db.prepare('SELECT * FROM tbl_alert_logs ORDER BY id DESC').all();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="sortbot_system_events.json"'
      });
      return res.end(JSON.stringify({ exportedAt: new Date().toISOString(), systemEvents, alertLogs }, null, 2));
    } finally {
      db.close();
    }
  }

  // Static Frontend Serving
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(path.join(WEB_DIR, relPath));
  if (!safePath.startsWith(WEB_DIR) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  const ext = path.extname(safePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(safePath).pipe(res);
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`\n============================================================`);
    console.log(`  SortBot Web Monitoring System running at:`);
    console.log(`  -> http://localhost:${PORT}`);
    console.log(`  Default Login:  admin  /  admin123`);
    console.log(`============================================================\n`);
  });
}

module.exports = { server };
