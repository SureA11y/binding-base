'use strict';

// The builder's arguments and formatFailures() checked against the real
// engine, not hand-written stand-ins. @surea11y/core is only a dev
// dependency here: each binding brings its own copy, so these tests are what
// says this package still fits the engine release they test against.
//
// The scan runs through the in-page entry (runa11yCoreInPage) rebuilt from
// its source inside a jsdom window, as a browser binding sends it into a
// page, so errors come from another realm, as they do there. Results are
// copied out through JSON, as a driver's serialization boundary does.

const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const core = require('@surea11y/core');
const { A11yCoreBuilderBase, formatFailures, getScanGaps, getScanNotes, mergeConditionResults } = require('../src/index.js');

const PAGE = '<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>Hi</h1><img src="a.png"></main></body></html>';

function pageScan(html = PAGE) {
  const dom = new JSDOM(html, { url: 'https://example.com/', pretendToBeVisual: true, runScripts: 'outside-only' });
  const run = dom.window.eval('(' + core.runa11yCoreInPage.toString() + ')');
  return {
    window: dom.window,
    scan(builder) {
      const { contextSelector, engineOptions, runOnly } = builder._buildEngineArgs();
      return JSON.parse(JSON.stringify(run('https://example.com/', contextSelector, engineOptions, runOnly)));
    },
    close() { dom.window.close(); }
  };
}

// The engine warns on the console for a scope that matched nothing or a
// skipped custom rule; keep test output readable.
function quietly(fn) {
  const warn = console.warn;
  console.warn = () => {};
  try { return fn(); } finally { console.warn = warn; }
}

test('core contract: every runOnly shape the builder produces is accepted by the engine', () => {
  const page = pageScan();
  try {
    const shapes = [
      new A11yCoreBuilderBase().withRules('img-alt-present'),
      new A11yCoreBuilderBase().withRules('a11ycore-img-alt-present'),
      new A11yCoreBuilderBase().withTags(['wcag2a', 'wcag2aa']),
      new A11yCoreBuilderBase().disableRules('img-alt-present'),
      new A11yCoreBuilderBase().disableTags('best-practice'),
      new A11yCoreBuilderBase().withTags('wcag2a').disableRules('img-alt-present')
    ];
    for (const builder of shapes) {
      const result = page.scan(builder);
      assert.ok(Array.isArray(result.checksResults), JSON.stringify(builder._buildEngineArgs().runOnly));
    }

    const only = page.scan(new A11yCoreBuilderBase().withRules('img-alt-present'));
    assert.deepStrictEqual(only.checksResults.map((r) => r.ruleId), ['img-alt-present']);
    assert.strictEqual(only.checksResults[0].outcome, 'fail');
  } finally {
    page.close();
  }
});

test('core contract: a rule list that names nothing throws INVALID_RUN_ONLY from the engine', () => {
  const page = pageScan();
  try {
    assert.throws(
      () => page.scan(new A11yCoreBuilderBase().withRules('img-alt-presnet')),
      (err) => err.code === 'INVALID_RUN_ONLY' && /img-alt-presnet/.test(err.message)
    );
    assert.throws(
      () => page.scan(new A11yCoreBuilderBase().withTags('wcag2.2aa')),
      (err) => err.code === 'INVALID_RUN_ONLY'
    );
  } finally {
    page.close();
  }
});

test('core contract: an unparseable include() selector throws INVALID_CONTEXT_SELECTOR with the selector', () => {
  const page = pageScan();
  try {
    assert.throws(
      () => page.scan(new A11yCoreBuilderBase().include('main[')),
      (err) => err.code === 'INVALID_CONTEXT_SELECTOR' && err.selector === 'main['
    );
  } finally {
    page.close();
  }
});

test('core contract: results carry engine.version, contextMatch and skippedCustomRules', () => {
  const page = pageScan();
  try {
    const result = quietly(() => page.scan(
      new A11yCoreBuilderBase()
        .include('#missing')
        .withCustomRules({ id: 'broken', runInPage: 'not a function (' })
    ));
    assert.match(result.engine.version, /^\d+\.\d+\.\d+/);
    assert.deepStrictEqual(result.contextMatch, { elementCount: 0, unmatchedSelectors: ['#missing'] });
    assert.deepStrictEqual(result.skippedCustomRules.map((r) => r.id), ['broken']);
  } finally {
    page.close();
  }
});

