import { expect, it } from 'vitest';
import { AdmissionTraffic, MAX_ADMISSION_PEERS, TokenBucket } from './traffic-limits.ts';

it('allows a burst and refills at a bounded sustained rate', () => {
  const bucket = new TokenBucket(3, 4, 0);
  for (let index = 0; index < 3; index++) expect(bucket.take(0)).toBe(true);
  expect(bucket.take(0)).toBe(false);
  expect(bucket.take(249)).toBe(false);
  expect(bucket.take(250)).toBe(true);
  expect(bucket.take(250)).toBe(false);
  expect(bucket.take(500)).toBe(true);
  for (let index = 0; index < 3; index++) expect(bucket.take(10_000)).toBe(true);
  expect(bucket.take(10_000)).toBe(false);
});

it('isolates peers, bounds keys, and expires idle peers while keeping pending work tracked', () => {
  const traffic = new AdmissionTraffic();
  const busy = traffic.take('busy', 0)!;
  busy.pending++;
  for (let index = 1; index < MAX_ADMISSION_PEERS; index++) {
    expect(traffic.take(String(index), 0)).toBeDefined();
  }
  expect(traffic.take('overflow', 0)).toBeUndefined();
  for (let index = 0; index < 59; index++) expect(traffic.take('busy', 0)).toBe(busy);
  expect(traffic.take('busy', 0)).toBeUndefined();
  expect(traffic.take('1', 0)).toBeDefined();
  expect(traffic.take('overflow', 60_000)).toBeDefined();
  expect(traffic.take('busy', 60_000)).toBe(busy);
  traffic.clear();
  expect(traffic.take('busy', 60_000)).not.toBe(busy);
});
