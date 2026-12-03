"""
SortBot Web Monitoring System Backend (Python 3 Flask + SQLite).
Serves the mobile-optimized web dashboard (`web/`) and REST API endpoints on Raspberry Pi 4.
Matches `run_server.js` JSON payload contract 100%.
"""

from __future__ import annotations

import csv
import io
import json
import random
import secrets
import sys
from datetime import datetime, timedelta
from pathlib import Path

from flask import Flask, Response, jsonify, request, send_from_directory

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from database.db_manager import (
    ensure_database,
    get_connection,
    hash_password,
    log_classification,
    verify_password,
)
from edge_ai.sensor_fusion import SortingDecisionEngine

WEB_DIR = ROOT_DIR / "web"
app = Flask(__name__, static_folder=str(WEB_DIR), static_url_path="")

PRESET_ITEMS = {
    "aluminum_can": ("Aluminum Soda Can", "Recyclable", 0.96, True, "aluminum_can"),
    "pet_bottle": ("PET Water Bottle", "Recyclable", 0.93, False, "pet_bottle"),
    "banana_peel": ("Banana Peel", "Biodegradable", 0.91, False, "banana_peel"),
    "styrofoam_cup": ("Styrofoam Food Cup", "Residual", 0.90, False, "styrofoam"),
    "shiny_wrapper_spoof": ("Shiny Foil Wrapper", "Recyclable", 0.74, False, "aluminum_can"),
    "crushed_painted_can": ("Painted Metal Can", "Residual", 0.62, True, "crushed_item"),
    "battery_hazard": ("AA Alkaline Battery", "Hazardous", 0.44, True, "battery"),
}


@app.route("/")
def serve_index():
    return send_from_directory(WEB_DIR, "index.html")


@app.post("/api/auth/login")
def api_login():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    remember = 1 if (data.get("remember_me") or data.get("rememberMe")) else 0

    conn = get_connection()
    try:
        admin = conn.execute(
            "SELECT * FROM tbl_admin WHERE username = ? OR lower(email) = lower(?) LIMIT 1",
            (identifier, identifier),
        ).fetchone()
        if not admin or not verify_password(password, admin["password_hash"]):
            return jsonify({"ok": False, "error": "Invalid username/email or password."}), 401

        conn.execute(
            "UPDATE tbl_admin SET last_login_at = CURRENT_TIMESTAMP, remember_me = ? WHERE id = ?",
            (remember, admin["id"]),
        )
        conn.commit()
        initials = (admin["first_name"][:1] + admin["last_name"][:1]).upper()
        return jsonify(
            {
                "ok": True,
                "token": secrets.token_hex(24),
                "admin": {
                    "id": admin["id"],
                    "first_name": admin["first_name"],
                    "last_name": admin["last_name"],
                    "initials": initials,
                    "username": admin["username"],
                    "email": admin["email"],
                },
            }
        )
    finally:
        conn.close()


@app.post("/api/auth/forgot-password")
def api_forgot_password():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    conn = get_connection()
    try:
        admin = conn.execute("SELECT id, email FROM tbl_admin WHERE lower(email) = ?", (email,)).fetchone()
        if not admin:
            return jsonify({"ok": False, "error": "No administrator account registered with that email."}), 404

        otp = f"{random.randint(100000, 999999)}"
        expires = (datetime.utcnow() + timedelta(minutes=10)).strftime("%Y-%m-%d %H:%M:%S")
        conn.execute(
            """
            INSERT INTO tbl_forgot_password (admin_id, email, otp_code, expires_at, is_verified, attempts_count)
            VALUES (?, ?, ?, ?, 0, 0)
            """,
            (admin["id"], admin["email"], otp, expires),
        )
        conn.execute("UPDATE tbl_admin SET forgot_password = 1 WHERE id = ?", (admin["id"],))
        conn.commit()
        return jsonify({"ok": True, "demo_otp": otp})
    finally:
        conn.close()


