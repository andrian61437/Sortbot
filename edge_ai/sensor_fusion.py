"""
Decision-Level Sensor Fusion Engine (SDD Figure 3.0 & 14.0).
Combines TensorFlow Lite CNN visual classification with LJ12A3 Inductive Proximity
metal detection and ultrasonic bin-capacity checks to prevent AI spoofing and jamming.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Optional


METALLIC_LABELS = {
    "aluminum_can",
    "soda_can",
    "tin_can",
    "metal_scrap",
    "foil_metal",
}

HAZARDOUS_LABELS = {
    "battery",
    "e_waste",
    "aerosol_can",
    "broken_glass",
    "medical_waste",
    "unknown",
}


@dataclass
class FusionDecision:
    final_bin: str              # Recyclable | Biodegradable | Residual | Exception
    arduino_target: str         # RECYCLABLE | BIODEGRADABLE | RESIDUAL | EXCEPTION | OVERFLOW
    fusion_rule: str
    overflow_routed: bool
    is_spoof_override: bool


class SortingDecisionEngine:
    def __init__(
        self,
        confidence_threshold: float = 0.68,
        overflow_threshold_pct: float = 98.0,
        auto_overflow: bool = True,
    ) -> None:
        self.confidence_threshold = confidence_threshold
        self.overflow_threshold_pct = overflow_threshold_pct
        self.auto_overflow = auto_overflow

    def decide_category(
        self,
        item_label: str,
        vision_category: str,
        vision_confidence: float,
        metal_detected: bool,
        bin_fill_levels: Optional[Dict[str, float]] = None,
    ) -> FusionDecision:
        norm_label = item_label.strip().lower().replace(" ", "_")

        # Rule 1: Hazardous items always isolate to Exception Bin
        if norm_label in HAZARDOUS_LABELS or vision_category == "Hazardous":
            return self._check_overflow(
                final_bin="Exception",
                rule="Hazardous / Restricted Item -> Exception Bin",
                is_override=True,
                bin_fill_levels=bin_fill_levels,
            )

        # Rule 2: Low visual confidence + metal -> check if battery/hazard vs crushed metal can
        if vision_confidence < self.confidence_threshold:
            if metal_detected and vision_confidence >= 0.55:
                return self._check_overflow(
                    final_bin="Recyclable",
                    rule="Inductive Metal Recovery (Crushed/Deformed Metal) -> Recyclable",
                    is_override=True,
                    bin_fill_levels=bin_fill_levels,
                )
            return self._check_overflow(
                final_bin="Exception",
                rule=f"Low Vision Confidence ({vision_confidence:.0%}) -> Exception Bin",
                is_override=False,
                bin_fill_levels=bin_fill_levels,
            )

        # Rule 3: Anti-Spoofing — visually looks like metal can/foil, but LJ12A3 detects NO metal
        if norm_label in METALLIC_LABELS and not metal_detected:
            return self._check_overflow(
                final_bin="Residual",
                rule="Anti-Spoof Override: Shiny Non-Metal Wrapper -> Residual",
                is_override=True,
                bin_fill_levels=bin_fill_levels,
            )

        # Rule 4: Anti-Spoofing — visually looks like paper/plastic/organic, but LJ12A3 detects METAL
        if vision_category in ("Biodegradable", "Residual") and metal_detected:
            return self._check_overflow(
                final_bin="Recyclable",
                rule="Inductive Metal Override -> Recyclable",
                is_override=True,
                bin_fill_levels=bin_fill_levels,
            )

        # Rule 5: Standard validated category
        target = (
            vision_category
            if vision_category in ("Recyclable", "Biodegradable", "Residual")
            else "Exception"
        )
        rule_desc = (
            "Vision + Inductive Metal Confirmed"
            if metal_detected
            else "Vision High Confidence Match"
        )
        return self._check_overflow(
            final_bin=target,
            rule=rule_desc,
            is_override=False,
            bin_fill_levels=bin_fill_levels,
        )

    def _check_overflow(
        self,
        final_bin: str,
        rule: str,
        is_override: bool,
        bin_fill_levels: Optional[Dict[str, float]],
    ) -> FusionDecision:
        if (
            self.auto_overflow
            and bin_fill_levels
            and final_bin in bin_fill_levels
            and bin_fill_levels[final_bin] >= self.overflow_threshold_pct
        ):
            return FusionDecision(
                final_bin=final_bin,
                arduino_target="OVERFLOW",
                fusion_rule=f"{rule} [Compartment Full -> Directed to Overflow Unit]",
                overflow_routed=True,
                is_spoof_override=is_override,
            )

        return FusionDecision(
            final_bin=final_bin,
            arduino_target=final_bin.upper(),
            fusion_rule=rule,
            overflow_routed=False,
            is_spoof_override=is_override,
        )
