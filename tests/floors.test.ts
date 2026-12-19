import { describe, expect, it } from 'vitest';
import { getBaseSpec, getFloorPlan, roman, scaleSpec } from '../src/game/floors';

describe('floor composition (normal run)', () => {
  it('floor 1: exactly one boss — Hollow Stalker, 3 hits', () => {
    const plan = getFloorPlan('normal', 1);
    expect(plan.enemies).toHaveLength(1);
    expect(plan.enemies[0]).toMatchObject({ kind: 'stalker', isBoss: true, hp: 3 });
    expect(plan.addCount).toBe(0);
    expect(plan.title).toBe('FLOOR 1 / 3');
    expect(plan.bossName).toBe('Hollow Stalker');
  });

  it('floor 2: one harder boss — Cinder Brute, 5 hits, with slam and charge', () => {
    const plan = getFloorPlan('normal', 2);
    expect(plan.enemies).toHaveLength(1);
    const boss = plan.enemies[0];
    expect(boss).toMatchObject({ kind: 'brute', isBoss: true, hp: 5 });
    expect(boss.spec.slam).toBeDefined();
    expect(boss.spec.charge).toBeDefined();
    expect(boss.hp).toBeGreaterThan(getFloorPlan('normal', 1).enemies[0].hp);
  });

  it('floor 3: two 1-hp husks plus The Vault Warden (6 hits)', () => {
    const plan = getFloorPlan('normal', 3);
    expect(plan.enemies).toHaveLength(3);
    const adds = plan.enemies.filter((e) => !e.isBoss);
    const bosses = plan.enemies.filter((e) => e.isBoss);
    expect(adds).toHaveLength(2);
    expect(adds.every((e) => e.kind === 'husk' && e.hp === 1)).toBe(true);
    expect(bosses).toHaveLength(1);
    expect(bosses[0]).toMatchObject({ kind: 'warden', hp: 6 });
    expect(plan.bossName).toBe('The Vault Warden');
  });
});

describe('endless mode', () => {
  it('first three depths equal the normal floors', () => {
    for (let f = 1; f <= 3; f++) {
      const n = getFloorPlan('normal', f);
      const e = getFloorPlan('endless', f);
      expect(e.cycle).toBe(0);
      expect(e.enemies.map((x) => [x.kind, x.hp, x.isBoss])).toEqual(n.enemies.map((x) => [x.kind, x.hp, x.isBoss]));
      expect(e.title).toBe(`DEPTH ${f}`);
    }
  });

  it('cycles every three depths and scales bosses, rewards and husks', () => {
    const f4 = getFloorPlan('endless', 4);
    expect(f4.cycle).toBe(1);
    expect(f4.tier).toBe(1);
    expect(f4.enemies).toHaveLength(1);
    expect(f4.enemies[0]).toMatchObject({ kind: 'stalker', hp: 4 });
    expect(f4.bossName).toBe('Hollow Stalker II');
    expect(f4.title).toContain('DEPTH 4');
    expect(f4.essenceFloorMult).toBeCloseTo(1.25);

    const f5 = getFloorPlan('endless', 5);
    expect(f5.enemies[0]).toMatchObject({ kind: 'brute', hp: 6 });

    const f6 = getFloorPlan('endless', 6);
    expect(f6.enemies.filter((e) => e.isBoss)).toHaveLength(1);
    expect(f6.enemies.filter((e) => e.isBoss)[0]).toMatchObject({ kind: 'warden', hp: 7 });
    expect(f6.enemies.filter((e) => !e.isBoss)).toHaveLength(3);
  });

  it('scaled specs get faster and telegraph less with each cycle', () => {
    const base = getBaseSpec('brute');
    const c1 = scaleSpec('brute', 1, 1);
    const c3 = scaleSpec('brute', 3, 3);
    expect(c1.speed).toBeGreaterThan(base.speed);
    expect(c3.speed).toBeGreaterThan(c1.speed);
    expect(c1.swing.windup).toBeLessThan(base.swing.windup);
    expect(c3.swing.windup).toBeLessThan(c1.swing.windup);
    expect(c3.slam!.windup).toBeGreaterThanOrEqual(0.22);
    expect(c3.hp).toBe(base.hp + 3);
  });

  it('roman numerals', () => {
    expect(roman(1)).toBe('I');
    expect(roman(4)).toBe('IV');
    expect(roman(9)).toBe('IX');
    expect(roman(14)).toBe('XIV');
  });
});
