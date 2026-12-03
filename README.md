# SortBot: Smart Waste Segregation System

**Computer Vision + Multi-Sensor Material Classification + 1-Axis Linear Drop Carriage ("Claw-Machine" Overhead Rail)**

This repository contains the complete starter codebase for **SortBot** aligned with your SDD, SRS, SPMP, and 1-axis overhead drop carriage design:

- **1-Axis Drop Carriage + 1× `MG996R` Trapdoor Firmware** (`firmware/`) — Arduino Uno Rev3 C++ firmware driving a 1-axis linear rail carriage (`L298N` + `12V` DC Geared Motor *or* `NEMA 17` Stepper + `GT2` timing belt), Home micro limit switch (`D10`), single `MG996R` bottom trapdoor/claw servo (`D9`), `LJ12A3` inductive metal sensor (`D2`), 5× `HC-SR04` ultrasonic sensors, and `WS2812B` addressable RGB LEDs (`A2`).
- **Raspberry Pi 4 Edge AI & Sensor Fusion** (`edge_ai/`) — OpenCV camera capture/ROI preprocessing, quantized TensorFlow Lite MobileNetV2 classifier, anti-spoofing Sensor Fusion engine, UART serial controller, and model training/quantization script.
- **Local SQLite Database** (`database/`) — Implements all SDD tables (`tbl_admin` through `tbl_settings`) plus `tbl_classifications` and `tbl_system_events`.
- **Mobile Web Monitoring Dashboard** (`web/`, `backend/app.py`, `run_server.js`) — Responsive Admin Control Panel featuring Login, 3-Step OTP Password Reset, Live 1-Axis Drop Carriage Simulator, Bin Monitor, CSV/JSON/Printable Reports, Insights, and Settings.

---

## Quick Start (Instant Preview on Windows/macOS/Linux)

```powershell
node run_server.js
```

Open **http://localhost:8000** in your browser:
- **Username / Email:** `admin` (or `admin@sortbot.com`)
- **Password:** `admin123`

---

## How the 1-Axis "Claw-Machine" Drop Carriage Works

1. **Home Position (Under Intake Chute):** The sliding drop bucket/carriage waits at the Home Limit Switch (`D10`) with its bottom door held **closed (`15°`)** by the single `MG996R` servo (`D9`).
2. **Inspect Inside Carriage:** When a user drops waste through the chute into the carriage, `HC-SR04` #1 (`D3/D4`) detects it, the `Pi Camera V2` snaps a top-down photo, and the `LJ12A3` inductive sensor (`D2`) checks for metal.
3. **Move Along 1-Axis Rail:** The motor drives the carriage in a straight line directly above **Bin 1 (Recyclable)**, **Bin 2 (Biodegradable)**, **Bin 3 (Residual)**, or **Bin 4 (Exception Bin)**.
4. **Drop & Return Home:** The `MG996R` servo opens the bottom trapdoor (`105°`) so gravity drops the item straight into that bin, closes the door (`15°`), and reverses the motor back along the rail until the **Home Limit Switch (`D10`)** clicks—eliminating position drift on every single cycle!

---

## Complete Arduino Uno Rev3 Pinout (`sortbot_arduino.ino`)

| Arduino Uno Pin | Connected Module | Purpose |
| :--- | :--- | :--- |
| `D0` / `D1` | USB Cable to Raspberry Pi 4 | `115200` baud JSON UART telemetry & commands |
| `D2` | `LJ12A3` Inductive Sensor *(via `PC817`)* | Metal detection (`INPUT_PULLUP`, `LOW` = metal) |
| `D3` / `D4` | `HC-SR04` #1 (Intake Chute) | Detects waste dropped into carriage (`< 15 cm`) |
| `D5` / `D6` | `HC-SR04` #2 (Recyclable Bin) | Compartment #1 fill-level percentage |
| `D7` / `D8` | `HC-SR04` #3 (Biodegradable Bin) | Compartment #2 fill-level percentage |
| `D9` | **1× `MG996R` Trapdoor Servo** | Closed (`15°`) while moving; opens (`105°`) to drop waste into bin |
| `D10` | **Home Micro Limit Switch (`KW11`)** | Stops returning carriage at exact Intake Chute position (`INPUT_PULLUP`) |
| `D11` / `D12` | `HC-SR04` #4 (Residual Bin) | Compartment #3 fill-level percentage |
| `D13` | Status / Fault LED | System heartbeat |
| `A0` / `A1` | `HC-SR04` #5 (Exception Bin) | Compartment #4 fill-level percentage |
| `A2` | **`WS2812B` RGB LED Strip (`DIN`)** | 1-wire control for Intake + 4 Bin Green/Yellow/Red LEDs |
| `A3` | `30kΩ` / `10kΩ` AC Sense Divider | Detects `220V AC Mains` vs `12V Battery Backup` |
| `A4` / `A5` | **1-Axis Rail Motor Driver** | `L298N` (`IN1` Fwd / `IN2` Rev) **or** Stepper Driver (`STEP` / `DIR` by setting `USE_STEPPER_AXIS 1`) |
