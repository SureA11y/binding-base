'use strict';

const { createInPageScan, toEngineErrorPayload } = require('./engineErrors');
const { toReconstructableSource } = require('./customRuleReconstruction');

// Where a page keeps the engine between scans, and the keys inPageCachedScan()
// answers under when it has no engine to run.
const ENGINE_SLOT_KEY = '__surea11yEngine';
const ENGINE_NEEDED_KEY = '__surea11yEngineNeeded';
const ENGINE_LOAD_FAILED_KEY = '__surea11yEngineLoadFailed';

// Each non-ASCII character (and the marker itself) as \x01 plus four hex
// digits. One non-ASCII character makes a driver protocol carry the whole
// string as two-byte text, which is most of the cost of sending the engine.
function encodeEngineSource(source) {
  return source.replace(/[\x01\u0080-￿]/g, (c) => '\x01' + c.charCodeAt(0).toString(16).padStart(4, '0'));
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

/**
 * Runs in the page: must use nothing from outside its own body. Scans with
 * the engine the page already holds under `args.id`, or, given
 * `args.code`, loads it, keeps it for later scans in the same document and
 * scans. Without an engine and without `args.code` it returns
 * `{ __surea11yEngineNeeded: true }`; when the page can't load it (no
 * working eval, a CSP that forbids it) it returns
 * `{ __surea11yEngineLoadFailed: message }`.
 */
function inPageCachedScan(args) {
  const slotKey = '__surea11yEngine';
  const g = typeof globalThis === 'object' ? globalThis : window;
  const slot = g[slotKey];
  let scan = slot && slot.id === args.id && typeof slot.scan === 'function' ? slot.scan : null;
  if (!scan) {
    if (typeof args.code !== 'string') return { __surea11yEngineNeeded: true };
    try {
      const source = args.code.replace(/\x01([0-9a-f]{4})/g, (m, hex) => String.fromCharCode(parseInt(hex, 16)));
      scan = (0, eval)(source);
    } catch (e) {
      return { __surea11yEngineLoadFailed: String((e && e.message) || e) };
    }
    if (typeof scan !== 'function') return { __surea11yEngineLoadFailed: 'the engine did not load as a function' };
    try {
      Object.defineProperty(g, slotKey, { value: { id: args.id, scan }, configurable: true, writable: true, enumerable: false });
    } catch (e) {
      // A global that can't take the slot: this scan still runs, the next loads again.
    }
  }
  return scan(args.pageUrl, args.contextSelector, args.engineOptions, args.runOnly);
}

function isEngineNeeded(value) {
  return !!(value && typeof value === 'object' && value[ENGINE_NEEDED_KEY] === true);
}

function isEngineLoadFailed(value) {
  return !!(value && typeof value === 'object' && typeof value[ENGINE_LOAD_FAILED_KEY] === 'string');
}

/**
 * The engine as a binding sends it to a page once per document. With
 * `wrapErrors` (the default) it is createInPageScan()'s wrapper, whose
 * engine errors come back as plain objects for rethrowEngineError(); without
 * it, core's function as it is, for a binding that runs in the page's own
 * JavaScript (Cypress) and gets the errors thrown.
 *
 * Everything is built on first use and kept: `id()` names this build of the
 * engine, `code()` is its source encoded for inPageCachedScan(), and
 * `installingScan()` is a scan taking one `{ pageUrl, contextSelector,
 * engineOptions, runOnly }` argument, with the engine in its own source,
 * that also keeps the engine for later scans: no eval in the page.
 *
 * @param {Function} runa11yCoreInPage core's export of that name
 * @param {{ wrapErrors?: boolean }} [options]
 */
function createEngineDelivery(runa11yCoreInPage, { wrapErrors = true } = {}) {
  if (typeof runa11yCoreInPage !== 'function') {
    throw new TypeError('createEngineDelivery(): pass @surea11y/core\'s runa11yCoreInPage function.');
  }
  let source = null;
  let code = null;
  let id = null;
  let installing = null;
  const getSource = () => {
    if (source === null) {
      source = '(' + (wrapErrors ? createInPageScan(runa11yCoreInPage).toString() : toReconstructableSource(runa11yCoreInPage)) + ')';
    }
    return source;
  };
  return {
    id() {
      if (id === null) id = sourceId(getSource());
      return id;
    },
    code() {
      if (code === null) code = encodeEngineSource(getSource());
      return code;
    },
    installingScan() {
      if (installing === null) {
        // The engine sits as deep as in createInPageScan()'s wrapper: each
        // function around it costs V8 another pass over its 5.6 MB.
        const scan = wrapErrors
          ? '  const toPayload = (' + toEngineErrorPayload.toString() + ');\n' +
            '  const scan = function surea11yInPageScan(pageUrl, contextSelector, engineOptions, runOnly) {\n' +
            '    try {\n' +
            '      return run(pageUrl, contextSelector, engineOptions, runOnly);\n' +
            '    } catch (e) {\n' +
            '      const payload = toPayload(e);\n' +
            '      if (!payload) throw e;\n' +
            '      return payload;\n' +
            '    }\n' +
            '  };\n'
          : '  const scan = run;\n';
        // eslint-disable-next-line no-new-func
        installing = new Function(
          'return function surea11yInstallingScan(args) {\n' +
            '  const run = (' + toReconstructableSource(runa11yCoreInPage) + ');\n' +
            scan +
            "  const g = typeof globalThis === 'object' ? globalThis : window;\n" +
            '  try {\n' +
            "    Object.defineProperty(g, '" + ENGINE_SLOT_KEY + "', { value: { id: " + JSON.stringify(this.id()) + ', scan }, configurable: true, writable: true, enumerable: false });\n' +
            '  } catch (e) {}\n' +
            '  return scan(args.pageUrl, args.contextSelector, args.engineOptions, args.runOnly);\n' +
            '}'
        )();
      }
      return installing;
    }
  };
}

const SEND_ENGINE_AS = ['function', 'data'];

/**
 * Scans through a driver, sending the engine only to a document that
 * doesn't hold it yet. `callInPage(fn, arg)` runs `fn(arg)` in the page or
 * frame being scanned and resolves to what it returns. The first call sends
 * only the arguments; a document without the engine (a new page, a
 * navigation, a frame, another engine build) gets it on a second call.
 * Resolves to the scan's result, still to be passed through
 * rethrowEngineError() when the delivery wraps errors.
 *
 * `sendEngineAs` is how that second call carries the engine, whichever the
 * driver sends faster: `'function'` (the default) in the source of the
 * function it runs, as a scan always did; `'data'` as an argument, loaded
 * with eval in the page, which a page that can't eval scans as `'function'`.
 *
 * @param {(fn: Function, arg: object) => unknown} callInPage
 * @param {ReturnType<typeof createEngineDelivery>} delivery
 * @param {{ pageUrl, contextSelector, engineOptions, runOnly }} scanArgs
 * @param {{ sendEngineAs?: 'function' | 'data' }} [options]
 */
async function scanWithCachedEngine(
  callInPage,
  delivery,
  { pageUrl = null, contextSelector = null, engineOptions = null, runOnly = null },
  { sendEngineAs = 'function' } = {}
) {
  if (!SEND_ENGINE_AS.includes(sendEngineAs)) {
    throw new TypeError(`scanWithCachedEngine(): sendEngineAs must be 'function' or 'data', not ${JSON.stringify(sendEngineAs)}.`);
  }
  const scanArgs = { pageUrl, contextSelector, engineOptions, runOnly };
  const args = { id: delivery.id(), code: null, ...scanArgs };
  let result = await callInPage(inPageCachedScan, args);
  if (isEngineNeeded(result)) {
    result =
      sendEngineAs === 'data'
        ? await callInPage(inPageCachedScan, { ...args, code: delivery.code() })
        : await callInPage(delivery.installingScan(), scanArgs);
  }
  if (isEngineLoadFailed(result)) result = await callInPage(delivery.installingScan(), scanArgs);
  return result;
}

module.exports = {
  ENGINE_SLOT_KEY,
  ENGINE_NEEDED_KEY,
  ENGINE_LOAD_FAILED_KEY,
  encodeEngineSource,
  decodeEngineSource,
  createEngineDelivery,
  inPageCachedScan,
  isEngineNeeded,
  isEngineLoadFailed,
  scanWithCachedEngine
};
