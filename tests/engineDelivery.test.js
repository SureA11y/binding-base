'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const core = require('@surea11y/core');
const {
  STYLE_SHEETS_KEY,
  ENGINE_SLOT_KEY,
  EngineError,
  createInPageScan,
  rethrowEngineError,
  encodeEngineSource,
  decodeEngineSource,
  createEngineDelivery,
  inPageCachedScan,
  isEngineNeeded,
  isEngineLoadFailed,
  scanWithCachedEngine
} = require('../src/index.js');

const HTML = '<!doctype html><html lang="en"><body><main><img src="a.png"></main></body></html>';

// A page reached the way a driver reaches one: functions by their source
// alone, values through JSON. `sent` records each call, and whether it
// carried the engine (in its function's source or as an argument).
function openPage(html = HTML) {
  const dom = new JSDOM(html, { url: 'https://example.com/', pretendToBeVisual: true, runScripts: 'outside-only' });
  const sent = [];
  const pageEval = dom.window.eval;
  const callInPage = async (fn, arg) => {
    const json = JSON.stringify(arg);
    sent.push({ arg: JSON.parse(json), engine: fn !== inPageCachedScan || typeof arg.code === 'string' });
    const rebuilt = pageEval('(' + fn.toString() + ')');
    return JSON.parse(JSON.stringify(rebuilt(JSON.parse(json))));
  };
  return { dom, window: dom.window, sent, callInPage, close: () => dom.window.close() };
}

const IMG_ONLY = { includeRuleIds: ['img-alt-present'] };
const outcomes = (result) => result.checksResults.map((r) => [r.ruleId, r.outcome]);
const viaJson = (value) => JSON.parse(JSON.stringify(value));

test('encodeEngineSource(): ASCII only, and decodes to the same source', () => {
  const source = 'const a = "横向き"; const b = String.raw`orientaci[oó]n\\u00e9`; const c = "\x01"; const d = "😀";';
  const encoded = encodeEngineSource(source);
  assert.match(encoded, /^[\x00-\x7f]*$/);
  assert.strictEqual(decodeEngineSource(encoded), source);
});

test('createEngineDelivery(): the same id for the same engine, a different one for another', () => {
  const a = createEngineDelivery(core.runa11yCoreInPage);
  const b = createEngineDelivery(core.runa11yCoreInPage);
  const other = createEngineDelivery(function runa11yCoreInPage() { return {}; });
  assert.strictEqual(a.id(), b.id());
  assert.notStrictEqual(a.id(), other.id());
  assert.notStrictEqual(a.id(), createEngineDelivery(core.runa11yCoreInPage, { wrapErrors: false }).id());
});

test('createEngineDelivery(): rejects anything but a function', () => {
  assert.throws(() => createEngineDelivery(null), TypeError);
});

const engineSends = (page) => page.sent.filter((c) => c.engine).length;

