/**
 * ============================================================================
 * SortBot: Arduino Uno Rev3 Firmware
 * Mechanism: 1-Axis Linear Drop Carriage ("Claw-Machine" Overhead Track)
 *            + 1x MG996R Trapdoor/Claw Servo + Home Limit Switch + WS2812B LEDs
 * ============================================================================
 * How the 1-Axis Drop Carriage Works:
 *   1. Carriage waits at HOME directly under the Intake Chute with the MG996R
 *      bottom trapdoor CLOSED (15 deg).
 *   2. User drops waste into the carriage. Intake Ultrasonic (D3/D4) detects it,
 *      Pi Camera V2 captures top-down image, and LJ12A3 Inductive Sensor (D2)
 *      checks for metal through the carriage base.
 *   3. Raspberry Pi 4 sends target bin ("RECYCLABLE", "BIODEGRADABLE",
 *      "RESIDUAL", or "EXCEPTION").
 *   4. 1-Axis Gantry Motor drives the carriage in a straight line to stop
 *      directly above the target bin.
 *   5. MG996R Servo (D9) opens the bottom trapdoor/claw (105 deg) to drop the
 *      waste straight down into the bin, then closes (15 deg).
 *   6. Gantry Motor reverses direction to bring the carriage back to HOME until
 *      the Home Limit Switch (D10) clicks (or reverse timeout completes).
 *
 * Pin Mapping (Arduino Uno Rev3 + Sensor Shield v5.0):
 *   D0 / D1  : USB UART Serial to Raspberry Pi 4 (115200 baud)
 *   D2       : LJ12A3-4-Z/BX Inductive Proximity Sensor (via PC817, INPUT_PULLUP)
 *   D3 / D4  : HC-SR04 #1 - Intake / Carriage Detection (D3 = TRIG, D4 = ECHO)
 *   D5 / D6  : HC-SR04 #2 - Recyclable Bin Fill         (D5 = TRIG, D6 = ECHO)
 *   D7 / D8  : HC-SR04 #3 - Biodegradable Bin Fill      (D7 = TRIG, D8 = ECHO)
 *   D9       : 1x MG996R Servo Motor (Carriage Bottom Trapdoor / Drop Claw)
 *   D10      : Home Micro Limit Switch (INPUT_PULLUP, LOW when carriage is at Home)
 *   D11 / D12: HC-SR04 #4 - Residual Bin Fill           (D11 = TRIG, D12 = ECHO)
 *   D13      : Onboard Heartbeat / Fault Status LED
 *   A0 / A1  : HC-SR04 #5 - Exception Bin Fill          (A0 = TRIG, A1 = ECHO)
 *   A2       : WS2812B Addressable RGB LED Strip Data   (5 pixels via 330 Ohm)
 *   A3       : 220V AC Mains Presence Divider (HIGH = AC_MAINS, LOW = BATTERY)
 *   A4 / A5  : 1-Axis Drive Motor Control:
 *              - Default (DC Geared Motor + L298N): A4 = IN1 (Fwd), A5 = IN2 (Rev)
 *              - Optional (NEMA 17 Stepper + TB6600/A4988): set USE_STEPPER_AXIS 1
 *                so A4 = STEP, A5 = DIR!
 * ============================================================================
 */

#include <Arduino.h>
#include <Servo.h>
#include <Adafruit_NeoPixel.h>

// Set to 1 if using a NEMA 17 Stepper Motor + Stepper Driver (A4988/DRV8825/TB6600),
// or leave at 0 if using a 12V DC Geared Motor + L298N H-Bridge Driver.
#define USE_STEPPER_AXIS 0

// -------------------- Pin Definitions --------------------
constexpr uint8_t PIN_INDUCTIVE      = 2;
constexpr uint8_t PIN_US_INTAKE_TRIG = 3;
constexpr uint8_t PIN_US_INTAKE_ECHO = 4;

constexpr uint8_t PIN_US_RECYC_TRIG  = 5;
constexpr uint8_t PIN_US_RECYC_ECHO  = 6;

constexpr uint8_t PIN_US_BIO_TRIG    = 7;
constexpr uint8_t PIN_US_BIO_ECHO    = 8;