test('core contract: a custom rule disableRules() leaves out is listed as excluded, and is no scan gap', () => {
  const page = pageScan();
  try {
    const rule = { id: 'org-rule', runInPage: () => ({ outcome: 'pass', occurrences: [] }) };
    const result = page.scan(new A11yCoreBuilderBase().withCustomRules(rule).disableRules('org-rule'));
    assert.deepStrictEqual(result.skippedCustomRules, [{ id: 'org-rule', reason: 'excluded by the selection.', excluded: true }]);
    assert.deepStrictEqual(getScanGaps(result), []);
    assert.doesNotMatch(formatFailures(result), /did not run|in what was scanned/);
  } finally {
    page.close();
  }
});

test('core contract: getScanNotes() advises the internals hook where a real scan asked about private internals, and not once it ran', () => {
  const html = '<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>Hi</h1><x-check role="checkbox"></x-check></main></body></html>';
  const component = "customElements.define('x-check', class extends HTMLElement { #i; constructor() { super(); this.#i = this.attachInternals(); this.#i.ariaLabel = 'Subscribe'; this.#i.ariaChecked = 'false'; } });";
  for (const hook of [false, true]) {
    const page = pageScan(html);
    try {
      if (hook) page.window.eval(core.internalsHookScript());
      page.window.eval(component);
      const result = page.scan(new A11yCoreBuilderBase());
      const notes = getScanNotes(result);
      if (hook) {
        assert.strictEqual(result.engine.environment.internalsHook, 'early');
        assert.deepStrictEqual(notes, []);
      } else {
        assert.deepStrictEqual(notes.map((n) => [n.kind, n.hook, n.elementCount]), [['internals-hook', 'none', 1]]);
      }
    } finally {
      page.close();
    }
  }
});

test('core contract: withCustomRules() method shorthand runs in the engine', () => {
  const page = pageScan();
  try {
    const result = page.scan(new A11yCoreBuilderBase().withRules('my-rule').withCustomRules({
      id: 'my-rule',
      meta: { title: 'My rule' },
      runInPage(ctx) {
        return ctx.document.querySelector('h1') ? { outcome: 'pass', occurrences: [] } : { outcome: 'fail', occurrences: [] };
      }
    }));
    assert.deepStrictEqual(result.skippedCustomRules, []);
    assert.deepStrictEqual(result.checksResults.map((r) => [r.ruleId, r.outcome]), [['my-rule', 'pass']]);
  } finally {
    page.close();
  }
});

test('core contract: formatFailures() reads a real result', () => {
  const page = pageScan();
  try {
    const result = page.scan(new A11yCoreBuilderBase().withRules('img-alt-present'));
    const text = formatFailures(result.checksResults);
    assert.match(text, /^1\) img-alt-present \(\w+\): /);
    assert.match(text, /\n {3}at html > body > main > img/);
  } finally {
    page.close();
  }
});

test('core contract: formatFailures() and getScanGaps() read a real scoped result with a skipped custom rule', () => {
  const page = pageScan();
  try {
    const result = quietly(() => page.scan(
      new A11yCoreBuilderBase()
        .include('main')
        .include('#missing')
        .withRules('img-alt-present')
        .withCustomRules({ id: 'broken', runInPage: 'not a function (' })
    ));
    const text = formatFailures(result);
    assert.match(text, /^1\) img-alt-present /);
    assert.match(text, /\nPart of the scan scope was not scanned: no element matched "#missing"\.\n/);
    assert.match(text, /\nCustom rule "broken" did not run: /);
    assert.match(text, /\n\nScanned with @surea11y\/core \d+\.\d+\.\d+/);
  } finally {
    page.close();
  }
});

// --- 1.11: packs, WCAG targets, best practices, strict options --------------------

const { definePack, wcagTags } = require('@surea11y/core/pack');

const MARQUEE_PAGE = '<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>Hi</h1><img src="a.png"><marquee>News</marquee></main></body></html>';

const acme = definePack({
  name: '@acme/a11y-rules',
  version: '1.0.0',
  namespace: 'acme',
  core: '^1.11.1',
  rules: [
    {
      id: 'acme-no-marquee',
      meta: { title: 'No marquee', tags: ['acme'] },
      runInPage: (ctx) => {
        const m = ctx.document.querySelector('marquee');
        return m
          ? { outcome: 'fail', occurrences: [ctx.helpers.reportOccurrence(m, { summary: 'A marquee moves on its own.' })] }
          : { outcome: 'pass', occurrences: [] };
      }
    }
  ]
});

