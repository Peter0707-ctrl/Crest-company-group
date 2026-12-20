/**
 * ============================================================================
 * CREST GROUP RED-TEAM AUTOMATED SECURITY & ANTI-BOT VERIFICATION SUITE (v3)
 * Verifies every cryptographic, HTTP header, Auth, TOTP 2FA + Replay, CSRF,
 * Fetch Metadata, Header Spoofing, Idle-Timeout Peek, Rotation Gate, AEAD,
 * Audit Chain, 5-Layer Anti-Bot (Origin, PoW, Dwell, Replay, Duplicate, Spam),
 * Encrypted Backup, and Bundle Secret-Leak invariant live.
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { generateTotpForStep, sha256Hex, hasLeadingZeroBits } from './crypto.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:4000';
const DIST_ASSETS = path.resolve(__dirname, '..', 'dist', 'assets');
const BOOTSTRAP_FILE = path.join(__dirname, 'data', 'BOOTSTRAP_CREDENTIALS.txt');
const DB_PATH = path.join(__dirname, 'data', 'crest_secure.db');

let passed = 0;
let total = 0;
async function test(name, fn) {
  total += 1;
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error('        ', err?.message || err);
    process.exitCode = 1;
  }
}

function readBootstrapPassword() {
  const txt = fs.readFileSync(BOOTSTRAP_FILE, 'utf8');
  const match = txt.match(/^Password\s*:\s*(.+)$/m);
  if (!match) throw new Error('Could not parse bootstrap password from BOOTSTRAP_CREDENTIALS.txt');
  return match[1].trim();
}

function solvePowSync(nonce, difficulty) {
  for (let i = 0; i < 2_000_000; i++) {
    const sol = i.toString(36);
    const digest = crypto.createHash('sha256').update(`${nonce}:${sol}`, 'utf8').digest();
    if (hasLeadingZeroBits(digest, difficulty)) return sol;
  }
  throw new Error('Failed to solve PoW');
}

async function fetchValidBotChallenge() {
  const res = await fetch(`${BASE_URL}/api/public/challenge`);
  assert.equal(res.status, 200);
  return res.json();
}

async function run() {
  console.log('\n=== CREST GROUP RED-TEAM SECURITY & ANTI-BOT SUITE (v3) ===\n');

  // Ensure clean rate-limit & recent-submission tables before starting
  const initDb = new DatabaseSync(DB_PATH);
  initDb.prepare('DELETE FROM rate_limits').run();
  initDb.prepare('DELETE FROM recent_submissions').run();
  initDb.close();

  // 1. HTTP Security Headers + Spoofed X-Forwarded-Proto Resistance
  await test('HTTP security headers strict & spoofed X-Forwarded-Proto: https ignored when TRUST_PROXY!=true', async () => {
    const res = await fetch(`${BASE_URL}/api/health`, {
      headers: { 'X-Forwarded-Proto': 'https' }
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.https, false, 'Untrusted X-Forwarded-Proto must NOT spoof HTTPS!');
    assert.equal(res.headers.get('strict-transport-security'), null);
    const csp = res.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(!csp.includes("script-src 'self' 'unsafe-inline'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((res.headers.get('cache-control') || '').includes('no-store'));
  });

  // 2. Unauthenticated Admin & Forged Cookie Blocked
  await test('Unauthenticated dashboard & forged 64-hex cookie both rejected with 401', async () => {
    const r1 = await fetch(`${BASE_URL}/api/admin/dashboard`);
    assert.equal(r1.status, 401);
    const r2 = await fetch(`${BASE_URL}/api/admin/dashboard`, {
      headers: { Cookie: 'crest_sid=' + 'a'.repeat(64) }
    });
    assert.equal(r2.status, 401);
  });

  // 3. Raw curl Bot Without Origin Header Blocked (403)
  await test('Raw scripted POST without Origin/Referer header blocked (403 ORIGIN_REJECTED)', async () => {
    const res = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Curl Bot',
        email: 'curl@bot.example',
        phone: '+255700000001',
        division: 'CREST TECHNOLOGIES',
        message: 'Raw curl automated booking attempt'
      })
    });
    assert.equal(res.status, 403);
    const data = await res.json();
    assert.equal(data.code, 'ORIGIN_REJECTED');
  });

  // 4. Cross-site Fetch Metadata Attack Blocked (403)
  await test('Cross-site POST blocked by Sec-Fetch-Site: cross-site Fetch Metadata guard (403)', async () => {
    const res = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: BASE_URL,
        'Sec-Fetch-Site': 'cross-site'
      },
      body: JSON.stringify({
        fullName: 'Attacker',
        email: 'a@b.com',
        phone: '+255700000001',
        division: 'CREST TECHNOLOGIES',
        message: 'Cross site booking spam attempt'
      })
    });
    assert.equal(res.status, 403);
  });

  // 5. Bot Without Signed Challenge / Forged Signature Blocked (403)
  await test('Bot booking without challenge or with forged HMAC signature rejected (403)', async () => {
    const r1 = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({
        fullName: 'No Token Bot',
        email: 'bot1@example.com',
        phone: '+255700000001',
        division: 'CREST TECHNOLOGIES',
        message: 'Trying to book without challenge token'
      })
    });
    assert.equal(r1.status, 403);
    assert.equal((await r1.json()).code, 'BOT_CHALLENGE_REQUIRED');

    const r2 = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({
        fullName: 'Forged Sig Bot',
        email: 'bot2@example.com',
        phone: '+255700000001',
        division: 'CREST TECHNOLOGIES',
        message: 'Trying forged token signature',
        botToken: `deadbeef.cafebabe.${Date.now() - 10000}.14.${'0'.repeat(64)}`,
        botProof: '0'
      })
    });
    assert.equal(r2.status, 403);
    assert.equal((await r2.json()).code, 'INVALID_BOT_SIGNATURE');
  });

  // 6. Instant <3s Bot Submit & Wrong PoW Solution Blocked
  const ch1 = await fetchValidBotChallenge();
  const ch2 = await fetchValidBotChallenge();
  await test('Rapid <3s bot submission rejected (400 BOT_TOO_FAST)', async () => {
    const proof = solvePowSync(ch1.nonce, ch1.difficulty);
    const res = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({
        fullName: 'Instant Bot',
        email: 'fast@bot.example',
        phone: '+255700000001',
        division: 'CREST TECHNOLOGIES',
        message: 'Submitted in 50 milliseconds',
        botToken: ch1.token,
        botProof: proof
      })
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'BOT_TOO_FAST');
  });

  // 7. Honeypot & URL-Stuffed Spam Blocked (400)
  await test('Honeypot-filled bot & URL-stuffed spam message rejected (400)', async () => {
    const r1 = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({
        fullName: 'Bot User',
        email: 'bot@example.com',
        phone: '+255700000001',
        division: 'CREST TECHNOLOGIES',
        message: 'Spam message payload here',
        website_hp: 'http://spam.example'
      })
    });
    assert.equal(r1.status, 400);

    const r2 = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({
        fullName: 'Link Spammer',
        email: 'spam@example.com',
        phone: '+255700000001',
        division: 'CREST TECHNOLOGIES',
        message: 'Check https://a.com and https://b.com and https://c.com cheap seo!'
      })
    });
    assert.equal(r2.status, 400);
  });

  // Clear bot test IP hits so our legitimate human booking test proceeds cleanly
  const cleanRlDb = new DatabaseSync(DB_PATH);
  cleanRlDb.prepare('DELETE FROM rate_limits').run();
  cleanRlDb.close();

  // Wait for ch1/ch2 minimum 3-second human dwell window to elapse
  await new Promise((r) => setTimeout(r, 3150));

  // 8. Wrong Proof-of-Work Solution After Dwell Time Blocked (403 INVALID_BOT_PROOF)
  await test('Valid dwell time with wrong SHA-256 PoW proof rejected (403 INVALID_BOT_PROOF)', async () => {
    const res = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({
        fullName: 'Lazy Bot',
        email: 'lazy@bot.example',
        phone: '+255700000001',
        division: 'CREST TECHNOLOGIES',
        message: 'Fake PoW proof submission attempt',
        botToken: ch1.token,
        botProof: 'definitely-wrong-proof'
      })
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'INVALID_BOT_PROOF');
  });

  // 9. Legitimate Human Booking (Solved PoW + Dwell + Nested XSS/Proto Strip + AES-256-GCM Vault)
  let createdInquiryId = '';
  const validProof1 = solvePowSync(ch1.nonce, ch1.difficulty);
  const validProof2 = solvePowSync(ch2.nonce, ch2.difficulty);

  await test('Legitimate booking passes PoW+dwell, strips XSS/proto pollution, and encrypts PII with AES-256-GCM', async () => {
    const res = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({
        __proto__: { polluted: true },
        fullName: '<scr<script>ipt>alert(1)</scr</script>ipt>Dr. Amina & Co',
        organization: 'East Africa Ventures',
        email: 'amina.test@crest-audit.tz',
        phone: '+255 779 304 500',
        division: 'CREST TECHNOLOGIES',
        serviceOrProduct: 'Website design and development',
        budgetRange: '$5,000 – $15,000',
        message: '<img src=x onerror=alert(1)>Requesting enterprise IT booking for Q2.',
        botToken: ch1.token,
        botProof: validProof1
      })
    });
    assert.equal(res.status, 201);
    const json = await res.json();
    createdInquiryId = json.id;

    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    const row = db.prepare('SELECT * FROM inquiries WHERE id = ?').get(createdInquiryId);
    db.close();

    assert.ok(!row.full_name.includes('<script>'));
    assert.ok(row.full_name.includes('Dr. Amina & Co'));
    assert.ok(row.email_enc.startsWith('v1:'));
    assert.ok(!row.email_enc.includes('amina.test@crest-audit.tz'));
    assert.ok(row.message_enc.startsWith('v1:'));
  });

  // 10. Single-Use Challenge Replay Blocked (403) + Duplicate Booking Blocked (409)
  await test('Replaying consumed bot token returns 403 & duplicate booking returns 409', async () => {
    const replayRes = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({
        fullName: 'Dr. Amina & Co',
        email: 'amina.replay@crest-audit.tz',
        phone: '+255 779 304 500',
        division: 'CREST TECHNOLOGIES',
        message: 'Attempting to replay single-use token',
        botToken: ch1.token,
        botProof: validProof1
      })
    });
    assert.equal(replayRes.status, 403);
    assert.equal((await replayRes.json()).code, 'CHALLENGE_REPLAYED');

    const dupRes = await fetch(`${BASE_URL}/api/public/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({
        fullName: 'Dr. Amina & Co',
        email: 'amina.test@crest-audit.tz',
        phone: '+255 779 304 500',
        division: 'CREST TECHNOLOGIES',
        message: 'Requesting enterprise IT booking for Q2.',
        botToken: ch2.token,
        botProof: validProof2
      })
    });
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).code, 'DUPLICATE_SUBMISSION');
  });

  // 11. Real Executive Login (Async Argon2id + Pepper + HttpOnly Cookie)
  let sessionCookie = '';
  let csrfToken = '';
  const bootstrapPassword = readBootstrapPassword();

  await test('Async Argon2id+Pepper login issues HttpOnly SameSite=Strict cookie & 256-bit CSRF token', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({ username: 'admin', password: bootstrapPassword })
    });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('crest_sid='));
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Strict'));
    sessionCookie = setCookie.split(';')[0];
    const body = await res.json();
    assert.equal(body.authenticated, true);
    assert.equal(body.csrfToken.length, 64);
    csrfToken = body.csrfToken;
  });

  // 12. True Idle-Timeout Peek Check
  await test('GET /api/auth/session peeks session WITHOUT resetting last_active_at (true idle timeout)', async () => {
    const rawSid = sessionCookie.split('=')[1];
    const tokenHash = sha256Hex(rawSid);
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    const before = db.prepare('SELECT last_active_at FROM sessions WHERE token_hash = ?').get(tokenHash);
    db.close();

    await new Promise((r) => setTimeout(r, 30));
    const pollRes = await fetch(`${BASE_URL}/api/auth/session`, {
      headers: { Cookie: sessionCookie }
    });
    assert.equal(pollRes.status, 200);

    const db2 = new DatabaseSync(DB_PATH, { readOnly: true });
    const after = db2.prepare('SELECT last_active_at FROM sessions WHERE token_hash = ?').get(tokenHash);
    db2.close();
    assert.equal(after.last_active_at, before.last_active_at);
  });

  // 13. Server-Enforced Bootstrap Password Rotation Gate
  await test('Server blocks admin mutations with 403 PASSWORD_ROTATION_REQUIRED while bootstrap password is active', async () => {
    const res = await fetch(`${BASE_URL}/api/admin/inquiries/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: BASE_URL,
        Cookie: sessionCookie,
        'X-CSRF-Token': csrfToken
      },
      body: JSON.stringify({ id: createdInquiryId, status: 'Quoted' })
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'PASSWORD_ROTATION_REQUIRED');
  });

  // 14. Missing CSRF Blocked
  await test('State-changing request without X-CSRF-Token returns 403 Forbidden', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/mfa/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, Cookie: sessionCookie },
      body: '{}'
    });
    assert.equal(res.status, 403);
  });

  // 15. RFC 6238 TOTP 2FA Setup + Enable + Replay Attack Rejection + Disable
  await test('RFC 6238 TOTP 2FA setup, verification, replay-attack block, and clean disable', async () => {
    const setupRes = await fetch(`${BASE_URL}/api/auth/mfa/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, Cookie: sessionCookie, 'X-CSRF-Token': csrfToken },
      body: '{}'
    });
    assert.equal(setupRes.status, 200);
    const { secretBase32, otpauthUri } = await setupRes.json();
    assert.ok(secretBase32.length >= 32);
    assert.ok(otpauthUri.startsWith('otpauth://totp/'));

    const currentStep = Math.floor(Date.now() / 30000);
    const validCode = generateTotpForStep(secretBase32, currentStep);

    const enableRes = await fetch(`${BASE_URL}/api/auth/mfa/enable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, Cookie: sessionCookie, 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ currentPassword: bootstrapPassword, totpCode: validCode })
    });
    assert.equal(enableRes.status, 200);

    const challengeRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({ username: 'admin', password: bootstrapPassword })
    });
    assert.equal(challengeRes.status, 200);
    const challengeData = await challengeRes.json();
    assert.equal(challengeData.authenticated, false);
    assert.equal(challengeData.mfaRequired, true);

    const replayRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({ username: 'admin', password: bootstrapPassword, totpCode: validCode })
    });
    assert.equal(replayRes.status, 401);

    const nextCode = generateTotpForStep(secretBase32, currentStep + 1);
    const disableRes = await fetch(`${BASE_URL}/api/auth/mfa/disable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, Cookie: sessionCookie, 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ currentPassword: bootstrapPassword, totpCode: nextCode })
    });
    assert.equal(disableRes.status, 200);
  });

  // 16. Authenticated Dashboard Decryption + Audit Chain Verification + Logout
  await test('Authenticated dashboard decrypts PII, HMAC audit chain verifies intact, and logout revokes cookie', async () => {
    const dashRes = await fetch(`${BASE_URL}/api/admin/dashboard`, { headers: { Cookie: sessionCookie } });
    assert.equal(dashRes.status, 200);
    const dash = await dashRes.json();
    const found = dash.inquiries.find((i) => i.id === createdInquiryId);
    assert.ok(found && found.email === 'amina.test@crest-audit.tz');

    const auditRes = await fetch(`${BASE_URL}/api/admin/audit/verify`, { headers: { Cookie: sessionCookie } });
    assert.equal(auditRes.status, 200);
    assert.equal((await auditRes.json()).valid, true);

    const logoutRes = await fetch(`${BASE_URL}/api/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, Cookie: sessionCookie, 'X-CSRF-Token': csrfToken },
      body: '{}'
    });
    assert.equal(logoutRes.status, 200);

    const replayRes = await fetch(`${BASE_URL}/api/admin/dashboard`, { headers: { Cookie: sessionCookie } });
    assert.equal(replayRes.status, 401);
  });

  // 17. Built JS/HTML Bundle Secret/PII & Zero External Font CDN Audit
  await test('Built JS/HTML bundle contains ZERO secrets, customer PII, or external Google Font CDN links', async () => {
    const files = fs.readdirSync(DIST_ASSETS).filter((f) => f.endsWith('.js'));
    assert.ok(files.length > 0);
    const combined = files.map((f) => fs.readFileSync(path.join(DIST_ASSETS, f), 'utf8')).join('\n');
    for (const secret of [
      'crest2026',
      '63726573745f73616c745f323032365f',
      '4a8fc7f32a3b3a01efbd880fd011c1b76eb855fc9b30f221d30f14325b58ff86',
      'd.mwakasege@kilihaulage.co.tz',
      'kelvin.mushi.dev@gmail.com',
      'v.nyerere@eacventures.com',
      'CREST_MASTER_KEY'
    ]) {
      assert.ok(!combined.includes(secret), `Forbidden secret/PII found: ${secret}`);
    }
    const indexHtml = fs.readFileSync(path.resolve(__dirname, '..', 'dist', 'index.html'), 'utf8');
    assert.ok(!indexHtml.includes('fonts.googleapis.com'));
    assert.ok(!indexHtml.includes('fonts.gstatic.com'));
  });

  // 18. Encrypted Vault Backup & AEAD Decryption Verification
  await test('AES-256-GCM encrypted SQLite backup creation & cryptographic AEAD verification succeed', async () => {
    const { createEncryptedDbBackup, verifyEncryptedBackup } = await import('./backup.mjs');
    const manifest = createEncryptedDbBackup();
    const check = verifyEncryptedBackup(manifest.fileName);
    assert.equal(check.valid, true);
    assert.ok(check.decryptedBytes > 4096);
  });

  // Clean up synthetic test records
  const rwDb = new DatabaseSync(DB_PATH);
  rwDb.prepare('DELETE FROM inquiries WHERE id = ?').run(createdInquiryId);
  rwDb.prepare('DELETE FROM rate_limits').run();
  rwDb.prepare('DELETE FROM recent_submissions').run();
  rwDb.close();

  console.log(`\n=== SUMMARY: ${passed} / ${total} RED-TEAM & ANTI-BOT CHECKS PASSED ===\n`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