constexpr uint8_t PIN_SERVO_TRAPDOOR = 9;
constexpr uint8_t PIN_HOME_SWITCH    = 10; // Micro limit switch at Intake Home (LOW = pressed)

constexpr uint8_t PIN_US_RESID_TRIG  = 11;
constexpr uint8_t PIN_US_RESID_ECHO  = 12;
constexpr uint8_t PIN_HEARTBEAT_LED  = 13;

constexpr uint8_t PIN_US_EXCEP_TRIG  = A0;
constexpr uint8_t PIN_US_EXCEP_ECHO  = A1;
constexpr uint8_t PIN_WS2812B_DATA   = A2;
constexpr uint8_t PIN_AC_SENSE       = A3;
constexpr uint8_t PIN_AXIS_A         = A4; // L298N IN1 (Forward)  OR Stepper STEP
constexpr uint8_t PIN_AXIS_B         = A5; // L298N IN2 (Reverse)  OR Stepper DIR

// -------------------- Mechanical Calibration --------------------
constexpr float    INTAKE_TRIGGER_CM  = 15.0f;
constexpr float    BIN_EMPTY_DEPTH_CM = 45.0f;
constexpr float    BIN_FULL_DEPTH_CM  = 6.0f;

constexpr int      SERVO_CLOSED_ANGLE = 15;  // Holds carriage bottom door shut while moving
constexpr int      SERVO_DROP_ANGLE   = 105; // Opens bottom door / claw to drop waste into bin

// 1-Axis Linear Travel Calibration (DC Motor milliseconds from Home to each bin center)
uint16_t travelMsRecyclable    = 750;
uint16_t travelMsBiodegradable = 1450;
uint16_t travelMsResidual      = 2150;
uint16_t travelMsException     = 2850;

// Stepper mode target steps from Home (used when USE_STEPPER_AXIS == 1)
constexpr uint32_t STEPS_RECYCLABLE    = 800;
constexpr uint32_t STEPS_BIODEGRADABLE = 1600;
constexpr uint32_t STEPS_RESIDUAL      = 2400;
constexpr uint32_t STEPS_EXCEPTION     = 3200;
constexpr uint16_t STEP_PULSE_US       = 450; // Speed of NEMA 17 gantry

// -------------------- WS2812B LED Configuration --------------------
constexpr uint16_t NUM_LEDS = 5;
Adafruit_NeoPixel strip(NUM_LEDS, PIN_WS2812B_DATA, NEO_GRB + NEO_KHZ800);
Servo trapdoorServo;

// -------------------- Runtime State --------------------
enum class SystemState : uint8_t {
  IDLE_AT_HOME,
  WAITING_FOR_RPI_DECISION,
  GANTRY_SORTING
};

SystemState state = SystemState::IDLE_AT_HOME;
unsigned long stateEnteredMs    = 0;
unsigned long lastTelemetryMs   = 0;
unsigned long lastIntakeCheckMs = 0;
uint32_t servoCycleCount        = 1247;
float binFillPct[4]             = {35.0f, 82.0f, 96.0f, 18.0f};
String serialBuffer             = "";

// -------------------- Sensor & Motor Helpers --------------------

bool isAtHomeSwitch() {
  return digitalRead(PIN_HOME_SWITCH) == LOW;
}

void stopAxisMotor() {
#if USE_STEPPER_AXIS
  digitalWrite(PIN_AXIS_A, LOW);
#else
  digitalWrite(PIN_AXIS_A, LOW);
  digitalWrite(PIN_AXIS_B, LOW);
#endif
}

void moveCarriageToBin(uint16_t durationMs, uint32_t stepsCount) {
#if USE_STEPPER_AXIS
  digitalWrite(PIN_AXIS_B, HIGH); // Forward DIR
  for (uint32_t i = 0; i < stepsCount; i++) {
    digitalWrite(PIN_AXIS_A, HIGH);
    delayMicroseconds(STEP_PULSE_US);
    digitalWrite(PIN_AXIS_A, LOW);
    delayMicroseconds(STEP_PULSE_US);
  }
#else
  digitalWrite(PIN_AXIS_A, HIGH); // L298N Forward
  digitalWrite(PIN_AXIS_B, LOW);
  delay(durationMs);
  stopAxisMotor();
#endif
}