@app.post("/api/auth/verify-code")
def api_verify_code():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    code = str(data.get("code", "")).strip()
    conn = get_connection()
    try:
        rec = conn.execute(
            "SELECT * FROM tbl_forgot_password WHERE lower(email) = ? ORDER BY id DESC LIMIT 1",
            (email,),
        ).fetchone()
        if not rec:
            return jsonify({"ok": False, "error": "No active verification code found."}), 404
        if rec["attempts_count"] >= 5:
            return jsonify({"ok": False, "error": "Too many invalid attempts. Request a new code."}), 429
        if rec["otp_code"] != code:
            conn.execute(
                "UPDATE tbl_forgot_password SET attempts_count = attempts_count + 1 WHERE id = ?",
                (rec["id"],),
            )
            conn.commit()
            return jsonify({"ok": False, "error": "Incorrect 6-digit verification code."}), 400

        conn.execute("UPDATE tbl_forgot_password SET is_verified = 1 WHERE id = ?", (rec["id"],))
        conn.commit()
        return jsonify({"ok": True})
    finally:
        conn.close()


@app.post("/api/auth/reset-password")
def api_reset_password():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    code = str(data.get("code", "")).strip()
    new_pwd = str(data.get("new_password") or data.get("newPassword") or "")
    if len(new_pwd) < 6:
        return jsonify({"ok": False, "error": "Password must be at least 6 characters."}), 400

    conn = get_connection()
    try:
        rec = conn.execute(
            """
            SELECT * FROM tbl_forgot_password
            WHERE lower(email) = ? AND otp_code = ? AND is_verified = 1
            ORDER BY id DESC LIMIT 1
            """,
            (email, code),
        ).fetchone()
        if not rec:
            return jsonify({"ok": False, "error": "Verification session invalid or expired."}), 400

        conn.execute(
            "UPDATE tbl_admin SET password_hash = ?, forgot_password = 0 WHERE id = ?",
            (hash_password(new_pwd), rec["admin_id"]),
        )
        conn.commit()
        return jsonify({"ok": True})
    finally:
        conn.close()


@app.get("/api/dashboard")
def api_dashboard():
    conn = get_connection()
    try:
        device = dict(conn.execute("SELECT * FROM tbl_devices WHERE id = 1").fetchone())
        bins = [dict(r) for r in conn.execute("SELECT * FROM tbl_bin_levels WHERE device_id = 1 ORDER BY id").fetchall()]
        alerts = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM tbl_alerts WHERE device_id = 1 AND status = 'unread' ORDER BY severity ASC, id DESC"
            ).fetchall()
        ]
        sensors = [dict(r) for r in conn.execute("SELECT * FROM tbl_sensors WHERE device_id = 1 ORDER BY id").fetchall()]
        recent_sorts = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM tbl_classifications WHERE device_id = 1 ORDER BY id DESC LIMIT 12"
            ).fetchall()
        ]
        kpi = conn.execute(
            """
            SELECT COUNT(*) AS total_sorts,
                   ROUND(AVG(is_accurate) * 100.0, 0) AS accuracy_pct,
                   ROUND(AVG(sort_duration_s), 1) AS avg_sort_s
            FROM tbl_classifications WHERE device_id = 1
            """
        ).fetchone()
        event_count = conn.execute("SELECT COUNT(*) AS cnt FROM tbl_system_events").fetchone()["cnt"]
        alert_log_count = conn.execute("SELECT COUNT(*) AS cnt FROM tbl_alert_logs").fetchone()["cnt"]
        settings = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM tbl_settings").fetchall()}

        recyc = int(bins[0]["item_count"]) if bins else 142
        bio = int(bins[1]["item_count"]) if len(bins) > 1 else 98
        resid = int(bins[2]["item_count"]) if len(bins) > 2 else 54
        excep = int(bins[3]["item_count"]) if len(bins) > 3 else 7
        total_items = max(1, recyc + bio + resid)

        return jsonify(
            {
                "ok": True,
                "device": device,
                "kpis": {
                    "sorted_today": int(kpi["total_sorts"] or 0),
                    "accuracy_pct": int(kpi["accuracy_pct"] or 91),
                    "avg_sort_s": float(kpi["avg_sort_s"] or 3.2),
                },
                "alerts": alerts,
                "bins": bins,
                "sensors": sensors,
                "recent_sorts": recent_sorts,
                "counts": {
                    "classifications_total": int(kpi["total_sorts"] or 0),
                    "events_total": int(event_count + alert_log_count),
                },
                "weekly": {
                    "Recyclable": recyc,
                    "Biodegradable": bio,
                    "Residual": resid,
                    "Exception": excep,
                    "total_items": recyc + bio + resid,
                    "recycled_rate_pct": round((recyc / total_items) * 100.0, 1),
                },
                "daily_accuracy": [
                    {"day": "M", "pct": 89, "flag": False},
                    {"day": "T", "pct": 92, "flag": False},
                    {"day": "W", "pct": 90, "flag": False},
                    {"day": "T", "pct": 84, "flag": True},
                    {"day": "F", "pct": 91, "flag": False},
                    {"day": "S", "pct": 93, "flag": False},
                    {"day": "S", "pct": int(kpi["accuracy_pct"] or 91), "flag": False},
                ],
                "settings": settings,
            }
        )
    finally:
        conn.close()


