import { describe, expect, it } from 'vitest';
import { deterministicHint, hintFor } from './meaning';
import { isSensitiveEntity } from './quiet';
import type { Entity, EntityType } from './types';

const ent = (text: string, type: EntityType, extra: Partial<Entity> = {}): Entity => ({
  text,
  type,
  confidence: 0.9,
  source: 'pattern',
  ...extra,
});

describe('deterministicHint', () => {
  it('gives money a power-of-ten range', () => {
    expect(deterministicHint(ent('$4.2M', 'FINANCIAL'))).toBe('$1M–10M');
    expect(deterministicHint(ent('$5 million', 'FINANCIAL'))).toBe('$1M–10M');
    expect(deterministicHint(ent('$3B', 'FINANCIAL'))).toBe('$1B–10B');
    expect(deterministicHint(ent('€900', 'FINANCIAL'))).toBe('€100–1K');
    expect(deterministicHint(ent('12k', 'FINANCIAL'))).toBe('10K–100K');
    expect(deterministicHint(ent('INR 5 crore', 'FINANCIAL'))).toBe('INR 10M–100M');
  });
  it('returns null for zero or missing amounts', () => {
    expect(deterministicHint(ent('$0', 'FINANCIAL'))).toBeNull();
    expect(deterministicHint(ent('a lot of money', 'FINANCIAL'))).toBeNull();
  });
  it('turns a date of birth into a decade', () => {
    expect(deterministicHint(ent('03/14/1961', 'DATE_OF_BIRTH'))).toBe('born 1960s');
    expect(deterministicHint(ent('3/14/61', 'DATE_OF_BIRTH'))).toBe('born 1960s');
  });
  it('tells personal email from work email', () => {
    expect(deterministicHint(ent('jane@gmail.com', 'EMAIL'))).toBe('personal email');
    expect(deterministicHint(ent('jane@proton.me', 'EMAIL'))).toBe('personal email');
    expect(deterministicHint(ent('jane@acme.com', 'EMAIL'))).toBe('work email');
  });
  it('names the country of a phone number by its prefix', () => {
    expect(deterministicHint(ent('+1 415 555 0132', 'PHONE'))).toBe('US/Canada number');
    expect(deterministicHint(ent('+44 20 7946 0958', 'PHONE'))).toBe('UK number');
    expect(deterministicHint(ent('+91 98765 43210', 'PHONE'))).toBe('Indian number');
    expect(deterministicHint(ent('+971 50 123 4567', 'PHONE'))).toBe('UAE number');
    expect(deterministicHint(ent('020 7946 0958', 'PHONE'))).toBe('phone number');
  });
  it('names the card brand', () => {
    expect(deterministicHint(ent('4111 1111 1111 1111', 'CARD_NUMBER'))).toBe('Visa');
    expect(deterministicHint(ent('5500 0000 0000 0004', 'CARD_NUMBER'))).toBe('Mastercard');
    expect(deterministicHint(ent('3400 000000 00009', 'CARD_NUMBER'))).toBe('Amex');
    expect(deterministicHint(ent('6011 0000 0000 0004', 'CARD_NUMBER'))).toBe('RuPay/Discover');
    expect(deterministicHint(ent('9999 0000 0000 0000', 'CARD_NUMBER'))).toBe('payment card');
  });
  it('classifies organisations by kind', () => {
    expect(deterministicHint(ent("St. Mary's Hospital", 'ORG'))).toBe('hospital');
    expect(deterministicHint(ent('Stanford University', 'ORG'))).toBe('school');
    expect(deterministicHint(ent('First National Bank', 'ORG'))).toBe('financial firm');
    expect(deterministicHint(ent('Shah & Rao LLP', 'ORG'))).toBe('law firm');
    expect(deterministicHint(ent('Novo Pharma', 'ORG'))).toBe('pharma company');
    expect(deterministicHint(ent('Ministry of Finance', 'ORG'))).toBe('government body');
    expect(deterministicHint(ent('Gates Foundation', 'ORG'))).toBe('non-profit');
    expect(deterministicHint(ent('Acme Corp', 'ORG'))).toBe('company');
    expect(deterministicHint(ent('Acme Co.', 'ORG'))).toBe('company');
  });
  it('returns null for an organisation of unknown kind', () => {
    expect(deterministicHint(ent('Costco', 'ORG'))).toBeNull();
  });
  it('uses fixed labels for account, ID and secret-link types', () => {
    expect(deterministicHint(ent('12345678', 'BANK_ACCOUNT'))).toBe('bank account');
    expect(deterministicHint(ent('123-45-6789', 'GOV_ID'))).toBe('government ID');
    expect(deterministicHint(ent('https://x.io/?token=abc', 'SECRET_URL'))).toBe('link with access token');
  });
  it('returns null for types with no safe generalisation', () => {
    for (const type of ['PERSON', 'CLIENT_ID', 'ADDRESS', 'MEDICAL_CONDITION', 'MEDICATION', 'PROJECT_CODENAME'] as const) {
      expect(deterministicHint(ent('anything', type))).toBeNull();
    }
  });
});

