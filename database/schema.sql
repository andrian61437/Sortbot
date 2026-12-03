-- =========================================================================
-- SortBot SQLite Database Schema
-- Matches SDD Tables 2.0 - 10.0 + Classification & System Event Logs
-- =========================================================================

PRAGMA foreign_keys = ON;

-- 3.1.1 Admin (Table 2.0)
CREATE TABLE IF NOT EXISTS tbl_admin (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    username VARCHAR(50) NOT NULL UNIQUE,
    email VARCHAR(100) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    remember_me BOOLEAN NOT NULL DEFAULT 0,
    forgot_password BOOLEAN NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login_at DATETIME
);

-- 3.1.2 Forgot Password (Table 3.0)
CREATE TABLE IF NOT EXISTS tbl_forgot_password (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    email VARCHAR(100) NOT NULL,
    otp_code VARCHAR(10) NOT NULL,
    expires_at DATETIME NOT NULL,
    is_verified BOOLEAN NOT NULL DEFAULT 0,
    attempts_count INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (admin_id) REFERENCES tbl_admin(id) ON DELETE CASCADE
);

-- 3.1.3 Devices (Table 4.0)
CREATE TABLE IF NOT EXISTS tbl_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_name VARCHAR(100) NOT NULL,
    device_type VARCHAR(50) NOT NULL,
    device_code VARCHAR(50) NOT NULL UNIQUE,
    location_name VARCHAR(100) NOT NULL,
    location_details VARCHAR(255),
    status VARCHAR(20) NOT NULL DEFAULT 'online',
    power_mode VARCHAR(30) NOT NULL DEFAULT 'AC_MAINS',
    connection_type VARCHAR(50) NOT NULL DEFAULT 'Wi-Fi',
    ap_name VARCHAR(100) NOT NULL DEFAULT 'SortBot-Facility-AP',
    signal_strength INTEGER NOT NULL DEFAULT -48,
    cpu_temp_c FLOAT NOT NULL DEFAULT 48.0,
    cpu_usage_pct FLOAT NOT NULL DEFAULT 34.0,
    servo_cycles INTEGER NOT NULL DEFAULT 1247,
    servo_max_cycles INTEGER NOT NULL DEFAULT 5000,
    last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3.1.4 Sensors (Table 5.0)
CREATE TABLE IF NOT EXISTS tbl_sensors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    sensor_name VARCHAR(100) NOT NULL,
    sensor_type VARCHAR(50) NOT NULL,
    unit VARCHAR(20) NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'Active',
    detail_label VARCHAR(80),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (device_id) REFERENCES tbl_devices(id) ON DELETE CASCADE
);

-- 3.1.5 Sensor Readings (Table 6.0)
CREATE TABLE IF NOT EXISTS tbl_sensor_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sensor_id INTEGER NOT NULL,
    reading_value FLOAT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'valid',
    recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (sensor_id) REFERENCES tbl_sensors(id) ON DELETE CASCADE
);

-- 3.1.6 Bin Levels (Table 7.0)
CREATE TABLE IF NOT EXISTS tbl_bin_levels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    bin_type VARCHAR(50) NOT NULL,
    item_count INTEGER NOT NULL DEFAULT 0,
    fill_percentage FLOAT NOT NULL DEFAULT 0.0,
    capacity_status VARCHAR(20) NOT NULL DEFAULT 'Good',
    est_time_left VARCHAR(40) NOT NULL DEFAULT 'Est. 3 days left',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(device_id, bin_type),
    FOREIGN KEY (device_id) REFERENCES tbl_devices(id) ON DELETE CASCADE
);

-- 3.1.7 Alerts (Table 8.0)
CREATE TABLE IF NOT EXISTS tbl_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    sensor_id INTEGER,
    bin_type VARCHAR(50),
    severity VARCHAR(20) NOT NULL DEFAULT 'warning',
    alert_type VARCHAR(80) NOT NULL,
    message VARCHAR(255) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'unread',
    scheduled_pickup VARCHAR(80),
    snoozed_until DATETIME,
    triggered_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    read_at DATETIME,
    FOREIGN KEY (device_id) REFERENCES tbl_devices(id) ON DELETE CASCADE,
    FOREIGN KEY (sensor_id) REFERENCES tbl_sensors(id) ON DELETE SET NULL
);

-- 3.1.8 Alert Logs (Table 9.0)
CREATE TABLE IF NOT EXISTS tbl_alert_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alert_id INTEGER NOT NULL,
    admin_id INTEGER,
    action_taken VARCHAR(255) NOT NULL,
    notes VARCHAR(255),
    logged_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (alert_id) REFERENCES tbl_alerts(id) ON DELETE CASCADE,
    FOREIGN KEY (admin_id) REFERENCES tbl_admin(id) ON DELETE SET NULL
);

-- 3.1.9 Settings (Table 10.0)
CREATE TABLE IF NOT EXISTS tbl_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key VARCHAR(100) NOT NULL UNIQUE,
    value VARCHAR(255) NOT NULL,
    admin_id INTEGER,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (admin_id) REFERENCES tbl_admin(id) ON DELETE SET NULL
);

-- Classification & Sorting History (SortedItemLog from SDD Fig 2.0, 3.0 & 5.0)
CREATE TABLE IF NOT EXISTS tbl_classifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL DEFAULT 1,
    item_label VARCHAR(100) NOT NULL,
    vision_category VARCHAR(50) NOT NULL,
    vision_confidence FLOAT NOT NULL,
    metal_detected BOOLEAN NOT NULL DEFAULT 0,
    fusion_rule_applied VARCHAR(120) NOT NULL DEFAULT 'Vision + Sensor Match',
    final_bin VARCHAR(50) NOT NULL,
    overflow_routed BOOLEAN NOT NULL DEFAULT 0,
    sort_duration_s FLOAT NOT NULL DEFAULT 3.2,
    is_accurate BOOLEAN NOT NULL DEFAULT 1,
    recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (device_id) REFERENCES tbl_devices(id) ON DELETE CASCADE
);

-- System Event Logs (for Reports Interface "System Event History" JSON export)
CREATE TABLE IF NOT EXISTS tbl_system_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL DEFAULT 1,
    event_type VARCHAR(50) NOT NULL,
    module VARCHAR(60) NOT NULL,
    severity VARCHAR(20) NOT NULL DEFAULT 'info',
    details VARCHAR(255) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (device_id) REFERENCES tbl_devices(id) ON DELETE CASCADE
);