const city = definePack({
  name: '@city/web-policy',
  title: 'City web policy',
  version: '2026.1.0',
  namespace: 'city',
  core: '^1.11.1',
  profiles: { 'city-2026': { tags: wcagTags('2.2'), exclude: { rules: ['target-size-minimum'] } } },
  rollups: [{ id: 'city-images', title: 'Images', checksIds: ['img-alt-present'] }]
});

function packPage(builder, html = MARQUEE_PAGE) {
  const page = pageScan(html);
  page.window.eval(builder._packScript());
  return page;
}

test('core contract: a pack registered by _packScript() runs, and the result names it', () => {
  const builder = new A11yCoreBuilderBase().withPacks(acme).withRules('acme-no-marquee');
  const page = packPage(builder);
  try {
    const result = page.scan(builder);
    assert.deepStrictEqual(result.engine.packs, ['@acme/a11y-rules@1.0.0']);
    assert.deepStrictEqual(result.checksResults.map((r) => [r.ruleId, r.outcome]), [['acme-no-marquee', 'fail']]);
    assert.deepStrictEqual(getScanGaps(result), []);
  } finally {
    page.close();
  }
});

test("core contract: a pack's checklist profile runs through options({ profile })", () => {
  const builder = new A11yCoreBuilderBase().withPacks(city).options({ profile: 'city-2026' });
  const page = packPage(builder);
  try {
    const result = page.scan(builder);
    assert.strictEqual(result.engine.profile, 'city-2026');
    assert.ok(!result.checksResults.some((r) => r.ruleId === 'target-size-minimum'));
    const items = result.rulesResults.filter((r) => r.meta && r.meta.standard === 'City web policy');
    assert.deepStrictEqual(items.map((r) => [r.ruleId, r.outcome]), [['city-images', 'fail']]);
  } finally {
    page.close();
  }
});

test('core contract: a pack the page does not run is a pack-skipped gap, not a clean scan', () => {
  const registered = new A11yCoreBuilderBase().withPacks(acme);
  const page = packPage(registered);
  try {
    const result = quietly(() => page.scan(new A11yCoreBuilderBase().withPacks(city).withRules('img-alt-present')));
    const gaps = getScanGaps(result);
    assert.deepStrictEqual(gaps.map((g) => [g.kind, g.pack.name]), [['pack-skipped', '@city/web-policy@2026.1.0']]);
    assert.match(formatFailures(result), /\nPack "@city\/web-policy@2026\.1\.0" did not run: /);
  } finally {
    page.close();
  }
});

test('core contract: withWcag() and withBestPractices() select what the engine runs', () => {
  const page = pageScan();
  try {
    const target = page.scan(new A11yCoreBuilderBase().withWcag('2.2', 'aa'));
    assert.strictEqual(target.engine.wcagLevel, 'AA', 'the level withWcag() gives is recorded');
    assert.strictEqual(target.engine.wcagVersion, '2.2');
    const ids = target.checksResults.map((r) => r.ruleId);
    assert.ok(ids.includes('img-alt-present'));
    assert.ok(!ids.includes('duplicate-id'), '4.1.1 is no part of a WCAG 2.2 target');
    assert.ok(!ids.includes('region'), 'a best practice is no part of a WCAG target');

    const withBest = page.scan(new A11yCoreBuilderBase().withWcag('2.2', 'AA').withBestPractices());
    assert.ok(withBest.checksResults.some((r) => r.ruleId === 'region'));
  } finally {
    page.close();
  }
});

test('core contract: includeMode() decides whether withTags() and withRules() intersect or add up', () => {
  const page = pageScan();
  try {
    const both = () => new A11yCoreBuilderBase().withTags('wcag2a').withRules('region');
    // region is a best practice with no wcag2a tag: under 'and' nothing matches both.
    const and = quietly(() => page.scan(both()));
    assert.strictEqual(and.checksResults.length, 0);

    const or = page.scan(both().includeMode('or'));
    const ids = or.checksResults.map((r) => r.ruleId);
    assert.ok(ids.includes('region'));
    assert.ok(ids.includes('img-alt-present'));
    const tagged = page.scan(new A11yCoreBuilderBase().withTags('wcag2a'));
    assert.strictEqual(ids.length, tagged.checksResults.length + 1, 'the wcag2a rules, plus region');
  } finally {
    page.close();
  }
});