@app.post("/api/alerts/<int:alert_id>/action")
def api_alert_action(alert_id: int):
    data = request.get_json(silent=True) or {}
    action = str(data.get("action", "dismiss"))
    scheduled = str(data.get("scheduled_pickup") or data.get("scheduledPickup") or "")

    conn = get_connection()
    try:
        alert = conn.execute("SELECT * FROM tbl_alerts WHERE id = ?", (alert_id,)).fetchone()
        if not alert:
            return jsonify({"ok": False, "error": "Alert not found."}), 404

        if action == "collect":
            conn.execute(
                "UPDATE tbl_alerts SET status = 'resolved', read_at = CURRENT_TIMESTAMP WHERE id = ?",
                (alert_id,),
            )
            if alert["bin_type"]:
                conn.execute(
                    """
                    UPDATE tbl_bin_levels
                    SET fill_percentage = 0.0, item_count = 0, capacity_status = 'Good',
                        est_time_left = 'Est. 4 days left', updated_at = CURRENT_TIMESTAMP
                    WHERE device_id = 1 AND bin_type = ?
                    """,
                    (alert["bin_type"],),
                )
            log_msg = f"Marked {alert['bin_type'] or 'bin'} collected and reset fill level to 0%."
        elif action == "snooze":
            conn.execute(
                "UPDATE tbl_alerts SET status = 'snoozed', snoozed_until = datetime('now', '+30 minutes') WHERE id = ?",
                (alert_id,),
            )
            log_msg = "Snoozed alert for 30 minutes."
        elif action == "schedule":
            when_str = scheduled or "Today · In 45 mins (Janitorial Shift B)"
            conn.execute(
                "UPDATE tbl_alerts SET scheduled_pickup = ?, status = 'resolved', read_at = CURRENT_TIMESTAMP WHERE id = ?",
                (when_str, alert_id),
            )
            log_msg = f"Scheduled collection pickup: {when_str}"
        else:
            conn.execute(
                "UPDATE tbl_alerts SET status = 'dismissed', read_at = CURRENT_TIMESTAMP WHERE id = ?",
                (alert_id,),
            )
            log_msg = "Alert dismissed by administrator."

        conn.execute(
            "INSERT INTO tbl_alert_logs (alert_id, admin_id, action_taken, notes) VALUES (?, 1, ?, '')",
            (alert_id, log_msg),
        )
        conn.commit()
        return jsonify({"ok": True, "action_taken": log_msg})
    finally:
        conn.close()


