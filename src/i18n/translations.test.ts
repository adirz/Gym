import { describe, expect, it } from 'vitest';
import { TRANSLATIONS, tf } from './translations';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('translations', () => {
  it('has the same keys and placeholders in English and Hebrew', () => {
    const en = TRANSLATIONS.en as Record<string, string>;
    const he = TRANSLATIONS.he as Record<string, string>;
    expect(Object.keys(he).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en)) expect(placeholders(he[key]), key).toEqual(placeholders(en[key]));
  });

  it('fills in placeholders', () => {
    expect(tf('en', 'swapSplit', { ex: 'Plank' })).toBe('Sets already done stay with Plank');
  });
});