test('core contract: wcagLevel() gives the level of the criteria a scan that names checks reports', () => {
  const page = pageScan();
  try {
    // contrast-computable checks 1.4.3 (AA) and 1.4.6 (AAA). Named alone, the
    // scan reports both; at AA, 1.4.3 alone, and the check still runs.
    const rollups = (result) => result.rulesResults.map((r) => r.ruleId);
    const every = page.scan(new A11yCoreBuilderBase().withRules('contrast-computable'));
    assert.deepStrictEqual(rollups(every), ['wcag-1.4.3-contrast-minimum', 'wcag-1.4.6-contrast-enhanced']);

    const aa = page.scan(new A11yCoreBuilderBase().withRules('contrast-computable').wcagLevel('aa'));
    assert.strictEqual(aa.engine.wcagLevel, 'AA');
    assert.deepStrictEqual(rollups(aa), ['wcag-1.4.3-contrast-minimum']);
    assert.deepStrictEqual(aa.checksResults.map((r) => r.ruleId), ['contrast-computable']);
  } finally {
    page.close();
  }
});

test('core contract: strictOptions rejects a misspelt option with INVALID_ENGINE_OPTIONS', () => {
  const page = pageScan();
  try {
    assert.throws(
      () => page.scan(new A11yCoreBuilderBase().options({ strictOptions: true, lcoale: 'fr' })),
      (err) => err.code === 'INVALID_ENGINE_OPTIONS' && /lcoale/.test(err.message)
    );
  } finally {
    page.close();
  }
});

// --- 1.12: what a scan will check, before it runs -----------------------------------

test('core contract: plannedChecks() and plannedCriteria() list what a real scan with the same builder reports', () => {
  const ids = (list, key) => list.map((e) => e[key]).sort();
  const cases = [
    ['a WCAG target', () => new A11yCoreBuilderBase().withWcag('2.2', 'AA')],
    ['rule ids at a level', () => new A11yCoreBuilderBase().withRules(['contrast-computable', 'img-alt-present']).wcagLevel('AA')],
    ['a custom rule', () => new A11yCoreBuilderBase().withWcag('2.1', 'A').includeMode('or').withRules('org-h1').withCustomRules({
      id: 'org-h1',
      meta: { title: 'One h1', tags: ['wcag2a', 'wcag131'] },
      runInPage: (ctx) => ({ outcome: ctx.document.querySelectorAll('h1').length === 1 ? 'pass' : 'fail', occurrences: [] })
    })],
    ['a pack', () => new A11yCoreBuilderBase().withPacks(city).options({ profile: 'city-2026' })]
  ];
  for (const [name, make] of cases) {
    const builder = make();
    const page = builder._packs.length ? packPage(builder) : pageScan();
    try {
      const result = quietly(() => page.scan(builder));
      assert.ok(result.checksResults.length, `${name}: the scan ran rules`);
      if (name === 'a custom rule') assert.ok(builder.plannedChecks().some((c) => c.ruleId === 'org-h1'), 'the custom rule is planned');
      if (name === 'a pack') assert.ok(builder.plannedCriteria().some((r) => r.id === 'city-images'), "the pack's rollup is planned");
      assert.deepStrictEqual(ids(builder.plannedChecks(), 'ruleId'), ids(result.checksResults, 'ruleId'), `${name}: checks`);
      assert.deepStrictEqual(ids(builder.plannedCriteria(), 'id'), ids(result.rulesResults, 'ruleId'), `${name}: criteria`);
    } finally {
      page.close();
    }
  }
});

test('core contract: plannedCriteria() follows wcagLevel(): no AAA criterion for a contrast check at AA', () => {
  const builder = new A11yCoreBuilderBase().withRules('contrast-computable');
  assert.deepStrictEqual(builder.plannedCriteria().map((r) => r.id), ['wcag-1.4.3-contrast-minimum', 'wcag-1.4.6-contrast-enhanced']);
  assert.deepStrictEqual(builder.wcagLevel('AA').plannedCriteria().map((r) => r.id), ['wcag-1.4.3-contrast-minimum']);
});

// --- 1.14: leans and how to check an undecided finding ---------------------------

const { occurrenceOutcome, reviewGroupOf } = require('../src/review.js');

