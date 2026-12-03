/* SortBot Mobile Web Monitoring Dashboard Client (Figures 15-22) */

const state = {
  token: localStorage.getItem('sortbot_token') || null,
  admin: JSON.parse(localStorage.getItem('sortbot_admin') || 'null'),
  resetEmail: '',
  resetCode: '',
  resendInterval: null,
  pollTimer: null,
  latestDashboard: null
};

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3400);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

/* ==================== AUTH & 3-STEP PASSWORD RESET ==================== */
function showAuthShell() {
  document.getElementById('auth-shell').classList.remove('hidden');
  document.getElementById('app-shell').classList.add('hidden');
  clearInterval(state.pollTimer);
}

function showAppShell() {
  document.getElementById('auth-shell').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  if (state.admin) {
    document.getElementById('btn-avatar').textContent = state.admin.initials || 'JG';
    document.getElementById('drawer-admin-name').textContent =
      `${state.admin.first_name || 'Admin'} ${state.admin.last_name || ''}`.trim();
    document.getElementById('drawer-admin-email').textContent = state.admin.email || '';
    document.getElementById('prof-first').value = state.admin.first_name || 'Jay';
    document.getElementById('prof-last').value = state.admin.last_name || 'Gaspar';
    document.getElementById('prof-email').value = state.admin.email || 'admin@sortbot.com';
  }
  loadDashboard();
  startAutoRefresh(5);
}

function setResetStep(stepNum) {
  document.getElementById('reset-step1-form').classList.toggle('hidden', stepNum !== 1);
  document.getElementById('reset-step2-form').classList.toggle('hidden', stepNum !== 2);
  document.getElementById('reset-step3-form').classList.toggle('hidden', stepNum !== 3);

  document.getElementById('step-dot-1').classList.toggle('active', stepNum >= 1);
  document.getElementById('step-dot-2').classList.toggle('active', stepNum >= 2);
  document.getElementById('step-dot-3').classList.toggle('active', stepNum >= 3);
  document.getElementById('step-line-1').classList.toggle('active', stepNum >= 2);
  document.getElementById('step-line-2').classList.toggle('active', stepNum >= 3);
}

function startResendCountdown() {
  let sec = 20;
  const timerEl = document.getElementById('resend-timer');
  const btnEl = document.getElementById('btn-resend-otp');
  timerEl.classList.remove('hidden');
  btnEl.classList.add('hidden');
  timerEl.textContent = `Resend in ${sec}s`;

  clearInterval(state.resendInterval);
  state.resendInterval = setInterval(() => {
    sec -= 1;
    if (sec <= 0) {
      clearInterval(state.resendInterval);
      timerEl.classList.add('hidden');
      btnEl.classList.remove('hidden');
    } else {
      timerEl.textContent = `Resend in ${sec}s`;
    }
  }, 1000);
}

/* ==================== DASHBOARD RENDERING ==================== */
function binIcon(binType) {
  if (binType === 'Recyclable') return '♻️';
  if (binType === 'Biodegradable') return '🌱';
  if (binType === 'Residual') return '🗑️';
  return '⚠️';
}

