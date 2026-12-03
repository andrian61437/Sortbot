"""
SortBot SQLite Database Manager for Raspberry Pi 4 (Python 3).
Shares the exact same database/sortbot.db schema and PBKDF2-SHA256 password format
as database/init_db.js so both Python and Node tools interoperate seamlessly.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "sortbot.db"
SCHEMA_PATH = BASE_DIR / "schema.sql"


def hash_password(password: str, salt: Optional[str] = None) -> str:
    if salt is None:
        salt = os.urandom(16).hex()
    derived = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000, dklen=32
    ).hex()
    return f"pbkdf2_sha256$100000${salt}${derived}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algo, iterations_str, salt, expected_hex = stored_hash.split("$")
        if algo != "pbkdf2_sha256":
            return False
        derived = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            salt.encode("utf-8"),
            int(iterations_str),
            dklen=32,
        ).hex()
        return hmac.compare_digest(derived, expected_hex)
    except ValueError:
        return False


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def ensure_database() -> None:
    conn = get_connection()
    with open(SCHEMA_PATH, "r", encoding="utf-8") as f:
        conn.executescript(f.read())

    cur = conn.execute("SELECT COUNT(*) AS cnt FROM tbl_admin")
    if cur.fetchone()["cnt"] == 0:
        pwd_hash = hash_password("admin123", "sortbot2026salt01")
        conn.execute(
            """
            INSERT INTO tbl_admin (first_name, last_name, username, email, password_hash, remember_me)
            VALUES (?, ?, ?, ?, ?, 1)
            """,
            ("Jay", "Gaspar", "admin", "admin@sortbot.com", pwd_hash),
        )
        conn.execute(
            """
            INSERT INTO tbl_devices (
                device_name, device_type, device_code, location_name, location_details,
                status, power_mode, connection_type, ap_name, signal_strength,
                cpu_temp_c, cpu_usage_pct, servo_cycles, servo_max_cycles
            ) VALUES (?, ?, ?, ?, ?, 'online', 'AC_MAINS', 'Wi-Fi', 'SortBot-BuildingA-AP', -46, 48.0, 34.0, 1247, 5000)
            """,
            (
                "Indoor Unit #01",
                "SortBot v2.0 Conveyor-Servo",
                "SB-BLDGA-2F-01",
                "Building A · 2nd Floor · Indoor Unit #01",
                "Near Main Stairwell & Student Lounge",
            ),
        )
        bins = [
            ("Recyclable", 142, 35.0, "Good", "Est. 3 days left"),
            ("Biodegradable", 98, 82.0, "Warning", "Est. 2h left"),
            ("Residual", 54, 96.0, "CRITICAL", "Est. 0h left"),
            ("Exception", 7, 18.0, "Good", "Est. 5 days left"),
        ]
        conn.executemany(
            """
            INSERT INTO tbl_bin_levels (device_id, bin_type, item_count, fill_percentage, capacity_status, est_time_left)
            VALUES (1, ?, ?, ?, ?, ?)
            """,
            bins,
        )
        conn.commit()
    conn.close()


def log_classification(
    item_label: str,
    vision_category: str,
    vision_confidence: float,
    metal_detected: bool,
    fusion_rule: str,
    final_bin: str,
    overflow_routed: bool,
    sort_duration_s: float,
    bin_levels: Optional[Dict[str, float]] = None,
) -> Dict[str, Any]:
    """Records a completed waste classification + conveyor/servo actuation into SQLite."""
    conn = get_connection()
    try:
        conn.execute(
            """
            INSERT INTO tbl_classifications (
                device_id, item_label, vision_category, vision_confidence,
                metal_detected, fusion_rule_applied, final_bin, overflow_routed,
                sort_duration_s, is_accurate
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            """,
            (
                item_label,
                vision_category,
                round(vision_confidence, 4),
                1 if metal_detected else 0,
                fusion_rule,
                final_bin,
                1 if overflow_routed else 0,
                round(sort_duration_s, 2),
            ),
        )

        # Increment servo cycle counter
        conn.execute(
            "UPDATE tbl_devices SET servo_cycles = servo_cycles + 1, last_seen_at = CURRENT_TIMESTAMP WHERE id = 1"
        )

        # Update bin level from ultrasonic sensor or incremental estimate
        target_bin = final_bin if final_bin in ("Recyclable", "Biodegradable", "Residual", "Exception") else "Exception"
        row = conn.execute(
            "SELECT fill_percentage, item_count FROM tbl_bin_levels WHERE device_id = 1 AND bin_type = ?",
            (target_bin,),
        ).fetchone()
        if row:
            new_fill = (
                float(bin_levels[target_bin])
                if (bin_levels and target_bin in bin_levels)
                else min(100.0, round(float(row["fill_percentage"]) + 1.5, 1))
            )
            status = "CRITICAL" if new_fill >= 90 else ("Warning" if new_fill >= 75 else "Good")
            est = "Est. 0h left" if new_fill >= 95 else ("Est. 2h left" if new_fill >= 75 else "Est. 3 days left")
            conn.execute(
                """
                UPDATE tbl_bin_levels
                SET item_count = item_count + 1, fill_percentage = ?, capacity_status = ?,
                    est_time_left = ?, updated_at = CURRENT_TIMESTAMP
                WHERE device_id = 1 AND bin_type = ?
                """,
                (new_fill, status, est, target_bin),
            )

        conn.commit()
        return {"ok": True, "routed_bin": target_bin}
    finally:
        conn.close()
