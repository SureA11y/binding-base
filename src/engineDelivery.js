'use strict';

const { toEngineErrorPayload } = require('./engineErrors');
const { toReconstructableSource } = require('./customRuleReconstruction');

// Where a page keeps the engine between scans, and the keys inPageCachedScan()
// answers under when it can't scan yet.
const ENGINE_SLOT_KEY = '__surea11yEngine';
const ENGINE_NEEDED_KEY = '__surea11yEngineNeeded';
const ENGINE_LOAD_FAILED_KEY = '__surea11yEngineLoadFailed';
const STYLE_SHEETS_NEEDED_KEY = '__surea11yStyleSheetsNeeded';

// Each non-ASCII character (and the marker itself) as \x01 plus four hex
// digits. One non-ASCII character makes a driver protocol carry the whole
// string as two-byte text, which is most of the cost of sending the engine.
function encodeEngineSource(source) {
  return source.replace(/[\x01\u0080-\uffff]/g, (c) => '\x01' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

function decodeEngineSource(encoded) {
  return encoded.replace(/\x01([0-9a-f]{4})/g, (m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

// FNV-1a over the source, with its length: tells one engine build from another.
function sourceId(source) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return source.length.toString(36) + '-' + (hash >>> 0).toString(36);
}

// Runs in the page, self-contained: keeps the style sheet texts a scan is
// given under `__surea11yStyleSheets`, by href, and returns the engine
// options with every text the document holds, those given first.
function withHeldStyleSheets(engineOptions) {
  const key = '__surea11yStyleSheets';
  const g = typeof globalThis === 'object' ? globalThis : window;
  let held = g[key];
  if (!held || typeof held !== 'object') {
    held = {};
    try {
      Object.defineProperty(g, key, { value: held, configurable: true, writable: true, enumerable: false });
    } catch (e) {
      // A global that can't take it: this scan still gets what it was given.
    }
  }
  const given = engineOptions && Array.isArray(engineOptions.styleSheetTexts) ? engineOptions.styleSheetTexts : [];
  for (const sheet of given) {
    if (sheet && typeof sheet.href === 'string' && typeof sheet.text === 'string') held[sheet.href] = sheet.text;
  }
  const merged = given.slice();
  for (const href of Object.keys(held)) {
    if (!given.some((sheet) => sheet && sheet.href === href)) merged.push({ href, text: held[href] });
  }
  return merged.length ? Object.assign({}, engineOptions, { styleSheetTexts: merged }) : engineOptions;
}

/**
 * Runs in the page: must use nothing from outside its own body. Scans with
 * the engine the page already holds under `args.id`, or, given
 * `args.code`, loads it, keeps it for later scans in the same document and
 * scans (decoding it first when `args.encoded`). `args.locale` names a dictionary the scan reads (core's
 * in-page-engine), kept beside the engine once `args.table` brings it.
 * Missing the engine or the dictionary, it returns
 * `{ __surea11yEngineNeeded: true, engine, locale }` saying which; when the
 * page can't load the engine (no working eval, a CSP that forbids it) it
 * returns `{ __surea11yEngineLoadFailed: message }`.
 * With `args.styleSheets` ({ skipHeld }), it first lists the style sheets
 * the page can't read, as findUnreadableStyleSheets(skipHeld) does; when
 * there are any it returns `{ __surea11yStyleSheetsNeeded: hrefs }` instead
 * of scanning.
 */
function inPageCachedScan(args) {
  const slotKey = '__surea11yEngine';
  const g = typeof globalThis === 'object' ? globalThis : window;
  if (args.styleSheets) {
    // findUnreadableStyleSheets() of styleSheets.js, kept the same by a test.
    function findUnreadableStyleSheets(skipHeld) {
      const hrefs = [];
      const heldStore = skipHeld ? globalThis.__surea11yStyleSheets : null;
      const held = heldStore && typeof heldStore === 'object' ? heldStore : null;
      function visit(sheet, depth) {
        if (!sheet || depth > 10) return;
        let rules;
        try {
          rules = sheet.cssRules;
        } catch {
          rules = null;
        }
        if (!rules) {
          const known = held && Object.prototype.hasOwnProperty.call(held, sheet.href);
          if (sheet.href && !known && hrefs.indexOf(sheet.href) === -1) hrefs.push(sheet.href);
          return;
        }
        for (const rule of Array.from(rules)) if (rule && rule.type === 3) visit(rule.styleSheet, depth + 1);
      }
      // Document's own getter: an element named "styleSheets" shadows
      // document.styleSheets.
      const getter = Object.getOwnPropertyDescriptor(Document.prototype, 'styleSheets');
      const list = getter && getter.get ? getter.get.call(document) : [];
      for (const sheet of Array.from(list || [])) visit(sheet, 0);
      return hrefs;
    }
    let hrefs = [];
    try {
      hrefs = findUnreadableStyleSheets(!!args.styleSheets.skipHeld);
    } catch (e) {
      // As when the probe fails on its own: the scan goes on with what it was given.
      hrefs = [];
    }
    if (hrefs.length) return { __surea11yStyleSheetsNeeded: hrefs };
  }
  const slot = g[slotKey];
  const held = slot && slot.id === args.id && typeof slot.scan === 'function';
  let scan = held ? slot.scan : null;
  let tables = held && slot.tables && typeof slot.tables === 'object' ? slot.tables : {};
  const wantsTable = typeof args.locale === 'string' && !Object.prototype.hasOwnProperty.call(tables, args.locale);
  if (!scan && typeof args.code !== 'string') return { __surea11yEngineNeeded: true, engine: true, locale: wantsTable };
  if (wantsTable && typeof args.table !== 'string') return { __surea11yEngineNeeded: true, engine: false, locale: true };
  if (!scan) {
    try {
      const source = args.encoded
        ? args.code.replace(/\x01([0-9a-f]{4})/g, (m, hex) => String.fromCharCode(parseInt(hex, 16)))
        : args.code;
      scan = (0, eval)(source);
    } catch (e) {
      return { __surea11yEngineLoadFailed: String((e && e.message) || e) };
    }
    if (typeof scan !== 'function') return { __surea11yEngineLoadFailed: 'the engine did not load as a function' };
    tables = {};
    try {
      Object.defineProperty(g, slotKey, { value: { id: args.id, scan, tables }, configurable: true, writable: true, enumerable: false });
    } catch (e) {
      // A global that can't take the slot: this scan still runs, the next loads again.
    }
  }
  if (wantsTable) tables[args.locale] = JSON.parse(args.table);
  const messages = typeof args.locale === 'string' ? tables[args.locale] : undefined;
  let engineOptions = args.engineOptions;
  if (args.holdStyleSheets) {
    const sheetsKey = '__surea11yStyleSheets';
    let held = g[sheetsKey];
    if (!held || typeof held !== 'object') {
      held = {};
      try {
        Object.defineProperty(g, sheetsKey, { value: held, configurable: true, writable: true, enumerable: false });
      } catch (e) {
        // A global that can't take it: this scan still gets what it was given.
      }
    }
    const given = engineOptions && Array.isArray(engineOptions.styleSheetTexts) ? engineOptions.styleSheetTexts : [];
    for (const sheet of given) {
      if (sheet && typeof sheet.href === 'string' && typeof sheet.text === 'string') held[sheet.href] = sheet.text;
    }
    const merged = given.slice();
    for (const href of Object.keys(held)) {
      if (!given.some((sheet) => sheet && sheet.href === href)) merged.push({ href, text: held[href] });
    }
    if (merged.length) engineOptions = Object.assign({}, engineOptions, { styleSheetTexts: merged });
  }
  const result = scan(args.pageUrl, args.contextSelector, engineOptions, args.runOnly, messages);
  if (!args.json) return result;
  return result && typeof result.then === 'function' ? result.then((r) => JSON.stringify(r)) : JSON.stringify(result);
}

function isEngineNeeded(value) {
  return !!(value && typeof value === 'object' && value[ENGINE_NEEDED_KEY] === true);
}

function isStyleSheetsNeeded(value) {
  return !!(value && typeof value === 'object' && Array.isArray(value[STYLE_SHEETS_NEEDED_KEY]));
}

function isEngineLoadFailed(value) {
  return !!(value && typeof value === 'object' && typeof value[ENGINE_LOAD_FAILED_KEY] === 'string');
}

// The source of a function wrapping `run` so an engine error comes back as
// a plain object (rethrowEngineError() throws it again in Node).
function errorWrapperSource() {
  return (
    'function surea11yInPageScan(pageUrl, contextSelector, engineOptions, runOnly, messages) {\n' +
    '    try {\n' +
    '      return run(pageUrl, contextSelector, engineOptions, runOnly, messages);\n' +
    '    } catch (e) {\n' +
    '      const payload = toPayload(e);\n' +
    '      if (!payload) throw e;\n' +
    '      return payload;\n' +
    '    }\n' +
    '  }'
  );
}

/**
 * The engine as a binding sends it to a page once per document. With
 * `wrapErrors` (the default) its engine errors come back as plain objects
 * for rethrowEngineError(); without it, core's function as it is, for a
 * binding that runs in the page's own JavaScript (Cypress) and gets the
 * errors thrown.
 *
 * Given `inPageEngine` (`@surea11y/core/in-page-engine`, core 1.19 and
 * later), it sends core's build: minified, ASCII only, English built in,
 * other locales' dictionaries on demand. Otherwise it sends
 * `runa11yCoreInPage`'s own source.
 *
 * Everything is built on first use and kept: `id()` names this build of the
 * engine, `code()` is the expression inPageCachedScan() loads (encoded
 * when it isn't ASCII, as `encoded()` says),
 * `localeTable(locale)` the dictionary a scan in `locale` reads (null when
 * it needs none), and `installingScan()` a scan with the engine in its own
 * source that also keeps it for later scans: no eval in the page.
 *
 * @param {Function} runa11yCoreInPage core's export of that name
 * @param {{ wrapErrors?: boolean, inPageEngine?: { id: string, source(): string, localeSource(locale: string): string | null } | null }} [options]
 */
function createEngineDelivery(runa11yCoreInPage, { wrapErrors = true, inPageEngine = null } = {}) {
  if (typeof runa11yCoreInPage !== 'function') {
    throw new TypeError('createEngineDelivery(): pass @surea11y/core\'s runa11yCoreInPage function.');
  }
  const built = inPageEngine && typeof inPageEngine.source === 'function' && typeof inPageEngine.id === 'string' ? inPageEngine : null;
  let engine = null;
  let code = null;
  let encoded = false;
  let id = null;
  let installing = null;
  const tables = new Map();
  // The engine as one parenthesized function expression, which V8 compiles
  // in one pass where it would preparse it first.
  const getEngine = () => {
    if (engine === null) engine = built ? built.source() : '(' + toReconstructableSource(runa11yCoreInPage) + ')';
    return engine;
  };
  const toPayload = '(' + toEngineErrorPayload.toString() + ')';
  return {
    id() {
      if (id === null) id = built ? built.id + (wrapErrors ? '' : '-unwrapped') : sourceId(this.code());
      return id;
    },
    code() {
      if (code === null) {
        // Called at the top level of the eval, so the engine sits no deeper
        // than in a scan that sends it every time.
        const expression = wrapErrors
          ? '(function (run, toPayload) {\n  return ' + errorWrapperSource() + ';\n})(' + getEngine() + ',\n' + toPayload + ')'
          : getEngine();
        encoded = /[^\x00-\x7f]/.test(expression);
        code = encoded ? encodeEngineSource(expression) : expression;
      }
      return code;
    },
    encoded() {
      this.code();
      return encoded;
    },
    localeTable(locale) {
      if (!built || typeof built.localeSource !== 'function' || typeof locale !== 'string' || !locale) return null;
      if (!tables.has(locale)) tables.set(locale, built.localeSource(locale));
      return tables.get(locale);
    },
    installingScan() {
      if (installing === null) {
        const scan = wrapErrors
          ? '  const toPayload = ' + toPayload + ';\n  const scan = ' + errorWrapperSource() + ';\n'
          : '  const scan = run;\n';
        // eslint-disable-next-line no-new-func
        installing = new Function(
          'return function surea11yInstallingScan(args) {\n' +
            '  const run = ' + getEngine() + ';\n' +
            scan +
            '  const tables = {};\n' +
            "  if (typeof args.locale === 'string' && typeof args.table === 'string') tables[args.locale] = JSON.parse(args.table);\n" +
            "  const g = typeof globalThis === 'object' ? globalThis : window;\n" +
            '  try {\n' +
            "    Object.defineProperty(g, '" + ENGINE_SLOT_KEY + "', { value: { id: " + JSON.stringify(this.id()) + ', scan, tables }, configurable: true, writable: true, enumerable: false });\n' +
            '  } catch (e) {}\n' +
            "  const messages = typeof args.locale === 'string' ? tables[args.locale] : undefined;\n" +
            '  const engineOptions = args.holdStyleSheets ? (' + withHeldStyleSheets.toString() + ')(args.engineOptions) : args.engineOptions;\n' +
            '  const result = scan(args.pageUrl, args.contextSelector, engineOptions, args.runOnly, messages);\n' +
            '  if (!args.json) return result;\n' +
            "  return result && typeof result.then === 'function' ? result.then((r) => JSON.stringify(r)) : JSON.stringify(result);\n" +
            '}'
        )();
      }
      return installing;
    }
  };
}

const SEND_ENGINE_AS = ['function', 'data'];
const RETURN_AS = ['value', 'json'];

/**
 * Scans through a driver, sending the engine only to a document that
 * doesn't hold it yet. `callInPage(fn, arg)` runs `fn(arg)` in the page or
 * frame being scanned and resolves to what it returns. The first call sends
 * only the arguments; a document without the engine (a new page, a
 * navigation, a frame, another engine build), or without the dictionary of
 * the scan's locale, gets it on a second call. Resolves to the scan's
 * result, still to be passed through rethrowEngineError() when the delivery
 * wraps errors.
 *
 * `sendEngineAs` is how that second call carries the engine, whichever the
 * driver sends faster: `'function'` (the default) in the source of the
 * function it runs, as a scan always did; `'data'` as an argument, loaded
 * with eval in the page, which a page that can't eval scans as `'function'`.
 *
 * `returnAs: 'json'` has the page return the result as a JSON string, parsed
 * here: for a driver whose own serialization of a large result is slower
 * (Playwright). The result is the same; core keeps undefined out of it.
 *
 * `styleSheets: { skipHeld, resolve }` has the first call list the style
 * sheets the page can't read (inPageCachedScan()) and scan only when there
 * is none; otherwise `resolve(hrefs)` gives the engine options to scan with
 * and the scan follows. A separate probe's round trip is then made only when
 * there are sheets to fetch.
 *
 * @param {(fn: Function, arg: object) => unknown} callInPage
 * @param {ReturnType<typeof createEngineDelivery>} delivery
 * @param {{ pageUrl, contextSelector, engineOptions, runOnly }} scanArgs
 * @param {{ sendEngineAs?: 'function' | 'data', holdStyleSheets?: boolean, returnAs?: 'value' | 'json', styleSheets?: { skipHeld: boolean, resolve: (hrefs: string[]) => Promise<object> } }} [options]
 */
async function scanWithCachedEngine(
  callInPage,
  delivery,
  { pageUrl = null, contextSelector = null, engineOptions = null, runOnly = null },
  { sendEngineAs = 'function', holdStyleSheets = false, returnAs = 'value', styleSheets = null } = {}
) {
  if (!SEND_ENGINE_AS.includes(sendEngineAs)) {
    throw new TypeError(`scanWithCachedEngine(): sendEngineAs must be 'function' or 'data', not ${JSON.stringify(sendEngineAs)}.`);
  }
  const requested = engineOptions && typeof engineOptions.locale === 'string' ? engineOptions.locale : null;
  const table = delivery.localeTable ? delivery.localeTable(requested) : null;
  const locale = table ? requested : null;
  if (!RETURN_AS.includes(returnAs)) {
    throw new TypeError(`scanWithCachedEngine(): returnAs must be 'value' or 'json', not ${JSON.stringify(returnAs)}.`);
  }
  const json = returnAs === 'json';
  const scanArgs = { pageUrl, contextSelector, engineOptions, runOnly, holdStyleSheets: !!holdStyleSheets, json };
  let args = { id: delivery.id(), code: null, locale, table: null, ...scanArgs };
  const probe = styleSheets && typeof styleSheets.resolve === 'function' ? styleSheets : null;
  let result = await callInPage(
    inPageCachedScan,
    probe ? { ...args, styleSheets: { skipHeld: !!probe.skipHeld } } : args
  );
  if (probe && isStyleSheetsNeeded(result)) {
    scanArgs.engineOptions = await probe.resolve(result[STYLE_SHEETS_NEEDED_KEY]);
    args = { ...args, engineOptions: scanArgs.engineOptions };
    result = await callInPage(inPageCachedScan, args);
  }
  if (isEngineNeeded(result)) {
    const needsEngine = result.engine !== false;
    result =
      sendEngineAs === 'data' || !needsEngine
        ? await callInPage(inPageCachedScan, {
          ...args,
          code: needsEngine ? delivery.code() : null,
          encoded: needsEngine && delivery.encoded(),
          table
        })
        : await callInPage(delivery.installingScan(), { ...scanArgs, locale, table });
  }
  if (isEngineLoadFailed(result)) result = await callInPage(delivery.installingScan(), { ...scanArgs, locale, table });
  return json && typeof result === 'string' ? JSON.parse(result) : result;
}

module.exports = {
  ENGINE_SLOT_KEY,
  ENGINE_NEEDED_KEY,
  ENGINE_LOAD_FAILED_KEY,
  STYLE_SHEETS_NEEDED_KEY,
  encodeEngineSource,
  decodeEngineSource,
  createEngineDelivery,
  inPageCachedScan,
  isEngineNeeded,
  isEngineLoadFailed,
  isStyleSheetsNeeded,
  scanWithCachedEngine
};
