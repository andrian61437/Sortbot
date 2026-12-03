/**
 * Initializes and seeds database/sortbot.db using Node.js v24 built-in node:sqlite.
 * Compatible 100% with Python's sqlite3 database/db_manager.py (shared PBKDF2-SHA256 format).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = path.join(__dirname, 'sortbot.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex');
  return `pbkdf2_sha256$100000$${salt}$${derived}`;
}

function initDatabase(reset = false) {
  if (reset && fs.existsSync(DB_PATH)) {
    fs.unlinkSync(DB_PATH);
  }

  const db = new DatabaseSync(DB_PATH);
  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schemaSql);

  const existingAdmin = db.prepare('SELECT COUNT(*) AS cnt FROM tbl_admin').get();
  if (existingAdmin.cnt > 0) {
    db.close();
    return { initialized: false, dbPath: DB_PATH };
  }

  // 1. Seed Default Admin (Jay Gaspar -> "JG" badge in UI screenshots; username: admin, pass: admin123)
  const passwordHash = hashPassword('admin123', 'sortbot2026salt01');
  db.prepare(`
    INSERT INTO tbl_admin (first_name, last_name, username, email, password_hash, remember_me)
    VALUES (?, ?, ?, ?, ?, 1)
  `).run('Jay', 'Gaspar', 'admin', 'admin@sortbot.com', passwordHash);

  // 2. Seed Primary SortBot Unit (matches Figure 19 & 21)
  db.prepare(`
    INSERT INTO tbl_devices (
      device_name, device_type, device_code, location_name, location_details,
      status, power_mode, connection_type, ap_name, signal_strength,
      cpu_temp_c, cpu_usage_pct, servo_cycles, servo_max_cycles
    ) VALUES (?, ?, ?, ?, ?, 'online', 'AC_MAINS', 'Wi-Fi', 'SortBot-BuildingA-AP', -46, 48.0, 34.0, 1247, 5000)
  `).run(
    'Indoor Unit #01',
    'SortBot v2.0 Conveyor-Servo',
    'SB-BLDGA-2F-01',
    'Building A · 2nd Floor · Indoor Unit #01',
    'Near Main Stairwell & Student Lounge'
  );

  // 3. Seed Sensors & Actuators (matches Insights System Health in Figure 21 + Conveyor)
  const insertSensor = db.prepare(`
    INSERT INTO tbl_sensors (device_id, sensor_name, sensor_type, unit, status, detail_label)
    VALUES (1, ?, ?, ?, ?, ?)
  `);
  insertSensor.run('Raspberry Pi 4', 'edge_processor', 'C', 'Active', '48°C · 34% CPU');
  insertSensor.run('Pi Camera V2', 'camera', 'px', 'Active', '1080p');
  insertSensor.run('Arduino Uno', 'mcu_uart', 'baud', 'UART Connected', '115200 bps · AC Mains');
  insertSensor.run('Ultrasonic Sensor Array (5x)', 'ultrasonic', 'cm', 'Drift detected', 'Chute + 4 Bins');
  insertSensor.run('Conveyor + MG996R Servo', 'actuator', 'cycles', 'Operational', '1,247 / 5,000 cycles');
  insertSensor.run('LJ12A3 Inductive Sensor', 'inductive_proximity', 'bool', 'Active', 'Metal Anti-Spoof Ready');

  // 4. Seed Bin Capacity Levels (matches Figure 19: Recyclable 35%, Biodegradable 82%, Residual 96% + Exception Bin)
  const insertBin = db.prepare(`
    INSERT INTO tbl_bin_levels (device_id, bin_type, item_count, fill_percentage, capacity_status, est_time_left)
    VALUES (1, ?, ?, ?, ?, ?)
  `);
  insertBin.run('Recyclable', 142, 35.0, 'Good', 'Est. 3 days left');
  insertBin.run('Biodegradable', 98, 82.0, 'Warning', 'Est. 2h left');
  insertBin.run('Residual', 54, 96.0, 'CRITICAL', 'Est. 0h left');
  insertBin.run('Exception', 7, 18.0, 'Good', 'Est. 5 days left');

  // 5. Seed Active Alerts (matches Figure 19)
  const insertAlert = db.prepare(`
    INSERT INTO tbl_alerts (device_id, sensor_id, bin_type, severity, alert_type, message, status)
    VALUES (1, ?, ?, ?, ?, ?, 'unread')
  `);
  insertAlert.run(
    4,
    'Residual',
    'critical',
    'Residual Bin Critical',
    '96% full — empty immediately to prevent overflow and jamming.'
  );
  insertAlert.run(
    4,
    'Biodegradable',
    'warning',
    'Biodegradable Near Limit',
    '82% full — schedule collection within 2 hours before it hits capacity.'
  );

  // 6. Seed Default System Settings (Table 10.0)
  const defaultSettings = [
    ['warning_threshold_pct', '75'],
    ['critical_threshold_pct', '90'],
    ['confidence_threshold', '0.68'],
    ['classification_timeout_s', '4.5'],
    ['conveyor_speed_pwm', '190'],
    ['travel_ms_recyclable', '900'],
    ['travel_ms_biodegradable', '1750'],
    ['travel_ms_residual', '2600'],
    ['travel_ms_exception', '3350'],
    ['led_brightness_pct', '85'],
    ['push_notifications', 'true'],
    ['sound_alerts', 'true'],
    ['auto_overflow_routing', 'true'],
    ['serial_port', '/dev/ttyACM0'],
    ['ap_ssid', 'SortBot-BuildingA-AP'],
    ['data_retention_days', '90'],
    ['dashboard_refresh_sec', '5']
  ];
  const insertSetting = db.prepare(`
    INSERT INTO tbl_settings (key, value, admin_id) VALUES (?, ?, 1)
  `);
  for (const [k, v] of defaultSettings) {
    insertSetting.run(k, v);
  }

  // 7. Seed Classification History (247+ items so Monitor, Reports & Insights match screenshots immediately)
  const sampleItems = [
    ['Aluminum Soda Can', 'Recyclable', 0.96, 1, 'Vision + Metal Confirmed', 'Recyclable', 2.9, 1],
    ['PET Water Bottle', 'Recyclable', 0.93, 0, 'Vision High Confidence', 'Recyclable', 3.1, 1],
    ['Banana Peel', 'Biodegradable', 0.91, 0, 'Vision High Confidence', 'Biodegradable', 3.2, 1],
    ['Paper Coffee Cup', 'Biodegradable', 0.88, 0, 'Vision High Confidence', 'Biodegradable', 3.0, 1],
    ['Shiny Chip Wrapper', 'Recyclable', 0.72, 0, 'Anti-Spoof Override -> Non-Metal Foil', 'Residual', 3.5, 1],
    ['Crushed Tin Can', 'Residual', 0.64, 1, 'Inductive Metal Override -> Recyclable', 'Recyclable', 3.4, 1],
    ['Styrofoam Food Tray', 'Residual', 0.90, 0, 'Vision High Confidence', 'Residual', 3.3, 1],
    ['Corrugated Cardboard', 'Recyclable', 0.94, 0, 'Vision High Confidence', 'Recyclable', 2.8, 1],
    ['Apple Core', 'Biodegradable', 0.89, 0, 'Vision High Confidence', 'Biodegradable', 3.1, 1],
    ['AA Alkaline Battery', 'Unknown', 0.41, 1, 'Low Confidence / Hazardous -> Exception', 'Exception', 3.6, 1],
    ['crumpled Napkin', 'Biodegradable', 0.85, 0, 'Vision High Confidence', 'Biodegradable', 3.2, 1],
    ['Plastic Sachet', 'Residual', 0.87, 0, 'Vision High Confidence', 'Residual', 3.4, 0]
  ];

  const insertClass = db.prepare(`
    INSERT INTO tbl_classifications (
      device_id, item_label, vision_category, vision_confidence, metal_detected,
      fusion_rule_applied, final_bin, overflow_routed, sort_duration_s, is_accurate, recorded_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, 0, ?, ?, datetime('now', ?))
  `);

  db.exec('BEGIN TRANSACTION');
  for (let i = 0; i < 247; i++) {
    const row = sampleItems[i % sampleItems.length];
    // Keep ~91% accuracy today and ~3.2s average sort time
    const accurate = (i % 11 === 0) ? 0 : 1;
    const dur = Number((2.8 + ((i % 9) * 0.1)).toFixed(2));
    const minsAgo = `-${(247 - i) * 2} minutes`;
    insertClass.run(row[0], row[1], row[2], row[3], row[4], row[5], dur, accurate, minsAgo);
  }
  db.exec('COMMIT');

  // 8. Seed System Event History
  const insertEvent = db.prepare(`
    INSERT INTO tbl_system_events (device_id, event_type, module, severity, details, created_at)
    VALUES (1, ?, ?, ?, ?, datetime('now', ?))
  `);
  const events = [
    ['SYSTEM_BOOT', 'SortBotController', 'info', 'SortBot v2.0 initialized: TFLite model loaded, UART connected at 115200 bps.', '-6 hours'],
    ['POWER_STATUS', 'SystemStatusMonitor', 'info', 'Operating on 220V AC Mains; 12V backup battery charged at 99%.', '-5 hours'],
    ['SPOOF_PREVENTED', 'SortingDecisionEngine', 'info', 'Shiny snack wrapper flagged non-metallic by LJ12A3; routed to Residual.', '-3 hours'],
    ['SENSOR_DRIFT', 'UltrasonicSensor', 'warning', 'Minor echo jitter (+/-1.4cm) detected on Residual ultrasonic sensor; median filter active.', '-2 hours'],
    ['THRESHOLD_WARNING', 'AlertManager', 'warning', 'Biodegradable bin crossed 80% warning threshold (currently 82%).', '-90 minutes'],
    ['THRESHOLD_CRITICAL', 'AlertManager', 'critical', 'Residual bin reached 96% critical threshold; WS2812B LED #3 set to RED.', '-25 minutes']
  ];
  for (const ev of events) {
    insertEvent.run(ev[0], ev[1], ev[2], ev[3], ev[4]);
  }

  db.close();
  return { initialized: true, dbPath: DB_PATH };
}

if (require.main === module) {
  const reset = process.argv.includes('--reset');
  const res = initDatabase(reset);
  console.log(res.initialized ? `Initialized & seeded ${res.dbPath}` : `Database ready at ${res.dbPath}`);
}

module.exports = { initDatabase, hashPassword, DB_PATH };