function renderDashboard(data) {
  state.latestDashboard = data;

  // Header & KPIs
  document.getElementById('unit-location').textContent = data.device.location_name;
  document.getElementById('power-badge').textContent =
    data.device.power_mode === 'AC_MAINS' ? '⚡ AC Mains' : '🔋 12V Battery';
  document.getElementById('kpi-sorted').textContent = data.kpis.sorted_today;
  document.getElementById('kpi-accuracy').textContent = `${data.kpis.accuracy_pct}%`;
  document.getElementById('kpi-avg-sort').textContent = `${data.kpis.avg_sort_s}s`;

  // Alerts
  const pendingCount = data.alerts.length;
  const pendingBadge = document.getElementById('alerts-pending-badge');
  pendingBadge.textContent = `${pendingCount} pending`;
  pendingBadge.style.background = pendingCount > 0 ? '#dc2626' : '#16a34a';

  const navBadge = document.getElementById('nav-alert-badge');
  navBadge.textContent = String(pendingCount);
  navBadge.classList.toggle('hidden', pendingCount === 0);

  const alertsEl = document.getElementById('alerts-container');
  if (pendingCount === 0) {
    alertsEl.innerHTML = `<div class="small-note">✅ All compartments operating normally — no active alerts.</div>`;
  } else {
    alertsEl.innerHTML = data.alerts
      .map((a) => {
        const isCrit = a.severity === 'critical';
        const schedNote = a.scheduled_pickup
          ? `<div class="recent-rule">📅 Scheduled: <strong>${a.scheduled_pickup}</strong></div>`
          : '';
        return `
          <div class="alert-card ${isCrit ? 'critical' : ''}">
            <div class="alert-head">${isCrit ? '🔴' : '🟡'} ${a.alert_type}</div>
            <div class="alert-msg">${a.message}${schedNote}</div>
            <div class="alert-actions">
              ${
                isCrit
                  ? `<button class="btn-alert-green" onclick="handleAlertAction(${a.id}, 'collect')">✓ Mark Collected</button>
                     <button class="btn-alert-muted" onclick="handleAlertAction(${a.id}, 'snooze')">🕒 Snooze 30m</button>`
                  : `<button class="btn-alert-green" onclick="handleAlertAction(${a.id}, 'schedule')">📅 Schedule Pickup</button>
                     <button class="btn-alert-muted" onclick="handleAlertAction(${a.id}, 'dismiss')">Dismiss</button>`
              }
            </div>
          </div>
        `;
      })
      .join('');
  }

  // Bin Capacity Bars
  const binsEl = document.getElementById('bins-container');
  binsEl.innerHTML = data.bins
    .map((b) => {
      const pct = Math.round(b.fill_percentage);
      const cls = pct >= 90 ? 'fill-crit' : pct >= 75 ? 'fill-warn' : 'fill-good';
      const pctCol = pct >= 90 ? 'text-red' : pct >= 75 ? 'text-orange' : 'text-green';
      const tagCls = pct >= 90 ? 'status-tag-crit' : pct >= 75 ? 'status-tag-warn' : 'status-tag-good';
      return `
        <div class="bin-item">
          <div class="bin-row-top">
            <div>
              <span class="bin-title">${binIcon(b.bin_type)} ${b.bin_type}</span>
              <span class="bin-meta">${b.item_count} items · ${b.est_time_left}</span>
            </div>
            <span class="bin-pct ${pctCol}">${pct}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${cls}" style="width: ${Math.min(100, pct)}%"></div>
          </div>
          <div class="bin-scale-row">
            <span>Empty</span>
            <span class="${tagCls}">${b.capacity_status}</span>
            <span>Full</span>
          </div>
        </div>
      `;
    })
    .join('');

  // Recent Classifications
  const recentEl = document.getElementById('recent-sorts-list');
  recentEl.innerHTML = data.recent_sorts
    .slice(0, 5)
    .map(
      (r) => `
      <div class="recent-item">
        <div>
          <strong>${r.item_label}</strong>
          <span class="bin-meta">(${Math.round(r.vision_confidence * 100)}% CNN${r.metal_detected ? ' · 🧲 Metal' : ''})</span>
          <div class="recent-rule">${r.fusion_rule_applied} · ${r.sort_duration_s}s</div>
        </div>
        <span class="recent-badge">${r.overflow_routed ? 'Overflow' : r.final_bin}</span>
      </div>
    `
    )
    .join('');

  // Reports counts
  document.getElementById('report-class-count').textContent = data.counts.classifications_total.toLocaleString();
  document.getElementById('report-event-count').textContent = data.counts.events_total.toLocaleString();

  // Insights Health Grid
  const healthEl = document.getElementById('health-grid');
  healthEl.innerHTML = data.sensors
    .map((s, idx) => {
      const isWarn = s.status.toLowerCase().includes('drift') || s.status.toLowerCase().includes('fault');
      const wide = idx === data.sensors.length - 2 || idx === data.sensors.length - 1 ? 'wide' : '';
      return `
        <div class="health-tile ${wide}">
          <div class="health-name">${s.sensor_name}</div>
          <div class="health-row">
            <span class="health-metric">${s.detail_label || s.unit}</span>
            <span class="health-chip ${isWarn ? 'warn' : ''}">${s.status}</span>
          </div>
        </div>
      `;
    })
    .join('');

  // Insights Weekly Breakdown
  document.getElementById('wk-recyclable').textContent = data.weekly.Recyclable;
  document.getElementById('wk-biodegradable').textContent = data.weekly.Biodegradable;
  document.getElementById('wk-residual').textContent = data.weekly.Residual;
  document.getElementById('wk-total').textContent = data.weekly.total_items;
  document.getElementById('wk-rate').textContent = `${data.weekly.recycled_rate_pct}%`;

  // Insights 7-Day Accuracy Strip
  document.getElementById('accuracy-days').innerHTML = data.daily_accuracy
    .map(
      (d) => `
      <div class="acc-day ${d.flag ? 'flagged' : ''}">
        <div class="acc-day-lbl">${d.day}</div>
        <div class="acc-day-val">${d.pct}%</div>
      </div>
    `
    )
    .join('');

  // Populate Settings inputs
  if (data.settings) {
    document.getElementById('set-warn-pct').value = data.settings.warning_threshold_pct || '75';
    document.getElementById('set-crit-pct').value = data.settings.critical_threshold_pct || '90';
    document.getElementById('set-conf').value = data.settings.confidence_threshold || '0.68';
    document.getElementById('set-ms-recyc').value = data.settings.travel_ms_recyclable || '900';
    document.getElementById('set-ms-bio').value = data.settings.travel_ms_biodegradable || '1750';
    document.getElementById('set-ms-resid').value = data.settings.travel_ms_residual || '2600';
    document.getElementById('set-push').checked = data.settings.push_notifications !== 'false';
    document.getElementById('set-overflow').checked = data.settings.auto_overflow_routing !== 'false';
    document.getElementById('set-retention').value = data.settings.data_retention_days || '90';
    document.getElementById('set-led-bright').value = data.settings.led_brightness_pct || '85';
    document.getElementById('set-refresh-sec').value = data.settings.dashboard_refresh_sec || '5';
    document.getElementById('set-serial-port').value = data.settings.serial_port || '/dev/ttyACM0';
    document.getElementById('set-ap-ssid').value = data.settings.ap_ssid || 'SortBot-BuildingA-AP';
  }
}