describe('hintFor', () => {
  it('always uses the computed hint for money, birth dates and cards, ignoring Nano', () => {
    expect(hintFor(ent('$4.2M', 'FINANCIAL', { hint: 'big deal' }))).toBe('$1M–10M');
    expect(hintFor(ent('3/14/61', 'DATE_OF_BIRTH', { hint: 'older person' }))).toBe('born 1960s');
    expect(hintFor(ent('4111 1111 1111 1111', 'CARD_NUMBER', { hint: 'card' }))).toBe('Visa');
  });
  it("prefers Nano's hint when it is safe", () => {
    expect(hintFor(ent('leukemia', 'MEDICAL_CONDITION', { hint: 'blood cancer' }))).toBe('blood cancer');
    expect(hintFor(ent('Acme Corp', 'ORG', { hint: 'software vendor' }))).toBe('software vendor');
  });
  it("falls back to the deterministic hint when Nano's hint echoes the value", () => {
    expect(hintFor(ent('Acme Corp', 'ORG', { hint: 'Acme subsidiary' }))).toBe('company');
  });
  it('returns null when neither hint is safe or available', () => {
    expect(hintFor(ent('leukemia', 'MEDICAL_CONDITION', { hint: 'leukemia type' }))).toBeNull();
    expect(hintFor(ent('Priya Shah', 'PERSON'))).toBeNull();
  });
  it('drops a deterministic hint that repeats a word of the value', () => {
    expect(hintFor(ent('jane@gmail.com', 'EMAIL'))).toBe('personal email');
    expect(hintFor(ent('jane@work.com', 'EMAIL'))).toBeNull();
  });
  it('strips placeholder syntax from a Nano hint', () => {
    expect(hintFor(ent('leukemia', 'MEDICAL_CONDITION', { hint: '[blood · cancer]' }))).toBe('blood cancer');
  });
});

describe('isSensitiveEntity', () => {
  it('treats identifying and confidential types as sensitive', () => {
    const types: EntityType[] = [
      'PERSON', 'CLIENT_ID', 'EMAIL', 'PHONE', 'GOV_ID', 'CARD_NUMBER', 'BANK_ACCOUNT',
      'DATE_OF_BIRTH', 'MEDICAL_CONDITION', 'MEDICATION', 'SECRET_URL', 'PROJECT_CODENAME',
    ];
    for (const type of types) expect(isSensitiveEntity({ type, text: 'x' })).toBe(true);
  });
  it('lets money amounts and organisations through', () => {
    expect(isSensitiveEntity({ type: 'FINANCIAL', text: '$4.2M' })).toBe(false);
    expect(isSensitiveEntity({ type: 'ORG', text: 'Acme Corp' })).toBe(false);
  });
  it('flags a street-level address but not a city', () => {
    expect(isSensitiveEntity({ type: 'ADDRESS', text: '221B Baker Street' })).toBe(true);
    expect(isSensitiveEntity({ type: 'ADDRESS', text: 'Flat 4, Park Lane' })).toBe(true);
    expect(isSensitiveEntity({ type: 'ADDRESS', text: 'Mumbai' })).toBe(false);
    expect(isSensitiveEntity({ type: 'ADDRESS', text: 'Baker Street, London' })).toBe(false);
  });
});
