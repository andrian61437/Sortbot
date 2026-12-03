"""
SortBot Main Edge Controller for Raspberry Pi 4 (SDD Figure 3.0: SortBotController).
Coordinates UART events from Arduino Uno, triggers Pi Camera V2 + TFLite inference,
applies Sensor Fusion, commands the straight-line conveyor + MG996R servo,
and logs telemetry into database/sortbot.db.
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Dict

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from database.db_manager import ensure_database, get_connection, log_classification
from edge_ai.camera_module import CameraModule, WasteClassifier
from edge_ai.sensor_fusion import SortingDecisionEngine

try:
    import serial  # type: ignore
except ImportError:
    serial = None


class SortBotController:
    def __init__(
        self,
        serial_port: str = "/dev/ttyACM0",
        baud_rate: int = 115200,
        model_path: Path = ROOT_DIR / "edge_ai" / "models" / "sortbot_mobilenetv2.tflite",
    ) -> None:
        ensure_database()
        self.serial_port = serial_port
        self.baud_rate = baud_rate
        self.camera = CameraModule()
        self.classifier = WasteClassifier(model_path=model_path)
        self.fusion = SortingDecisionEngine()
        self._bin_levels: Dict[str, float] = {
            "Recyclable": 35.0,
            "Biodegradable": 82.0,
            "Residual": 96.0,
            "Exception": 18.0,
        }

    def refresh_settings_from_db(self) -> None:
        conn = get_connection()
        try:
            rows = conn.execute("SELECT key, value FROM tbl_settings").fetchall()
            cfg = {r["key"]: r["value"] for r in rows}
            self.fusion.confidence_threshold = float(cfg.get("confidence_threshold", 0.68))
            self.fusion.auto_overflow = cfg.get("auto_overflow_routing", "true").lower() == "true"
        finally:
            conn.close()

    def process_detected_waste(self, metal_detected: bool) -> Dict[str, object]:
        t0 = time.perf_counter()
        self.refresh_settings_from_db()

        frame = self.camera.capture_and_preprocess()
        pred = self.classifier.classify(frame.tensor)
        decision = self.fusion.decide_category(
            item_label=pred.item_label,
            vision_category=pred.category,
            vision_confidence=pred.confidence,
            metal_detected=metal_detected,
            bin_fill_levels=self._bin_levels,
        )
        elapsed_s = max(0.4, round(time.perf_counter() - t0, 2))

        log_classification(
            item_label=pred.item_label.replace("_", " ").title(),
            vision_category=pred.category,
            vision_confidence=pred.confidence,
            metal_detected=metal_detected,
            fusion_rule=decision.fusion_rule,
            final_bin=decision.final_bin,
            overflow_routed=decision.overflow_routed,
            sort_duration_s=elapsed_s,
            bin_levels=self._bin_levels,
        )

        return {
            "cmd": "SORT",
            "bin": decision.arduino_target,
            "final_bin": decision.final_bin,
            "vision_label": pred.item_label,
            "confidence": round(pred.confidence, 3),
            "metal": metal_detected,
            "rule": decision.fusion_rule,
            "low_light": frame.low_light_warning,
        }

    def run_hardware_loop(self) -> None:
        if serial is None:
            raise RuntimeError("pyserial is not installed. Run `.venv/bin/pip install -r requirements.txt`.")

        self.camera.start()
        print(f"[SortBotController] Connecting to Arduino Uno on {self.serial_port} @ {self.baud_rate} bps...")
        with serial.Serial(self.serial_port, self.baud_rate, timeout=1.0) as ser:
            while True:
                raw = ser.readline().decode("utf-8", errors="ignore").strip()
                if not raw.startswith("{"):
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue

                event = msg.get("event")
                if "levels" in msg and isinstance(msg["levels"], dict):
                    for k, v in msg["levels"].items():
                        self._bin_levels[k] = float(v)

                if event == "OBJECT_DETECTED":
                    metal = bool(msg.get("metal", 0))
                    cmd = self.process_detected_waste(metal_detected=metal)
                    wire_msg = json.dumps({"cmd": "SORT", "bin": cmd["bin"]}) + "\n"
                    ser.write(wire_msg.encode("utf-8"))
                    print(f"[SortBot] Sorted -> {cmd['final_bin']} ({cmd['rule']})")


if __name__ == "__main__":
    port = sys.argv[1] if len(sys.argv) > 1 else "/dev/ttyACM0"
    controller = SortBotController(serial_port=port)
    controller.run_hardware_loop()
