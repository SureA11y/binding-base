'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  A11yCoreBuilderBase,
  findUnreadableStyleSheets,
  inPageCachedScan,
  isStyleSheetsNeeded,
  STYLE_SHEETS_NEEDED_KEY
} = require('../src');

const CSS = 'body { color: #333 }';
const fakeFetch = (bodies) => async (href) =>
  href in bodies ? { ok: true, text: async () => bodies[href] } : { ok: false, text: async () => '' };

class FakeBinding extends A11yCoreBuilderBase {
  _coreReadsStyleSheetTexts() {
    return true;
  }
  async _evaluateInFrame(frame) {
    frame.trips++;
    return frame.unreadable;
  }
}

// A page holding the engine: its scan returns the options it was given, and
// with `styleSheets` it answers as inPageCachedScan() does.
function fakeFrame(unreadable) {
  const frame = { unreadable, trips: 0 };
  frame.callInPage = async (fn, arg) => {
    assert.equal(fn, inPageCachedScan);
    frame.trips++;
    if (arg.styleSheets && unreadable.length) return { [STYLE_SHEETS_NEEDED_KEY]: unreadable.slice() };
    return { scannedWith: arg.engineOptions };
  };
  return frame;
}
const delivery = { id: () => 'engine', code: () => '', encoded: () => false, installingScan: () => () => null };

const withoutTimes = (options) => {
  if (!options || typeof options !== 'object' || !('timeBudgetMs' in options)) return options;
  const { timeBudgetMs, ...rest } = options;
  return { ...rest, timeBudgetLeft: typeof timeBudgetMs };
};

test('the check inside inPageCachedScan() is findUnreadableStyleSheets()', () => {
  const body = (src) => src.replace(/\s+/g, ' ').trim();
  const inner = inPageCachedScan.toString().match(/function findUnreadableStyleSheets\(skipHeld\) \{[\s\S]*?\n {4}\}\n/);
  assert.ok(inner, 'inPageCachedScan() holds its own findUnreadableStyleSheets()');
  assert.equal(body(inner[0]), body(findUnreadableStyleSheets.toString()));
});

test('a scan with the check in its own call gives the engine the options the separate check gives', async () => {
  const sheets = ['https://cdn.test/a.css', 'https://cdn.test/b.css', 'https://cdn.test/missing.css'];
  const cases = [];
  for (const unreadable of [[], ['https://cdn.test/a.css'], sheets]) {
    for (const given of [
      undefined,
      {},
      { locale: 'de' },
      { styleSheetTexts: [{ href: 'https://cdn.test/a.css', text: 'x' }] },
      { styleSheetTexts: [{ href: 'https://cdn.test/a.css', text: 'x' }, { href: 'https://cdn.test/b.css', text: 'y' }, { href: 'https://cdn.test/missing.css', text: 'z' }] },
      { styleSheetTexts: [null, 'junk', { href: 5 }] },
      { timeBudgetMs: 60000 },
      { timeBudgetMs: 0 },
      { timeBudgetMs: 'soon' }
    ]) {
      for (const fetchOn of [true, false]) for (const holdStyleSheets of [true, false]) cases.push({ unreadable, given, fetchOn, holdStyleSheets });
    }
  }
  for (const { unreadable, given, fetchOn, holdStyleSheets } of cases) {
    const label = JSON.stringify({ unreadable, given, fetchOn, holdStyleSheets });
    const before = new FakeBinding({}).fetchStyleSheets(fetchOn);
    before._styleSheetFetch = fakeFetch({ 'https://cdn.test/a.css': CSS, 'https://cdn.test/b.css': CSS });
    const two = fakeFrame(unreadable);
    const options = await before._styleSheetEngineOptions(two, given, { heldInPage: holdStyleSheets });
    const separate = (await two.callInPage(inPageCachedScan, { engineOptions: options })).scannedWith;

    const now = new FakeBinding({}).fetchStyleSheets(fetchOn);
    now._styleSheetFetch = before._styleSheetFetch;
    const one = fakeFrame(unreadable);
    const merged = (await now._scanWithStyleSheets(one, one.callInPage, delivery, { engineOptions: given }, { holdStyleSheets })).scannedWith;

    assert.deepEqual(withoutTimes(merged), withoutTimes(separate), label);
    assert.deepEqual(
      withoutTimes(now._styleSheetBudgets.get(one) || null),
      withoutTimes(before._styleSheetBudgets.get(two) || null),
      label
    );
    // One round trip fewer when the frame is checked and has no sheet to
    // fetch, never more.
    const checked = fetchOn;
    assert.equal(one.trips, checked && !unreadable.length ? two.trips - 1 : two.trips, label);
  }
});

test('the call checks the sheets with skipHeld as the scan holds them, and only when asked', async () => {
  const seen = [];
  const callInPage = async (fn, arg) => {
    seen.push(arg.styleSheets);
    return { ok: true };
  };
  const b = new FakeBinding({});
  await b._scanWithStyleSheets({}, callInPage, delivery, { engineOptions: {} }, { holdStyleSheets: true });
  await b._scanWithStyleSheets({}, callInPage, delivery, { engineOptions: {} }, { holdStyleSheets: false });
  await b.fetchStyleSheets(false)._scanWithStyleSheets({}, callInPage, delivery, { engineOptions: {} }, {});
  assert.deepEqual(seen, [{ skipHeld: true }, { skipHeld: false }, undefined]);
});

test('isStyleSheetsNeeded() reads only the answer inPageCachedScan() gives', () => {
  assert.equal(isStyleSheetsNeeded({ [STYLE_SHEETS_NEEDED_KEY]: ['https://cdn.test/a.css'] }), true);
  for (const v of [null, undefined, 'x', {}, { [STYLE_SHEETS_NEEDED_KEY]: true }, { checksResults: [] }]) {
    assert.equal(isStyleSheetsNeeded(v), false);
  }
});
