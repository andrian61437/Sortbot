---
name: sortbot-dev
description: >-
  Develops, calibrates, tests, and documents the SortBot smart waste segregation
  system (1-axis claw-machine overhead drop carriage, Arduino Uno Rev3 C++
  firmware, Raspberry Pi 4 OpenCV + TensorFlow Lite + Sensor Fusion pipeline,
  SQLite database, Flask/Node mobile Web Monitoring Dashboard, and Google Docs
  BOM). Use this skill whenever working on any file, hardware configuration, AI
  model, API endpoint, UI screen, or documentation in the SortBot workspace.
---

# SortBot Project Skill (`sortbot-dev`)

Use this skill to keep hardware pinouts, 1-axis gantry mechanics, anti-spoofing sensor fusion rules, SQLite tables, dual Flask/Node backends, and project documentation synchronized across the **SortBot** repository.

## 1. Architecture & Repository Map

- `firmware/sortbot_arduino/sortbot_arduino.ino` & `firmware/platformio.ini` — Arduino Uno Rev3 C++ firmware driving the **1-Axis Linear Drop Carriage** (`A4`/`A5`), **Home Micro Limit Switch** (`D10`), **1× `MG996R` Bottom Trapdoor Servo** (`D9`), `LJ12A3` metal sensor (`D2`), 5× `HC-SR04` ultrasonic sensors, and **`WS2812B` RGB LED strip** (`A2`).
- `edge_ai/` — Raspberry Pi 4 Python 3 pipeline:
  - `camera_module.py` (`CameraModule` ROI crop + low-light check, `WasteClassifier` TFLite runtime)
  - `sensor_fusion.py` (`SortingDecisionEngine` anti-spoofing & overflow rules)
  - `sortbot_controller.py` (`115200`-baud USB UART hardware loop)
  - `train_tflite_model.py` (MobileNetV2 transfer learning + INT8/Float16 quantization)
- `database/` — Local SQLite schema (`schema.sql`), Python manager (`db_manager.py`), and Node v24 initializer (`init_db.js`) writing `database/sortbot.db`.
- `backend/app.py` & `run_server.js` — Identical REST API servers (Python Flask for Raspberry Pi 4; zero-install Node v24 `node:sqlite` server for instant PC preview on port `8000`).
- `web/` — Mobile-first Admin Control Panel (`index.html`, `css/styles.css`, `js/app.js`) implementing Login, 3-Step OTP Password Reset, Live 1-Axis Drop Carriage Simulator, Monitor, Reports, Insights, and Settings.

For detailed pinouts, power rail rules, and API/Google Docs specs, read:
- [Hardware & 1-Axis Gantry Pinout Reference](./references/hardware_and_pinout.md)
- [API Contract, SQLite Schema & Google Docs Sync](./references/api_and_gdocs_workflow.md)

## 2. Core Workflows

### A. Modifying Firmware or Hardware Calibration
1. Read [hardware_and_pinout.md](./references/hardware_and_pinout.md) before changing any Arduino pin or motor timing so zero pin conflicts are introduced across the 20 Uno I/O pins.
2. Keep `#define USE_STEPPER_AXIS` (`0` = `12V` DC Geared Motor + `L298N`; `1` = `NEMA 17` Stepper + `TB6600`/`A4988`) working for both drive modes in `firmware/sortbot_arduino/sortbot_arduino.ino`.
3. Always preserve the **Home Micro Limit Switch (`D10`)** homing stop on carriage return to prevent cumulative X-axis drift.

### B. Modifying Backend Endpoints, Database, or Sensor Fusion
1. **Dual-Backend Parity Rule:** Whenever you add or change an API route or JSON field, update **both** `backend/app.py` (Python Flask for RPi 4) and `run_server.js` (local Node v24 preview) plus `edge_ai/sensor_fusion.py` so laptop simulation and Raspberry Pi deployment stay 100% identical.
2. **Python Dependency Rule:** Never run global `pip install`. Always use `.venv/bin/pip` (Linux/RPi) or `.venv\Scripts\pip` (Windows) with `requirements.txt`.
3. **Password Hashing Compatibility:** Keep `pbkdf2_sha256$100000$<salt>$<hex>` identical between `database/init_db.js` and `database/db_manager.py`.

### C. Updating the Team's Google Doc BOM & Wiring Guide
- Read [api_and_gdocs_workflow.md](./references/api_and_gdocs_workflow.md) for the live Google Doc ID (`11dm7nGDE2O2EV3TWcuaq4BkiaRC8kdorO-5Haw1xYno`) and non-destructive `gdocs` update steps.

## 3. Mandatory Validation Step

After making any change to `database/`, `backend/`, `run_server.js`, `edge_ai/`, or `web/`, run the automated end-to-end verification script:

```powershell
node .agents/skills/sortbot-dev/scripts/verify_sortbot.js
```

Confirm the output ends with `SORTBOT_VERIFICATION_PASSED` before finishing your task.
