# SortBot Hardware & 1-Axis Gantry Pinout Reference

## 1. Mechanical Operation (1-Axis "Claw-Machine" Overhead Drop Carriage)

1. **Home Position (Under Intake Chute):** The sliding drop bucket rests against the **Home Micro Limit Switch (`D10`, `LOW`)** with its bottom acrylic trapdoor held **closed (`15°`)** by `1× MG996R` servo (`D9`).
2. **In-Carriage Inspection:** Dropped dry solid waste lands inside the carriage:
   - `HC-SR04` #1 (`D3`/`D4`) triggers when distance `<= 15.0 cm`.
   - `Pi Camera Module V2` captures a `1080p` top-down frame under constant `12V` white LED chute illumination.
   - `LJ12A3-4-Z/BX` NPN inductive sensor (`D2` via `PC817` optocoupler) checks for metallic material.
3. **1-Axis Linear Slide (`A4`/`A5`):** Gantry motor drives the carriage horizontally along the `2020` V-slot rail (`GT2` belt) to stop directly over:
   - **Bin 1:** `Recyclable` (`750 ms` DC / `800` steps)
   - **Bin 2:** `Biodegradable` (`1450 ms` DC / `1600` steps)
   - **Bin 3:** `Residual` (`2150 ms` DC / `2400` steps)
   - **Bin 4:** `Exception Bin` (`2850 ms` DC / `3200` steps — isolates hazardous or `<68%` low-confidence items)
4. **Gravity Drop & Return Home:** `MG996R` opens the bottom trapdoor (`105°`) for `550 ms`, closes (`15°`), and the gantry motor reverses until `D10` clicks `LOW`.

## 2. Power Rail Safety Rules

- **`12V` DC Main Bus** *(from `220V AC` → `12V 5A` PSU + `12V` Battery Pack + `3S` BMS + `YX850` Failover Relay)*:
  - Powers `1-Axis Motor Driver` (`TB6600` or `L298N`), `LJ12A3` Inductive Sensor (`Brown = +12V`), and `12V` White Chute LED Strip.
- **Buck Converter #1 (`5.1V DC`, `4A`):** Dedicated exclusively to **Raspberry Pi 4** USB-C power (plus Arduino logic via USB and the `5× HC-SR04` sensors at `~75 mA` total).
- **Buck Converter #2 (`5.0V DC`, `4A`):** Dedicated exclusively to **`1× MG996R` Trapdoor Servo** and **`WS2812B` RGB LED Strip** so motor/LED current spikes never brown out the Raspberry Pi.
- **Common Ground:** Tie `12V Bus (-)`, `Buck #1 (-)`, `Buck #2 (-)`, and `Arduino GND` together at one terminal block.

## 3. Complete 20-Pin Arduino Uno Rev3 Allocation

| Pin | Direction | Connected Hardware | Notes |
| :--- | :--- | :--- | :--- |
| `D0` / `D1` | UART | USB Cable to Raspberry Pi 4 | `115200` baud line-delimited JSON; keep external wires off `D0`/`D1` |
| `D2` | `INPUT_PULLUP` | `LJ12A3` Inductive Sensor (`PC817` OUT) | `LOW` = metal detected (`12V` optically isolated from `5V` MCU) |
| `D3` / `D4` | `OUT` / `IN` | `HC-SR04` #1 — Intake Chute | `D3=TRIG`, `D4=ECHO` (3-sample median filtered) |
| `D5` / `D6` | `OUT` / `IN` | `HC-SR04` #2 — Recyclable Bin | `D5=TRIG`, `D6=ECHO` |
| `D7` / `D8` | `OUT` / `IN` | `HC-SR04` #3 — Biodegradable Bin | `D7=TRIG`, `D8=ECHO` |
| `D9` | `PWM OUT` | `1× MG996R` Trapdoor Servo | `15°` closed, `105°` open drop |
| `D10` | `INPUT_PULLUP` | `KW11-3Z` Home Micro Limit Switch | Wired between `D10` and `GND`; `LOW` when carriage is at Home |
| `D11` / `D12` | `OUT` / `IN` | `HC-SR04` #4 — Residual Bin | `D11=TRIG`, `D12=ECHO` |
| `D13` | `OUTPUT` | Status / Fault Heartbeat LED | Toggles on every `5s` telemetry heartbeat |
| `A0` / `A1` | `OUT` / `IN` | `HC-SR04` #5 — Exception Bin | `A0=TRIG`, `A1=ECHO` (`D14`/`D15`) |
| `A2` | `OUTPUT` | `WS2812B` RGB LED Strip (`DIN`) | Via `330Ω` resistor; Pixel `0` = Intake, Pixels `1–4` = Bins `1–4` |
| `A3` | `INPUT` | AC Mains Presence Voltage Divider | `30kΩ` / `10kΩ` ahead of relay (`>350` ADC = `AC_MAINS`, else `BATTERY_BACKUP`) |
| `A4` / `A5` | `OUTPUT` | 1-Axis Rail Motor Driver | `L298N` (`A4=IN1`, `A5=IN2`) or Stepper (`A4=STEP`, `A5=DIR`) |