const HAS_HOW_TO_CHECK = typeof core.addHowToCheck === 'function';
const NEEDS_1_14 = HAS_HOW_TO_CHECK ? false : 'needs @surea11y/core 1.14.0 (addHowToCheck)';

// A skipped heading level leans fail, a native checkbox's aria-checked
// leans pass, an image with no alt fails, and whether a photo's alt says
// enough is for a person: one finding of each group.
const REVIEW_PAGE =
  '<!doctype html><html lang="en"><head><title>t</title></head><body><main>' +
  '<h1>A</h1><h3>B</h3><input type="checkbox" checked aria-checked="false" aria-label="Agree"><img src="a.png">' +
  '<img src="photo.jpg" alt="A photo"></main></body></html>';
const REVIEW_RULES = ['heading-order', 'aria-checked-state-mismatch', 'img-alt-present', 'img-alt-quality'];

test('core contract: _applyReportOnly() gives undecided findings the steps addHowToCheck() gives', { skip: NEEDS_1_14 }, () => {
  const page = pageScan(REVIEW_PAGE);
  try {
    const builder = new A11yCoreBuilderBase().withRules(REVIEW_RULES);
    const raw = page.scan(builder);
    const heading = (r) => r.checksResults.find((c) => c.ruleId === 'heading-order').occurrences[0];
    assert.strictEqual(heading(raw).howToCheck, undefined, 'the in-page engine leaves the steps out');
    const finished = builder._applyReportOnly(raw);
    assert.deepStrictEqual(finished, core.addHowToCheck(raw));
    assert.ok(heading(finished).howToCheck.steps.length);
    // A decided finding gets none, and reportOnly() still filters after.
    const img = finished.checksResults.find((c) => c.ruleId === 'img-alt-present').occurrences[0];
    assert.strictEqual(img.howToCheck, undefined);
    const failsOnly = new A11yCoreBuilderBase().withRules(REVIEW_RULES).reportOnly(['fail'])._applyReportOnly(raw);
    assert.deepStrictEqual(failsOnly.checksResults.map((c) => c.ruleId), ['img-alt-present']);
    // In the scan's locale.
    const fr = page.scan(new A11yCoreBuilderBase().withRules('heading-order').options({ locale: 'fr' }));
    const frSteps = heading(new A11yCoreBuilderBase()._applyReportOnly(fr)).howToCheck.steps;
    assert.notStrictEqual(frSteps[0], heading(finished).howToCheck.steps[0]);
  } finally {
    page.close();
  }
});

test("core contract: a pack rule's undecided findings get the steps of its meta.review", { skip: NEEDS_1_14 }, () => {
  const review = {
    MARQUEE_REVIEW: {
      steps: ['Find the marquee the report names.', 'Watch whether it moves.'],
      passWhen: 'It does not move, or a control pauses it.',
      failWhen: 'It moves with nothing to pause it, which fails WCAG 2.2.2.'
    }
  };
  const asking = definePack({
    name: '@acme/a11y-questions',
    version: '1.0.0',
    namespace: 'acmeq',
    core: '^1.11.1',
    rules: [
      {
        id: 'acmeq-marquee',
        meta: { title: 'Marquee', tags: ['acme'], i18n: { titleKey: 'acmeqMarquee_title' }, review },
        runInPage: (ctx) => {
          const m = ctx.document.querySelector('marquee');
          return m
            ? { outcome: 'cantTell', occurrences: [ctx.helpers.reportOccurrence(m, { summary: 'Does it stop?', data: { details: { reasonCode: 'MARQUEE_REVIEW' } } })] }
            : { outcome: 'notApplicable', occurrences: [] };
        }
      }
    ]
  });
  const builder = new A11yCoreBuilderBase().withPacks(asking).withRules('acmeq-marquee');
  const page = packPage(builder);
  try {
    const result = builder._applyReportOnly(page.scan(builder));
    const [check] = result.checksResults;
    assert.strictEqual(check.outcome, 'cantTell');
    assert.deepStrictEqual(check.occurrences[0].howToCheck, review.MARQUEE_REVIEW);
  } finally {
    page.close();
  }
});

