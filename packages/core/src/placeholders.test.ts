import { describe, expect, it } from 'vitest';
import { PlaceholderMap, applyRedactions, isPlaceholder, nameParts, placeholderKey } from './placeholders';
import type { Entity, EntityType } from './types';

const ent = (text: string, type: EntityType, extra: Partial<Entity> = {}): Entity => ({
  text,
  type,
  confidence: 0.9,
  source: 'pattern',
  ...extra,
});

describe('isPlaceholder', () => {
  it('accepts plain and hinted placeholders', () => {
    expect(isPlaceholder('[PERSON_1]')).toBe(true);
    expect(isPlaceholder('[PERSON_1 · client]')).toBe(true);
    expect(isPlaceholder('[FINANCIAL_2 · $1M–10M]')).toBe(true);
    expect(isPlaceholder('[MEDICAL_CONDITION_12]')).toBe(true);
  });
  it('rejects text that is not exactly a placeholder', () => {
    expect(isPlaceholder('PERSON_1')).toBe(false);
    expect(isPlaceholder('[person_1]')).toBe(false);
    expect(isPlaceholder('hello')).toBe(false);
    expect(isPlaceholder('[PERSON]')).toBe(false);
    expect(isPlaceholder('[PERSON_1]x')).toBe(false);
    expect(isPlaceholder('see [PERSON_1]')).toBe(false);
  });
  it('is stable across repeated calls (no shared regex lastIndex state)', () => {
    for (let i = 0; i < 3; i++) expect(isPlaceholder('[ORG_1]')).toBe(true);
  });
});

describe('placeholderKey', () => {
  it('extracts the stable key from a hinted placeholder', () => {
    expect(placeholderKey('[FINANCIAL_2 · $1M–10M]')).toBe('FINANCIAL_2');
    expect(placeholderKey('[PERSON_1 · client]')).toBe('PERSON_1');
    expect(placeholderKey('[ORG_3]')).toBe('ORG_3');
  });
  it('accepts a bare key without brackets', () => {
    expect(placeholderKey('PERSON_1')).toBe('PERSON_1');
  });
  it('returns null for plain text and lowercase keys', () => {
    expect(placeholderKey('hello world')).toBeNull();
    expect(placeholderKey('')).toBeNull();
    expect(placeholderKey('[person_1]')).toBeNull();
  });
});

describe('nameParts', () => {
  it('splits a full name and drops honorifics and punctuation', () => {
    expect(nameParts('Priya Shah')).toEqual(['Priya', 'Shah']);
    expect(nameParts('Dr. Anita Rao')).toEqual(['Anita', 'Rao']);
    expect(nameParts('Ms. Shah')).toEqual(['Shah']);
    expect(nameParts('Rao, Anita')).toEqual(['Rao', 'Anita']);
  });
  it('keeps a single name', () => {
    expect(nameParts('Madonna')).toEqual(['Madonna']);
  });
  it('ignores extra whitespace', () => {
    expect(nameParts('  Priya   Shah  ')).toEqual(['Priya', 'Shah']);
  });
  it('keeps hyphens and apostrophes inside a part', () => {
    expect(nameParts("Mary-Jane O'Neil")).toEqual(['Mary-Jane', "O'Neil"]);
  });
  it('drops lowercase words and parts shorter than 3 letters', () => {
    expect(nameParts('anita rao')).toEqual([]);
    expect(nameParts('Li Wu')).toEqual([]);
    expect(nameParts('Anita de Souza')).toEqual(['Anita', 'Souza']);
  });
});

