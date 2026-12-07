'use strict';

const { A11yCoreBuilderBase, VALID_OUTCOMES } = require('./A11yCoreBuilderBase');
const { canReconstructAsFunction, toReconstructableSource } = require('./customRuleReconstruction');
const { ENGINE_ERROR_CODES, ENGINE_ERROR_KEY, EngineError, createInPageScan, rethrowEngineError } = require('./engineErrors');
const {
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
} = require('./engineDelivery');
const { formatFailures } = require('./formatFailures');
const { getScanGaps } = require('./scanGaps');
const { getScanNotes } = require('./scanNotes');
const { queryOccurrenceElement, formatOccurrenceLocation } = require('./shadowDom');
const {
  SCREENSHOT_DEFAULTS,
  SCREENSHOT_SKIPS,
  planScreenshots,
  screenshotFileName,
  stateScreenshotFileName,
  evidenceStateOf,
  screenshotFrameKey,
  screenshotToken,
  prepareElementScreenshot,
  releaseElementScreenshot,
  prepareStateScreenshot,
  releaseStateScreenshot
} = require('./screenshots');
const { screenshotInPage } = require('./screenshotsInPage');
const { cropViewportScreenshot } = require('./png');
const { STYLE_SHEETS_KEY, findUnreadableStyleSheets, fetchStyleSheetTexts } = require('./styleSheets');
const { SEVERITIES, getGatingFailures } = require('./severityGate');
const { readConditions, conditionLabel, mergeConditionResults } = require('./conditions');
const {
  findFrameElements,
  readFrameElement,
  isFrameDocumentEmpty,
  frameReadingOptions,
  inheritFrameReading,
  frameEngineOptions
} = require('./frames');

module.exports = {
  A11yCoreBuilderBase,
  STYLE_SHEETS_KEY,
  findUnreadableStyleSheets,
  fetchStyleSheetTexts,
  VALID_OUTCOMES,
  canReconstructAsFunction,
  toReconstructableSource,
  ENGINE_ERROR_CODES,
  ENGINE_ERROR_KEY,
  EngineError,
  createInPageScan,
  rethrowEngineError,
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
  scanWithCachedEngine,
  formatFailures,
  getGatingFailures,
  SEVERITIES,
  readConditions,
  conditionLabel,
  mergeConditionResults,
  findFrameElements,
  readFrameElement,
  isFrameDocumentEmpty,
  frameReadingOptions,
  inheritFrameReading,
  frameEngineOptions,
  getScanGaps,
  getScanNotes,
  queryOccurrenceElement,
  formatOccurrenceLocation,
  SCREENSHOT_DEFAULTS,
  SCREENSHOT_SKIPS,
  planScreenshots,
  screenshotFileName,
  stateScreenshotFileName,
  evidenceStateOf,
  screenshotFrameKey,
  screenshotToken,
  prepareElementScreenshot,
  releaseElementScreenshot,
  prepareStateScreenshot,
  releaseStateScreenshot,
  screenshotInPage,
  cropViewportScreenshot
};