test("core contract: occurrenceOutcome() and reviewGroupOf() read a real result as core's own do", { skip: typeof core.reviewGroupOf === 'function' ? false : 'needs @surea11y/core 1.14.0 (reviewGroupOf)' }, () => {
  const page = pageScan(REVIEW_PAGE);
  try {
    const result = page.scan(new A11yCoreBuilderBase().withRules(REVIEW_RULES));
    const groups = new Set();
    for (const check of result.checksResults) {
      for (const occ of check.occurrences) groups.add(reviewGroupOf(check, occ));
      // An occurrence with no tier of its own, and none at all, read the same too.
      for (const occ of check.occurrences.concat([{}, null])) {
        assert.strictEqual(occurrenceOutcome(check, occ), core.occurrenceOutcome(check, occ), check.ruleId);
        assert.strictEqual(reviewGroupOf(check, occ), core.reviewGroupOf(check, occ), check.ruleId);
      }
    }
    assert.deepStrictEqual([...groups].filter(Boolean).sort(), ['fail', 'leanFail', 'leanPass', 'open']);
  } finally {
    page.close();
  }
});

test("core contract: findingSeverity() reads a finding's severity as core's occurrenceSeverity() does", { skip: typeof core.occurrenceSeverity === 'function' ? false : 'needs @surea11y/core 1.20.0 (occurrenceSeverity)' }, () => {
  const { findingSeverity } = require('../src/severityGate.js');
  const page = pageScan(REVIEW_PAGE);
  try {
    const result = page.scan(new A11yCoreBuilderBase().withRules(REVIEW_RULES));
    const graded = { severity: 'moderate' };
    for (const check of result.checksResults.concat([graded])) {
      for (const occ of (check.occurrences || []).concat([{}, null, { severity: 'serious' }, { severity: 'High' }])) {
        assert.strictEqual(findingSeverity(check, occ), core.occurrenceSeverity(check, occ), check.ruleId);
      }
    }
  } finally {
    page.close();
  }
});

// A passing check's summary occurrence ("All text meets the minimum
// contrast") is no finding: core 1.16.0's occurrenceOutcome() gives it
// 'pass', and before 1.16.0 null, as binding-base's does in every release.
const PASSING_PAGE =
  '<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>A</h1>' +
  '<p style="color:#000;background:#fff">Black on white</p></main></body></html>';

test("core contract: a passing check's occurrence is no finding, where core 1.16.0 reads it as 'pass'", { skip: NEEDS_1_14 }, () => {
  const page = pageScan(PASSING_PAGE);
  try {
    const result = page.scan(new A11yCoreBuilderBase().withRules(['contrast-computable', 'contrast-minimum']));
    let seen = 0;
    for (const check of result.checksResults) {
      assert.strictEqual(check.outcome, 'pass', check.ruleId);
      for (const occ of check.occurrences) {
        seen += 1;
        assert.ok([null, 'pass'].includes(core.occurrenceOutcome(check, occ)), check.ruleId);
        assert.strictEqual(occurrenceOutcome(check, occ), null, check.ruleId);
        assert.strictEqual(reviewGroupOf(check, occ), null, check.ruleId);
        assert.strictEqual(core.reviewGroupOf(check, occ), null, check.ruleId);
      }
    }
    assert.strictEqual(seen, 2, 'each contrast rule passes with one summary occurrence');
  } finally {
    page.close();
  }
});

test('core contract: formatFailures() lists a real result in review order, with its leans and steps', { skip: NEEDS_1_14 }, () => {
  const page = pageScan(REVIEW_PAGE);
  try {
    const builder = new A11yCoreBuilderBase().withRules(REVIEW_RULES);
    const result = builder._applyReportOnly(page.scan(builder));
    const text = formatFailures(result, { howToCheck: true });
    const heads = text.split('\n').filter((l) => /^\d+\) /.test(l)).map((l) => l.replace(/:.*/, ''));
    // Each finding's severity is core's to give, and changes as core regrades its rules.
    const sev = (id) => {
      const c = result.checksResults.find((x) => x.ruleId === id);
      const o = (c.occurrences || []).find((x) => x.severity);
      return (o && o.severity) || c.severity;
    };
    assert.deepStrictEqual(heads, [
      `1) img-alt-present (${sev('img-alt-present')})`,
      `2) heading-order (${sev('heading-order')}, likely fails)`,
      `3) aria-checked-state-mismatch (${sev('aria-checked-state-mismatch')}, likely passes)`,
      `4) img-alt-quality (${sev('img-alt-quality')}, needs review)`
    ]);
    assert.match(text, /\n {3}Why it likely fails: The heading skips a level/);
    assert.match(text, /\n {3}Why it likely passes: /);
    assert.match(text, /\n {3}How to check:\n {5}1\. /);
    // Only the failures, for an assertion that gates on them.
    assert.match(formatFailures(result, { outcomes: ['fail'] }), /^1\) img-alt-present \(serious\): [^\n]+\n {3}at [^\n]+\n[^\n]+\n(?: {3}Severity serious: [^\n]+\n)?\nScanned with/);
  } finally {
    page.close();
  }
});