void returnCarriageToHome(uint16_t expectedMs, uint32_t maxSteps) {
#if USE_STEPPER_AXIS
  digitalWrite(PIN_AXIS_B, LOW); // Reverse DIR toward Home
  for (uint32_t i = 0; i < maxSteps + 400; i++) {
    if (isAtHomeSwitch()) break;
    digitalWrite(PIN_AXIS_A, HIGH);
    delayMicroseconds(STEP_PULSE_US);
    digitalWrite(PIN_AXIS_A, LOW);
    delayMicroseconds(STEP_PULSE_US);
  }
  stopAxisMotor();
#else
  digitalWrite(PIN_AXIS_A, LOW);
  digitalWrite(PIN_AXIS_B, HIGH); // L298N Reverse toward Home
  unsigned long t0 = millis();
  unsigned long safetyTimeout = expectedMs + 350;
  // Stops immediately on Home Limit Switch click, or falls back to timed return if switch not wired yet
  while ((millis() - t0) < safetyTimeout) {
    if (isAtHomeSwitch() && (millis() - t0) > 120) {
      break;
    }
    delay(5);
  }
  stopAxisMotor();
#endif
}

float readUltrasonicOnceCm(uint8_t trigPin, uint8_t echoPin) {
  digitalWrite(trigPin, LOW);
  delayMicroseconds(2);
  digitalWrite(trigPin, HIGH);
  delayMicroseconds(10);
  digitalWrite(trigPin, LOW);

  unsigned long duration = pulseIn(echoPin, HIGH, 26000UL);
  if (duration == 0) return 999.0f;
  return (duration * 0.0343f) * 0.5f;
}

float readUltrasonicMedianCm(uint8_t trigPin, uint8_t echoPin) {
  float a = readUltrasonicOnceCm(trigPin, echoPin);
  delay(8);
  float b = readUltrasonicOnceCm(trigPin, echoPin);
  delay(8);
  float c = readUltrasonicOnceCm(trigPin, echoPin);
  if ((a <= b && b <= c) || (c <= b && b <= a)) return b;
  if ((b <= a && a <= c) || (c <= a && a <= b)) return a;
  return c;
}

float depthToFillPercentage(float distanceCm) {
  if (distanceCm >= 900.0f) return -1.0f;
  float clamped = constrain(distanceCm, BIN_FULL_DEPTH_CM, BIN_EMPTY_DEPTH_CM);
  float pct = ((BIN_EMPTY_DEPTH_CM - clamped) / (BIN_EMPTY_DEPTH_CM - BIN_FULL_DEPTH_CM)) * 100.0f;
  return constrain(pct, 0.0f, 100.0f);
}

bool isMetalDetected() {
  return digitalRead(PIN_INDUCTIVE) == LOW;
}

const char* readPowerMode() {
  return (analogRead(PIN_AC_SENSE) > 350) ? "AC_MAINS" : "BATTERY_BACKUP";
}

uint32_t colorForFillPct(float pct) {
  if (pct >= 90.0f) return strip.Color(235, 30, 30);
  if (pct >= 75.0f) return strip.Color(245, 180, 0);
  return strip.Color(25, 200, 75);
}

void refreshBinLeds(uint32_t intakeStatusColor) {
  strip.setPixelColor(0, intakeStatusColor);
  for (uint8_t i = 0; i < 4; i++) {
    strip.setPixelColor(i + 1, colorForFillPct(binFillPct[i]));
  }
  strip.show();
}

void updateAllBinLevels() {
  const uint8_t trigs[4] = {PIN_US_RECYC_TRIG, PIN_US_BIO_TRIG, PIN_US_RESID_TRIG, PIN_US_EXCEP_TRIG};
  const uint8_t echos[4] = {PIN_US_RECYC_ECHO, PIN_US_BIO_ECHO, PIN_US_RESID_ECHO, PIN_US_EXCEP_ECHO};

  for (uint8_t i = 0; i < 4; i++) {
    float cm = readUltrasonicMedianCm(trigs[i], echos[i]);
    float pct = depthToFillPercentage(cm);
    if (pct >= 0.0f) binFillPct[i] = pct;
  }
}

