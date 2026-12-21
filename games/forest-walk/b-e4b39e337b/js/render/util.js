// Small math helpers shared by the renderer modules.
import * as THREE from 'three';

// Deterministic hash of integers to [0, 1).
export function hash(...ints) {
  let h = 2166136261 >>> 0;
  for (const v of ints) {
    h ^= (v | 0) + 0x9e3779b9;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 4294967296;
}

// Seeded generator (mulberry32).
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const smooth = (x) => x * x * (3 - 2 * x);
export const easeOutBack = (x) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2;

// MuJoCo world (z up) to three.js world (y up).
export function m2t(x, y, z, out = new THREE.Vector3()) {
  return out.set(x, z, -y);
}

// Linear colour from an sRGB 0-255 triple.
export function srgb(r, g, b) {
  return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
}

// Critically damped approach of value toward target with time constant tau (s).
export function damp(value, target, tau, dt) {
  return target + (value - target) * Math.exp(-dt / Math.max(tau, 1e-6));
}