@app.post("/api/simulate-sort")
def api_simulate_sort():
    data = request.get_json(silent=True) or {}
    preset_key = str(data.get("preset", "aluminum_can"))
    display_name, vis_cat, vis_conf, metal, raw_label = PRESET_ITEMS.get(
        preset_key, PRESET_ITEMS["aluminum_can"]
    )

    conn = get_connection()
    try:
        cfg = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM tbl_settings").fetchall()}
        levels = {
            r["bin_type"]: float(r["fill_percentage"])
            for r in conn.execute("SELECT bin_type, fill_percentage FROM tbl_bin_levels WHERE device_id = 1").fetchall()
        }
    finally:
        conn.close()

    engine = SortingDecisionEngine(
        confidence_threshold=float(cfg.get("confidence_threshold", 0.68)),
        overflow_threshold_pct=98.0,
        auto_overflow=(cfg.get("auto_overflow_routing", "true").lower() == "true"),
    )
    decision = engine.decide_category(
        item_label=raw_label,
        vision_category=vis_cat,
        vision_confidence=vis_conf,
        metal_detected=metal,
        bin_fill_levels=levels,
    )

    travel_map = {
        "Recyclable": int(cfg.get("travel_ms_recyclable", 900)),
        "Biodegradable": int(cfg.get("travel_ms_biodegradable", 1750)),
        "Residual": int(cfg.get("travel_ms_residual", 2600)),
        "Exception": int(cfg.get("travel_ms_exception", 3350)),
    }
    conveyor_ms = travel_map.get(decision.final_bin, 2600)
    total_dur_s = round(0.85 + (conveyor_ms / 1000.0), 2)

    log_classification(
        item_label=display_name,
        vision_category=vis_cat,
        vision_confidence=vis_conf,
        metal_detected=metal,
        fusion_rule=decision.fusion_rule,
        final_bin=decision.final_bin,
        overflow_routed=decision.overflow_routed,
        sort_duration_s=total_dur_s,
    )

    return jsonify(
        {
            "ok": True,
            "item_label": display_name,
            "final_bin": decision.final_bin,
            "arduino_target": decision.arduino_target,
            "fusion_rule": decision.fusion_rule,
            "overflow_routed": decision.overflow_routed,
            "conveyor_travel_ms": conveyor_ms,
            "sort_duration_s": total_dur_s,
        }
    )


@app.post("/api/profile")
def api_profile():
    data = request.get_json(silent=True) or {}
    first = str(data.get("first_name", "Jay")).strip()
    last = str(data.get("last_name", "Gaspar")).strip()
    email = str(data.get("email", "admin@sortbot.com")).strip()
    conn = get_connection()
    try:
        conn.execute(
            "UPDATE tbl_admin SET first_name = ?, last_name = ?, email = ? WHERE id = 1",
            (first, last, email),
        )
        conn.commit()
        initials = (first[:1] + last[:1]).upper()
        return jsonify({"ok": True, "admin": {"first_name": first, "last_name": last, "email": email, "initials": initials}})
    finally:
        conn.close()


@app.route("/api/settings", methods=["POST", "PUT"])
def api_save_settings():
    data = request.get_json(silent=True) or {}
    settings_dict = data.get("settings", {})
    conn = get_connection()
    try:
        for k, v in settings_dict.items():
            conn.execute(
                """
                INSERT INTO tbl_settings (key, value, admin_id, updated_at)
                VALUES (?, ?, 1, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
                """,
                (str(k), str(v)),
            )
        conn.commit()
        return jsonify({"ok": True})
    finally:
        conn.close()


@app.get("/api/reports/classifications.csv")
def api_export_csv():
    conn = get_connection()
    try:
        rows = conn.execute("SELECT * FROM tbl_classifications ORDER BY id DESC").fetchall()
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(
            [
                "id",
                "recorded_at",
                "item_label",
                "vision_category",
                "vision_confidence",
                "metal_detected",
                "fusion_rule_applied",
                "final_bin",
                "overflow_routed",
                "sort_duration_s",
            ]
        )
        for r in rows:
            writer.writerow(
                [
                    r["id"],
                    r["recorded_at"],
                    r["item_label"],
                    r["vision_category"],
                    r["vision_confidence"],
                    r["metal_detected"],
                    r["fusion_rule_applied"],
                    r["final_bin"],
                    r["overflow_routed"],
                    r["sort_duration_s"],
                ]
            )
        return Response(
            buf.getvalue(),
            mimetype="text/csv",
            headers={"Content-Disposition": "attachment; filename=sortbot_classifications.csv"},
        )
    finally:
        conn.close()


@app.get("/api/reports/events.json")
def api_export_events():
    conn = get_connection()
    try:
        events = [dict(r) for r in conn.execute("SELECT * FROM tbl_system_events ORDER BY id DESC").fetchall()]
        alert_logs = [dict(r) for r in conn.execute("SELECT * FROM tbl_alert_logs ORDER BY id DESC").fetchall()]
        return Response(
            json.dumps({"exportedAt": datetime.utcnow().isoformat() + "Z", "systemEvents": events, "alertLogs": alert_logs}, indent=2),
            mimetype="application/json",
            headers={"Content-Disposition": "attachment; filename=sortbot_system_events.json"},
        )
    finally:
        conn.close()


if __name__ == "__main__":
    ensure_database()
    app.run(host="0.0.0.0", port=8000, debug=False)
