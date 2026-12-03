# SortBot API Contract, SQLite Schema & Google Docs Workflow

## 1. Sensor Fusion Anti-Spoofing Rules (`SortingDecisionEngine`)

Implemented identically in `edge_ai/sensor_fusion.py` and `run_server.js`:
1. **Hazardous / Restricted Labels** (`battery`, `e_waste`, `aerosol_can`, `broken_glass`, `medical_waste`) → Always route to **`Exception`**.
2. **Low Vision Confidence (`< confidence_threshold`, default `0.68`)**:
   - If `metal_detected == true` and `confidence >= 0.55` (crushed/soiled metal can) → Recover to **`Recyclable`**.
   - Otherwise → Route to **`Exception`**.
3. **Shiny Non-Metal Spoof Override:** Vision predicts a metallic label (`aluminum_can`, `soda_can`, `tin_can`, `metal_scrap`, `foil_metal`), **but** `metal_detected == false` → Override to **`Residual`**.
4. **Hidden Metal Override:** Vision predicts `Biodegradable` or `Residual`, **but** `metal_detected == true` → Override to **`Recyclable`**.
5. **Overflow Protection:** If target compartment fill `>= 98%` and `auto_overflow_routing == true` → Emit `arduino_target = "OVERFLOW"` (`overflow_routed = true`) to direct users to the external **Overflow Unit**.

## 2. REST API Endpoints (`backend/app.py` & `run_server.js`)

Default Admin Login: `admin` (or `admin@sortbot.com`) / `admin123`.

- `POST /api/auth/login` — `{ username, password, remember_me }` → `{ ok, token, admin }`
- `POST /api/auth/forgot-password` — `{ email }` → `{ ok, demo_otp }` (stores 6-digit OTP in `tbl_forgot_password`)
- `POST /api/auth/verify-code` — `{ email, code }` → `{ ok }`
- `POST /api/auth/reset-password` — `{ email, code, new_password }` → `{ ok }`
- `GET /api/dashboard` — Returns `{ device, kpis, alerts, bins, sensors, recent_sorts, counts, weekly, daily_accuracy, settings }`
- `POST /api/alerts/:id/action` — `{ action: 'collect' | 'snooze' | 'schedule' | 'dismiss', scheduled_pickup }`
- `POST /api/simulate-sort` — `{ preset }` → Executes Sensor Fusion, logs to `tbl_classifications`, increments `servo_cycles`, updates `tbl_bin_levels`, and raises threshold alerts in `tbl_alerts`
- `POST /api/profile` & `POST|PUT /api/settings` — Persists admin profile and thresholds/timings
- `GET /api/reports/classifications.csv` & `GET /api/reports/events.json` — Administrative exports
- `POST /api/reset-demo` — Re-seeds clean baseline data

## 3. SQLite Tables (`database/schema.sql`)

`tbl_admin`, `tbl_forgot_password`, `tbl_devices`, `tbl_sensors`, `tbl_sensor_readings`, `tbl_bin_levels`, `tbl_alerts`, `tbl_alert_logs`, `tbl_settings`, `tbl_classifications`, and `tbl_system_events`.

## 4. Team Google Doc BOM & Wiring Guide Sync

- **Document Title:** *SortBot: Materials List, Wiring Guide & Estimated Budget*
- **Document ID:** `11dm7nGDE2O2EV3TWcuaq4BkiaRC8kdorO-5Haw1xYno`
- **URL:** `https://docs.google.com/document/d/11dm7nGDE2O2EV3TWcuaq4BkiaRC8kdorO-5Haw1xYno/edit`
- **Safe Update Procedure (via `gdocs` skill):**
  1. Always check `gdocs readonly read 11dm7nGDE2O2EV3TWcuaq4BkiaRC8kdorO-5Haw1xYno --json` first to verify whether teammates have added unresolved comments (`comments` array).
  2. For small price/pin edits, prefer surgical `gdocs mutate sed` or `gdocs mutate update-table` so embedded images and comments are preserved without hitting Drive image-upload rate limits (`~5` image uploads/minute).
