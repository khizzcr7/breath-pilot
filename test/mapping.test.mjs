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

test('gate collision: through the gap is safe, hitting a post crashes', () => {
  const gate = { x: 180, gapY: 270, gapH: 150 };
  assert.equal(m.gateOverlapsPlane(180, 20, gate), true);
  assert.equal(m.gateOverlapsPlane(180, 20, { ...gate, x: 400 }), false);
  assert.equal(m.collidesWithGate(270, 10, gate), false); // centred in gap
  assert.equal(m.collidesWithGate(330, 10, gate), false); // inside gap, near edge
  assert.equal(m.collidesWithGate(340, 10, gate), true); // wing clips the post
  assert.equal(m.collidesWithGate(100, 10, gate), true); // into the top post
  assert.equal(m.collidesWithGate(500, 10, gate), true); // into the bottom post
});

test('bounds collision: ceiling and ground crash, mid-air is safe', () => {
  assert.equal(m.hitsBounds(270, 10, 540), false);
  assert.equal(m.hitsBounds(10, 10, 540), true);
  assert.equal(m.hitsBounds(530, 10, 540), true);
  assert.equal(m.hitsBounds(11, 10, 540), false);
});

test('liftFromBaseline centres on the baseline and scales by swing size', () => {
  assert.equal(m.liftFromBaseline(null, 0, 1), 0);
  assert.equal(m.liftFromBaseline(5, 5, 2), 0); // at baseline: level flight
  assert.ok(m.liftFromBaseline(7, 5, 2) > 0); // above baseline: inhale, climb
  assert.ok(m.liftFromBaseline(3, 5, 2) < 0); // below baseline: exhale, sink
  assert.equal(m.liftFromBaseline(50, 5, 2), 1); // clamps
  assert.equal(m.liftFromBaseline(-50, 5, 2), -1);
  // Drifted trace (baseline far from zero) still centres correctly.
  assert.equal(m.liftFromBaseline(-2.5, -2.5, 8), 0);
});

test('confidencePercent handles both 0-1 and 0-100 SDK scales', () => {
  assert.equal(m.confidencePercent(null), null);
  assert.equal(m.confidencePercent(0.84), 84);
  assert.equal(m.confidencePercent(84.23), 84);
  assert.equal(m.confidencePercent(0), 0);
});

test('strongerTrace picks the trace with the larger observed range', () => {
  assert.equal(m.strongerTrace(5, 2), 'upper');
  assert.equal(m.strongerTrace(2, 5), 'lower');
  assert.equal(m.strongerTrace(3, 3), 'upper');
});
