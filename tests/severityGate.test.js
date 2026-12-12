'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { getGatingFailures, formatFailures, SEVERITIES } = require('../src/index.js');

const result = {
  checksResults: [
    { ruleId: 'img-alt-present', title: 'Images', outcome: 'fail', severity: 'critical', occurrences: [{ selector: 'img', summary: 'No alt.' }] },
    { ruleId: 'color-contrast', title: 'Contrast', outcome: 'fail', severity: 'serious', occurrences: [{ selector: 'p', summary: 'Low contrast.' }] },
    { ruleId: 'aria-allowed-attr', title: 'ARIA', outcome: 'fail', severity: 'moderate', occurrences: [{ selector: 'div', summary: 'Not allowed.' }] },
    { ruleId: 'empty-heading', title: 'Headings', outcome: 'fail', severity: 'minor', occurrences: [{ selector: 'h2', summary: 'Empty.' }] },
    { ruleId: 'region', title: 'Region', outcome: 'cantTell', severity: 'critical', occurrences: [{ selector: 'span', summary: 'Outside.' }] },
    { ruleId: 'page-title-present', title: 'Title', outcome: 'pass', severity: 'serious', occurrences: [] }
  ]
};

const ids = (checks) => checks.map((c) => c.ruleId);

test('SEVERITIES: least to most severe', () => {
  assert.deepStrictEqual(SEVERITIES, ['minor', 'moderate', 'serious', 'critical']);
});

test('getGatingFailures(): every fail without a level, those at or above it with one, never a cantTell', () => {
  assert.deepStrictEqual(ids(getGatingFailures(result)), ['img-alt-present', 'color-contrast', 'aria-allowed-attr', 'empty-heading']);
  assert.deepStrictEqual(ids(getGatingFailures(result, { failOnSeverity: 'serious' })), ['img-alt-present', 'color-contrast']);
  assert.deepStrictEqual(ids(getGatingFailures(result, { failOnSeverity: 'critical' })), ['img-alt-present']);
  assert.deepStrictEqual(ids(getGatingFailures(result, { failOnSeverity: 'minor' })), ids(getGatingFailures(result)));
  assert.deepStrictEqual(ids(getGatingFailures(result.checksResults, { failOnSeverity: 'SERIOUS' })), ['img-alt-present', 'color-contrast']);
});

test('getGatingFailures(): a level that is not a severity, and input that is not a result, throw', () => {
  assert.throws(() => getGatingFailures(result, { failOnSeverity: 'high' }), /failOnSeverity must be "critical", "serious", "moderate" or "minor", not "high"/);
  assert.throws(() => getGatingFailures({ topFrame: result, frames: [] }), TypeError);
  assert.deepStrictEqual(getGatingFailures(result, { failOnSeverity: null }).length, 4);
});

test('formatFailures(): with failOnSeverity, a failure below the level is listed and marked', () => {
  const text = formatFailures(result, { failOnSeverity: 'serious' });
  assert.match(text, /1\) img-alt-present \(critical\): No alt\./);
  assert.match(text, /2\) color-contrast \(serious\): Low contrast\./);
  assert.match(text, /3\) aria-allowed-attr \(moderate, below failOnSeverity serious, does not fail the test\): Not allowed\./);
  assert.match(text, /4\) empty-heading \(minor, below failOnSeverity serious, does not fail the test\): Empty\./);
  // A question is never a failure, so never marked.
  assert.match(text, /5\) region \(critical, needs review\): Outside\./);
  assert.doesNotMatch(formatFailures(result), /below failOnSeverity/);
  assert.throws(() => formatFailures(result, { failOnSeverity: 'blocker' }), TypeError);
});

const graded = {
  ruleId: 'text-spacing-content-loss',
  title: 'Text spacing',
  outcome: 'fail',
  severity: 'serious',
  occurrences: [
    { selector: 'p.a', summary: 'Last word cut off.', severity: 'moderate', severityBasis: { key: 'wordEnd', why: 'The word can usually still be read.' } },
    { selector: 'p.b', summary: 'Words cut off.', severity: 'serious', severityBasis: { key: 'contentLost', why: 'Words can no longer be read.' } }
  ]
};

test('formatFailures(): with failOnSeverity, a graded finding below the level is marked, after those that fail the test', () => {
  const text = formatFailures([graded], { failOnSeverity: 'serious' });
  assert.match(text, /^1\) text-spacing-content-loss \(serious\): Words cut off\.\n {3}at p\.b\n {3}Severity serious: Words can no longer be read\.$/m);
  assert.match(text, /^2\) text-spacing-content-loss \(moderate, below failOnSeverity serious, does not fail the test\): Last word cut off\.\n {3}at p\.a\n {3}Severity moderate: The word can usually still be read\.$/m);
  // Without a gate, each finding by its own severity, in the scan's order.
  assert.match(formatFailures([graded]), /^1\) text-spacing-content-loss \(moderate\): Last word cut off\.\n[\s\S]*^2\) text-spacing-content-loss \(serious\): Words cut off\./m);
  // The gate stays the rule's.
  assert.deepStrictEqual(ids(getGatingFailures([graded], { failOnSeverity: 'serious' })), ['text-spacing-content-loss']);
});

test("formatFailures(): a graded finding under a profile's severity explains its rule's own", () => {
  const profiled = { ...graded, severity: 'critical', occurrences: [{ ...graded.occurrences[0], severity: 'critical', ruleSeverity: 'moderate' }] };
  const text = formatFailures([profiled], { failOnSeverity: 'serious' });
  assert.match(text, /^1\) text-spacing-content-loss \(critical\): Last word cut off\.\n {3}at p\.a\n {3}Severity moderate: The word can usually still be read\.$/m);
});

test('formatFailures(): a finding with no severity of its own, or one that is not a severity, reads its rule\'s', () => {
  const check = { ...graded, severity: 'moderate', occurrences: [{ selector: 'p', summary: 'Cut.' }, { selector: 'q', summary: 'Odd.', severity: 'High' }] };
  const text = formatFailures([check], { failOnSeverity: 'serious' });
  assert.match(text, /1\) text-spacing-content-loss \(moderate, below failOnSeverity serious, does not fail the test\): Cut\./);
  assert.match(text, /2\) text-spacing-content-loss \(moderate, below failOnSeverity serious, does not fail the test\): Odd\./);
  assert.doesNotMatch(text, /^ {3}Severity /m);
});