for (const sendEngineAs of ['function', 'data']) {
  const opts = { sendEngineAs };

  test(`scanWithCachedEngine(${sendEngineAs}): sends the engine once per document and scans as createInPageScan() does`, async () => {
    const delivery = createEngineDelivery(core.runa11yCoreInPage);
    const page = openPage();
    try {
      const args = { pageUrl: 'https://example.com/', contextSelector: null, engineOptions: {}, runOnly: IMG_ONLY };
      const first = rethrowEngineError(await scanWithCachedEngine(page.callInPage, delivery, args, opts));
      const second = rethrowEngineError(await scanWithCachedEngine(page.callInPage, delivery, args, opts));
      assert.strictEqual(engineSends(page), 1);
      assert.strictEqual(page.sent.length, 3);

      const direct = rethrowEngineError(
        viaJson(page.window.eval('(' + createInPageScan(core.runa11yCoreInPage) + ')')(args.pageUrl, null, {}, IMG_ONLY))
      );
      assert.deepStrictEqual(outcomes(first), [['img-alt-present', 'fail']]);
      assert.deepStrictEqual(outcomes(second), outcomes(direct));
      assert.strictEqual(second.url, 'https://example.com/');
    } finally {
      page.close();
    }
  });

  test(`scanWithCachedEngine(${sendEngineAs}): a new document gets the engine again`, async () => {
    const delivery = createEngineDelivery(core.runa11yCoreInPage);
    for (let i = 0; i < 2; i++) {
      const page = openPage();
      try {
        await scanWithCachedEngine(page.callInPage, delivery, { engineOptions: {}, runOnly: IMG_ONLY }, opts);
        assert.strictEqual(engineSends(page), 1);
      } finally {
        page.close();
      }
    }
  });

  test(`scanWithCachedEngine(${sendEngineAs}): another engine build replaces the one the page holds`, async () => {
    const page = openPage();
    try {
      const older = createEngineDelivery(function runa11yCoreInPage() { return { build: 'older' }; });
      const newer = createEngineDelivery(function runa11yCoreInPage() { return { build: 'newer' }; });
      assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, older, {}, opts), { build: 'older' });
      assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, newer, {}, opts), { build: 'newer' });
      assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, newer, {}, opts), { build: 'newer' });
      assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, older, {}, opts), { build: 'older' });
      assert.strictEqual(engineSends(page), 3);
    } finally {
      page.close();
    }
  });

  test(`scanWithCachedEngine(${sendEngineAs}): an engine error comes back with its code from a cached engine`, async () => {
    const delivery = createEngineDelivery(core.runa11yCoreInPage);
    const page = openPage();
    try {
      await scanWithCachedEngine(page.callInPage, delivery, { runOnly: IMG_ONLY }, opts);
      const returned = await scanWithCachedEngine(page.callInPage, delivery, { runOnly: { includeRuleIds: ['img-alt-presnet'] } }, opts);
      assert.throws(() => rethrowEngineError(returned), (err) => err instanceof EngineError && err.code === 'INVALID_RUN_ONLY');
    } finally {
      page.close();
    }
  });

  test(`scanWithCachedEngine(${sendEngineAs}): non-ASCII text in the engine reaches the page unchanged, String.raw included`, async () => {
    const delivery = createEngineDelivery(function runa11yCoreInPage(pageUrl) {
      return { raw: String.raw`orientaci[oó]n\u00e9`, text: '横向き', emoji: '😀', pageUrl };
    });
    const page = openPage();
    try {
      for (let i = 0; i < 2; i++) {
        assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, delivery, { pageUrl: 'u' }, opts), {
          raw: 'orientaci[oó]n\\u00e9',
          text: '横向き',
          emoji: '😀',
          pageUrl: 'u'
        });
      }
    } finally {
      page.close();
    }
  });

  test(`scanWithCachedEngine(${sendEngineAs}): a page whose eval is broken is scanned`, async () => {
    const delivery = createEngineDelivery(core.runa11yCoreInPage);
    const page = openPage();
    try {
      page.window.eval('window.eval = function () { return null; };');
      for (let i = 0; i < 2; i++) {
        const result = rethrowEngineError(await scanWithCachedEngine(page.callInPage, delivery, { runOnly: IMG_ONLY }, opts));
        assert.deepStrictEqual(outcomes(result), [['img-alt-present', 'fail']]);
      }
    } finally {
      page.close();
    }
  });
}

test('scanWithCachedEngine(data): the engine travels as ASCII', async () => {
  const delivery = createEngineDelivery(function runa11yCoreInPage() { return '横向き'; });
  const page = openPage();
  try {
    await scanWithCachedEngine(page.callInPage, delivery, {}, { sendEngineAs: 'data' });
    assert.match(page.sent[1].arg.code, /^[\x00-\x7f]*$/);
  } finally {
    page.close();
  }
});

test('scanWithCachedEngine(): rejects an unknown sendEngineAs', async () => {
  const delivery = createEngineDelivery(core.runa11yCoreInPage);
  await assert.rejects(scanWithCachedEngine(async () => null, delivery, {}, { sendEngineAs: 'string' }), TypeError);
});

test('inPageCachedScan(): asks for the engine, reports a load failure, and keeps the engine out of enumeration', () => {
  const page = openPage();
  try {
    const run = page.window.eval('(' + inPageCachedScan.toString() + ')');
    assert.ok(isEngineNeeded(run({ id: 'x', code: null })));
    assert.ok(isEngineLoadFailed(run({ id: 'x', code: '(' })));
    assert.ok(isEngineLoadFailed(run({ id: 'x', code: '42' })));
    assert.deepStrictEqual(viaJson(run({ id: 'x', code: encodeEngineSource('(() => ({ ok: "é" }))'), encoded: true })), { ok: 'é' });
    assert.ok(!Object.keys(page.window).includes(ENGINE_SLOT_KEY));
    assert.strictEqual(page.window[ENGINE_SLOT_KEY].id, 'x');
  } finally {
    page.close();
  }
});

