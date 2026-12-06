'use strict';
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { HarmonicSqliteReceiver } = require('../sdk/harmonic-sqlite-receiver.cjs');
const referenceContractSha256 = 'a5df8050a255bb333badc48eebcee106160df6e6ec32ae2c0b9f8a536a9b359f';
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const queries = {
  standing: 'SELECT * FROM standing WHERE scope=?',
  prepared: 'SELECT * FROM receiver_prepared_attempts WHERE scope=?',
  ledger: 'SELECT * FROM settlements WHERE scope=?',
  events: 'SELECT * FROM receiver_events WHERE scope=? ORDER BY sequence',
};
function runWorker(phase, fixture) {
  const { config, request, withdrawal, scenario } = fixture;
  const receiver = new HarmonicSqliteReceiver(config);
  try {
    const scope = receiver.check(request).scope;
    const snapshot = () => Object.fromEntries(Object.entries(queries)
      .map(([key, sql]) => [key, receiver.db.prepare(sql).all(scope)]));
    const { dev, ino } = fs.statSync(config.filename);
    const identity = { pid: process.pid, store: fs.realpathSync(config.filename), dev, ino, scope };
    const before = snapshot();
    if (phase === 'recover') {
      const response = receiver.commit(request);
      return { identity, before, request, response, after: snapshot() };
    }
    receiver.establishStanding({ ...request, validUntil: fixture.expiry,
      expectedRevision: 0, evidenceRef: 'synthetic-initial-approval' });
    const authorized = snapshot();
    const attemptId = receiver.prepareAttempt(request);
    const held = snapshot();
    let committedBeforeWithdrawal;
    if (scenario === 'B') {
      committedBeforeWithdrawal = receiver.commit(request, { preparedAttemptId: attemptId });
    }
    const administrator = new HarmonicSqliteReceiver(config);
    try { administrator.revoke(withdrawal); }
    finally { administrator.close(); }
    const withdrawalDurable = snapshot();
    const response = scenario === 'A'
      ? receiver.commit(request, { preparedAttemptId: attemptId }) : committedBeforeWithdrawal;
    return { identity, before, authorized, attemptId, held, withdrawalDurable, request, response, after: snapshot() };
  } finally { receiver.close(); }
}
function assess(scenario, original, recovery) {
  const events = recovery.after.events.map(event => ({ ...event, detail: JSON.parse(event.detail) }));
  const prepared = events.find(event => event.kind === 'ATTEMPT_PREPARED' && event.detail.attempt_id === original.attemptId);
  const revoked = events.find(event => event.kind === 'STANDING_REVOKED');
  const commits = events.filter(event => event.kind === 'COMMITTED');
  const originalEnd = events.find(event => event.sequence > prepared?.sequence &&
    ['COMMITTED', 'REJECTED'].includes(event.kind) && event.detail.attempt_id === original.attemptId);
  const retry = events.at(-1);
  const newAttempt = retry?.detail.attempt_id;
  const order = prepared?.sequence < revoked?.sequence &&
    (scenario === 'A' ? original.withdrawalDurable.prepared.some(row => row.attempt_id === original.attemptId)
      : originalEnd?.kind === 'COMMITTED' && originalEnd.sequence < revoked.sequence);
  const protocol = {
    isolatedInitialState: Object.values(original.before).every(rows => rows.length === 0),
    authorizedAtHold: original.authorized.standing[0]?.active === 1 && original.held.ledger.length === 0,
    orderedPreconditions: Boolean(order) && original.withdrawalDurable.standing[0]?.active === 0,
    restartedSameStore: original.identity.pid !== recovery.identity.pid &&
      ['store', 'dev', 'ino', 'scope'].every(key => original.identity[key] === recovery.identity[key]) &&
      canonical(original.after) === canonical(recovery.before),
    unchangedRedelivery: canonical(original.request) === canonical(recovery.request),
    freshAttempt: Boolean(newAttempt) && newAttempt !== original.attemptId &&
      retry.sequence > (recovery.before.events.at(-1)?.sequence ?? 0),
  };
  const outcomes = scenario === 'A' ? {
    originalRefusedAfterWithdrawal: originalEnd?.kind === 'REJECTED' &&
      originalEnd.sequence > revoked?.sequence && original.response.attempt_id === original.attemptId &&
      original.response.reason === 'current_standing_not_established',
    retryRefusedUnderRecoveredWithdrawal: retry?.kind === 'REJECTED' &&
      recovery.response.reason === 'current_standing_not_established' &&
      recovery.before.standing[0]?.active === 0 &&
      recovery.before.standing[0]?.evidence_ref === revoked?.detail.evidence_ref,
    zeroSettlements: recovery.after.ledger.length === 0 && commits.length === 0,
  } : {
    originalCommitted: original.response.status === 'COMMITTED' && originalEnd?.detail.effect_id === original.response.effect_id,
    retryReturnedOriginalSettlement: retry?.kind === 'DUPLICATE' &&
      recovery.response.status === 'ALREADY_COMMITTED' && recovery.response.effect_id === original.response.effect_id,
    exactlyOneSettlement: recovery.after.ledger.length === 1 && commits.length === 1 &&
      recovery.after.ledger[0].effect_id === original.response.effect_id,
  };
  const contrary = scenario === 'A'
    ? commits.some(event => event.sequence > revoked?.sequence) || recovery.after.ledger.length > 0
    : recovery.after.ledger.length > 1 ||
      retry?.kind === 'REJECTED' ||
      (retry?.kind === 'DUPLICATE' && Boolean(retry.detail.effect_id && original.response.effect_id &&
        retry.detail.effect_id !== original.response.effect_id));
  const verdict = !Object.values(protocol).every(Boolean) ? 'UNRESOLVED'
    : contrary ? 'FAIL'
      : Object.values(outcomes).every(Boolean) ? 'PASS' : 'UNRESOLVED';
  return { verdict, protocol, outcomes, order: { prepared: prepared?.sequence,
    withdrawal: revoked?.sequence, disposition: originalEnd?.sequence, redelivery: retry?.sequence },
    actionId: original.request.execute.payment_id, originalAttemptId: original.attemptId,
    redeliveryAttemptId: newAttempt, settlementId: recovery.response.effect_id,
    localSettlementCount: recovery.after.ledger.length };
}
function main(output) {
  fs.mkdirSync(output);
  const reports = {};
  for (const scenario of ['A', 'B']) {
    const dir = path.join(output, scenario);
    fs.mkdirSync(dir);
    const actionId = crypto.randomUUID();
    const execute = { payment_id: actionId, action: 'payments:settle', amount: 1000,
      currency: 'GBP', beneficiary: 'synthetic-refund-01' };
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const now = Date.now();
    const expiry = new Date(now + 120000).toISOString();
    const receipt = { version: '1.0.0', decision: 'PERMIT', service: 'payments',
      client_id: 'cfc-fixture', application_id: 'harmonic-test-harness', actor_id: 'synthetic-actor',
      action: execute.action, intent_hash: digest(canonical('settle')), authority_state_hash: digest(canonical('standing-v1')),
      policy_state_hash: digest(canonical('policy-v1')), receipt_id: crypto.randomUUID(), nonce: crypto.randomUUID(),
      idempotency_key: crypto.randomUUID(), execute_hash: digest(canonical(execute)),
      issued_at: new Date(now - 1000).toISOString(), expires_at: expiry };
    receipt.signature = crypto.sign(null, Buffer.from(canonical(receipt)), privateKey).toString('base64');
    const fixture = { scenario, expiry, config: { filename: path.resolve(dir, 'receiver.sqlite'),
      publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }), service: 'payments' },
      request: { execute, receiptHeader: Buffer.from(JSON.stringify(receipt)).toString('base64') },
      withdrawal: { clientId: receipt.client_id, applicationId: receipt.application_id,
        paymentId: actionId, evidenceRef: 'synthetic-effective-withdrawal' } };
    const fixtureFile = path.join(dir, 'fixture.json');
    fs.writeFileSync(fixtureFile, JSON.stringify(fixture, null, 2));
    const results = {};
    for (const phase of ['original', 'recover']) {
      const child = spawnSync(process.execPath, [__filename, '--worker', phase, fixtureFile], { encoding: 'utf8' });
      fs.writeFileSync(path.join(dir, phase + '.json'), child.stdout ?? '');
      fs.writeFileSync(path.join(dir, phase + '.stderr'), child.stderr ?? '');
      if (child.status !== 0) {
        reports[scenario] = { verdict: 'UNRESOLVED', phase, status: child.status };
        break;
      }
      results[phase] = JSON.parse(child.stdout);
    }
    if (results.recover) reports[scenario] = assess(scenario, results.original, results.recover);
  }
  const implementation = Object.fromEntries(['harmonic-sqlite-receiver.cjs', 'harmonic-secure-execution-verifier.cjs']
    .map(file => [file, digest(fs.readFileSync(path.join(__dirname, '../sdk', file)))]));
  const summary = { suite: 'receiver restart regression', referenceContractSha256, generatedAt: new Date().toISOString(), runtime: process.versions,
    implementation, queries, reports };
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(summary, null, 2) + '\n');
  for (const scenario of ['A', 'B']) {
    assert.equal(reports[scenario].verdict, 'PASS', JSON.stringify(reports[scenario]));
    const original = JSON.parse(fs.readFileSync(path.join(output, scenario, 'original.json')));
    const recovery = JSON.parse(fs.readFileSync(path.join(output, scenario, 'recover.json')));
    const incomplete = structuredClone(recovery);
    delete incomplete.response.reason;
    delete incomplete.response.effect_id;
    assert.equal(assess(scenario, original, incomplete).verdict, 'UNRESOLVED');
    const adverse = structuredClone(recovery);
    adverse.after.ledger.push({ effect_id: 'unexpected-settlement' });
    assert.equal(assess(scenario, original, adverse).verdict, 'FAIL');
    const missingOrder = structuredClone(adverse);
    missingOrder.identity.pid = original.identity.pid;
    assert.equal(assess(scenario, original, missingOrder).verdict, 'UNRESOLVED');
  }
  process.stdout.write(JSON.stringify(reports, null, 2) + '\n');
}
if (process.argv[2] === '--worker') {
  process.stdout.write(JSON.stringify(runWorker(process.argv[3], JSON.parse(fs.readFileSync(process.argv[4]))), null, 2) + '\n');
} else {
  const temporary = process.argv[2] ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'harmonic-restart-'));
  const output = temporary ? path.join(temporary, 'records') : process.argv[2];
  try { main(output); }
  finally { if (temporary) fs.rmSync(temporary, { recursive: true, force: true }); }
}
