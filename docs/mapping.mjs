
/**
 * Pure signal-to-game mapping functions, shared by the game and tests.
 * Kept free of DOM access so they can be unit-tested with node --test.
 */

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/** Normalise a breathing-waveform value to lift in [-1, 1] (inhale = +1). */
export function liftFromChest(value, min, max) {
  const range = max - min;
  if (value === null || value === undefined || range < 1e-6) return 0;
  return (clamp((value - min) / range, 0, 1) - 0.5) * 2;
}

/**
 * Lift from a breathing trace relative to its rolling baseline.
 * The raw SmartSpectra traces drift (their zero point wanders), so
 * lift is measured against a slow baseline (drift removal) and
 * scaled by the typical swing size. `amplitude` is the mean absolute
 * deviation from the baseline; for a sine wave that is ~0.64 of the
 * peak, so dividing by amplitude * 1.4 puts a full inhale near +1.
 */
export function liftFromBaseline(value, baseline, amplitude) {
  if (value === null || value === undefined) return 0;
  const denom = Math.max(amplitude * 1.4, 1e-6);
  return clamp((value - baseline) / denom, -1, 1);
}

/** Signal confidence as a whole percent (SDK builds report 0-1 or 0-100). */
export function confidencePercent(confidence) {
  if (confidence === null || confidence === undefined) return null;
  return Math.round(confidence > 1 ? confidence : confidence * 100);
}

/** Wind speed multiplier from pulse rate: 45bpm -> 0.75x, 110bpm -> 1.45x. */
export function windFromPulse(pulseRate) {
  if (!pulseRate) return 1;
  const p = clamp(pulseRate, 45, 110);
  return 0.75 + ((p - 45) / 65) * 0.7;
}

/** Turbulence amplitude from HRV RMSSD: low HRV shakes the plane. */
export function turbulenceFromHrv(hrvRmssd) {
  if (!hrvRmssd) return 0;
  const h = clamp(hrvRmssd, 10, 90);
  return (1 - (h - 10) / 80) * 1.6;
}

/** Calm zone: slow breathing between 4.5 and 8.5 breaths/min. */
export function inCalmZone(breathingRate) {
  return Boolean(breathingRate) && breathingRate >= 4.5 && breathingRate <= 8.5;
}

/** Score multiplier from calm-streak length in seconds. */
export function calmMultiplier(calmSeconds) {
  if (calmSeconds >= 20) return 3;
  if (calmSeconds >= 10) return 2;
  return 1;
}

/** True when the plane's body overlaps a gate post horizontally. */
export function gateOverlapsPlane(planeX, planeHalfWidth, gate) {
  return Math.abs(gate.x - planeX) < planeHalfWidth + 7; // post half-width is 7px
}

/** True when the plane hits a gate post instead of passing through the gap. */
export function collidesWithGate(planeY, planeRadius, gate) {
  return Math.abs(planeY - gate.gapY) > gate.gapH / 2 - planeRadius;
}

/** True when the plane touches the ceiling or the ground. */
export function hitsBounds(planeY, planeRadius, height) {
  return planeY - planeRadius <= 0 || planeY + planeRadius >= height;
}

/**
 * Pick the breathing trace the SDK is tracking more strongly (larger
 * observed range), so lift works whether the camera sees the chest
 * (upper trace) or the abdomen (lower trace) better.
 */
export function strongerTrace(upperRange, lowerRange) {
  return lowerRange > upperRange ? "lower" : "upper";
}