test('installingScan(): scans with the engine in its own source and keeps it for inPageCachedScan()', () => {
  const delivery = createEngineDelivery(core.runa11yCoreInPage);
  const page = openPage();
  try {
    const install = page.window.eval('(' + delivery.installingScan().toString() + ')');
    const args = { pageUrl: null, contextSelector: null, engineOptions: {}, runOnly: IMG_ONLY };
    assert.deepStrictEqual(outcomes(rethrowEngineError(viaJson(install(args)))), [['img-alt-present', 'fail']]);
    assert.ok(!Object.keys(page.window).includes(ENGINE_SLOT_KEY));
    const run = page.window.eval('(' + inPageCachedScan.toString() + ')');
    assert.deepStrictEqual(outcomes(rethrowEngineError(viaJson(run({ id: delivery.id(), code: null, ...args })))), [
      ['img-alt-present', 'fail']
    ]);
  } finally {
    page.close();
  }
});

test('createEngineDelivery({ wrapErrors: false }): core\'s function as it is, its errors thrown with their code', async () => {
  const delivery = createEngineDelivery(core.runa11yCoreInPage, { wrapErrors: false });
  const page = openPage();
  try {
    const run = page.window.eval('(' + inPageCachedScan.toString() + ')');
    const args = { id: delivery.id(), code: delivery.code(), encoded: delivery.encoded(), pageUrl: null, contextSelector: null, engineOptions: {} };
    assert.deepStrictEqual(outcomes(viaJson(run({ ...args, runOnly: IMG_ONLY }))), [['img-alt-present', 'fail']]);
    assert.throws(() => run({ ...args, code: null, runOnly: { includeRuleIds: ['img-alt-presnet'] } }), (err) => err.code === 'INVALID_RUN_ONLY');
  } finally {
    page.close();
  }
});

// Core's build of the engine for drivers (core 1.19 and later).
let inPageEngine = null;
try {
  ({ inPageEngine } = require('@surea11y/core/in-page-engine'));
} catch (e) {
  inPageEngine = null;
}
const skipBuild = inPageEngine ? false : 'needs @surea11y/core 1.19 or later';
const JA = { pageUrl: null, contextSelector: null, engineOptions: { locale: 'ja' }, runOnly: IMG_ONLY };
const titles = (result) => result.checksResults.map((r) => [r.ruleId, r.outcome, r.title]);

test('createEngineDelivery({ inPageEngine }): core\'s id and ASCII source, with no encoding', { skip: skipBuild }, () => {
  const delivery = createEngineDelivery(core.runa11yCoreInPage, { inPageEngine });
  assert.strictEqual(delivery.id(), inPageEngine.id);
  assert.match(delivery.code(), /^[\x00-\x7f]*$/);
  assert.strictEqual(delivery.encoded(), false);
  assert.strictEqual(delivery.localeTable('en'), null);
  assert.strictEqual(delivery.localeTable('ja'), inPageEngine.localeSource('ja'));
});

for (const sendEngineAs of ['function', 'data']) {
  const opts = { sendEngineAs };

  test(`scanWithCachedEngine(${sendEngineAs}, inPageEngine): same result as runa11yCoreInPage, in English and in Japanese`, { skip: skipBuild }, async () => {
    const built = createEngineDelivery(core.runa11yCoreInPage, { inPageEngine });
    const own = createEngineDelivery(core.runa11yCoreInPage);
    for (const engineOptions of [{}, { locale: 'ja' }, { locale: 'de-AT' }]) {
      const args = { ...JA, engineOptions };
      const results = [];
      for (const delivery of [own, built]) {
        const page = openPage();
        try {
          results.push(rethrowEngineError(await scanWithCachedEngine(page.callInPage, delivery, args, opts)));
        } finally {
          page.close();
        }
      }
      assert.deepStrictEqual(titles(results[1]), titles(results[0]), JSON.stringify(engineOptions));
    }
  });

  test(`scanWithCachedEngine(${sendEngineAs}, inPageEngine): a locale's dictionary is sent once per document, without the engine again`, { skip: skipBuild }, async () => {
    const delivery = createEngineDelivery(core.runa11yCoreInPage, { inPageEngine });
    const page = openPage();
    try {
      const en = rethrowEngineError(await scanWithCachedEngine(page.callInPage, delivery, { ...JA, engineOptions: {} }, opts));
      const tableSends = () => page.sent.filter((c) => typeof c.arg.table === 'string').length;
      const engineCount = engineSends(page);
      const ja = rethrowEngineError(await scanWithCachedEngine(page.callInPage, delivery, JA, opts));
      assert.strictEqual(engineSends(page), engineCount);
      assert.strictEqual(tableSends(), 1);
      const again = rethrowEngineError(await scanWithCachedEngine(page.callInPage, delivery, JA, opts));
      assert.strictEqual(tableSends(), 1);
      assert.deepStrictEqual(titles(again), titles(ja));
      assert.notStrictEqual(titles(ja)[0][2], titles(en)[0][2]);
    } finally {
      page.close();
    }
  });

  test(`scanWithCachedEngine(${sendEngineAs}, inPageEngine): an engine error keeps its code`, { skip: skipBuild }, async () => {
    const delivery = createEngineDelivery(core.runa11yCoreInPage, { inPageEngine });
    const page = openPage();
    try {
      const returned = await scanWithCachedEngine(page.callInPage, delivery, { runOnly: { includeRuleIds: ['img-alt-presnet'] } }, opts);
      assert.throws(() => rethrowEngineError(returned), (err) => err instanceof EngineError && err.code === 'INVALID_RUN_ONLY');
    } finally {
      page.close();
    }
  });
}