describe('PlaceholderMap', () => {
  it('gives the same value the same placeholder, case-insensitively', () => {
    const m = new PlaceholderMap();
    const a = m.placeholderFor(ent('Acme Corp', 'ORG'));
    expect(a).toBe('[ORG_1]');
    expect(m.placeholderFor(ent('Acme Corp', 'ORG'))).toBe(a);
    expect(m.placeholderFor(ent('ACME CORP', 'ORG'))).toBe(a);
    expect(m.mapping).toEqual({ '[ORG_1]': 'Acme Corp' });
  });
  it('numbers new values per type', () => {
    const m = new PlaceholderMap();
    expect(m.placeholderFor(ent('Acme', 'ORG'))).toBe('[ORG_1]');
    expect(m.placeholderFor(ent('Bob', 'PERSON'))).toBe('[PERSON_1]');
    expect(m.placeholderFor(ent('Beta', 'ORG'))).toBe('[ORG_2]');
    expect(m.mapping).toEqual({ '[ORG_1]': 'Acme', '[PERSON_1]': 'Bob', '[ORG_2]': 'Beta' });
  });
  it('adds a meaning hint only when keepMeaning is on', () => {
    expect(new PlaceholderMap().placeholderFor(ent('$4.2M', 'FINANCIAL'))).toBe('[FINANCIAL_1]');
    const m = new PlaceholderMap({ keepMeaning: true });
    const ph = m.placeholderFor(ent('$4.2M', 'FINANCIAL'));
    expect(ph).toBe('[FINANCIAL_1 · $1M–10M]');
    expect(isPlaceholder(ph)).toBe(true);
    expect(m.mapping[ph]).toBe('$4.2M');
  });
  it('reports known values with has()', () => {
    const m = new PlaceholderMap();
    m.placeholderFor(ent('Acme', 'ORG'));
    expect(m.has('acme')).toBe(true);
    expect(m.has('Beta')).toBe(false);
  });
  it('records an alias once and never over a real value', () => {
    const m = new PlaceholderMap();
    m.placeholderFor(ent('Shah', 'PERSON'));
    m.alias('Shah', '[PERSON_9]');
    m.alias('Priya', '[PERSON_1]');
    m.alias('PRIYA', '[PERSON_2]');
    expect(m.aliases).toEqual(['priya']);
    expect(m.aliasTo.get('priya')).toBe('[PERSON_1]');
  });
});

describe('applyRedactions', () => {
  it('replaces every occurrence of entity text and leaves other text untouched', () => {
    const m = new PlaceholderMap();
    const text = 'Acme Corp signed. Thanks, Acme Corp! The weather is fine.';
    expect(applyRedactions(text, [ent('Acme Corp', 'ORG')], m)).toBe('[ORG_1] signed. Thanks, [ORG_1]! The weather is fine.');
  });
  it('numbers placeholders in reading order, not entity order', () => {
    const m = new PlaceholderMap();
    const out = applyRedactions('Bob met Alice.', [ent('Alice', 'PERSON'), ent('Bob', 'PERSON')], m);
    expect(out).toBe('[PERSON_1] met [PERSON_2].');
    expect(m.mapping).toEqual({ '[PERSON_1]': 'Bob', '[PERSON_2]': 'Alice' });
  });
  it('matches case-insensitively and respects word boundaries', () => {
    const m = new PlaceholderMap();
    expect(applyRedactions('ACME and acme, but not Acmeville.', [ent('Acme', 'ORG')], m)).toBe(
      '[ORG_1] and [ORG_1], but not Acmeville.',
    );
  });
  it('replaces the longest value first so substrings do not win', () => {
    const m = new PlaceholderMap();
    const out = applyRedactions('Acme Holdings owns Acme.', [ent('Acme Holdings', 'ORG'), ent('Acme', 'ORG')], m);
    expect(out).toBe('[ORG_1] owns [ORG_2].');
    expect(m.mapping['[ORG_1]']).toBe('Acme Holdings');
  });
  it('maps a surname used alone to the same person', () => {
    const m = new PlaceholderMap();
    const out = applyRedactions('Priya Shah called. Shah is upset.', [ent('Priya Shah', 'PERSON')], m);
    expect(out).toBe('[PERSON_1] called. [PERSON_1] is upset.');
    expect(m.aliases).toEqual(expect.arrayContaining(['priya', 'shah']));
  });
  it('merges a shorter name of the same person into the fuller one', () => {
    const m = new PlaceholderMap();
    const out = applyRedactions('Ms. Shah said Priya Shah agreed.', [ent('Ms. Shah', 'PERSON'), ent('Priya Shah', 'PERSON')], m);
    expect(out).toBe('[PERSON_1] said [PERSON_1] agreed.');
    expect(Object.keys(m.mapping)).toEqual(['[PERSON_1]']);
  });
  it('handles values with regex characters and non-word edges', () => {
    const m = new PlaceholderMap();
    expect(applyRedactions('Pay $4.2M (or $4.2M).', [ent('$4.2M', 'FINANCIAL')], m)).toBe('Pay [FINANCIAL_1] (or [FINANCIAL_1]).');
  });
  it('skips entities shorter than 2 characters', () => {
    const m = new PlaceholderMap();
    expect(applyRedactions('A is a letter.', [ent('A', 'PERSON')], m)).toBe('A is a letter.');
    expect(m.mapping).toEqual({});
  });
  it('returns the text unchanged when there are no entities', () => {
    expect(applyRedactions('nothing to hide', [], new PlaceholderMap())).toBe('nothing to hide');
  });
});