test('core contract: a real click handler judged without the listener hook is a listener-hook note, and not once it ran', { skip: core.listenerHookScript ? false : 'needs @surea11y/core 1.14.0 (listenerHookScript)' }, () => {
  const html = '<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>Hi</h1>' +
    '<span role="button" tabindex="0" onclick="void save()">Save</span></main></body></html>';
  const builder = new A11yCoreBuilderBase().withRules('click-handler-keyboard-operable');
  const without = pageScan(html);
  const hooked = pageScan(html);
  try {
    const plain = without.scan(builder);
    const [note] = getScanNotes(plain).filter((n) => n.kind === 'listener-hook');
    assert.ok(note, JSON.stringify(getScanNotes(plain)));
    assert.deepStrictEqual(note.rules, ['click-handler-keyboard-operable']);
    hooked.window.eval(core.listenerHookScript({ early: true }));
    const result = hooked.scan(builder);
    assert.strictEqual(result.engine.environment.listenerHook, 'early');
    assert.deepStrictEqual(getScanNotes(result).filter((n) => n.kind === 'listener-hook'), []);
  } finally {
    without.close();
    hooked.close();
  }
});

test('core contract: _announcementsIn() reads what a real page\'s live regions were given, through a driver boundary', { skip: core.liveRegionHookScript ? false : 'needs @surea11y/core 1.14.0 (liveRegionHookScript)' }, async () => {
  const dom = new JSDOM(
    '<!doctype html><html lang="en"><head><title>t</title></head><body><main><div id="status" aria-live="polite"></div></main></body></html>',
    { url: 'https://example.com/', pretendToBeVisual: true, runScripts: 'outside-only' }
  );
  try {
    // A binding that runs a function in its page as a driver does: from its
    // source, its answer copied out through JSON.
    class PageBinding extends A11yCoreBuilderBase {
      async _evaluateInFrame(frame, fn, args) {
        return JSON.parse(JSON.stringify(frame.eval(`(${fn.toString()})`)(...args)));
      }
    }
    const builder = new PageBinding();
    assert.strictEqual(await builder._announcementsIn(dom.window), null, 'no hook, no list');
    dom.window.eval(core.liveRegionHookScript({ early: true }));
    dom.window.eval("document.getElementById('status').textContent = 'Saved';");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const said = await builder._announcementsIn(dom.window);
    assert.deepStrictEqual(said.map((a) => [a.text, a.politeness, a.selector]), [['Saved', 'polite', '#status']]);
    assert.ok(!('element' in said[0]));
    await assert.rejects(builder._announcementsIn(dom.window, { behindModal: true }), TypeError);
  } finally {
    dom.window.close();
  }
});

// Pictures in the state a finding was made in: the builder loads core's
// evidenceState, and it runs in a page from its source, as a driver sends
// it. Core 1.15.0 and later; skipped with an older one.
test('_coreEvidenceState(): core\'s evidenceState, sent into a page, applies the text spacing and takes it off', { skip: typeof core.evidenceState !== 'function' && 'needs @surea11y/core 1.15.0 or later' }, () => {
  const builder = new A11yCoreBuilderBase();
  const fn = builder._coreEvidenceState();
  assert.strictEqual(fn, core.evidenceState);
  const dom = new JSDOM(PAGE, { runScripts: 'outside-only' });
  try {
    const inPage = dom.window.eval('(' + fn.toString() + ')');
    const applied = JSON.parse(JSON.stringify(inPage({ op: 'apply', state: 'text-spacing', token: 't' })));
    assert.deepStrictEqual(applied, { applied: true, via: 'style' });
    assert.strictEqual(dom.window.document.querySelectorAll('style[data-surea11y]').length, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(inPage({ op: 'release', token: 't' }))), { released: true });
    assert.strictEqual(dom.window.document.querySelectorAll('style[data-surea11y]').length, 0);
    assert.strictEqual(inPage({ op: 'apply', state: 'no-such-state', token: 't' }).reason, 'unknown-state');
  } finally {
    dom.window.close();
  }
});