void emitTelemetryJson(const char* eventName, const char* routedBin = "", unsigned long sortMs = 0) {
  Serial.print("{\"event\":\"");
  Serial.print(eventName);
  Serial.print("\",\"power\":\"");
  Serial.print(readPowerMode());
  Serial.print("\",\"servo_cycles\":");
  Serial.print(servoCycleCount);
  if (routedBin[0] != '\0') {
    Serial.print(",\"bin\":\"");
    Serial.print(routedBin);
    Serial.print("\",\"duration_ms\":");
    Serial.print(sortMs);
  }
  Serial.print(",\"levels\":{\"Recyclable\":");
  Serial.print(binFillPct[0], 1);
  Serial.print(",\"Biodegradable\":");
  Serial.print(binFillPct[1], 1);
  Serial.print(",\"Residual\":");
  Serial.print(binFillPct[2], 1);
  Serial.print(",\"Exception\":");
  Serial.print(binFillPct[3], 1);
  Serial.println("}}");
}

// -------------------- 1-Axis Claw-Machine Drop Sequence --------------------

void executeGantryDropSort(const String& targetBin) {
  state = SystemState::GANTRY_SORTING;
  unsigned long startMs = millis();

  if (targetBin == "OVERFLOW") {
    for (int i = 0; i < 4; i++) {
      refreshBinLeds(strip.Color(255, 0, 0));
      delay(150);
      refreshBinLeds(strip.Color(255, 190, 0));
      delay(150);
    }
    emitTelemetryJson("OVERFLOW_ALERT", "OVERFLOW", millis() - startMs);
    state = SystemState::IDLE_AT_HOME;
    refreshBinLeds(strip.Color(0, 40, 20));
    return;
  }

  uint16_t moveMs    = travelMsException;
  uint32_t moveSteps = STEPS_EXCEPTION;
  uint32_t ledColor  = strip.Color(160, 60, 240); // Purple = Exception

  if (targetBin == "RECYCLABLE") {
    moveMs    = travelMsRecyclable;
    moveSteps = STEPS_RECYCLABLE;
    ledColor  = strip.Color(0, 150, 255);
  } else if (targetBin == "BIODEGRADABLE") {
    moveMs    = travelMsBiodegradable;
    moveSteps = STEPS_BIODEGRADABLE;
    ledColor  = strip.Color(25, 220, 75);
  } else if (targetBin == "RESIDUAL") {
    moveMs    = travelMsResidual;
    moveSteps = STEPS_RESIDUAL;
    ledColor  = strip.Color(255, 145, 0);
  }

  // 1. Ensure bottom trapdoor is closed & travel straight along X-axis over target bin
  refreshBinLeds(ledColor);
  trapdoorServo.write(SERVO_CLOSED_ANGLE);
  moveCarriageToBin(moveMs, moveSteps);
  delay(120); // Settle above bin

  // 2. Open single MG996R trapdoor/claw to drop waste straight down into the bin
  trapdoorServo.write(SERVO_DROP_ANGLE);
  delay(550); // Allow item to fall cleanly into bin
  trapdoorServo.write(SERVO_CLOSED_ANGLE);
  delay(250);
  servoCycleCount++;

  // 3. Reverse carriage back along the 1-axis rail to Home under the Intake Chute
  returnCarriageToHome(moveMs, moveSteps);

  // 4. Update bin fill levels & report completion
  updateAllBinLevels();
  refreshBinLeds(strip.Color(0, 40, 20));
  emitTelemetryJson("SORT_COMPLETE", targetBin.c_str(), millis() - startMs);
  state = SystemState::IDLE_AT_HOME;
}

void handleSerialCommand(const String& line) {
  if (line.indexOf("\"cmd\":\"PING\"") >= 0) {
    updateAllBinLevels();
    emitTelemetryJson("HEARTBEAT");
    return;
  }
  if (line.indexOf("\"cmd\":\"HOME\"") >= 0) {
    trapdoorServo.write(SERVO_CLOSED_ANGLE);
    returnCarriageToHome(travelMsException, STEPS_EXCEPTION);
    emitTelemetryJson("HOMED");
    return;
  }
  if (line.indexOf("\"cmd\":\"SORT\"") >= 0) {
    if (line.indexOf("\"RECYCLABLE\"") >= 0) {
      executeGantryDropSort("RECYCLABLE");
    } else if (line.indexOf("\"BIODEGRADABLE\"") >= 0) {
      executeGantryDropSort("BIODEGRADABLE");
    } else if (line.indexOf("\"RESIDUAL\"") >= 0) {
      executeGantryDropSort("RESIDUAL");
    } else if (line.indexOf("\"OVERFLOW\"") >= 0) {
      executeGantryDropSort("OVERFLOW");
    } else {
      executeGantryDropSort("EXCEPTION");
    }
  }
}

