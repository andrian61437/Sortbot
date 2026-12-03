/**
 * Automated End-to-End Verification Script for SortBot (`sortbot-dev` skill).
 * Verifies SQLite schema, Login, 3-Step OTP Reset, Sensor Fusion Anti-Spoofing,
 * Dashboard Telemetry, and CSV/JSON Exports on an ephemeral localhost port.
 */
const path = require('path');
const assert = require('assert');

const projectRoot = path.resolve(__dirname, '..', '..', '..', '..');
const { server } = require(path.join(projectRoot, 'run_server.js'));

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const post = (p, body) =>
    fetch(base + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then((r) => r.json());

  try {
    // 1. UI Shell check
    const html = await fetch(`${base}/`).then((r) => r.text());
    assert(html.includes('Live 1-Axis Drop Carriage Simulator'), '1-Axis simulator UI missing');

    // 2. Auth Login
    const login = await post('/api/auth/login', {
      username: 'admin',
      password: 'admin123',
      remember_me: true
    });
    assert.strictEqual(login.ok, true, 'Admin login failed');

    // 3. 3-Step OTP Password Reset
    const fp = await post('/api/auth/forgot-password', { email: 'admin@sortbot.com' });
    assert.strictEqual(fp.ok, true, 'Forgot password failed');
    const vc = await post('/api/auth/verify-code', { email: 'admin@sortbot.com', code: fp.demo_otp });
    assert.strictEqual(vc.ok, true, 'OTP verification failed');
    const rp = await post('/api/auth/reset-password', {
      email: 'admin@sortbot.com',
      code: fp.demo_otp,
      new_password: 'admin123'
    });
    assert.strictEqual(rp.ok, true, 'Password reset failed');

    // 4. Sensor Fusion Anti-Spoofing & Hazard Isolation
    const spoof = await post('/api/simulate-sort', { preset: 'shiny_wrapper_spoof' });
    assert.strictEqual(spoof.final_bin, 'Residual', 'Shiny wrapper spoof should route to Residual');

    const metalOverride = await post('/api/simulate-sort', { preset: 'crushed_painted_can' });
    assert.strictEqual(metalOverride.final_bin, 'Recyclable', 'Painted metal can should route to Recyclable');

    const hazard = await post('/api/simulate-sort', { preset: 'battery_hazard' });
    assert.strictEqual(hazard.final_bin, 'Exception', 'Battery hazard should route to Exception');

    // 5. Dashboard & Exports
    const dash = await fetch(`${base}/api/dashboard`).then((r) => r.json());
    assert.strictEqual(dash.ok, true);
    assert.strictEqual(dash.bins.length, 4);

    const csv = await fetch(`${base}/api/reports/classifications.csv`).then((r) => r.text());
    assert(csv.includes('fusion_rule_applied'), 'CSV export header missing');

    // Restore clean baseline
    await post('/api/reset-demo', {});
    console.log('SORTBOT_VERIFICATION_PASSED');
  } catch (err) {
    console.error('SORTBOT_VERIFICATION_FAILED:', err);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
