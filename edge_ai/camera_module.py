"""
Camera Capture & OpenCV Preprocessing Module (SDD Figure 3.0: Camera & WasteClassifier).
Captures 1080p frames from Raspberry Pi Camera Module V2, extracts the chute ROI,
evaluates ambient lighting brightness, and prepares a 224x224 normalized tensor for TFLite.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Optional, Tuple

import numpy as np

try:
    import cv2
except ImportError:  # pragma: no cover
    cv2 = None


@dataclass
class CapturedFrame:
    tensor: np.ndarray          # Shape (1, 224, 224, 3) float32 in [0, 1]
    mean_brightness: float      # 0..255 brightness metric to detect lighting degradation
    low_light_warning: bool


class CameraModule:
    def __init__(
        self,
        camera_index: int = 0,
        resolution: Tuple[int, int] = (1920, 1080),
        input_size: Tuple[int, int] = (224, 224),
    ) -> None:
        self.camera_index = camera_index
        self.resolution = resolution
        self.input_size = input_size
        self._cap = None

    def start(self) -> bool:
        if cv2 is None:
            return False
        self._cap = cv2.VideoCapture(self.camera_index)
        if not self._cap.isOpened():
            self._cap = None
            return False
        self._cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.resolution[0])
        self._cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.resolution[1])
        return True

    def capture_and_preprocess(self, image_path: Optional[Path] = None) -> CapturedFrame:
        frame_bgr = None
        if image_path is not None and cv2 is not None and image_path.exists():
            frame_bgr = cv2.imread(str(image_path))
        elif self._cap is not None and cv2 is not None:
            ok, frame = self._cap.read()
            if ok:
                frame_bgr = frame

        if frame_bgr is None or cv2 is None:
            # Fallback synthetic frame for headless/laptop HIL testing
            synthetic = np.full((1, self.input_size[1], self.input_size[0], 3), 0.65, dtype=np.float32)
            return CapturedFrame(tensor=synthetic, mean_brightness=165.0, low_light_warning=False)

        # Extract central 75% Region of Interest (ROI) corresponding to the conveyor intake zone
        h, w, _ = frame_bgr.shape
        y0, y1 = int(h * 0.125), int(h * 0.875)
        x0, x1 = int(w * 0.125), int(w * 0.875)
        roi_bgr = frame_bgr[y0:y1, x0:x1]

        gray = cv2.cvtColor(roi_bgr, cv2.COLOR_BGR2GRAY)
        brightness = float(np.mean(gray))

        roi_rgb = cv2.cvtColor(roi_bgr, cv2.COLOR_BGR2RGB)
        resized = cv2.resize(roi_rgb, self.input_size, interpolation=cv2.INTER_AREA)
        tensor = np.expand_dims(resized.astype(np.float32) / 255.0, axis=0)

        return CapturedFrame(
            tensor=tensor,
            mean_brightness=round(brightness, 1),
            low_light_warning=(brightness < 55.0),
        )

    def release(self) -> None:
        if self._cap is not None:
            self._cap.release()
            self._cap = None


@dataclass
class VisionPrediction:
    item_label: str
    category: str
    confidence: float


class WasteClassifier:
    """Runs quantized TensorFlow Lite CNN inference on the Raspberry Pi 4."""

    DEFAULT_LABELS = [
        ("aluminum_can", "Recyclable"),
        ("pet_bottle", "Recyclable"),
        ("cardboard", "Recyclable"),
        ("banana_peel", "Biodegradable"),
        ("paper_cup", "Biodegradable"),
        ("food_scrap", "Biodegradable"),
        ("chip_wrapper", "Residual"),
        ("styrofoam", "Residual"),
        ("plastic_sachet", "Residual"),
        ("battery", "Hazardous"),
    ]

    def __init__(self, model_path: Path) -> None:
        self.model_path = model_path
        self._interpreter = None
        self._input_details = None
        self._output_details = None
        self._load_model()

    def _load_model(self) -> None:
        if not self.model_path.exists():
            return
        try:
            from tflite_runtime.interpreter import Interpreter  # type: ignore
        except ImportError:
            try:
                from tensorflow.lite.python.interpreter import Interpreter  # type: ignore
            except ImportError:
                return

        self._interpreter = Interpreter(model_path=str(self.model_path))
        self._interpreter.allocate_tensors()
        self._input_details = self._interpreter.get_input_details()
        self._output_details = self._interpreter.get_output_details()

    def classify(self, tensor: np.ndarray) -> VisionPrediction:
        if self._interpreter is None:
            # Simulation fallback until trained sortbot_mobilenetv2.tflite is placed in edge_ai/models/
            return VisionPrediction(
                item_label="pet_bottle",
                category="Recyclable",
                confidence=0.92,
            )

        input_dtype = self._input_details[0]["dtype"]
        inp = tensor
        if input_dtype == np.uint8:
            inp = (tensor * 255.0).astype(np.uint8)

        self._interpreter.set_tensor(self._input_details[0]["index"], inp)
        self._interpreter.invoke()
        probs = np.squeeze(self._interpreter.get_tensor(self._output_details[0]["index"])).astype(np.float32)

        if probs.max() > 1.0:
            probs = probs / 255.0

        best_idx = int(np.argmax(probs))
        conf = float(probs[best_idx])
        label, category = (
            self.DEFAULT_LABELS[best_idx]
            if best_idx < len(self.DEFAULT_LABELS)
            else ("unknown", "Unknown")
        )
        return VisionPrediction(item_label=label, category=category, confidence=conf)