void setup() {
  Serial.begin(115200);

  pinMode(PIN_INDUCTIVE, INPUT_PULLUP);
  pinMode(PIN_HOME_SWITCH, INPUT_PULLUP);
  pinMode(PIN_AC_SENSE, INPUT);
  pinMode(PIN_HEARTBEAT_LED, OUTPUT);

  pinMode(PIN_AXIS_A, OUTPUT);
  pinMode(PIN_AXIS_B, OUTPUT);
  stopAxisMotor();

  const uint8_t trigs[5] = {
    PIN_US_INTAKE_TRIG, PIN_US_RECYC_TRIG, PIN_US_BIO_TRIG, PIN_US_RESID_TRIG, PIN_US_EXCEP_TRIG
  };
  const uint8_t echos[5] = {
    PIN_US_INTAKE_ECHO, PIN_US_RECYC_ECHO, PIN_US_BIO_ECHO, PIN_US_RESID_ECHO, PIN_US_EXCEP_ECHO
  };
  for (uint8_t i = 0; i < 5; i++) {
    pinMode(trigs[i], OUTPUT);
    digitalWrite(trigs[i], LOW);
    pinMode(echos[i], INPUT);
  }

  trapdoorServo.attach(PIN_SERVO_TRAPDOOR);
  trapdoorServo.write(SERVO_CLOSED_ANGLE);

  // Home the 1-axis carriage on startup if not already touching Home switch
  if (!isAtHomeSwitch()) {
    returnCarriageToHome(1200, STEPS_EXCEPTION);
  }

  strip.begin();
  strip.setBrightness(215);
  updateAllBinLevels();
  refreshBinLeds(strip.Color(0, 40, 20));

  emitTelemetryJson("BOOT_READY");
}

void loop() {
  while (Serial.available() > 0) {
    char ch = static_cast<char>(Serial.read());
    if (ch == '\n' || ch == '\r') {
      if (serialBuffer.length() > 2) handleSerialCommand(serialBuffer);
      serialBuffer = "";
    } else if (serialBuffer.length() < 240) {
      serialBuffer += ch;
    }
  }

  unsigned long now = millis();

  if (state == SystemState::WAITING_FOR_RPI_DECISION && (now - stateEnteredMs > 4500UL)) {
    executeGantryDropSort("EXCEPTION");
  }

  if (state == SystemState::IDLE_AT_HOME && (now - lastIntakeCheckMs >= 90UL)) {
    lastIntakeCheckMs = now;
    float intakeCm = readUltrasonicMedianCm(PIN_US_INTAKE_TRIG, PIN_US_INTAKE_ECHO);

    if (intakeCm > 1.0f && intakeCm <= INTAKE_TRIGGER_CM) {
      refreshBinLeds(strip.Color(0, 180, 220)); // Cyan = Scanning inside carriage
      delay(250);
      bool metal = isMetalDetected();

      Serial.print("{\"event\":\"OBJECT_DETECTED\",\"distance_cm\":");
      Serial.print(intakeCm, 1);
      Serial.print(",\"metal\":");
      Serial.print(metal ? 1 : 0);
      Serial.print(",\"power\":\"");
      Serial.print(readPowerMode());
      Serial.println("\"}");

      state = SystemState::WAITING_FOR_RPI_DECISION;
      stateEnteredMs = millis();
    }
  }

  if (state == SystemState::IDLE_AT_HOME && (now - lastTelemetryMs >= 5000UL)) {
    lastTelemetryMs = now;
    digitalWrite(PIN_HEARTBEAT_LED, !digitalRead(PIN_HEARTBEAT_LED));
    updateAllBinLevels();
    refreshBinLeds(strip.Color(0, 40, 20));
    emitTelemetryJson("HEARTBEAT");
  }
}