// A scan of several profiles (core 1.15): the binding passes the list as it
// is, the in-page runner merges, and a profile it couldn't apply is a gap.
const HAS_PROFILE_LISTS = (() => {
  const page = pageScan();
  try {
    const r = quietly(() =>
      page.scan(new A11yCoreBuilderBase().options({ profile: ['wcag22-aa', 'nowhere-1.0'] }))
    );
    return !!(r.engine && Array.isArray(r.engine.profilesNotRun));
  } finally {
    page.close();
  }
})();
const NEEDS_1_15 = HAS_PROFILE_LISTS ? false : 'needs @surea11y/core 1.15.0 (several profiles)';

test('core contract: a profile a scan of several did not run is a profile-not-run gap', { skip: NEEDS_1_15 }, () => {
  const page = pageScan();
  try {
    const result = quietly(() =>
      page.scan(new A11yCoreBuilderBase().options({ profile: ['wcag22-aa', 'nowhere-1.0'] }))
    );
    assert.deepStrictEqual(result.engine.profiles, ['wcag22-aa']);
    const gaps = getScanGaps(result);
    assert.deepStrictEqual(
      gaps.map((g) => [g.kind, g.profile.name, g.profile.reason]),
      [['profile-not-run', 'nowhere-1.0', 'unknown-profile']]
    );
    assert.match(formatFailures(result), /Profile "nowhere-1\.0" was asked for and did not run/);
  } finally {
    page.close();
  }
});

// Whether the engine has a time budget and a cap on occurrences (1.18.0).
const HAS_TIME_BUDGET = (() => {
  const page = pageScan();
  try {
    const r = quietly(() => page.scan(new A11yCoreBuilderBase().options({ timeBudgetMs: 1 })));
    return !!(r.engine && r.engine.incomplete);
  } finally {
    page.close();
  }
})();
const NEEDS_1_18 = HAS_TIME_BUDGET ? false : 'needs @surea11y/core 1.18.0 (timeBudgetMs)';

test('core contract: a scan its time budget cut short is a scan-incomplete gap, never a clean scan', { skip: NEEDS_1_18 }, () => {
  const page = pageScan();
  try {
    const result = quietly(() => page.scan(new A11yCoreBuilderBase().options({ timeBudgetMs: 1 })));
    const gaps = getScanGaps(result).filter((g) => g.kind === 'scan-incomplete');
    assert.strictEqual(gaps.length, 1);
    assert.strictEqual(gaps[0].incomplete.reason, 'timeBudget');
    assert.strictEqual(gaps[0].incomplete.timeBudgetMs, 1);
    assert.strictEqual(gaps[0].incomplete.rules.length, result.engine.incomplete.rulesNotRun);
    assert.ok(gaps[0].incomplete.rules.length > 0);
    assert.doesNotMatch(formatFailures(result), /^No accessibility violations found\.\n/);
    assert.match(formatFailures(result), /The scan was cut short: its time budget of 1 ms ran out/);
  } finally {
    page.close();
  }
});

test('core contract: scans under conditions, each capped, merge what the cap left out', { skip: NEEDS_1_18 }, () => {
  const html = PAGE.replace('<img src="a.png">', '<img src="a.png"><img src="b.png"><img src="c.png">');
  const scanOnce = () => {
    const page = pageScan(html);
    try {
      return quietly(() => page.scan(new A11yCoreBuilderBase().options({ output: { maxOccurrencesPerRule: 1 } })));
    } finally {
      page.close();
    }
  };
  const one = scanOnce();
  const capped = one.checksResults.filter((c) => c.occurrencesOmitted);
  assert.ok(capped.length > 0, 'the real scan left occurrences out');
  const merged = mergeConditionResults([
    { condition: 'default', result: one },
    { condition: { colorScheme: 'dark' }, result: scanOnce() }
  ]);
  for (const check of capped) {
    const m = merged.checksResults.find((c) => c.ruleId === check.ruleId);
    assert.strictEqual(m.occurrencesOmitted, check.occurrencesOmitted, check.ruleId);
    assert.deepEqual(m.occurrencesOmittedByOutcome, check.occurrencesOmittedByOutcome, check.ruleId);
  }
  assert.deepEqual(merged.engine.occurrenceCap, one.engine.occurrenceCap);
});
