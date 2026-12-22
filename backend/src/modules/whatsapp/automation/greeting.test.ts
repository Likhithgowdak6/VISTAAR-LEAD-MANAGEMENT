import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { classifyGreeting, hasReadableText, opensWithGreeting } from './greeting.js';

const cases: Record<string, string[]> = JSON.parse(
  readFileSync(new URL('../../../../../contract-fixtures/greeting-cases.json', import.meta.url), 'utf8'),
);

// The same rows run against crm-api/app/greeting.py, which is what keeps the two in step.
describe('greetings, as the shared contract states them', () => {
  it.each(cases.greetings)('%j is a greeting', (text) => {
    expect(classifyGreeting(text)).toEqual({ isGreeting: true, ambiguous: false });
  });

  it.each(cases.ambiguousGreetings)('%j is a greeting only from someone new', (text) => {
    expect(classifyGreeting(text)).toEqual({ isGreeting: true, ambiguous: true });
  });

  it.each(cases.notGreetings)('%j is not a greeting', (text) => {
    expect(classifyGreeting(text).isGreeting).toBe(false);
  });

  it.each(cases.opensWithGreeting)('%j opens with one but says more', (text) => {
    expect(classifyGreeting(text).isGreeting).toBe(false);
    expect(opensWithGreeting(text)).toBe(true);
  });

  it.each(cases.readable)('%j has something to read', (text) => {
    expect(hasReadableText(text)).toBe(true);
  });

  it.each(cases.unreadable)('%j has nothing to read', (text) => {
    expect(hasReadableText(text)).toBe(false);
  });

  it.each([null, undefined, 42, {}])('survives %j', (value) => {
    expect(classifyGreeting(value).isGreeting).toBe(false);
    expect(opensWithGreeting(value)).toBe(false);
    expect(hasReadableText(value)).toBe(false);
  });
});