async function loadDashboard() {
  try {
    const data = await api('/api/dashboard');
    renderDashboard(data);
  } catch (err) {
    showToast(err.message);
  }
}

function startAutoRefresh(seconds) {
  clearInterval(state.pollTimer);
  const ms = Math.max(3, Number(seconds || 5)) * 1000;
  state.pollTimer = setInterval(loadDashboard, ms);
}

/* ==================== ALERT ACTIONS ==================== */
window.handleAlertAction = async function handleAlertAction(alertId, action) {
  try {
    let scheduled_pickup = '';
    if (action === 'schedule') {
      scheduled_pickup = 'Today · In 45 mins (Assigned: Janitorial Shift B)';
    }
    const res = await api(`/api/alerts/${alertId}/action`, {
      method: 'POST',
      body: JSON.stringify({ action, scheduled_pickup })
    });
    showToast(res.action_taken);
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};

/* ==================== 1-AXIS GANTRY DROP CARRIAGE SIMULATOR ==================== */
function animateConveyorTo(finalBin) {
  const token = document.getElementById('conveyor-token');
  const positions = {
    Recyclable: '24%',
    Biodegradable: '46%',
    Residual: '68%',
    Exception: '87%'
  };
  document.querySelectorAll('.station-tag').forEach((el) => {
    el.classList.toggle('active-station', el.dataset.station === finalBin);
  });

  // 1. Start loaded carriage at Home Chute
  clearTimeout(animateConveyorTo._t1);
  clearTimeout(animateConveyorTo._t2);
  token.textContent = '🏗️📦';
  token.style.left = '3%';

  // 2. Slide straight along 1-axis rail to target bin
  setTimeout(() => {
    token.style.left = positions[finalBin] || '87%';
  }, 50);

  // 3. Open MG996R bottom trapdoor & drop waste into bin
  animateConveyorTo._t1 = setTimeout(() => {
    token.textContent = '🏗️⬇️';
  }, 820);

  // 4. Close trapdoor & return empty carriage back to Home Chute
  animateConveyorTo._t2 = setTimeout(() => {
    token.textContent = '🏗️';
    token.style.left = '3%';
    document.querySelectorAll('.station-tag').forEach((el) => {
      el.classList.toggle('active-station', el.dataset.station === 'Intake');
    });
  }, 1550);
}

function generatePrintableReport() {
  const d = state.latestDashboard;
  if (!d) return;
  const win = window.open('', '_blank');
  if (!win) {
    showToast('Allow pop-ups to view printable report.');
    return;
  }
  const rowsHtml = d.bins
    .map(
      (b) =>
        `<tr><td>${b.bin_type}</td><td>${b.item_count}</td><td>${Math.round(b.fill_percentage)}%</td><td>${b.capacity_status}</td></tr>`
    )
    .join('');
  win.document.write(`
    <html><head><title>SortBot System Summary Report</title>
    <style>
      body { font-family: Segoe UI, Arial, sans-serif; padding: 32px; color: #0f172a; }
      h1 { color: #15803d; margin-bottom: 4px; }
      table { width: 100%; border-collapse: collapse; margin-top: 18px; }
      th, td { border: 1px solid #cbd5e1; padding: 10px; text-align: left; }
      th { background: #dcfce7; color: #14532d; }
    </style></head><body>
      <h1>SortBot — Weekly Performance &amp; Capacity Report</h1>
      <p><strong>Unit:</strong> ${d.device.location_name} (${d.device.device_code}) &nbsp;|&nbsp; <strong>Generated:</strong> ${new Date().toLocaleString()}</p>
      <p><strong>Total Sorted:</strong> ${d.kpis.sorted_today} items &nbsp;|&nbsp; <strong>Accuracy:</strong> ${d.kpis.accuracy_pct}% &nbsp;|&nbsp; <strong>Avg Sort Time:</strong> ${d.kpis.avg_sort_s}s &nbsp;|&nbsp; <strong>Servo Cycles:</strong> ${d.device.servo_cycles} / ${d.device.servo_max_cycles}</p>
      <table>
        <thead><tr><th>Compartment</th><th>Items Logged</th><th>Fill Percentage</th><th>Status</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <script>window.onload = () => window.print();<\/script>
    </body></html>
  `);
  win.document.close();
}

/* ==================== EVENT LISTENERS ==================== */
document.addEventListener('DOMContentLoaded', () => {
  // Password visibility toggle
  document.getElementById('toggle-login-pw').addEventListener('click', () => {
    const inp = document.getElementById('login-password');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });

  // Login submit
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('login-error');
    errEl.classList.add('hidden');
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: document.getElementById('login-username').value,
          password: document.getElementById('login-password').value,
          remember_me: document.getElementById('login-remember').checked
        })
      });
      state.token = res.token;
      state.admin = res.admin;
      localStorage.setItem('sortbot_token', res.token);
      localStorage.setItem('sortbot_admin', JSON.stringify(res.admin));
      showToast(`Welcome back, ${res.admin.first_name}!`);
      showAppShell();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Forgot password navigation
  document.getElementById('btn-goto-forgot').addEventListener('click', () => {
    document.getElementById('view-login').classList.add('hidden');
    document.getElementById('view-reset').classList.remove('hidden');
    setResetStep(1);
  });

  document.querySelectorAll('.btn-back-login').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('view-reset').classList.add('hidden');
      document.getElementById('view-login').classList.remove('hidden');
    });
  });

  document.getElementById('btn-back-step1').addEventListener('click', () => setResetStep(1));

  // Step 1: Send OTP
  async function requestOtpCode() {
    const email = document.getElementById('reset-email').value.trim();
    const res = await api('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
    state.resetEmail = email;
    const banner = document.getElementById('local-otp-banner');
    if (res.demo_otp) {
      banner.innerHTML = `Local LAN Mode — Generated 6-Digit Code: <strong>${res.demo_otp}</strong>`;
      banner.classList.remove('hidden');
    }
    setResetStep(2);
    startResendCountdown();
  }

  document.getElementById('reset-step1-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('reset-error-1');
    errEl.classList.add('hidden');
    try {
      await requestOtpCode();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  document.getElementById('btn-resend-otp').addEventListener('click', async () => {
    try {
      await requestOtpCode();
      showToast('New verification code generated.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // OTP 6-box auto-advance
  const otpBoxes = Array.from(document.querySelectorAll('.otp-box'));
  otpBoxes.forEach((box, idx) => {
    box.addEventListener('input', () => {
      box.value = box.value.replace(/\D/g, '').slice(0, 1);
      if (box.value && idx < otpBoxes.length - 1) otpBoxes[idx + 1].focus();
    });
    box.addEventListener('keydown', (ev) => {
      if (ev.key === 'Backspace' && !box.value && idx > 0) otpBoxes[idx - 1].focus();
    });
    box.addEventListener('paste', (ev) => {
      const pasted = (ev.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
      if (pasted.length > 1) {
        ev.preventDefault();
        pasted.split('').forEach((ch, i) => {
          if (otpBoxes[i]) otpBoxes[i].value = ch;
        });
      }
    });
  });

  // Step 2: Verify OTP
  document.getElementById('reset-step2-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('reset-error-2');
    errEl.classList.add('hidden');
    const code = otpBoxes.map((b) => b.value).join('');
    try {
      await api('/api/auth/verify-code', {
        method: 'POST',
        body: JSON.stringify({ email: state.resetEmail, code })
      });
      state.resetCode = code;
      setResetStep(3);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Step 3: Set New Password
  document.getElementById('reset-step3-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('reset-error-3');
    errEl.classList.add('hidden');
    const pw1 = document.getElementById('reset-new-pw').value;
    const pw2 = document.getElementById('reset-confirm-pw').value;
    if (pw1 !== pw2) {
      errEl.textContent = 'Passwords do not match.';
      errEl.classList.remove('hidden');
      return;
    }
    try {
      await api('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email: state.resetEmail, code: state.resetCode, new_password: pw1 })
      });
      showToast('Password updated! Sign in with your new password.');
      document.getElementById('view-reset').classList.add('hidden');
      document.getElementById('view-login').classList.remove('hidden');
      document.getElementById('login-password').value = pw1;
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Topbar & Drawer controls
  const toggleDrawer = () => document.getElementById('quick-drawer').classList.toggle('hidden');
  document.getElementById('btn-menu').addEventListener('click', toggleDrawer);
  document.getElementById('btn-avatar').addEventListener('click', toggleDrawer);
  document.getElementById('btn-refresh').addEventListener('click', () => {
    loadDashboard();
    showToast('Telemetry synced from SQLite');
  });

  document.getElementById('btn-logout').addEventListener('click', () => {
    state.token = null;
    localStorage.removeItem('sortbot_token');
    document.getElementById('quick-drawer').classList.add('hidden');
    showAuthShell();
  });

  document.getElementById('btn-reset-demo').addEventListener('click', async () => {
    await api('/api/reset-demo', { method: 'POST' });
    document.getElementById('quick-drawer').classList.add('hidden');
    showToast('Demo baseline restored!');
    await loadDashboard();
  });

  // Bottom Tab Navigation
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('active', b === btn));
      ['monitor', 'reports', 'insights', 'settings'].forEach((t) => {
        document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== target);
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  // Conveyor Simulator Buttons
  document.querySelectorAll('.sim-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api('/api/simulate-sort', {
          method: 'POST',
          body: JSON.stringify({ preset: btn.dataset.preset })
        });
        animateConveyorTo(res.final_bin);
        const banner = document.getElementById('sim-result-banner');
        banner.classList.remove('hidden');
        banner.innerHTML = `
          <strong>${res.item_label}</strong> → Routed to <strong>${res.overflow_routed ? 'External Overflow Unit (' + res.final_bin + ' Full)' : res.final_bin + ' Bin'}</strong>
          in <strong>${res.sort_duration_s}s</strong><br/>
          <span>Rule: ${res.fusion_rule}</span>
        `;
        await loadDashboard();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  // Reports actions
  document.getElementById('btn-download-weekly').addEventListener('click', generatePrintableReport);
  document.getElementById('btn-full-report').addEventListener('click', generatePrintableReport);

  // Insights Schedule / Optimize Route buttons
  const schedDrawer = document.getElementById('schedule-drawer');
  document.getElementById('btn-view-schedule').addEventListener('click', () => {
    schedDrawer.classList.remove('hidden');
    schedDrawer.innerHTML = `
      <strong>Recommended Daily Collection Rounds (Unit #01):</strong><br/>
      • 09:30 AM — Biodegradable &amp; Residual Check<br/>
      • 01:15 PM — Post-Lunch Peak Collection (Mandatory Mon/Wed)<br/>
      • 05:00 PM — All 4 Bins + Exception Bin End-of-Day Sweep
    `;
  });
  document.getElementById('btn-optimize-route').addEventListener('click', () => {
    schedDrawer.classList.remove('hidden');
    schedDrawer.innerHTML = `
      <strong>Optimized Floor Priority Route:</strong><br/>
      1. Residual Bin (96% Critical — Collect First)<br/>
      2. Biodegradable Bin (82% Near Limit — Collect Second)<br/>
      3. Recyclable &amp; Exception Bins (Below 40% — Defer to 05:00 PM)
    `;
  });

  // Settings Search Filter
  document.getElementById('settings-search').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll('.setting-item').forEach((item) => {
      const hay = `${item.dataset.keywords} ${item.textContent}`.toLowerCase();
      item.classList.toggle('hidden', q !== '' && !hay.includes(q));
    });
  });

  // Profile Save
  document.getElementById('btn-save-profile').addEventListener('click', async () => {
    try {
      const res = await api('/api/profile', {
        method: 'POST',
        body: JSON.stringify({
          first_name: document.getElementById('prof-first').value,
          last_name: document.getElementById('prof-last').value,
          email: document.getElementById('prof-email').value
        })
      });
      state.admin = { ...state.admin, ...res.admin };
      localStorage.setItem('sortbot_admin', JSON.stringify(state.admin));
      document.getElementById('btn-avatar').textContent = res.admin.initials;
      showToast('Admin profile updated.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Save All Settings
  document.getElementById('btn-save-settings').addEventListener('click', async () => {
    const settings = {
      warning_threshold_pct: document.getElementById('set-warn-pct').value,
      critical_threshold_pct: document.getElementById('set-crit-pct').value,
      confidence_threshold: document.getElementById('set-conf').value,
      travel_ms_recyclable: document.getElementById('set-ms-recyc').value,
      travel_ms_biodegradable: document.getElementById('set-ms-bio').value,
      travel_ms_residual: document.getElementById('set-ms-resid').value,
      push_notifications: String(document.getElementById('set-push').checked),
      auto_overflow_routing: String(document.getElementById('set-overflow').checked),
      data_retention_days: document.getElementById('set-retention').value,
      led_brightness_pct: document.getElementById('set-led-bright').value,
      dashboard_refresh_sec: document.getElementById('set-refresh-sec').value,
      serial_port: document.getElementById('set-serial-port').value,
      ap_ssid: document.getElementById('set-ap-ssid').value
    };
    await api('/api/settings', { method: 'POST', body: JSON.stringify({ settings }) });
    startAutoRefresh(settings.dashboard_refresh_sec);
    showToast('All settings saved to SQLite!');
  });

  document.getElementById('btn-reset-settings').addEventListener('click', async () => {
    await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({
        settings: {
          warning_threshold_pct: '75',
          critical_threshold_pct: '90',
          confidence_threshold: '0.68',
          travel_ms_recyclable: '900',
          travel_ms_biodegradable: '1750',
          travel_ms_residual: '2600'
        }
      })
    });
    await loadDashboard();
    showToast('Default thresholds & conveyor timings restored.');
  });

  document.getElementById('btn-export-settings').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.latestDashboard?.settings || {}, null, 2)], {
      type: 'application/json'
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'sortbot_settings.json';
    a.click();
  });

  // Boot into dashboard if remembered session exists, otherwise show Login
  if (state.token) {
    showAppShell();
  } else {
    showAuthShell();
  }
});
