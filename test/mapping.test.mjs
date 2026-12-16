import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../public/mapping.mjs';

test('liftFromChest maps inhale peak to +1 and exhale trough to -1', () => {
  assert.equal(m.liftFromChest(10, 0, 10), 1);
  assert.equal(m.liftFromChest(0, 0, 10), -1);
  assert.equal(m.liftFromChest(5, 0, 10), 0);
  assert.equal(m.liftFromChest(null, 0, 10), 0);
  assert.equal(m.liftFromChest(5, 5, 5), 0);
});

test('windFromPulse scales with pulse and clamps', () => {
  assert.equal(m.windFromPulse(null), 1);
  assert.ok(Math.abs(m.windFromPulse(45) - 0.75) < 1e-9);
  assert.ok(Math.abs(m.windFromPulse(110) - 1.45) < 1e-9);
  assert.equal(m.windFromPulse(200), m.windFromPulse(110));
});

test('turbulenceFromHrv is higher when HRV is low', () => {
  assert.equal(m.turbulenceFromHrv(null), 0);
  assert.ok(m.turbulenceFromHrv(15) > m.turbulenceFromHrv(70));
  assert.ok(Math.abs(m.turbulenceFromHrv(90)) < 1e-9);
});

test('calm zone and multiplier thresholds', () => {
  assert.equal(m.inCalmZone(6), true);
  assert.equal(m.inCalmZone(14), false);
  assert.equal(m.inCalmZone(null), false);
  assert.equal(m.calmMultiplier(0), 1);
  assert.equal(m.calmMultiplier(10), 2);
  assert.equal(m.calmMultiplier(25), 3);
});
