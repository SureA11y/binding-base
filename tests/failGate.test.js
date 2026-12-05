'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const core = require('@surea11y/core');
const { A11yCoreBuilderBase, createInPageScan, rethrowEngineError } = require('../src/index.js');

let outcomes = null;
try {
  outcomes = require('@surea11y/core/rule-outcomes');
} catch (e) {
  outcomes = null;
}
const skip = outcomes ? false : 'needs @surea11y/core 1.19 or later';

const PAGE = '<!doctype html><html><head></head><body>' +
  '<img src="a.png"><button></button><input type="text"><a href="#"></a>' +
  '<div role="button">x</div><table><tr><td>1</td></tr></table><h3>Skipped</h3>' +
  '<p style="color:#aaa;background:#fff">Low contrast</p></body></html>';

function scan({ engineOptions, runOnly, contextSelector }) {
  const dom = new JSDOM(PAGE, { url: 'https://example.com/', pretendToBeVisual: true, runScripts: 'outside-only' });
  try {
    const run = dom.window.eval('(' + createInPageScan(core.runa11yCoreInPage).toString() + ')');
    return rethrowEngineError(JSON.parse(JSON.stringify(run('https://example.com/', contextSelector, engineOptions, runOnly))));
  } finally {
    dom.window.close();
  }
}
const fails = (result) => result.checksResults.filter((c) => c.outcome === 'fail').map((c) => [c.ruleId, c.occurrences.length]).sort();

test('failGate(): off by default, and off again with failGate(false)', () => {
  const args = new A11yCoreBuilderBase().failGate().failGate(false)._buildEngineArgs();
  assert.strictEqual(args.engineOptions.rules, undefined);
  assert.strictEqual(new A11yCoreBuilderBase()._buildEngineArgs().engineOptions.rules, undefined);
});

test('failGate(): leaves out the rules core lists as never failing, in rules.exclude', { skip }, () => {
  const { engineOptions, runOnly } = new A11yCoreBuilderBase().failGate()._buildEngineArgs();
  assert.strictEqual(runOnly, null);
  assert.deepStrictEqual(engineOptions.rules.exclude, outcomes.rulesWithoutFailOutcome({}));
  assert.ok(engineOptions.rules.exclude.length > 0);
});

test('failGate(): same fails as a full scan, with fewer rules run', { skip }, () => {
  const full = scan(new A11yCoreBuilderBase()._buildEngineArgs());
  const gated = scan(new A11yCoreBuilderBase().failGate()._buildEngineArgs());
  assert.deepStrictEqual(fails(gated), fails(full));
  assert.ok(fails(full).length > 0);
  assert.ok(gated.checksResults.length < full.checksResults.length);
});

test('failGate(): with a runOnly, the rules go in runOnly.excludeRuleIds, which the engine reads there', { skip }, () => {
  const b = new A11yCoreBuilderBase().withWcag('2.2', 'AA').disableRules('region').failGate();
  const { engineOptions, runOnly } = b._buildEngineArgs();
  assert.strictEqual(engineOptions.rules, undefined);
  assert.ok(runOnly.excludeRuleIds.includes('region'));
  assert.ok(runOnly.excludeRuleIds.length > 1);
  const full = scan(new A11yCoreBuilderBase().withWcag('2.2', 'AA').disableRules('region')._buildEngineArgs());
  assert.deepStrictEqual(fails(scan(b._buildEngineArgs())), fails(full));
});

test('failGate(): a rule named with withRules() still runs', { skip }, () => {
  const listed = outcomes.rulesWithoutFailOutcome({})[0];
  const { runOnly } = new A11yCoreBuilderBase().withRules(['a11ycore-' + listed, 'img-alt-present']).failGate()._buildEngineArgs();
  assert.ok(!runOnly.excludeRuleIds.includes(listed));
});

test('failGate(): a pack named only by string gives a full scan; a withPacks() pack goes to core as an object', { skip }, () => {
  assert.strictEqual(new A11yCoreBuilderBase().options({ packs: ['@acme/pack@1.0.0'] }).failGate()._buildEngineArgs().engineOptions.rules, undefined);
  const listed = outcomes.rulesWithoutFailOutcome({})[0];
  const pack = { name: '@acme/override', version: '1.0.0', overrides: [listed], rules: [] };
  const b = new A11yCoreBuilderBase();
  b._packs = [pack];
  const { engineOptions } = b.failGate()._buildEngineArgs();
  assert.ok(!engineOptions.rules.exclude.includes(listed));
});

test('failGate(): a core without rule-outcomes gives a full scan', () => {
  const b = new A11yCoreBuilderBase().failGate();
  b._ruleOutcomes = () => { throw new Error('Cannot find module'); };
  assert.strictEqual(b._buildEngineArgs().engineOptions.rules, undefined);
});
