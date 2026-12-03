"""
Camera & WasteClassifier Modules — OpenCV Preprocessing + TensorFlow Lite Edge Inference.
Matches SDD Figure 3.0 (Camera & WasteClassifier classes).
"""

from __future__ import annotations

from pathlib import Path
from typing import Dict, Tuple

import numpy as np

try:
    import cv2
except ImportError:
    cv2 = None  # type: ignore

try:
    import tflite_runtime.interpreter as tflite
except ImportError:
    try:
        import tensorflow as tf
        tflite = tf.lite  # type: ignore
    except ImportError:
        tflite = None  # type: ignore


DEFAULT_LABELS: Dict[int, Tuple[str, str]] = {
    0: ("plastic_bottle", "Recyclable"),
    1: ("metal_can", "Recyclable"),
    2: ("cardboard_paper", "Recyclable"),
    3: ("food_organic", "Biodegradable"),
    4: ("paper_napkin_leaf", "Biodegradable"),
    5: ("plastic_wrapper_sachet", "Residual"),
    6: ("styrofoam_cup", "Residual"),
    7: ("battery_hazardous", "Hazardous"),
}


class Camera:
    """Captures 1080p frames from Raspberry Pi Camera Module V2 and extracts chute ROI."""

    def __init__(self, camera_index: int = 0, width: int = 1920, height: int = 1080) -> None:
        self.camera_index = camera_index
        self.width = width
        self.height = height
        self._cap = None

    def capture_image(self) -> np.ndarray:
        if cv2 is None:
            return np.zeros((224, 224, 3), dtype=np.uint8)
        if self._cap is None:
            self._cap = cv2.VideoCapture(self.camera_index)
            self._cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.width)
            self._cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.height)

        ok, frame = self._cap.read()
        if not ok or frame is None:
            raise RuntimeError("Failed to capture frame from Pi Camera Module V2")
        return frame

    @staticmethod
    def preprocess_image(frame: np.ndarray, input_size: Tuple[int, int] = (224, 224)) -> np.ndarray:
        """Crops central detection-zone ROI on the conveyor belt and normalizes to [0, 1]."""
        h, w = frame.shape[:2]
        margin_y, margin_x = int(h * 0.12), int(w * 0.18)
        roi = frame[margin_y : h - margin_y, margin_x : w - margin_x]
        if cv2 is not None:
            rgb = cv2.cvtColor(roi, cv2.COLOR_BGR2RGB)
            resized = cv2.resize(rgb, input_size, interpolation=cv2.INTER_AREA)
        else:
            resized = np.zeros((input_size[1], input_size[0], 3), dtype=np.uint8)
        tensor = resized.astype(np.float32) / 255.0
        return np.expand_dims(tensor, axis=0)

    def release(self) -> None:
        if self._cap is not None:
            self._cap.release()
            self._cap = None


class WasteClassifier:
    """Loads quantized MobileNetV2 TensorFlow Lite model and classifies chute images."""

    def __init__(self, model_path: str | Path = "edge_ai/models/sortbot_mobilenetv2.tflite") -> None:
        self.model_path = Path(model_path)
        self.labels = DEFAULT_LABELS
        self.interpreter = None
        self.input_details = None
        self.output_details = None
        self.load_model()

    def load_model(self) -> bool:
        if tflite is not None and self.model_path.exists():
            self.interpreter = tflite.Interpreter(model_path=str(self.model_path))
            self.interpreter.allocate_tensors()
            self.input_details = self.interpreter.get_input_details()
            self.output_details = self.interpreter.get_output_details()
            return True
        return False

    def classify_image(self, input_tensor: np.ndarray) -> Tuple[str, str, float]:
        """Returns (item_label, waste_category, confidence_score)."""
        if self.interpreter is None:
            # Hardware-in-the-loop fallback until trained .tflite file is placed in edge_ai/models/
            return ("plastic_bottle", "Recyclable", 0.91)

        in_dtype = self.input_details[0]["dtype"]
        if in_dtype == np.uint8:
            scale, zero_point = self.input_details[0]["quantization"]
            tensor_prepared = (input_tensor / scale + zero_point).astype(np.uint8)
        else:
            tensor_prepared = input_tensor.astype(in_dtype)

        self.interpreter.set_tensor(self.input_details[0]["index"], tensor_prepared)
        self.interpreter.invoke()
        raw_output = self.interpreter.get_tensor(self.output_details[0]["index"])[0]

        scores = raw_output.astype(np.float32)
        if scores.max() > 1.0 or scores.min() < 0.0:
            exp = np.exp(scores - np.max(scores))
            scores = exp / np.sum(exp)

        best_idx = int(np.argmax(scores))
        confidence = float(scores[best_idx])
        item_label, category = self.labels.get(best_idx, ("unknown_item", "Unknown"))
        return (item_label, category, confidence)