test('inPageCachedScan(): code that was not encoded is loaded as it is, a \x01 and hex digits included', () => {
  const page = openPage();
  try {
    const run = page.window.eval('(' + inPageCachedScan.toString() + ')');
    const code = '(() => ({ marker: "\x01' + '00e9" }))';
    assert.deepStrictEqual(viaJson(run({ id: 'y', code, encoded: false })), { marker: '\x01' + '00e9' });
  } finally {
    page.close();
  }
});

// An engine that returns the style sheet texts it was given.
const sheetsEngine = function runa11yCoreInPage(pageUrl, contextSelector, engineOptions) {
  return { sheets: (engineOptions && engineOptions.styleSheetTexts) || null };
};
const A = { href: 'https://cdn.test/a.css', text: 'a{color:red}' };
const B = { href: 'https://cdn.test/b.css', text: 'b{color:blue}' };

for (const sendEngineAs of ['function', 'data']) {
  test(`scanWithCachedEngine(${sendEngineAs}, holdStyleSheets): a later scan of the document gets the texts an earlier one was given`, async () => {
    const delivery = createEngineDelivery(sheetsEngine);
    const page = openPage();
    try {
      const opts = { sendEngineAs, holdStyleSheets: true };
      assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, delivery, { engineOptions: { styleSheetTexts: [A] } }, opts), { sheets: [A] });
      assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, delivery, { engineOptions: {} }, opts), { sheets: [A] });
      assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, delivery, { engineOptions: { styleSheetTexts: [B] } }, opts), { sheets: [B, A] });
      const changed = { href: A.href, text: 'a{color:green}' };
      assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, delivery, { engineOptions: { styleSheetTexts: [changed] } }, opts), {
        sheets: [changed, B]
      });
      assert.ok(!Object.keys(page.window).includes(STYLE_SHEETS_KEY));
    } finally {
      page.close();
    }
  });

  test(`scanWithCachedEngine(${sendEngineAs}): without holdStyleSheets nothing is kept or added`, async () => {
    const delivery = createEngineDelivery(sheetsEngine);
    const page = openPage();
    try {
      await scanWithCachedEngine(page.callInPage, delivery, { engineOptions: { styleSheetTexts: [A] } }, { sendEngineAs });
      assert.deepStrictEqual(await scanWithCachedEngine(page.callInPage, delivery, { engineOptions: {} }, { sendEngineAs }), { sheets: null });
      assert.strictEqual(page.window[STYLE_SHEETS_KEY], undefined);
    } finally {
      page.close();
    }
  });
}

for (const sendEngineAs of ['function', 'data']) {
  test(`scanWithCachedEngine(${sendEngineAs}, returnAs json): the same result, carried as a string`, async () => {
    const delivery = createEngineDelivery(core.runa11yCoreInPage);
    const page = openPage();
    try {
      const args = { engineOptions: {}, runOnly: IMG_ONLY };
      const value = await scanWithCachedEngine(page.callInPage, delivery, args, { sendEngineAs });
      const seen = [];
      const json = await scanWithCachedEngine(async (fn, arg) => {
        const r = await page.callInPage(fn, arg);
        seen.push(typeof r);
        return r;
      }, delivery, args, { sendEngineAs, returnAs: 'json' });
      assert.deepStrictEqual(json, value);
      assert.deepStrictEqual(seen, ['string']);
      const error = await scanWithCachedEngine(page.callInPage, delivery, { runOnly: { includeRuleIds: ['img-alt-presnet'] } }, { sendEngineAs, returnAs: 'json' });
      assert.throws(() => rethrowEngineError(error), (err) => err.code === 'INVALID_RUN_ONLY');
    } finally {
      page.close();
    }
  });
}

test('scanWithCachedEngine(): rejects an unknown returnAs', async () => {
  const delivery = createEngineDelivery(core.runa11yCoreInPage);
  await assert.rejects(scanWithCachedEngine(async () => null, delivery, {}, { returnAs: 'text' }), TypeError);
});
